// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Install or renew certificates on many chargers in groups. A user sees and changes a batch that
// the user started, or whose chargers all stand at sites of the user; anybody else gets 404. A
// charger at another site (it moved, or the user lost the site) is counted, never named.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { certificateAuditLog, client, db, writeAudit } from '@evtivity/database';
import { OCPP201_NETWORK_INTERFACES } from '@evtivity/lib';
import type { Permission } from '@evtivity/lib';
import { CERTIFICATE_HEALTH } from '@evtivity/lib/certificate-health';
import {
  changeCertificateBatch,
  previewBatch,
  startCertificateBatch,
} from '@evtivity/services/certificate-batch';
import type {
  BatchAction,
  BatchKind,
  BatchScope,
  BatchWork,
} from '@evtivity/services/certificate-batch';
import { BATCH_RUN_RESULT_SQL } from '@evtivity/services/certificate-batch-sql';
import { readServerRoot } from '@evtivity/services/charger-server-roots';
import { BATCH_RUN_RESULTS } from '@evtivity/services/certificate-batch-step';
import { LOST_RUNS_SQL } from '@evtivity/services/certificate-gate-sql';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { containsPattern } from '../lib/like-pattern.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { errorWith, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { certificateBatchChargerListSort } from '../lib/sorts/certificate-batch-charger-list-sort.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { devicesFor } from '../services/certificate-device-filter.js';

/** As many as a user can pick by hand; more are chosen by a filter. */
const MAX_SELECTED = 5000;

/** The permissions of an installation on one charger (station-certificate.ts). */
const MAY_CHANGE = [
  'certificates:write',
  'stations:write',
  'settings.stationConfig:write',
] as const satisfies readonly Permission[];

const kind = z
  .enum(['install', 'renewal', 'server_root'])
  .describe(
    'install: chargers without a certificate. renewal: chargers that sign in with one. server_root: brings a root certificate of Settings > Security > Charger Certificates to chargers that lack it',
  );
const serverRootId = ID_PARAMS.chargerServerRootId
  .optional()
  .describe('The root a batch of the kind server_root installs; required for it');
/** The root goes with its kind, and with no other. */
const rootGiven = (body: { kind: string; serverRootId?: string | undefined }): boolean =>
  (body.kind === 'server_root') === (body.serverRootId != null);
const ROOT_MISSING = 'serverRootId goes with the kind server_root, and only with it';
const target = z
  .object({
    stationIds: z
      .array(ID_PARAMS.stationId)
      .min(1)
      .max(MAX_SELECTED)
      .optional()
      .describe('Only these chargers'),
    siteId: ID_PARAMS.siteId.optional().describe('Only chargers of this site'),
    search: z.string().max(200).optional().describe('Part of the name, model or site name'),
    status: z.enum(CERTIFICATE_HEALTH).optional().describe('Only chargers with this status'),
  })
  .describe(
    'Which chargers: those that match every condition, as the Certificates page filters them. Without a condition all the user may see.',
  );
const previewBody = z.object({ kind, serverRootId, target });
const startBody = z.object({
  kind,
  serverRootId,
  target,
  groupSize: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10)
    .describe(
      'Chargers per group: as many can be out of service at the same time before the batch stops',
    ),
  startable: z
    .number()
    .int()
    .min(1)
    .describe('How many can start, as the preview said. With another number now nothing starts'),
  ocppInterface: z
    .enum(OCPP201_NETWORK_INTERFACES)
    .optional()
    .describe('Network interface of the new network profile; required with OCPP 2.0.1 chargers'),
});
const resumeBody = z.object({
  notBack: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe(
      'For a stopped batch: how many of its chargers did not come back online (notBack of the batch). It goes on without exactly these; with another number now nothing changes',
    ),
});
const batchParams = z.object({
  id: ID_PARAMS.certificateBatchId.describe('Certificate batch ID'),
});

