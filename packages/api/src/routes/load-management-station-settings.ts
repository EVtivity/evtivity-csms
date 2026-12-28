// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, and } from 'drizzle-orm';
import {
  db,
  chargingStations,
  client,
  setStationLoadBalancingMode,
  setStationLoadSettings,
  type BalancingModeWrite,
} from '@evtivity/database';
import { changeStationLoadLimitMethod } from '@evtivity/services/station-limit-method';
import { getSitePowerStatus } from '@evtivity/services/load-management-site-status';
import { buildSiteHierarchy } from '@evtivity/services/load-management-hierarchy';
import { dcMinimumSaveProblem } from '@evtivity/load-rules/load-management-rules';
import { LOAD_LIMIT_METHODS } from '@evtivity/lib';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorWith, badRequestWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import { recomputeSiteAfterWrite, replanSiteAfterWrite } from '../lib/site-plan-stale.js';
import { siteInScope } from '../lib/site-scope.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { writeStationLoadAudit } from '../lib/load-management-audit.js';
import { connectedKwByStation } from '../lib/load-management-site-view.js';
import { getAuditActor } from '../lib/audit-actor.js';

// The station is the CSMS station ID (sta_...), not the OCPP identifier: the pattern tells API
// clients and the AI assistant which one to send.
const siteStationParams = z.object({
  id: ID_PARAMS.siteId.describe('Site ID'),
  stationId: ID_PARAMS.stationId.describe('Station ID (not the OCPP station identifier)'),
});

const patchPriorityBody = z.object({
  loadPriority: z
    .number()
    .int()
    .min(1)
    .max(10)
    .describe('Load priority from 1 (lowest) to 10 (highest)'),
});

const patchMinPowerBody = z.object({
  loadMinPowerKw: z
    .number()
    .min(0)
    .max(1000)
    .nullable()
    .describe(
      'Lowest power in kW a DC charging session at this station gets before load management stops it, at most the maximum power of the station; null or 0 for no minimum. A station without a DC EVSE takes none.',
    ),
});

const minPowerRefusalDetails = z
  .object({
    minPowerKw: z.number().describe('The minimum power that was refused, kW'),
    nodeName: z
      .string()
      .optional()
      .describe('The circuit, panel, transformer or unit box it does not fit'),
    nodeType: z
      .enum(['circuit', 'panel', 'transformer', 'unit'])
      .optional()
      .describe('The kind of that node'),
    capacityKw: z.number().optional().describe('Continuous capacity of that node, kW, to 0.1 kW'),
    maxPowerKw: z.number().optional().describe('The maximum power of the station, kW'),
  })
  .describe(
    'LOAD_MIN_POWER_EXCEEDS_CAPACITY: the node the minimum power does not fit; LOAD_MIN_POWER_EXCEEDS_STATION: the maximum power of the station',
  );

const patchBalancingModeBody = z.object({
  mode: z
    .enum(['station', 'evse'])
    .describe(
      'station: one limit for the whole station; evse: also a limit per charging EVSE (sessions with a tariff current limit are limited per EVSE in either mode). Setting it lets a station that refused per-EVSE limits take them again.',
    ),
});

const loadPriorityItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    loadPriority: z.number().describe('Load priority from 1 (lowest) to 10 (highest)'),
  })
  .loose();

const loadMinPowerItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    loadMinPowerKw: z
      .number()
      .nullable()
      .describe('Minimum power in kW of a DC charging session, or null for none'),
  })
  .loose();

const patchLoadLimitMethodBody = z.object({
  method: z
    .enum(LOAD_LIMIT_METHODS)
    .nullable()
    .describe(
      'station_max (Whole-Station Limit): one station max profile; evse_defaults_l1 or evse_defaults_l0 (EVSE Default Limits): one TxDefaultProfile per connector at stack level 1 (Absolute) or 0 (Relative), whose limits add up to at most the allocation, with no station max or credit profile; null: no pick, the Whole-Station Limit. A station with unit box budgets balanced per EVSE takes EVSE Default Limits only',
    ),
});

