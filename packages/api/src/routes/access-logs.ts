// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  ACCESS_LOG_SEARCH_ACTIONS_MAX,
  ACCESS_LOG_SEARCH_DAYS,
} from '@evtivity/lib/access-log-search';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, and, or, ilike, inArray, sql, gte, lt, lte } from 'drizzle-orm';
import { db } from '@evtivity/database';
import { accessLogs, users, drivers } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { successResponse, paginatedResponse } from '../lib/response-schemas.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { authorize, selfService } from '../middleware/rbac.js';
import { isAllSiteUser } from '../lib/site-access.js';
import { logTimeRangeQuery, parseLogTimeRange } from '../lib/date-range.js';
import { accessLogListSort } from '../lib/sorts/access-log-list-sort.js';

// The route stays hidden from site-restricted users: operator-wide logs need
// access to every site, so they get the same 404 as a route that does not
// exist. Returns false after the reply was sent.
async function allowAllSiteUsersOnly(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (await isAllSiteUser(userId)) return true;
  reply.callNotFound();
  return false;
}
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { containsPattern } from '../lib/like-pattern.js';
import { redactClientLogMetadata, redactStoredLogMetadata } from '../lib/access-log-redaction.js';

// Tell the CSMS so the Access Logs page reloads itself. The 'api' category is
// announced separately (throttled) from app.ts. Best-effort.
function notifyAccessLog(category: 'csms' | 'portal'): void {
  void getPubSub()
    .publish('csms_events', JSON.stringify({ eventType: 'access.log', category }))
    .catch(() => {
      /* best-effort */
    });
}