const count = (text: string): z.ZodNumber => z.number().int().describe(text);
const preview = z
  .object({
    startable: count('Chargers that can start'),
    charging: count('Of these: a car charges, so they restart when it has left'),
    offline: count('Of these: offline, so they start when they are back'),
    supportUnknown: count('Of these: never asked whether they have certificate functions'),
    needsInterface: count('Of these: OCPP 2.0.1, which needs the network interface'),
    hasCertificate: count('Left out: sign in with a certificate already'),
    noCertificate: count('Left out: have no certificate to renew'),
    hasRoot: count('Left out: have the root certificate already'),
    running: count('Left out: an installation is running'),
    refused: z
      .array(
        z
          .object({
            reason: z.string().describe('As the page of the charger names it'),
            count: count('Chargers'),
          })
          .loose(),
      )
      .describe('Chargers that cannot start, by reason'),
  })
  .loose();

const time = z.string().nullable();
const counts = z
  .object(
    Object.fromEntries(
      BATCH_RUN_RESULTS.map((result) => [result, count(`Chargers: ${result}`)]),
    ) as Record<(typeof BATCH_RUN_RESULTS)[number], z.ZodNumber>,
  )
  .loose();
const batchView = z
  .object({
    id: z.string(),
    kind,
    status: z
      .enum(['running', 'paused', 'stopped', 'cancelled', 'completed'])
      .describe('stopped: a charger did not come back online, so no other one starts'),
    serverRootName: z
      .string()
      .nullable()
      .describe('Subject of the root certificate a batch server_root installs'),
    pauseReason: z
      .enum(['operator', 'group_failed'])
      .nullable()
      .describe('group_failed: more than half of a group failed'),
    scope: z
      .object({
        type: z.enum(['stations', 'filter']),
        siteName: z.string().nullable(),
        search: z.string().nullable(),
        status: z.enum(CERTIFICATE_HEALTH).nullable(),
        siteHidden: z
          .boolean()
          .describe(
            'The filter names a site the user may not see; siteName and search are null then',
          ),
      })
      .loose()
      .describe('What was selected at the start'),
    groupSize: z.number().int(),
    currentGroup: z.number().int(),
    groups: z.number().int(),
    total: z.number().int(),
    counts,
    notBack: count(
      'Chargers that did not come back online and hold the batch back, those whose installation gave up included',
    ),
    hiddenChargers: count('Of the total: chargers at sites the user may not see'),
    stoppedBy: z
      .object({ id: z.string(), name: z.string() })
      .loose()
      .nullable()
      .describe(
        'The charger that did not come back online; null when the user may not see its site',
      ),
    startedByName: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: time,
  })
  .loose();
const chargerView = z
  .object({
    stationId: z.string(),
    name: z.string(),
    siteName: z.string().nullable(),
    group: z.number().int(),
    result: z.enum(BATCH_RUN_RESULTS),
    state: z.string().describe('The state of its installation'),
    reason: z.string().nullable().describe('Why it waits or how it ended, as a code'),
    detail: z.string().nullable().describe('The words of the charger'),
    stateSince: z.string(),
    awaySince: time.describe('Since when it is offline in the middle of its change'),
    finishedAt: time,
  })
  .loose();
const chargersQuery = paginationQuery.extend({
  search: z.string().max(200).optional().describe('Part of the name of the charger'),
  result: z.enum(BATCH_RUN_RESULTS).optional().describe('Only chargers with this result'),
  ...certificateBatchChargerListSort.query,
});

type BatchView = z.infer<typeof batchView>;
type ChargerView = z.infer<typeof chargerView>;

/** Whether the user may see a station `cs` or `stopper`, for the names in a batch. */
function stationVisible(siteIds: string[] | null, station: 'cs' | 'stopper'): SQL {
  if (siteIds == null) return sql`true`;
  if (siteIds.length === 0) return sql`false`;
  const ids = sql.join(
    siteIds.map((id) => sql`${id}`),
    sql`, `,
  );
  return sql`COALESCE(${sql.raw(station)}.site_id IN (${ids}), false)`;
}

