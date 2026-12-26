// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Per-site automatic simulation: the simulator
// keeps a number of simulated cars charging on the site's simulator stations
// until the run ends. Only simulator stations are counted or driven, and a run
// is refused while payments could move real money.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  client,
  currentSiteSimulationRun,
  operatorStationSql,
  startSiteSimulationRun,
  stopSiteSimulationRun,
  SITE_SIMULATION_MAX_CARS,
  SITE_SIMULATION_MAX_MINUTES,
  SITE_SIMULATION_MIN_MINUTES,
  type SiteSimulationRun,
} from '@evtivity/database';
import { getPaymentSettings } from '@evtivity/payments';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { zodSchema } from '../lib/zod-schema.js';
import { config as apiConfig } from '../lib/config.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { writeSiteLoadManagementAudit } from '../lib/load-management-audit.js';
import { paymentsAreTestOnly } from '../lib/site-simulation-payments.js';

export { paymentsAreTestOnly };

export type SiteSimulationUnavailableReason =
  | 'no_simulator_stations'
  | 'simulator_offline'
  | 'real_stations'
  | 'roaming_published'
  | 'live_payments';

interface SimulatorStationCounts {
  stations: number;
  online: number;
  evses: number;
  /** Stations at the site that are not simulator stations (any state). */
  realStations: number;
  /** The site is published to roaming partners. */
  published: boolean;
}

/** The site's simulator stations (enabled simulator pairing), how many are online, and their EVSEs. */
async function simulatorStationCounts(siteId: string): Promise<SimulatorStationCounts> {
  const [row] = await client<Array<{ stations: number; online: number; evses: number }>>`
    SELECT count(DISTINCT cs.id)::int AS stations,
      count(DISTINCT cs.id) FILTER (WHERE cs.is_online)::int AS online,
      count(e.id)::int AS evses
    FROM charging_stations cs
    JOIN css_stations c ON c.station_id = cs.station_id AND c.enabled = true
    LEFT JOIN evses e ON e.station_id = cs.id AND e.retired_at IS NULL
    WHERE cs.site_id = ${siteId} AND cs.is_simulator = true
      AND ${client.unsafe(operatorStationSql('cs'))}`;
  const [other] = await client<Array<{ real_stations: number; published: boolean }>>`
    SELECT
      (SELECT count(*)::int FROM charging_stations cs
       WHERE cs.site_id = ${siteId} AND cs.is_simulator = false
         -- The CSMS refuses a blocked station: no driver charges there and it draws nothing.
         AND cs.onboarding_status <> 'blocked'
         AND ${client.unsafe(operatorStationSql('cs'))}) AS real_stations,
      EXISTS (SELECT 1 FROM ocpi_location_publish p
              WHERE p.site_id = ${siteId} AND p.is_published = true) AS published`;
  return {
    stations: row?.stations ?? 0,
    online: row?.online ?? 0,
    evses: row?.evses ?? 0,
    realStations: other?.real_stations ?? 0,
    published: other?.published ?? false,
  };
}

/** The simulator test driver the card picks by default: the oldest active one, or null. */
async function defaultSimulationDriver(): Promise<{ id: string; name: string } | null> {
  const [row] = await client<Array<{ id: string; name: string }>>`
    SELECT id, trim(first_name || ' ' || last_name) AS name FROM drivers
    WHERE simulator_only AND is_active AND erased_at IS NULL
    ORDER BY created_at, id LIMIT 1`;
  return row ?? null;
}

/**
 * The usable RFID cards of a driver for a run (active, not revoked or expired),
 * or null when the driver cannot charge (unknown, inactive, erased).
 */
async function driverCardCount(driverId: string): Promise<number | null> {
  const [row] = await client<Array<{ ok: boolean; cards: number }>>`
    SELECT (d.is_active AND d.erased_at IS NULL) AS ok,
      (SELECT count(*)::int FROM driver_tokens t
       WHERE t.driver_id = d.id AND t.is_active = true AND t.revoked_at IS NULL
         AND (t.expires_at IS NULL OR t.expires_at > now())) AS cards
    FROM drivers d WHERE d.id = ${driverId}`;
  if (row == null || !row.ok) return null;
  return row.cards;
}

