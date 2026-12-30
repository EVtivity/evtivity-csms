// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Certificates page: every charger and Local Controller with the certificate it signs in with.
// The Plug and Charge tables are in pnc-certificates.ts.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { certificateAuditLog, client, db, writeAudit } from '@evtivity/database';
import { CERTIFICATE_HEALTH } from '@evtivity/lib/certificate-health';
import type { CertificateDevice } from '@evtivity/services/certificate-devices';
import { LOST_RUNS_SQL } from '@evtivity/services/certificate-gate-sql';
import { excuseLostRuns } from '@evtivity/services/certificate-install';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { errorWith, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { certificateDeviceListSort } from '../lib/sorts/certificate-device-list-sort.js';
import { countChanged } from './certificate-batches.js';
import { devicesFor } from '../services/certificate-device-filter.js';
import {
  certificateDeviceView,
  certificateDeviceViewSchema,
} from '../services/certificate-device-view.js';

const filterQuery = {
  search: z.string().max(200).optional().describe('Part of the name, model or site name'),
  siteId: ID_PARAMS.siteId.optional().describe('Only devices of this site'),
};
const devicesQuery = paginationQuery.extend({
  ...filterQuery,
  status: z.enum(CERTIFICATE_HEALTH).optional().describe('Only devices with this status'),
  ...certificateDeviceListSort.query,
});
const summaryQuery = z.object(filterQuery);
const summary = z
  .object(
    Object.fromEntries(
      CERTIFICATE_HEALTH.map((state) => [state, z.number().int().describe(`Devices: ${state}`)]),
    ) as Record<(typeof CERTIFICATE_HEALTH)[number], z.ZodNumber>,
  )
  .loose();

const notRenewed = z
  .object({
    count: z.number().int().describe('Chargers'),
    ended: z.number().int().describe('Of these: the certificate has expired'),
    firstEnd: z.string().nullable().describe('When the first of the others expires'),
  })
  .loose();
const continueBody = z.object({
  lost: z.number().int().min(1).describe('As many as the user saw: lost of lost-chargers'),
});
const lostChargers = z
  .object({
    lost: z
      .number()
      .int()
      .describe('At sites of the user: continue-without-lost goes on without them'),
    elsewhere: z
      .number()
      .int()
      .describe('At other sites: somebody who may see them has to go on without them'),
  })
  .loose();

export function certificateRoutes(app: FastifyInstance): void {
  app.get(
    '/certificates/devices',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'List chargers and Local Controllers with their certificates',
        description:
          'Each charger with the client certificate it signs in with (security profile 3) and each Local Controller with its server certificate: its status, end, last and next renewal. Without a sort the most urgent come first. Only the sites of the user.',
        operationId: 'listCertificateDevices',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(devicesQuery),
        response: { 200: paginatedResponse(certificateDeviceViewSchema) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof devicesQuery>;
      const devices = await devicesFor((request.user as JwtPayload).userId, query);
      if (devices == null) return { data: [], total: 0 };
      const where = query.status == null ? sql`true` : sql`d.health = ${query.status}`;
      const [rows, [counted]] = await Promise.all([
        db.execute<CertificateDevice & Record<string, unknown>>(sql`${devices}
          SELECT * FROM devices d WHERE ${where}
          ORDER BY ${sql.join(certificateDeviceListSort.orderBy(query), sql`, `)}
          LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}`),
        db.execute<{ total: number }>(
          sql`${devices} SELECT count(*)::int AS total FROM devices d WHERE ${where}`,
        ),
      ]);
      return {
        data: rows.map(certificateDeviceView),
        total: counted?.total ?? 0,
      } satisfies PaginatedResponse<z.infer<typeof certificateDeviceViewSchema>>;
    },
  );

  app.get(
    '/certificates/summary',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Count chargers and Local Controllers by certificate status',
        description: 'Takes the search and the site of the list. Only the sites of the user.',
        operationId: 'getCertificateSummary',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(summaryQuery),
        response: { 200: itemResponse(summary) },
      },
    },
    async (request) => {
      const devices = await devicesFor(
        (request.user as JwtPayload).userId,
        request.query as z.infer<typeof summaryQuery>,
      );
      const rows =
        devices == null
          ? []
          : await db.execute<{ health: string; count: number }>(
              sql`${devices} SELECT health, count(*)::int AS count FROM devices GROUP BY health`,
            );
      return Object.fromEntries(
        CERTIFICATE_HEALTH.map((state) => [
          state,
          rows.find((row) => row.health === state)?.count ?? 0,
        ]),
      );
    },
  );

  app.get(
    '/certificates/not-renewed',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Count the chargers whose certificate was not renewed',
        description:
          'Chargers with the status renewal_failed or expired, for the alert on the Dashboard. Only the sites of the user.',
        operationId: 'getNotRenewedChargers',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(notRenewed) },
      },
    },
    async (request) => {
      const devices = await devicesFor((request.user as JwtPayload).userId, {});
      const [row] =
        devices == null
          ? []
          : await db.execute<{ count: number; ended: number; firstEnd: string | null }>(sql`
              ${devices} SELECT count(*)::int AS count,
                count(*) FILTER (WHERE health = 'expired')::int AS ended,
                min("validTo") FILTER (WHERE health = 'renewal_failed') AS "firstEnd"
              FROM devices WHERE type = 'charger' AND health IN ('renewal_failed', 'expired')`);
      return {
        count: row?.count ?? 0,
        ended: row?.ended ?? 0,
        firstEnd: row?.firstEnd == null ? null : new Date(row.firstEnd).toISOString(),
      };
    },
  );

  app.get(
    '/certificates/lost-chargers',
    {
      onRequest: [authorize('certificates:read')],
      schema: {
        tags: ['Certificates'],
        summary: 'Count the chargers that hold batches and automatic renewals back',
        description:
          'Chargers that did not come back online while they changed to their certificate, in a batch or an automatic renewal. Until somebody goes on without them, no other charger changes by itself.',
        operationId: 'getLostChargers',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(lostChargers) },
      },
    },
    async (request) => {
      const siteIds = await getUserSiteIds((request.user as JwtPayload).userId);
      const own =
        siteIds == null
          ? sql`true`
          : sql`COALESCE(l.site_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(siteIds)}::text::jsonb)), false)`;
      const [row] = await db.execute<{ lost: number; elsewhere: number }>(sql`
        SELECT count(*) FILTER (WHERE ${own})::int AS lost,
               count(*) FILTER (WHERE NOT ${own})::int AS elsewhere
        FROM (${sql.raw(LOST_RUNS_SQL)}) l
      `);
      return row ?? { lost: 0, elsewhere: 0 };
    },
  );

  app.post(
    '/certificates/continue-without-lost',
    {
      onRequest: [
        authorize('certificates:write', 'stations:write', 'settings.stationConfig:write'),
      ],
      schema: {
        tags: ['Certificates'],
        summary: 'Go on without the chargers that did not come back online',
        description:
          'Batches and automatic renewals change no charger while one did not come back online. This lets them go on without the ones at sites of the user: exactly as many as lost-chargers says. One that gets lost later holds them back again. A stopped batch stays stopped until it is resumed.',
        operationId: 'continueWithoutLostChargers',
        security: [{ bearerAuth: [] }],
        body: zodSchema(continueBody),
        response: {
          200: itemResponse(z.object({ excused: z.number().int() }).loose()),
          403: errorWith(
            'Needs certificates:write, stations:write and settings.stationConfig:write',
            [ERROR_CODES.INSUFFICIENT_PERMISSIONS],
          ),
          409: errorWith('Another number of chargers did not come back', [
            ERROR_CODES.CERTIFICATE_COUNT_CHANGED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { lost: seen } = request.body as z.infer<typeof continueBody>;
      const siteIds = await getUserSiteIds((request.user as JwtPayload).userId);
      const { lost, excused } = await client.begin((tx) => excuseLostRuns(tx, { siteIds }, seen));
      if (lost !== seen) return countChanged(reply, lost);
      for (const stationId of excused) {
        await writeAudit(
          { table: certificateAuditLog, idColumn: 'certificate_id' },
          {
            entityId: stationId,
            entityIdSnapshot: stationId,
            action: 'lost_charger_excused',
            ...getAuditActor(request),
            facts: { stationId },
          },
          db,
          request.log,
        );
      }
      return { excused: excused.length };
    },
  );
}