/** Batches the user started, and those whose chargers all stand at sites of the user. */
function visibleBatches(userId: string, siteIds: string[] | null): SQL {
  if (siteIds == null) return sql`true`;
  return sql`(b.created_by = ${userId}
    OR EXISTS (SELECT 1 FROM certificate_installs i WHERE i.batch_id = b.id) AND NOT EXISTS (
      SELECT 1 FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
      WHERE i.batch_id = b.id AND NOT ${stationVisible(siteIds, 'cs')}
    ))`;
}

interface BatchRow extends Record<string, unknown> {
  id: string;
  kind: BatchKind;
  server_root_name: string | null;
  status: BatchView['status'];
  pause_reason: BatchView['pauseReason'];
  scope: BatchScope;
  site_name: string | null;
  group_size: number;
  current_group: number;
  groups: number | null;
  total: number;
  counts: Partial<BatchView['counts']> | null;
  stopped_by_station_id: string | null;
  stopped_by_name: string | null;
  not_back: number;
  hidden: number;
  created_by: string | null;
  started_by_name: string | null;
  created_at: string;
  finished_at: string | null;
}

/** The batches `where` names, each with the results of its chargers counted from their rows. */
const readBatches = (
  where: SQL,
  siteIds: string[] | null,
  paging: SQL = sql``,
): Promise<BatchRow[]> =>
  db.execute<BatchRow>(sql`
    SELECT b.*, s.name AS site_name, sr.subject AS server_root_name, stopper.station_id AS stopped_by_name,
           nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') AS started_by_name,
           c.groups, COALESCE(c.total, 0) AS total, c.counts, COALESCE(c.hidden, 0) AS hidden,
           (SELECT count(*)::int FROM (${sql.raw(LOST_RUNS_SQL)}) l
            JOIN charging_stations cs ON cs.id = l.station_id
            WHERE l.batch_id = b.id AND ${stationVisible(siteIds, 'cs')}) AS not_back
    FROM (SELECT * FROM certificate_batches b WHERE ${where} ORDER BY b.created_at DESC, b.id DESC
          ${paging}) b
    LEFT JOIN users u ON u.id = b.created_by
    LEFT JOIN sites s ON s.id = b.scope ->> 'siteId'
    LEFT JOIN charger_server_roots sr ON sr.id = b.server_root_id
    LEFT JOIN charging_stations stopper ON stopper.id = b.stopped_by_station_id
      AND ${stationVisible(siteIds, 'stopper')}
    LEFT JOIN LATERAL (
      SELECT max(r.groups) AS groups, sum(r.count)::int AS total, sum(r.hidden)::int AS hidden,
             jsonb_object_agg(r.result, r.count) AS counts
      FROM (
        SELECT ${sql.raw(BATCH_RUN_RESULT_SQL)} AS result, count(*)::int AS count,
               max(i.group_number) AS groups,
               count(*) FILTER (WHERE NOT ${stationVisible(siteIds, 'cs')})::int AS hidden
        FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
        WHERE i.batch_id = b.id GROUP BY 1
      ) r
    ) c ON true
    ORDER BY b.created_at DESC, b.id DESC
  `);

/**
 * What was selected, as a user of `siteIds` may read it. The chargers can have moved since the
 * start, so the filter can name a site that is not one of the user's.
 */
export function batchScopeView(
  scope: BatchScope,
  siteName: string | null,
  siteIds: string[] | null,
): BatchView['scope'] {
  const filter = scope.type === 'filter' ? scope : null;
  const siteHidden = filter?.siteId != null && !siteInScope(siteIds, filter.siteId);
  return {
    type: scope.type,
    siteName: siteHidden ? null : siteName,
    search: siteHidden ? null : (filter?.search ?? null),
    status: (filter?.status ?? null) as BatchView['scope']['status'],
    siteHidden,
  };
}