const putLoadLimitSettingsBody = z.object({
  mode: patchBalancingModeBody.shape.mode
    .optional()
    .describe(
      `${patchBalancingModeBody.shape.mode.description ?? ''} Left out keeps the stored mode.`,
    ),
  method: patchLoadLimitMethodBody.shape.method
    .optional()
    .describe(
      `${patchLoadLimitMethodBody.shape.method.description ?? ''}. Left out keeps the stored method, unless the new mode moves it`,
    ),
});

const loadLimitSettingsItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    loadBalancingMode: z.enum(['station', 'evse']).describe('The balancing mode now stored'),
    loadLimitMethod: z
      .enum(LOAD_LIMIT_METHODS)
      .nullable()
      .describe('The limit method now stored; null: no pick, the Whole-Station Limit'),
  })
  .loose();

const loadLimitMethodItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    loadLimitMethod: z
      .enum(LOAD_LIMIT_METHODS)
      .nullable()
      .describe('The limit method now stored; null: no pick, the Whole-Station Limit'),
  })
  .loose();

const loadBalancingModeItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    loadBalancingMode: z.enum(['station', 'evse']).describe('The balancing mode now stored'),
  })
  .loose();

/** The audit rows of a balancing mode write, shared by both station routes. */
async function auditBalancingModeWrite(
  request: FastifyRequest,
  stationId: string,
  written: BalancingModeWrite,
  mode: 'station' | 'evse',
): Promise<void> {
  if (written.methodAfter != null) {
    await writeStationLoadAudit(request, stationId, {
      before: { loadLimitMethod: written.methodBefore },
      after: { loadLimitMethod: written.methodAfter },
      notes: 'load limit method set for per-EVSE balancing with unit box budgets',
    });
  } else if (written.methodAfter === null && written.methodBefore != null) {
    await writeStationLoadAudit(request, stationId, {
      before: { loadLimitMethod: written.methodBefore },
      after: { loadLimitMethod: null },
      notes: 'load limit method reset to the Whole-Station Limit for station balancing',
    });
  }
  if (written.modeBefore !== mode) {
    await writeStationLoadAudit(request, stationId, {
      before: { loadBalancingMode: written.modeBefore },
      after: { loadBalancingMode: mode },
      notes: 'load balancing mode changed',
    });
  }
}

