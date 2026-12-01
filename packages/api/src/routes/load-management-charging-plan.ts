// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isFleetChargingEnabled, isFleetEnabled, markSitePlanStale } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds, isAllSiteUser } from '../lib/site-access.js';
import { sitePlanItem, siteChargingPlanView } from '../lib/charging-plan-view.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { siteInScope } from '../lib/site-scope.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { writeSiteLoadManagementAudit } from '../lib/load-management-audit.js';

/**
 * The stored plan entries name a departure, a vehicle and a session: they
 * follow the departure read rule, and the session also needs sessions:read.
 */
function planEntriesForReader(
  plan: unknown,
  access: { fleetIds: boolean; sessionIds: boolean },
): unknown {
  if (!Array.isArray(plan)) return plan ?? null;
  return plan.map((entry: unknown) => {
    if (entry == null || typeof entry !== 'object') return entry;
    return Object.fromEntries(
      Object.entries(entry as Record<string, unknown>).filter(([key]) =>
        key === 'departureId' || key === 'vehicleId'
          ? access.fleetIds
          : key === 'sessionId'
            ? access.sessionIds
            : true,
      ),
    );
  });
}

const siteParams = z.object({ id: ID_PARAMS.siteId.describe('Site ID') });

export const FLEET_CHARGING_DISABLED = {
  error: 'Fleet charging is turned off: turn on the fleetCharging.enabled setting first',
  code: 'FLEET_CHARGING_DISABLED',
} as const;

const chargingPlanQuery = z.object({
  departureStatus: z
    .enum(['scheduled', 'cancelled'])
    .default('scheduled')
    .describe(
      'Which departures to list: scheduled (from 2 hours ago to the plan horizon, ad hoc always) or cancelled (the last 7 days to the horizon, with their cancel reason)',
    ),
});

/** The depot charging plan routes of a site. */
export function loadManagementChargingPlanRoutes(app: FastifyInstance): void {
  // The depot charging plan (route-aware charging): the plan the load
  // management cycle stored, the departures with their readiness and the
  // sessions no vehicle is bound to. Departures show also while the planner
  // is off.
  app.get(
    '/sites/:id/charging-plan',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'Get the depot charging plan of a site',
        description:
          "The plan the load management cycle computed for the site's departures, the scheduled departures with their readiness, and the active sessions without a vehicle. While the fleetCharging.enabled setting is off or the site uses another strategy, planning is false and the plan fields are null; the departures and sessions still show. The departures and their vehicles come only with fleets:read while the Fleet feature is on; vehicle driver ids only with drivers:read, and session driver ids only with sessions:read and drivers:read.",
        operationId: 'getSiteChargingPlan',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        querystring: zodSchema(chargingPlanQuery),
        response: {
          200: itemResponse(sitePlanItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as { userId: string };
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      // The plan needs loadManagement:read only; the departures and driver
      // ids follow the departure and driver read rules.
      const [fleetsRead, fleetOn, driversRead, sessionsRead] = await Promise.all([
        requestHasPermission(request, 'fleets:read'),
        isFleetEnabled(),
        requestHasPermission(request, 'drivers:read'),
        requestHasPermission(request, 'sessions:read'),
      ]);
      const departures = fleetsRead && fleetOn;
      const { departureStatus } = request.query as z.infer<typeof chargingPlanQuery>;
      const [integrationsRead, allSites] = await Promise.all([
        requestHasPermission(request, 'settings.integrations:read'),
        isAllSiteUser(userId),
      ]);
      const view = await siteChargingPlanView(
        id,
        {
          departures,
          driverIds: driversRead,
          sessionIds: sessionsRead,
          sessionDriverIds: sessionsRead && driversRead,
          depotSystemNames: integrationsRead && allSites,
        },
        new Date(),
        departureStatus,
      );
      return {
        ...view,
        plan: planEntriesForReader(view.plan, {
          fleetIds: departures,
          sessionIds: departures && sessionsRead,
        }),
      };
    },
  );

  app.post(
    '/sites/:id/charging-plan/recalculate',
    {
      onRequest: [authorize('loadManagement:write')],
      config: {
        rateLimit: {
          max: 6,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => {
            const user = request.user as { userId?: string } | undefined;
            return `charging-plan-recalculate:${user?.userId ?? request.ip}`;
          },
        },
      },
      schema: {
        tags: ['Load Management'],
        summary: 'Recalculate the depot charging plan of a site',
        description:
          'Marks the plan stale, so the next load management cycle (every 10 seconds) computes it again. Answers 202 at once. Limited to 6 a minute per user; each request writes a site audit row. Refused with 400 FLEET_CHARGING_DISABLED while the fleetCharging.enabled setting is off; a site that does not use the Departure Aware strategy gets no plan.',
        operationId: 'recalculateSiteChargingPlan',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteParams),
        response: {
          202: itemResponse(
            z
              .object({
                accepted: z.literal(true).describe('The plan is marked for recalculation'),
              })
              .loose(),
          ),
          400: errorWith('Fleet charging off', [ERROR_CODES.FLEET_CHARGING_DISABLED]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteParams>;
      const { userId } = request.user as { userId: string };
      if (!siteInScope(await getUserSiteIds(userId), id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (!(await isFleetChargingEnabled())) {
        await reply.status(400).send(FLEET_CHARGING_DISABLED);
        return;
      }
      await markSitePlanStale(id, 'manual_recalculate', request.log, { departureAwareOnly: true });
      await writeSiteLoadManagementAudit(request, id, {
        before: null,
        after: { chargingPlan: 'recalculate_requested' },
        notes: 'depot charging plan recalculation requested',
      });
      await reply.status(202).send({ accepted: true });
    },
  );
}
