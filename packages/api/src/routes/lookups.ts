// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, asc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { db, sites, chargingStations, isOperatorStation } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { paginationQuery } from '../lib/pagination.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { containsPattern } from '../lib/like-pattern.js';
import { stationIdMatches } from '../lib/station-id-search.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteSearchCondition } from '../lib/site-search.js';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';

/**
 * Basic-info lookups for the site and station search pickers.
 * `sites:search` and `stations:search` (implied by the read) open them,
 * so a user who filters sessions, invoices, payments or reports by site or station
 * without reading sites or stations (the Finance Manager) finds them by name: the
 * fields below and nothing else. Scoped by the caller's site access; fleet users
 * are refused like on every route outside their scope.
 */

/** `ids` takes at most this many site ids (the multi-picker reads names in chunks). */
const MAX_IDS = 100;

// Closed objects on purpose: the reply never carries more than these fields.
const siteLookupItem = z
  .object({
    id: z.string().describe('Site ID'),
    name: z.string().describe('Site name'),
    address: z.string().nullable().describe('Street address'),
    postalCode: z.string().nullable().describe('Postal code'),
    city: z.string().nullable().describe('City'),
    state: z.string().nullable().describe('State or region'),
    country: z.string().nullable().describe('Country'),
  })
  .strict();

const stationLookupItem = z
  .object({
    id: z.string().describe('Station internal ID'),
    stationId: z.string().describe('OCPP station identity, the name of the station'),
    model: z.string().nullable().describe('Station model'),
    isOnline: z.boolean().describe('Whether the station is connected'),
    siteName: z.string().nullable().describe('Name of the site, or null without a site'),
    siteTimezone: z.string().nullable().describe('IANA time zone of the site'),
  })
  .strict();

function lookupPage(item: z.ZodType): Record<string, unknown> {
  return zodSchema(z.object({ data: z.array(item), total: z.number() }).strict());
}

const siteLookupQuery = paginationQuery.extend({
  search: z
    .string()
    .optional()
    .describe('Text in the site ID, name, street, postal code, city, state or country'),
  ids: z
    .string()
    .optional()
    .describe(`Comma-separated site IDs to read the names of (at most ${String(MAX_IDS)})`),
});

const stationLookupQuery = paginationQuery.extend({
  search: z.string().optional().describe('Text in the station ID, model or site name'),
  siteId: ID_PARAMS.siteId.optional().describe('Only stations of this site'),
});

const siteLookupParams = z.object({ id: ID_PARAMS.siteId.describe('Site ID') });
const stationLookupParams = z.object({ id: ID_PARAMS.stationId.describe('Station internal ID') });

async function notFound(reply: FastifyReply, what: 'site' | 'station'): Promise<void> {
  if (what === 'site') {
    await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
  } else {
    await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
  }
}

const siteColumns = {
  id: sites.id,
  name: sites.name,
  address: sites.address,
  postalCode: sites.postalCode,
  city: sites.city,
  state: sites.state,
  country: sites.country,
};
const stationColumns = {
  id: chargingStations.id,
  stationId: chargingStations.stationId,
  model: chargingStations.model,
  isOnline: chargingStations.isOnline,
  siteName: sites.name,
  siteTimezone: sites.timezone,
};

/** The site scope condition of the caller, or false when it reaches no site. */
async function siteScope(
  userId: string,
  column: typeof sites.id | typeof chargingStations.siteId,
): Promise<SQL | undefined | false> {
  const siteIds = await getUserSiteIds(userId);
  if (siteIds == null) return undefined;
  if (siteIds.length === 0) return false;
  return inArray(column, siteIds);
}