function viewOf(row: BatchRow, siteIds: string[] | null): BatchView {
  return {
    id: row.id,
    kind: row.kind,
    serverRootName: row.server_root_name,
    status: row.status,
    pauseReason: row.pause_reason,
    scope: batchScopeView(row.scope, row.site_name, siteIds),
    groupSize: row.group_size,
    currentGroup: row.current_group,
    groups: row.groups ?? 0,
    total: row.total,
    counts: Object.fromEntries(
      BATCH_RUN_RESULTS.map((result) => [result, row.counts?.[result] ?? 0]),
    ) as BatchView['counts'],
    notBack: row.not_back,
    hiddenChargers: row.hidden,
    stoppedBy:
      row.stopped_by_station_id == null || row.stopped_by_name == null
        ? null
        : { id: row.stopped_by_station_id, name: row.stopped_by_name },
    startedByName: row.started_by_name,
    createdAt: new Date(row.created_at).toISOString(),
    finishedAt: row.finished_at == null ? null : new Date(row.finished_at).toISOString(),
  };
}

/** The batches as the caller may see them: a user of all sites is no name for a user of one. */
async function viewsOf(
  request: FastifyRequest,
  rows: BatchRow[],
  siteIds: string[] | null,
): Promise<BatchView[]> {
  const shown = await hideInvisibleUsers(request, rows, ['created_by']);
  return shown.map((row) =>
    viewOf(row.created_by == null ? { ...row, started_by_name: null } : row, siteIds),
  );
}

const NOT_FOUND = {
  error: 'Certificate batch not found',
  code: 'CERTIFICATE_BATCH_NOT_FOUND',
} as const;

/** The batch, if the user may see it; false after the 404. */
async function readBatch(
  request: FastifyRequest,
  reply: FastifyReply,
  id: string,
): Promise<BatchView | null> {
  const { userId } = request.user as JwtPayload;
  const siteIds = await getUserSiteIds(userId);
  const rows = await readBatches(sql`b.id = ${id} AND ${visibleBatches(userId, siteIds)}`, siteIds);
  const [view] = await viewsOf(request, rows, siteIds);
  if (view != null) return view;
  await reply.status(404).send(NOT_FOUND);
  return null;
}

/** The chargers a target names, of those the user may see. A blocked one is not among them. */
async function stationsOf(
  userId: string,
  { stationIds, status, ...filter }: z.infer<typeof target>,
): Promise<string[]> {
  const devices = await devicesFor(userId, filter);
  if (devices == null) return [];
  const conditions = [
    status == null ? sql`true` : sql`d.health = ${status}`,
    stationIds == null
      ? sql`true`
      : sql`d.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(stationIds)}::text::jsonb))`,
  ];
  const rows = await db.execute<{ id: string }>(
    sql`${devices} SELECT d.id FROM devices d WHERE ${sql.join(conditions, sql` AND `)}`,
  );
  return rows.map(({ id }) => id);
}

const scopeOf = ({ stationIds, ...filter }: z.infer<typeof target>): BatchScope =>
  stationIds == null
    ? { type: 'filter', ...filter }
    : { type: 'stations', count: stationIds.length };

const FORBIDDEN = errorWith(
  'Installing needs certificates:write, stations:write and settings.stationConfig:write',
  [ERROR_CODES.INSUFFICIENT_PERMISSIONS],
);
const BATCH_404 = errorWith('Certificate batch not found', [
  ERROR_CODES.CERTIFICATE_BATCH_NOT_FOUND,
]);

const ROOT_404 = errorWith('Root certificate not found', [
  ERROR_CODES.CHARGER_SERVER_ROOT_NOT_FOUND,
]);

/** What the batch does; null after the 400 or 404. */
async function workOf(
  reply: FastifyReply,
  body: { kind: BatchKind; serverRootId?: string | undefined },
): Promise<BatchWork | null> {
  if (!rootGiven(body)) {
    await reply.status(400).send({ error: ROOT_MISSING, code: 'VALIDATION_ERROR' });
    return null;
  }
  const { kind: chosen, serverRootId: id } = body;
  if (chosen !== 'server_root' || id == null) {
    return chosen === 'server_root' ? null : { kind: chosen };
  }
  if ((await readServerRoot(client, id)) != null) return { kind: chosen, serverRootId: id };
  await reply.status(404).send({
    error: 'Root certificate not found',
    code: 'CHARGER_SERVER_ROOT_NOT_FOUND',
  });
  return null;
}