async function unavailableReason(
  counts: SimulatorStationCounts,
): Promise<SiteSimulationUnavailableReason | null> {
  if (counts.stations === 0) return 'no_simulator_stations';
  if (counts.realStations > 0) return 'real_stations';
  if (counts.published) return 'roaming_published';
  if (counts.online === 0) return 'simulator_offline';
  const settings = await getPaymentSettings(apiConfig.SETTINGS_ENCRYPTION_KEY);
  return paymentsAreTestOnly(settings) ? null : 'live_payments';
}

const siteParams = z.object({ id: z.string().describe('Site ID') });

const simulationQuery = z.object({
  driverId: z.string().optional().describe('A driver whose usable RFID cards to count'),
});

const startBody = z.object({
  driverId: z.string().describe('The driver whose RFID cards the simulated cars charge with'),
  cars: z
    .number()
    .int()
    .min(1)
    .max(SITE_SIMULATION_MAX_CARS)
    .describe(
      "Simulated cars charging at once, at most the EVSEs of the simulator stations and the driver's usable RFID cards",
    ),
  runMinutes: z
    .number()
    .int()
    .min(SITE_SIMULATION_MIN_MINUTES)
    .max(SITE_SIMULATION_MAX_MINUTES)
    .describe('Run length in minutes (15 to 1440)'),
});

const runItem = z
  .object({
    id: z.string().describe('Run id'),
    siteId: z.string().describe('Site id'),
    status: z.enum(['running', 'stopped', 'finished']).describe('Run state'),
    cars: z.number().int().describe('Simulated cars charging at once'),
    driverId: z
      .string()
      .nullable()
      .describe("The driver whose RFID cards the run's cars charge with"),
    startsAt: z.string().describe('When the run started, ISO 8601'),
    endsAt: z.string().describe('When the run ends, ISO 8601'),
    startedByUserId: z.string().nullable().describe('The user who started the run'),
    stoppedAt: z.string().nullable().describe('When the run was stopped, ISO 8601'),
    stoppedByUserId: z.string().nullable().describe('The user who stopped the run'),
  })
  .loose();

const simulationItem = z
  .object({
    available: z.boolean().describe('A run can start now'),
    reason: z
      .enum([
        'no_simulator_stations',
        'real_stations',
        'roaming_published',
        'simulator_offline',
        'live_payments',
      ])
      .nullable()
      .describe(
        'Why no run can start: no simulator station at the site, a station that is not a simulator station at the site, the site is published to roaming partners, no simulator station online, or a payment provider that moves real money',
      ),
    realStations: z.number().int().describe('Stations at the site that are not simulator stations'),
    defaultDriver: z
      .object({
        id: z.string().describe('Driver id'),
        name: z.string().describe('Driver name'),
      })
      .loose()
      .nullable()
      .describe(
        'The simulator test driver the run uses unless another is picked (null without one, or without drivers:read)',
      ),
    driverCards: z
      .number()
      .int()
      .nullable()
      .describe(
        'Usable RFID cards of the driver named in the query (null without one, for a driver who cannot charge, or without drivers:read)',
      ),
    simulatorStations: z.number().int().describe('Simulator stations at the site'),
    onlineSimulatorStations: z.number().int().describe('Simulator stations online'),
    evses: z.number().int().describe('EVSEs of the simulator stations: the most cars at once'),
    run: runItem.nullable().describe('The running run, or null'),
  })
  .loose();

async function siteOrNotFound(request: { user: unknown }, siteId: string): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (!siteInScope(await getUserSiteIds(userId), siteId)) return false;
  const [row] = await client<Array<{ id: string }>>`SELECT id FROM sites WHERE id = ${siteId}`;
  return row != null;
}

/** The run as the caller sees it: who started and stopped it only when visible to them. */
async function shownRun(
  request: FastifyRequest,
  run: SiteSimulationRun | null,
): Promise<SiteSimulationRun | null> {
  if (run == null) return null;
  const [shown] = await hideInvisibleUsers(request, [run], ['startedByUserId', 'stoppedByUserId']);
  return shown ?? null;
}

function auditRun(run: SiteSimulationRun): Record<string, unknown> {
  return {
    cars: run.cars,
    driverId: run.driverId,
    startsAt: run.startsAt,
    endsAt: run.endsAt,
    status: run.status,
  };
}