export function lookupRoutes(app: FastifyInstance): void {
  app.get(
    '/lookups/sites',
    {
      onRequest: [authorize('sites:search')],
      schema: {
        tags: ['Sites'],
        summary: 'Search site names for a picker',
        description:
          'The id, name and address of the sites the caller may see, for a site picker. Needs sites:search (sites:read implies it).',
        operationId: 'lookupSites',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(siteLookupQuery),
        response: { 200: lookupPage(siteLookupItem) },
      },
    },
    async (request) => {
      const { page, limit, search, ids } = request.query as z.infer<typeof siteLookupQuery>;
      const { userId } = request.user as JwtPayload;
      const scope = await siteScope(userId, sites.id);
      if (scope === false) return { data: [], total: 0 };

      const conditions: (SQL | undefined)[] = [scope];
      if (ids != null && ids !== '') {
        conditions.push(inArray(sites.id, [...new Set(ids.split(','))].slice(0, MAX_IDS)));
      }
      if (search != null && search !== '') conditions.push(siteSearchCondition(search));
      const where = and(...conditions);

      const [data, countRows] = await Promise.all([
        db
          .select(siteColumns)
          .from(sites)
          .where(where)
          .orderBy(asc(sites.name), asc(sites.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(sites)
          .where(where),
      ]);
      return { data, total: countRows[0]?.count ?? 0 };
    },
  );

  app.get(
    '/lookups/sites/:id',
    {
      onRequest: [authorize('sites:search')],
      schema: {
        tags: ['Sites'],
        summary: 'Read the name of one site for a picker',
        operationId: 'lookupSite',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteLookupParams),
        response: {
          200: zodSchema(siteLookupItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteLookupParams>;
      const { userId } = request.user as JwtPayload;
      const scope = await siteScope(userId, sites.id);
      if (scope === false) return notFound(reply, 'site');
      const [row] = await db
        .select(siteColumns)
        .from(sites)
        .where(and(eq(sites.id, id), scope));
      if (row == null) return notFound(reply, 'site');
      return row;
    },
  );

  app.get(
    '/lookups/stations',
    {
      onRequest: [authorize('stations:search')],
      schema: {
        tags: ['Stations'],
        summary: 'Search station names for a picker',
        description:
          'The id, station ID, model, online status and site name of the stations the caller may see, for a station picker. Needs stations:search (stations:read implies it).',
        operationId: 'lookupStations',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(stationLookupQuery),
        response: { 200: lookupPage(stationLookupItem) },
      },
    },
    async (request) => {
      const { page, limit, search, siteId } = request.query as z.infer<typeof stationLookupQuery>;
      const { userId } = request.user as JwtPayload;
      const scope = await siteScope(userId, chargingStations.siteId);
      if (scope === false) return { data: [], total: 0 };

      // Conformance test stations never appear; stations without a site only for
      // all-site users (the scope condition leaves them out for everyone else).
      const conditions: (SQL | undefined)[] = [isOperatorStation(), scope];
      if (siteId != null) conditions.push(eq(chargingStations.siteId, siteId));
      if (search != null && search !== '') {
        const pattern = containsPattern(search);
        conditions.push(
          or(
            stationIdMatches(chargingStations.stationId, search),
            ilike(chargingStations.model, pattern),
            ilike(sites.name, pattern),
          ),
        );
      }
      const where = and(...conditions);

      const [data, countRows] = await Promise.all([
        db
          .select(stationColumns)
          .from(chargingStations)
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where)
          .orderBy(asc(chargingStations.stationId), asc(chargingStations.id))
          .limit(limit)
          .offset((page - 1) * limit),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(chargingStations)
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where),
      ]);
      return { data, total: countRows[0]?.count ?? 0 };
    },
  );

  app.get(
    '/lookups/stations/:id',
    {
      onRequest: [authorize('stations:search')],
      schema: {
        tags: ['Stations'],
        summary: 'Read the station ID of one station for a picker',
        operationId: 'lookupStation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationLookupParams),
        response: {
          200: zodSchema(stationLookupItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationLookupParams>;
      const { userId } = request.user as JwtPayload;
      const scope = await siteScope(userId, chargingStations.siteId);
      if (scope === false) return notFound(reply, 'station');
      const [row] = await db
        .select(stationColumns)
        .from(chargingStations)
        .leftJoin(sites, eq(sites.id, chargingStations.siteId))
        .where(and(eq(chargingStations.id, id), isOperatorStation(), scope));
      if (row == null) return notFound(reply, 'station');
      return row;
    },
  );
}