/** The operator confirmed another number than the one of now. */
export const countChanged = (reply: FastifyReply, count: number): FastifyReply =>
  reply.status(409).send({
    error: `The number of chargers has changed to ${String(count)}`,
    code: 'CERTIFICATE_COUNT_CHANGED',
    details: { count },
  });

const AUDIT_ACTION = {
  pause: 'batch_paused',
  resume: 'batch_resumed',
  cancel: 'batch_cancelled',
} as const satisfies Record<BatchAction, string>;

export function certificateBatchRoutes(app: FastifyInstance): void {
  app.post(
    '/certificate-batches/preview',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Check which chargers a certificate batch can start',
        description:
          'Judges every charger as its own page does, and counts the ones that cannot start by reason. Changes nothing.',
        operationId: 'previewCertificateBatch',
        security: [{ bearerAuth: [] }],
        body: zodSchema(previewBody),
        response: {
          200: itemResponse(preview),
          400: errorWith('Root certificate missing', [ERROR_CODES.VALIDATION_ERROR]),
          403: FORBIDDEN,
          404: ROOT_404,
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof previewBody>;
      const work = await workOf(reply, body);
      if (work == null) return;
      const { userId } = request.user as JwtPayload;
      const { startable, skipped, refused } = await previewBatch(
        client,
        work,
        await stationsOf(userId, body.target),
      );
      const those = (which: 'charging' | 'supportUnknown' | 'needsInterface'): number =>
        startable.filter((station) => station[which]).length;
      return {
        startable: startable.length,
        charging: those('charging'),
        offline: startable.filter((station) => !station.online).length,
        supportUnknown: those('supportUnknown'),
        needsInterface: those('needsInterface'),
        hasCertificate: skipped.has_certificate ?? 0,
        noCertificate: skipped.no_certificate ?? 0,
        hasRoot: skipped.has_root ?? 0,
        running: skipped.running ?? 0,
        refused,
      };
    },
  );

  app.post(
    '/certificate-batches',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        tags: ['Certificates'],
        summary: 'Start a certificate batch',
        description:
          'Installs or renews the certificates of many chargers in groups. No more chargers than one group change at the same time; an offline charger and one with a car change later. A charger that does not come back online stops the batch, and no other batch or automatic renewal changes a charger until somebody goes on without it. Chargers that cannot start are left out. A batch server_root installs a root certificate instead: the first charger goes alone, and each one on an encrypted connection reconnects once, so that a root that does not work stops the batch.',
        operationId: 'startCertificateBatch',
        security: [{ bearerAuth: [] }],
        body: zodSchema(startBody),
        response: {
          200: itemResponse(batchView),
          400: errorWith('Network interface or root certificate missing', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          403: FORBIDDEN,
          404: ROOT_404,
          409: errorWith('No charger can start, or another number than the preview said', [
            ERROR_CODES.CERTIFICATE_BATCH_EMPTY,
            ERROR_CODES.CERTIFICATE_COUNT_CHANGED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof startBody>;
      const { userId } = request.user as JwtPayload;
      const scope = scopeOf(body.target);
      const work = await workOf(reply, body);
      if (work == null) return;
      const started = await startCertificateBatch(client, {
        work,
        stationIds: await stationsOf(userId, body.target),
        scope,
        groupSize: body.groupSize,
        userId,
        ocppInterface: body.ocppInterface ?? null,
        expected: body.startable,
      });
      if (started === 'nothing_to_start') {
        return reply.status(409).send({
          error: 'None of the selected chargers can get a certificate now',
          code: 'CERTIFICATE_BATCH_EMPTY',
        });
      }
      if (started === 'interface_missing') {
        return reply.status(400).send({
          error: 'ocppInterface is required for OCPP 2.0.1 chargers',
          code: 'VALIDATION_ERROR',
        });
      }
      if ('startable' in started) return countChanged(reply, started.startable);
      await writeAudit(
        { table: certificateAuditLog, idColumn: 'certificate_id' },
        {
          entityId: started.id,
          entityIdSnapshot: started.id,
          action: 'batch_started',
          ...getAuditActor(request),
          after: {
            status: 'running',
            kind: body.kind,
            ...(work.kind === 'server_root' ? { serverRootId: work.serverRootId } : {}),
            chargers: started.chargers,
            groups: started.groups,
            groupSize: body.groupSize,
          },
          facts: { scope },
        },
        db,
        request.log,
      );
      return readBatch(request, reply, started.id);
    },
  );

  app.get(
    '/certificate-batches',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'List certificate batches',
        description:
          'Newest first, each with its chargers counted by result. Batches the user started, and those whose chargers all stand at sites of the user.',
        operationId: 'listCertificateBatches',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: { 200: paginatedResponse(batchView) },
      },
    },
    async (request) => {
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const visible = visibleBatches(userId, siteIds);
      const [rows, [counted]] = await Promise.all([
        readBatches(visible, siteIds, sql`LIMIT ${limit} OFFSET ${(page - 1) * limit}`),
        db.execute<{ total: number }>(
          sql`SELECT count(*)::int AS total FROM certificate_batches b WHERE ${visible}`,
        ),
      ]);
      return {
        data: await viewsOf(request, rows, siteIds),
        total: counted?.total ?? 0,
      } satisfies PaginatedResponse<BatchView>;
    },
  );

  app.get(
    '/certificate-batches/:id',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Get a certificate batch',
        operationId: 'getCertificateBatch',
        security: [{ bearerAuth: [] }],
        params: zodSchema(batchParams),
        response: { 200: itemResponse(batchView), 404: BATCH_404 },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof batchParams>;
      return (await readBatch(request, reply, id)) ?? undefined;
    },
  );

  app.get(
    '/certificate-batches/:id/chargers',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'List the chargers of a certificate batch',
        description:
          'Without a sort the ones to look at come first: not back online, failed. Only chargers at sites of the user; hiddenChargers of the batch counts the others.',
        operationId: 'listCertificateBatchChargers',
        security: [{ bearerAuth: [] }],
        params: zodSchema(batchParams),
        querystring: zodSchema(chargersQuery),
        response: { 200: paginatedResponse(chargerView), 404: BATCH_404 },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof batchParams>;
      const query = request.query as z.infer<typeof chargersQuery>;
      if ((await readBatch(request, reply, id)) == null) return;
      const siteIds = await getUserSiteIds((request.user as JwtPayload).userId);
      const text = query.search?.trim() ?? '';
      const chargers = sql`
        SELECT i.station_id AS "stationId", cs.station_id AS name, s.name AS "siteName",
               i.group_number AS "group", ${sql.raw(BATCH_RUN_RESULT_SQL)} AS result,
               i.state::text AS state, i.reason, i.reason_detail AS detail,
               i.state_since AS "stateSince", i.progress ->> 'awaySince' AS "awaySince", i.finished_at AS "finishedAt"
        FROM certificate_batches b JOIN certificate_installs i ON i.batch_id = b.id
        JOIN charging_stations cs ON cs.id = i.station_id
        LEFT JOIN sites s ON s.id = cs.site_id
        WHERE b.id = ${id} AND ${stationVisible(siteIds, 'cs')}${text === '' ? sql`` : sql` AND cs.station_id ILIKE ${containsPattern(text)}`}`;
      const where = query.result == null ? sql`true` : sql`r.result = ${query.result}`;
      const [rows, [counted]] = await Promise.all([
        db.execute<ChargerView>(sql`
          SELECT * FROM (${chargers}) r WHERE ${where}
          ORDER BY ${sql.join(certificateBatchChargerListSort.orderBy(query), sql`, `)}
          LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`),
        db.execute<{ total: number }>(
          sql`SELECT count(*)::int AS total FROM (${chargers}) r WHERE ${where}`,
        ),
      ]);
      return {
        data: rows.map((row) => ({
          ...row,
          stateSince: new Date(row.stateSince).toISOString(),
          awaySince: row.awaySince == null ? null : new Date(row.awaySince).toISOString(),
          finishedAt: row.finishedAt == null ? null : new Date(row.finishedAt).toISOString(),
        })),
        total: counted?.total ?? 0,
      } satisfies PaginatedResponse<ChargerView>;
    },
  );

  /** One of the three writes: the state is checked with the change, so two at once do it once. */
  async function change(
    request: FastifyRequest,
    reply: FastifyReply,
    action: BatchAction,
  ): Promise<unknown> {
    const { id } = request.params as z.infer<typeof batchParams>;
    if ((await readBatch(request, reply, id)) == null) return;
    const siteIds = await getUserSiteIds((request.user as JwtPayload).userId);
    const notBack = action === 'resume' ? (request.body as z.infer<typeof resumeBody>).notBack : 0;
    const changed = await changeCertificateBatch(client, id, action, siteIds, notBack);
    if (changed == null) {
      return reply.status(409).send({
        error: 'The batch is in a state that does not allow this',
        code: 'CERTIFICATE_BATCH_STATE',
      });
    }
    if ('notBack' in changed) return countChanged(reply, changed.notBack);
    await writeAudit(
      { table: certificateAuditLog, idColumn: 'certificate_id' },
      {
        entityId: id,
        entityIdSnapshot: id,
        action: AUDIT_ACTION[action],
        ...getAuditActor(request),
        before: { status: changed.before },
        after: { status: changed.after },
        facts: {
          // Continue Anyway: the charger that had stopped it, and how many it goes on without.
          ...(changed.stoppedByStationId == null ? {} : { stationId: changed.stoppedByStationId }),
          ...(changed.excused > 0 ? { excusedChargers: changed.excused } : {}),
          ...(action === 'cancel' ? { cancelledChargers: changed.cancelledRuns } : {}),
        },
      },
      db,
      request.log,
    );
    return readBatch(request, reply, id);
  }

  const writeSchema = {
    tags: ['Certificates'],
    security: [{ bearerAuth: [] }],
    params: zodSchema(batchParams),
    response: {
      200: itemResponse(batchView),
      403: FORBIDDEN,
      404: BATCH_404,
      409: errorWith('Not in this state, or another number of chargers did not come back', [
        ERROR_CODES.CERTIFICATE_BATCH_STATE,
        ERROR_CODES.CERTIFICATE_COUNT_CHANGED,
      ]),
    },
  };

  app.post(
    '/certificate-batches/:id/pause',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        ...writeSchema,
        summary: 'Pause a certificate batch',
        description:
          'No further charger changes to its certificate. Chargers that were told to change finish.',
        operationId: 'pauseCertificateBatch',
      },
    },
    (request, reply) => change(request, reply, 'pause'),
  );

  app.post(
    '/certificate-batches/:id/resume',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        ...writeSchema,
        summary: 'Go on with a certificate batch',
        description:
          'Goes on with a paused batch, and with a stopped one without the chargers that did not come back online: exactly as many as notBack says. One that gets lost later stops it again.',
        operationId: 'resumeCertificateBatch',
        body: zodSchema(resumeBody),
      },
    },
    (request, reply) => change(request, reply, 'resume'),
  );

  app.post(
    '/certificate-batches/:id/cancel',
    {
      onRequest: [authorize(...MAY_CHANGE)],
      schema: {
        ...writeSchema,
        summary: 'Cancel a certificate batch',
        description:
          'Chargers that were not told to change yet get no certificate. The others finish.',
        operationId: 'cancelCertificateBatch',
      },
    },
    (request, reply) => change(request, reply, 'cancel'),
  );
}