/** The per-station load management settings routes of a site. */
export function loadManagementStationRoutes(app: FastifyInstance): void {
  // PATCH /sites/:id/stations/:stationId/load-priority
  app.patch(
    '/sites/:id/stations/:stationId/load-priority',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [recomputeSiteAfterWrite('load_priority_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Update load priority for a station',
        operationId: 'updateStationLoadPriority',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteStationParams),
        body: zodSchema(patchPriorityBody),
        response: {
          200: itemResponse(loadPriorityItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as { id: string; stationId: string };
      const body = request.body as z.infer<typeof patchPriorityBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      // Bind the station to the URL site so an operator with access to
      // siteA can't bump load-priority on a station that lives at siteB
      // by passing PATCH /sites/<siteA>/stations/<stationB>/load-priority.
      const [previous] = await db
        .select({ loadPriority: chargingStations.loadPriority })
        .from(chargingStations)
        .where(and(eq(chargingStations.id, stationId), eq(chargingStations.siteId, id)));
      const [updated] = await db
        .update(chargingStations)
        .set({
          loadPriority: body.loadPriority,
          updatedAt: new Date(),
        })
        .where(and(eq(chargingStations.id, stationId), eq(chargingStations.siteId, id)))
        .returning();

      if (updated == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      if (previous?.loadPriority !== updated.loadPriority) {
        await writeStationLoadAudit(request, updated.id, {
          before: { loadPriority: previous?.loadPriority ?? null },
          after: { loadPriority: updated.loadPriority },
          notes: 'load priority changed',
        });
      }

      return { id: updated.id, stationId: updated.stationId, loadPriority: updated.loadPriority };
    },
  );

  // PATCH /sites/:id/stations/:stationId/load-balancing-mode
  app.patch(
    '/sites/:id/stations/:stationId/load-balancing-mode',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Choose how load management limits a station: one station limit, or per EVSE',
        description:
          'evse sends each charging EVSE its own limit (a TxProfile per transaction) besides the station limit. Sessions with a tariff current limit are limited per EVSE in either mode. Setting the mode clears a stored refusal of per-EVSE limits, and the site sends its limits again on the next cycle. While the station limit method is an EVSE default method (evse_defaults_l1 or evse_defaults_l0) the stored mode is kept but ignored: every EVSE is limited by its own default; it applies again when the method changes back. Setting evse on a station with unit box budgets whose method is the Whole-Station Limit (station_max or no pick) sets the method to evse_defaults_l1 first; that change is refused while the station charges.',
        operationId: 'updateStationLoadBalancingMode',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteStationParams),
        body: zodSchema(patchBalancingModeBody),
        response: {
          200: itemResponse(loadBalancingModeItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith('Active charging session', [ERROR_CODES.STATION_HAS_ACTIVE_SESSION]),
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as { id: string; stationId: string };
      const body = request.body as z.infer<typeof patchBalancingModeBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const written = await setStationLoadBalancingMode(client, {
        siteId: id,
        stationId,
        mode: body.mode,
      });
      if (written == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      if (written.activeSession === true) {
        return reply.status(409).send({
          error: 'The station has an active charging session',
          code: 'STATION_HAS_ACTIVE_SESSION',
        });
      }
      await auditBalancingModeWrite(request, stationId, written, body.mode);
      const updated = { id: stationId, stationId: written.stationOcppId };

      return {
        id: updated.id,
        stationId: updated.stationId,
        loadBalancingMode: body.mode,
      };
    },
  );

  // PATCH /sites/:id/stations/:stationId/load-limit-method
  app.patch(
    '/sites/:id/stations/:stationId/load-limit-method',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Confirm how load management holds a station to its allocation',
        description:
          'Load management never switches the method by itself. Any method can be picked, whether a Charging Limit Check passed it or not. A pick that changes the method is recorded on the newest finished check of the station, which then shows the switch-over (switchOver of getStationLimitCheck). A change is refused while the station has an active charging session, and the Whole-Station Limit (station_max or null) on a station with unit box budgets balanced per EVSE. The station counts unlimited until it accepts its limits in the new method; the next cycle sends them. Profiles of the old method stay counted until load management no longer needs them and their clears are confirmed: the station limit and credit profile once every connector default is in force, EVSE defaults once the station limit is.',
        operationId: 'updateStationLoadLimitMethod',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteStationParams),
        body: zodSchema(patchLoadLimitMethodBody),
        response: {
          200: itemResponse(loadLimitMethodItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith(
            'Active charging session, or the Whole-Station Limit on a station balanced per EVSE with unit box budgets',
            [
              ERROR_CODES.STATION_HAS_ACTIVE_SESSION,
              ERROR_CODES.LOAD_LIMIT_METHOD_NEEDS_STATION_MODE,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as { id: string; stationId: string };
      const body = request.body as z.infer<typeof patchLoadLimitMethodBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      const result = await changeStationLoadLimitMethod(client, {
        siteId: id,
        stationId,
        method: body.method,
        userId: getAuditActor(request).actorUserId ?? null,
      });
      if (result.kind === 'not_found') {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      if (result.kind === 'active_session') {
        return reply.status(409).send({
          error: 'The station has an active charging session',
          code: 'STATION_HAS_ACTIVE_SESSION',
        });
      }
      if (result.kind === 'evse_defaults_only') {
        return reply.status(409).send({
          error:
            'A station with unit box budgets balanced per EVSE takes EVSE Default Limits only; set the balancing mode to Station for the Whole-Station Limit',
          code: 'LOAD_LIMIT_METHOD_NEEDS_STATION_MODE',
        });
      }
      // Nothing is cleared here: the cycle clears the old method's profiles once none is needed.
      if (result.changed) {
        await writeStationLoadAudit(request, stationId, {
          before: { loadLimitMethod: result.before },
          after: { loadLimitMethod: body.method },
          notes: 'load limit method changed',
        });
      }
      return { id: stationId, stationId: result.stationOcppId, loadLimitMethod: body.method };
    },
  );

  // PUT /sites/:id/stations/:stationId/load-limit-settings
  app.put(
    '/sites/:id/stations/:stationId/load-limit-settings',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      preValidation: [refuseUnmeantFields(putLoadLimitSettingsBody)],
      schema: {
        tags: ['Load Management'],
        summary: 'Save the balancing mode and the limit method of a station together',
        description:
          'Sets the balancing mode, then the limit method, in one transaction with the rules of the two routes: the mode write may set or reset the method first, a station with unit box budgets balanced per EVSE takes EVSE Default Limits only, and a method change is refused while the station charges. A refusal of either step writes nothing. A field left out keeps its stored value, and the rules check the result. The next cycle sends the station its limits, also after a save without a field.',
        operationId: 'updateStationLoadLimitSettings',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteStationParams),
        body: zodSchema(putLoadLimitSettingsBody),
        response: {
          200: itemResponse(loadLimitSettingsItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          409: errorWith(
            'Active charging session, or the Whole-Station Limit on a station balanced per EVSE with unit box budgets',
            [
              ERROR_CODES.STATION_HAS_ACTIVE_SESSION,
              ERROR_CODES.LOAD_LIMIT_METHOD_NEEDS_STATION_MODE,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as { id: string; stationId: string };
      const body = request.body as z.infer<typeof putLoadLimitSettingsBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      const written = await setStationLoadSettings(client, {
        siteId: id,
        stationId,
        mode: body.mode,
        method: body.method,
        userId: getAuditActor(request).actorUserId ?? null,
      });
      if (written == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }
      if (written.kind === 'active_session') {
        return reply.status(409).send({
          error: 'The station has an active charging session',
          code: 'STATION_HAS_ACTIVE_SESSION',
        });
      }
      if (written.kind === 'needs_station_mode') {
        return reply.status(409).send({
          error:
            'A station with unit box budgets balanced per EVSE takes EVSE Default Limits only; set the balancing mode to Station for the Whole-Station Limit',
          code: 'LOAD_LIMIT_METHOD_NEEDS_STATION_MODE',
        });
      }
      const { mode, stored } = written;
      if (mode != null && body.mode !== undefined) {
        await auditBalancingModeWrite(request, stationId, mode, body.mode);
      }
      if (written.methodBefore !== stored.method) {
        await writeStationLoadAudit(request, stationId, {
          before: { loadLimitMethod: written.methodBefore },
          after: { loadLimitMethod: stored.method },
          notes: 'load limit method changed',
        });
      }
      return {
        id: stationId,
        stationId: written.stationOcppId,
        loadBalancingMode: stored.mode,
        loadLimitMethod: stored.method,
      };
    },
  );

  // PATCH /sites/:id/stations/:stationId/load-min-power
  app.patch(
    '/sites/:id/stations/:stationId/load-min-power',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Update the minimum power of a station under load management',
        description:
          'Load management never gives a DC charging session at this station less than this power. It applies to DC EVSEs only: a station without a DC EVSE takes no minimum power, and AC sessions keep their 6 A floor. The value is at most the maximum power of the station and must fit the continuous capacity of the station circuit, panels and unit box, spread over their phases.',
        operationId: 'updateStationLoadMinPower',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteStationParams),
        body: zodSchema(patchMinPowerBody),
        response: {
          200: itemResponse(loadMinPowerItem),
          400: badRequestWith(
            'Minimum power refused, or the request is invalid',
            [
              ERROR_CODES.LOAD_MIN_POWER_DC_ONLY,
              ERROR_CODES.LOAD_MIN_POWER_EXCEEDS_STATION,
              ERROR_CODES.LOAD_MIN_POWER_EXCEEDS_CAPACITY,
            ],
            { details: minPowerRefusalDetails },
          ),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, stationId } = request.params as { id: string; stationId: string };
      const body = request.body as z.infer<typeof patchMinPowerBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      // 0 is no minimum, stored as such, so the reply says what every read says.
      const minPowerKw =
        body.loadMinPowerKw != null && body.loadMinPowerKw > 0 ? body.loadMinPowerKw : null;
      // A minimum power applies to DC EVSEs only, up to the station's own maximum, and must
      // fit the station's nodes.
      if (minPowerKw != null) {
        const status = await getSitePowerStatus(id);
        const station = status.stations.find((st) => st.id === stationId);
        if (station == null) {
          return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        }
        const tree = await buildSiteHierarchy(id, status.stations, { log: request.log });
        // The Max Power the station pane shows: its units held to their ratings.
        const { connected } = await connectedKwByStation(tree);
        const maxPowerKw = connected.get(stationId) ?? station.maxPowerKw;
        const problem = dcMinimumSaveProblem(tree, { ...station, maxPowerKw }, minPowerKw);
        if (problem?.kind === 'no_dc') {
          return reply.status(400).send({
            error: 'A minimum power applies to DC EVSEs only; this station has none',
            code: 'LOAD_MIN_POWER_DC_ONLY',
          });
        }
        if (problem?.kind === 'station_max') {
          const maxKw = Math.round(problem.maxKw * 100) / 100;
          return reply.status(400).send({
            error: `Minimum power ${String(minPowerKw)} kW is above the maximum power of the station (${String(maxKw)} kW)`,
            code: 'LOAD_MIN_POWER_EXCEEDS_STATION',
            details: { minPowerKw, maxPowerKw: maxKw },
          });
        }
        if (problem?.kind === 'capacity') {
          const capacityKw = Math.round(problem.capacityKw * 10) / 10;
          return reply.status(400).send({
            error: `Minimum power ${String(minPowerKw)} kW, with the DC minimums of the other stations under it, exceeds ${problem.nodeName} (${String(capacityKw)} kW continuous)`,
            code: 'LOAD_MIN_POWER_EXCEEDS_CAPACITY',
            details: {
              minPowerKw,
              nodeName: problem.nodeName,
              nodeType: problem.nodeType,
              capacityKw,
            },
          });
        }
      }

      // Bound to the URL site, like the load priority.
      const [previous] = await db
        .select({ loadMinPowerKw: chargingStations.loadMinPowerKw })
        .from(chargingStations)
        .where(and(eq(chargingStations.id, stationId), eq(chargingStations.siteId, id)));
      const [updated] = await db
        .update(chargingStations)
        .set({
          loadMinPowerKw: minPowerKw != null ? String(minPowerKw) : null,
          updatedAt: new Date(),
        })
        .where(and(eq(chargingStations.id, stationId), eq(chargingStations.siteId, id)))
        .returning();

      if (updated == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      const beforeKw = previous?.loadMinPowerKw != null ? Number(previous.loadMinPowerKw) : null;
      const afterKw = updated.loadMinPowerKw != null ? Number(updated.loadMinPowerKw) : null;
      if (beforeKw !== afterKw) {
        await writeStationLoadAudit(request, updated.id, {
          before: { loadMinPowerKw: beforeKw },
          after: { loadMinPowerKw: afterKw },
          notes: 'load minimum power changed',
        });
      }

      return {
        id: updated.id,
        stationId: updated.stationId,
        loadMinPowerKw: afterKw,
      };
    },
  );
}
