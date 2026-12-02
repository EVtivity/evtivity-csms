// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Per-site automatic simulation (owner decisions 2026-12-02): the simulator
// keeps a number of simulated cars charging on the site's simulator stations
// until the run ends. Only simulator stations are counted or driven, and a run
// is refused while payments could move real money.

import type { FastifyInstance } from 'fastify';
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
import { zodSchema } from '../lib/zod-schema.js';
import { config as apiConfig } from '../lib/config.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { writeSiteLoadManagementAudit } from '../lib/load-management-audit.js';
import { paymentsAreTestOnly } from '../lib/site-simulation-payments.js';

export { paymentsAreTestOnly };

export type SiteSimulationUnavailableReason =
  | 'no_simulator_stations'
  | 'simulator_offline'
  | 'live_payments';

interface SimulatorStationCounts {
  stations: number;
  online: number;
  evses: number;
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
  return { stations: row?.stations ?? 0, online: row?.online ?? 0, evses: row?.evses ?? 0 };
}

async function unavailableReason(
  counts: SimulatorStationCounts,
): Promise<SiteSimulationUnavailableReason | null> {
  if (counts.stations === 0) return 'no_simulator_stations';
  if (counts.online === 0) return 'simulator_offline';
  const settings = await getPaymentSettings(apiConfig.SETTINGS_ENCRYPTION_KEY);
  return paymentsAreTestOnly(settings) ? null : 'live_payments';
}

const siteParams = z.object({ id: z.string().describe('Site ID') });

const startBody = z.object({
  cars: z
    .number()
    .int()
    .min(1)
    .max(SITE_SIMULATION_MAX_CARS)
    .describe('Simulated cars charging at once, at most the EVSEs of the simulator stations'),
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
      .enum(['no_simulator_stations', 'simulator_offline', 'live_payments'])
      .nullable()
      .describe(
        'Why no run can start: no simulator station at the site, none online, or a payment provider that moves real money',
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

function auditRun(run: SiteSimulationRun): Record<string, unknown> {
  return { cars: run.cars, startsAt: run.startsAt, endsAt: run.endsAt, status: run.status };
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
      const counts = await simulatorStationCounts(id);
      const reason = await unavailableReason(counts);
      const run = await currentSiteSimulationRun(client, id);
      return {
        available: reason == null && run == null,
        reason,
        simulatorStations: counts.stations,
        onlineSimulatorStations: counts.online,
        evses: counts.evses,
        run,
      };
    },
  );

  app.post(
    '/sites/:id/simulation',
    {
      onRequest: [authorize('stations:write', 'loadManagement:write')],
      schema: {
        tags: ['Sites'],
        summary: 'Start the automatic simulation of a site',
        operationId: 'startSiteSimulation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        body: zodSchema(startBody),
        response: {
          201: itemResponse(runItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith(
            'A simulation already runs at the site, or the site cannot run one now',
            [ERROR_CODES.SITE_SIMULATION_RUNNING, ERROR_CODES.SITE_SIMULATION_UNAVAILABLE],
            {
              details: z
                .object({
                  reason: z.string().describe('Why the site cannot run a simulation now'),
                  evses: z.number().int().optional().describe('EVSEs of the simulator stations'),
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
      if (body.cars > counts.evses) {
        await reply.status(409).send({
          error: 'More cars than the EVSEs of the simulator stations',
          code: 'SITE_SIMULATION_UNAVAILABLE',
          details: { reason: 'too_many_cars', evses: counts.evses },
        });
        return;
      }
      const { userId } = request.user as { userId: string };
      const result = await startSiteSimulationRun(client, {
        siteId: id,
        cars: body.cars,
        minutes: body.runMinutes,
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
      return { run };
    },
  );
}
