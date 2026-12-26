// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { USAGE_LIMIT_BOUNDS } from '@evtivity/lib/fleet-usage-limits';
import * as fleetService from '../services/fleet.service.js';
import type { FleetUsageLimitsView, FleetUsageState } from '../services/fleet.service.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { isFleetUser, requireFleetAccess } from '../lib/fleet-scope.js';
import {
  FLEET_BILLING_PROFILE_PERMISSION,
  refuseFleetBillingRead,
  refuseSiteRestrictedFleetBilling,
} from '../lib/fleet-billing-access.js';

const fleetParams = z.object({
  id: ID_PARAMS.fleetId.describe('Fleet ID'),
});

const limit = (bounds: { min: number; max: number }, text: string) =>
  z
    .number()
    .int()
    .min(bounds.min)
    .max(bounds.max)
    .nullable()
    .optional()
    .describe(
      `${text} (${String(bounds.min)} to ${String(bounds.max)}); null removes the limit. Left out: unchanged.`,
    );

const usageLimitsBody = z.object({
  dailySessionLimit: limit(
    USAGE_LIMIT_BOUNDS.fleetDailySessions,
    "Most account sessions of the fleet's drivers started in one calendar day of the system timezone",
  ),
  concurrentSessionLimit: limit(
    USAGE_LIMIT_BOUNDS.fleetConcurrentSessions,
    "Most account sessions of the fleet's drivers at once",
  ),
  monthlyEnergyLimitKwh: limit(
    USAGE_LIMIT_BOUNDS.fleetMonthlyEnergyKwh,
    'Most energy in kWh the account sessions of the fleet may charge in one calendar month of the system timezone',
  ),
  monthlySpendLimitCents: limit(
    USAGE_LIMIT_BOUNDS.fleetMonthlySpendCents,
    'Most the account sessions of the fleet may cost in one calendar month, in cents of the company currency',
  ),
  memberMonthlySpendLimitCents: limit(
    USAGE_LIMIT_BOUNDS.memberMonthlySpendCents,
    'Most the account sessions of each member may cost in one calendar month, in cents of the company currency',
  ),
  usageAlertPercent: z
    .number()
    .int()
    .min(USAGE_LIMIT_BOUNDS.alertPercent.min)
    .max(USAGE_LIMIT_BOUNDS.alertPercent.max)
    .optional()
    .describe(
      `Percent of a usage limit of the fleet or its cards at which the fleet managers are warned (${String(USAGE_LIMIT_BOUNDS.alertPercent.min)} to ${String(USAGE_LIMIT_BOUNDS.alertPercent.max)}). Left out: unchanged.`,
    ),
});

const usageState = z
  .object({
    kind: z
      .enum(['daily_sessions', 'concurrent_sessions', 'energy', 'pool_spend'])
      .describe(
        'daily_sessions (sessions started today), concurrent_sessions (sessions running now), energy (kWh this month) or pool_spend (cents this month). A month counts the sessions that ended in it, and the running ones for the current month',
      ),
    limit: z
      .number()
      .nullable()
      .describe(
        'The limit: sessions, kWh (3 decimals) or cents; null for pool_spend without payments:read',
      ),
    used: z
      .number()
      .nullable()
      .describe(
        'What the period really used, in the unit of the limit; null for pool_spend without payments:read',
      ),
  })
  .loose();

const usageLimitsResponse = z
  .object({
    dailySessionLimit: z.number().int().nullable().describe('Most sessions per day, null for none'),
    concurrentSessionLimit: z
      .number()
      .int()
      .nullable()
      .describe('Most sessions at once, null for none'),
    monthlyEnergyLimitKwh: z
      .number()
      .int()
      .nullable()
      .describe('Most kWh per calendar month, null for none'),
    monthlySpendLimitCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'Most cents per calendar month for the fleet, null for none or without payments:read',
      ),
    memberMonthlySpendLimitCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'Most cents per calendar month for each member, null for none or without payments:read',
      ),
    usageAlertPercent: z.number().int().describe('Percent of a limit at which the fleet is warned'),
    usage: z.array(usageState).describe('Each set fleet limit with its use in the current period'),
  })
  .loose();

/** The view without the spend values when the caller lacks payments:read. */
async function visibleView(
  request: FastifyRequest,
  view: FleetUsageLimitsView,
): Promise<
  Omit<FleetUsageLimitsView, 'usage'> & {
    usage: { kind: FleetUsageState['kind']; limit: number | null; used: number | null }[];
  }