const accessLogItem = z
  .object({
    id: z.number().describe('Identifier'),
    userId: z.string().nullable().describe('Operator user ID, when the actor is an operator'),
    driverId: z.string().nullable().describe('Driver ID, when the actor is a driver'),
    action: z.string().describe('Action name (e.g., login, logout, station.update)'),
    category: z.string().describe('Log category: auth, action, api, or portal'),
    authType: z.string().nullable().describe('Authentication mechanism (jwt, api_key, basic)'),
    apiKeyName: z.string().nullable().describe('Name of the API key used (when authType=api_key)'),
    method: z.string().nullable().describe('HTTP method when the entry is for an API call'),
    path: z.string().nullable().describe('HTTP request path when the entry is for an API call'),
    statusCode: z.number().nullable().describe('HTTP response status code'),
    durationMs: z.number().nullable().describe('Request duration in milliseconds'),
    remoteAddress: z.string().nullable().describe('IP address of the client'),
    userAgent: z.string().nullable().describe('User-Agent header from the request'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Additional structured metadata'),
    createdAt: z.coerce.date().describe('Timestamp when the entry was recorded'),
    userEmail: z.string().nullable().describe('Email of the actor (operator or driver)'),
    userFirstName: z.string().nullable().describe('First name of the actor'),
    userLastName: z.string().nullable().describe('Last name of the actor'),
  })
  .loose();

const createLogBody = z.object({
  action: z.string().min(1).max(100).describe('Action name to log'),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Additional metadata for the log entry'),
});

/** The only events a signed-in user records for itself, without `logs:write`. */
export const SELF_ACCESS_LOG_ACTIONS = ['login', 'logout'] as const;

const createSelfLogBody = z.object({
  action: z
    .enum(SELF_ACCESS_LOG_ACTIONS)
    .describe('The sign-in or sign-out of the signed-in user; any other value answers 400'),
});

const listLogsQuery = paginationQuery.extend({
  search: z
    .string()
    .optional()
    .describe(
      `Text to find in the name and email address of the person, the action, the path and the API key name. Without \`from\` only the ${String(ACCESS_LOG_SEARCH_DAYS)} days before \`to\` are read, or the last ${String(ACCESS_LOG_SEARCH_DAYS)} days without \`to\`: send \`from\` to find earlier entries.`,
    ),
  category: z
    .enum(['browser', 'csms', 'api', 'portal'])
    .optional()
    .describe('Filter by log category. browser/csms map to operator UI auth+action.'),
  method: z
    .enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
    .optional()
    .describe('Filter by HTTP method'),
  statusClass: z
    .enum(['2xx', '3xx', '4xx', '5xx'])
    .optional()
    .describe('Filter by HTTP response status class (2xx is 200 to 299, and so on)'),
  searchActions: z
    .string()
    .max(8000)
    .optional()
    .describe(
      `Comma-separated action codes (at most ${String(ACCESS_LOG_SEARCH_ACTIONS_MAX)}) whose shown name matches \`search\`: entries with one of them are found too. Used only with search.`,
    ),
  ...logTimeRangeQuery,
  ...accessLogListSort.query,
});

/**
 * Entries a browser posts are what the client says it did: they are stored as
 * actions marked `clientReported: true`, never in the `auth` category, so a
 * user cannot forge an authoritative sign-in entry under its id. The server's own record of sign-ins is the API
 * access log (`api` category).
 */
function clientReported(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  return { ...(metadata ?? {}), clientReported: true };
}

/**
 * A client entry with metadata: redacted by the API log rules before it is
 * stored, since `GET /v1/access-logs` shows it to every `logs:read` holder.
 */
function clientReportedRedacted(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return clientReported(redactClientLogMetadata(metadata));
}

export function accessLogRoutes(app: FastifyInstance): void {
  app.post(
    '/access-logs',
    {
      onRequest: [authorize('logs:write')],
      schema: {
        tags: ['Access Logs'],
        summary: 'Create an operator access log entry',
        description:
          'Records what the CSMS reports the user did, as an action entry marked clientReported (metadata). A client cannot write an auth entry.',
        operationId: 'createAccessLog',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createLogBody),
        response: { 201: successResponse },
      },
    },
    async (request, reply) => {
      const { action, metadata } = request.body as z.infer<typeof createLogBody>;
      const { userId } = request.user as { userId: string };

      await db.insert(accessLogs).values({
        userId,
        action,
        category: 'action',
        remoteAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        metadata: clientReportedRedacted(metadata),
      });
      notifyAccessLog('csms');

      await reply.status(201).send({ success: true });
    },
  );

  // Every signed-in user, fleet users included, records its own sign-in and
  // sign-out here. The actor is the session's user, never a body field.
  app.post(
    '/access-logs/me',
    {
      onRequest: [selfService()],
      schema: {
        tags: ['Access Logs'],
        summary: 'Record the sign-in or sign-out of the current user',
        description:
          'Records login or logout for the signed-in user as an action entry marked clientReported (metadata). Needs a signed-in session, no permission; an API key answers 403 SESSION_REQUIRED. Other actions answer 400.',
        operationId: 'createOwnAccessLog',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createSelfLogBody),
        response: { 201: successResponse },
      },
    },
    async (request, reply) => {
      const { action } = request.body as z.infer<typeof createSelfLogBody>;
      const { userId } = request.user as { userId: string };

      await db.insert(accessLogs).values({
        userId,
        action,
        category: 'action',
        remoteAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        metadata: clientReported(undefined),
      });
      notifyAccessLog('csms');

      await reply.status(201).send({ success: true });
    },
  );

  app.post(
    '/portal/access-logs',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Access Logs'],
        summary: 'Create a driver portal access log entry',
        operationId: 'createPortalAccessLog',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createLogBody),
        response: { 201: successResponse },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as { driverId: string };
      const { action, metadata } = request.body as z.infer<typeof createLogBody>;

      await db.insert(accessLogs).values({
        userId: null,
        driverId,
        action,
        category: 'portal',
        remoteAddress: request.ip,
        userAgent: request.headers['user-agent'] ?? null,
        metadata: clientReportedRedacted(metadata),
      });
      notifyAccessLog('portal');

      await reply.status(201).send({ success: true });
    },
  );

  app.get(
    '/access-logs',
    {
      onRequest: [authorize('logs:read')],
      schema: {
        tags: ['Access Logs'],
        summary: 'List access log entries',
        description: `\`search\` matches the name and email address of the person, the action, the path and the API key name. Without \`from\` a search reads the ${String(ACCESS_LOG_SEARCH_DAYS)} days before \`to\`, or the last ${String(ACCESS_LOG_SEARCH_DAYS)} days without \`to\`.`,
        operationId: 'listAccessLogs',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(listLogsQuery),
        response: { 200: paginatedResponse(accessLogItem) },
      },
    },
    async (request, reply) => {
      const query = request.query as z.infer<typeof listLogsQuery>;
      const { page, limit, search, category, method, statusClass, from, to, searchActions } = query;
      if (!(await allowAllSiteUsersOnly(request, reply))) return;
      const offset = (page - 1) * limit;
      const range = parseLogTimeRange({ from, to });
      // A text search reads every entry of its time: never the whole table by itself.
      if (search && range.from == null) {
        const end = range.to?.getTime() ?? Date.now();
        range.from = new Date(end - ACCESS_LOG_SEARCH_DAYS * 86_400_000);
      }

      const conditions = [];

      if (range.from != null) conditions.push(gte(accessLogs.createdAt, range.from));
      if (range.to != null) conditions.push(lte(accessLogs.createdAt, range.to));

      if (category === 'browser' || category === 'csms') {
        conditions.push(or(eq(accessLogs.category, 'auth'), eq(accessLogs.category, 'action')));
      } else if (category === 'api') {
        // The API tab shows all /v1/* requests, regardless of whether the
        // caller authenticated via cookie session or API key. The previous
        // `authType = 'api_key'` constraint hid every operator UI request
        // from this tab even though the auto-log middleware writes every
        // one of them with category='api'.
        conditions.push(eq(accessLogs.category, 'api'));
      } else if (category === 'portal') {
        conditions.push(eq(accessLogs.category, 'portal'));
      }

      if (method) {
        conditions.push(eq(accessLogs.method, method));
      }

      if (statusClass) {
        const low = Number(statusClass[0]) * 100;
        conditions.push(gte(accessLogs.statusCode, low), lt(accessLogs.statusCode, low + 100));
      }

      if (search) {
        const pattern = containsPattern(search);
        const named = (searchActions ?? '')
          .split(',')
          .filter((action) => action !== '')
          .slice(0, ACCESS_LOG_SEARCH_ACTIONS_MAX);
        // The person columns the list shows, over the users and drivers joined below.
        conditions.push(
          or(
            ilike(accessLogs.action, pattern),
            // `site_group.update` reads "Site group: Changed".
            ilike(accessLogs.action, containsPattern(search.trim().replaceAll(' ', '_'))),
            named.length > 0 ? inArray(accessLogs.action, named) : undefined,
            ilike(accessLogs.path, pattern),
            // Only the entries of the browser keep the path in the metadata.
            category === 'api'
              ? undefined
              : sql`(${accessLogs.category} <> 'api' AND ${accessLogs.metadata}->>'path' ILIKE ${pattern})`,
            ilike(accessLogs.apiKeyName, pattern),
            sql`concat_ws(' ', ${users.firstName}, ${users.lastName}) ILIKE ${pattern}`,
            ilike(users.email, pattern),
            sql`concat_ws(' ', ${drivers.firstName}, ${drivers.lastName}) ILIKE ${pattern}`,
            ilike(drivers.email, pattern),
          ),
        );
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, countRows] = await Promise.all([
        db
          .select({
            id: accessLogs.id,
            userId: accessLogs.userId,
            driverId: accessLogs.driverId,
            action: accessLogs.action,
            category: accessLogs.category,
            authType: accessLogs.authType,
            apiKeyName: accessLogs.apiKeyName,
            method: accessLogs.method,
            path: accessLogs.path,
            statusCode: accessLogs.statusCode,
            durationMs: accessLogs.durationMs,
            remoteAddress: accessLogs.remoteAddress,
            userAgent: accessLogs.userAgent,
            metadata: accessLogs.metadata,
            createdAt: accessLogs.createdAt,
            userEmail: sql<string | null>`coalesce("users"."email", "drivers"."email")`.as(
              'user_email',
            ),
            userFirstName: sql<
              string | null
            >`coalesce("users"."first_name", "drivers"."first_name")`.as('user_first_name'),
            userLastName: sql<
              string | null
            >`coalesce("users"."last_name", "drivers"."last_name")`.as('user_last_name'),
          })
          .from(accessLogs)
          .leftJoin(users, eq(accessLogs.userId, users.id))
          .leftJoin(drivers, eq(accessLogs.driverId, drivers.id))
          .where(where)
          .orderBy(...accessLogListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        // The person columns are joined only for a search that reads them.
        search
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(accessLogs)
              .leftJoin(users, eq(accessLogs.userId, users.id))
              .leftJoin(drivers, eq(accessLogs.driverId, drivers.id))
              .where(where)
          : db
              .select({ count: sql<number>`count(*)::int` })
              .from(accessLogs)
              .where(where),
      ]);

      const redacted = data.map((row) => ({
        ...row,
        metadata: redactStoredLogMetadata(row.category, row.path, row.metadata),
      }));
      return { data: redacted, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof redacted)[number]
      >;
    },
  );
}