export function siteSimulationRoutes(app: FastifyInstance): void {
  app.get(
    '/sites/:id/simulation',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Get the automatic simulation of a site',
        operationId: 'getSiteSimulation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(simulationQuery),
        response: {
          200: itemResponse(simulationItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      if (!(await siteOrNotFound(request, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { driverId } = request.query as z.infer<typeof simulationQuery>;
      const readsDrivers = await requestHasPermission(request, 'drivers:read');
      const counts = await simulatorStationCounts(id);
      const reason = await unavailableReason(counts);
      const run = await currentSiteSimulationRun(client, id);
      return {
        available: reason == null && run == null,
        reason,
        simulatorStations: counts.stations,
        onlineSimulatorStations: counts.online,
        evses: counts.evses,
        realStations: counts.realStations,
        // A driver's cards are driver data: counted only for readers of drivers.
        driverCards: driverId != null && readsDrivers ? await driverCardCount(driverId) : null,
        defaultDriver: readsDrivers ? await defaultSimulationDriver() : null,
        run: await shownRun(request, run),
      };
    },
  );

  app.post(
    '/sites/:id/simulation',
    {
      onRequest: [authorize('stations:write', 'loadManagement:write', 'drivers:read')],
      schema: {
        tags: ['Sites'],
        summary: 'Start the automatic simulation of a site',
        operationId: 'startSiteSimulation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(startBody),
        response: {
          201: itemResponse(runItem),
          404: errorWith('Site or driver not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
          ]),
          409: errorWith(
            'A simulation already runs at the site, or the site cannot run one now',
            [ERROR_CODES.SITE_SIMULATION_RUNNING, ERROR_CODES.SITE_SIMULATION_UNAVAILABLE],
            {
              details: z
                .object({
                  reason: z.string().describe('Why the site cannot run a simulation now'),
                  evses: z.number().int().optional().describe('EVSEs of the simulator stations'),
                  cards: z.number().int().optional().describe('Usable RFID cards of the driver'),
                })
                .loose()
                .optional()
                .describe('The reason a run cannot start'),
            },
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const body = request.body as z.infer<typeof startBody>;
      if (!(await siteOrNotFound(request, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const counts = await simulatorStationCounts(id);
      const reason = await unavailableReason(counts);
      if (reason != null) {
        await reply.status(409).send({
          error: 'The site cannot run a simulation now',
          code: 'SITE_SIMULATION_UNAVAILABLE',
          details: { reason },
        });
        return;
      }
      const cards = await driverCardCount(body.driverId);
      if (cards == null) {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      if (cards === 0) {
        await reply.status(409).send({
          error: 'The driver has no usable RFID card',
          code: 'SITE_SIMULATION_UNAVAILABLE',
          details: { reason: 'no_driver_cards', cards },
        });
        return;
      }
      // A card charges one car at a time, so the driver's cards also cap the cars.
      if (body.cars > Math.min(counts.evses, cards)) {
        await reply.status(409).send({
          error: "More cars than the EVSEs of the simulator stations or the driver's cards",
          code: 'SITE_SIMULATION_UNAVAILABLE',
          details: { reason: 'too_many_cars', evses: counts.evses, cards },
        });
        return;
      }
      const { userId } = request.user as { userId: string };
      const result = await startSiteSimulationRun(client, {
        siteId: id,
        cars: body.cars,
        minutes: body.runMinutes,
        driverId: body.driverId,
        userId,
      });
      if (!result.started) {
        await reply.status(409).send({
          error: 'A simulation already runs at the site',
          code: 'SITE_SIMULATION_RUNNING',
        });
        return;
      }
      await writeSiteLoadManagementAudit(request, id, {
        before: null,
        after: auditRun(result.run),
        notes: 'site simulation started',
      });
      await reply.status(201).send(result.run);
    },
  );

  app.post(
    '/sites/:id/simulation/stop',
    {
      onRequest: [authorize('stations:write', 'loadManagement:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Stop the automatic simulation of a site',
        operationId: 'stopSiteSimulation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          200: itemResponse(
            z
              .object({
                run: runItem.nullable().describe('The stopped run, or null when none ran'),
              })
              .loose(),
          ),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      if (!(await siteOrNotFound(request, id))) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      const { userId } = request.user as { userId: string };
      const run = await stopSiteSimulationRun(client, { siteId: id, userId });
      if (run != null) {
        await writeSiteLoadManagementAudit(request, id, {
          before: { status: 'running' },
          after: auditRun(run),
          notes: 'site simulation stopped',
        });
      }
      return { run: await shownRun(request, run) };
    },
  );
}