> {
  if (await requestHasPermission(request, 'payments:read')) return view;
  return {
    ...view,
    monthlySpendLimitCents: null,
    memberMonthlySpendLimitCents: null,
    usage: view.usage.map((s) => (s.kind === 'pool_spend' ? { ...s, limit: null, used: null } : s)),
  };
}

export function fleetUsageLimitRoutes(app: FastifyInstance): void {
  app.get(
    '/fleets/:id/usage-limits',
    {
      onRequest: [authorize('fleets:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Fleets'],
        summary: "Get a fleet's usage limits and their use",
        description:
          "The usage limits of the fleet's account sessions (sessions per day, sessions at once, kWh per month, spend per month for the fleet and for each member) and the alert percent, with the use of each set fleet limit in its period (calendar day or month of the system timezone). Card-paid sessions do not count. The spend values need payments:read, else they are null. A user restricted to some sites gets 404 FLEET_NOT_FOUND: account billing spans every site. A fleet user reads only its assigned fleets.",
        operationId: 'getFleetUsageLimits',
        security: [{ bearerAuth: [] }],
        params: zodSchema(fleetParams),
        response: {
          200: itemResponse(usageLimitsResponse),
          404: errorWith('Fleet not found', [ERROR_CODES.FLEET_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof fleetParams>;
      if (await refuseFleetBillingRead(request, reply, id)) return;
      const view = await fleetService.getFleetUsageLimits(id);
      if (view == null) {
        await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
        return;
      }
      return visibleView(request, view);
    },
  );

  app.patch(
    '/fleets/:id/usage-limits',
    {
      onRequest: [authorize('fleets:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Fleets'],
        summary: "Set a fleet's usage limits",
        description:
          "Sets the usage limits of the fleet's account sessions (null removes one) and the alert percent. Fields left out keep their value. A start billed to the fleet with a limit reached is refused: the portal answers 402 FLEET_USAGE_LIMIT_REACHED, Authorize and the payment gate refuse or stop a station start. An operator needs fleets:write and payments:write; a fleet user needs fleetBilling:write and reaches only its assigned fleets, decided under the fleet row lock (else 404 FLEET_NOT_FOUND). Writing a spend limit (monthlySpendLimitCents, memberMonthlySpendLimitCents) also needs payments:read, else 403 INSUFFICIENT_PERMISSIONS. A change is audited (billing_updated with the changed fields); a request that changes nothing is not. A user restricted to some sites gets 404 FLEET_NOT_FOUND: account billing spans every site.",
        operationId: 'updateFleetUsageLimits',
        security: [{ bearerAuth: [] }],
        params: zodSchema(fleetParams),
        body: zodSchema(usageLimitsBody),
        response: {
          200: itemResponse(usageLimitsResponse),
          403: errorWith('Insufficient permissions', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]),
          404: errorWith('Fleet not found', [ERROR_CODES.FLEET_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof fleetParams>;
      const body = request.body as z.infer<typeof usageLimitsBody>;
      const { userId } = request.user as { userId: string };
      const byFleetUser = await isFleetUser(userId);
      // A fleet user never holds fleets:write or payments:write (the fleet
      // user ceiling drops them): it writes with fleetBilling:write.
      const allowed = byFleetUser
        ? await requestHasPermission(request, FLEET_BILLING_PROFILE_PERMISSION)
        : (await requestHasPermission(request, 'fleets:write')) &&
          (await requestHasPermission(request, 'payments:write'));
      // The spend limits are only for a caller that may read them back.
      const writesSpend =
        body.monthlySpendLimitCents !== undefined ||
        body.memberMonthlySpendLimitCents !== undefined;
      if (!allowed || (writesSpend && !(await requestHasPermission(request, 'payments:read')))) {
        await reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
        return;
      }
      if (byFleetUser) {
        if (!(await requireFleetAccess(request, reply, id))) return;
      } else if (await refuseSiteRestrictedFleetBilling(request, reply)) {
        return;
      }
      const view = await fleetService.setFleetUsageLimits(
        id,
        {
          dailySessionLimit: body.dailySessionLimit,
          concurrentSessionLimit: body.concurrentSessionLimit,
          monthlyEnergyLimitKwh: body.monthlyEnergyLimitKwh,
          monthlySpendLimitCents: body.monthlySpendLimitCents,
          memberMonthlySpendLimitCents: body.memberMonthlySpendLimitCents,
          usageAlertPercent: body.usageAlertPercent,
        },
        {
          actor: getAuditActor(request),
          log: request.log,
          fleetUserId: byFleetUser ? userId : undefined,
        },
      );
      if (view == null) {
        await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
        return;
      }
      return visibleView(request, view);
    },
  );
}
