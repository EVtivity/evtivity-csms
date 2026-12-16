// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lockSiteAndAssertStrategy } from '../lib/local-controller-strategy.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, isNotNull } from 'drizzle-orm';
import {
  db,
  siteLoadManagement,
  chargingStations,
  isOperatorStation,
  isFleetChargingEnabled,
  client,
  toIsoOrNull,
  parseUnboundBreach,
} from '@evtivity/database';
import { effectiveBalancingMode } from '@evtivity/load-rules/load-management-rules';
import {
  stationLimitCheckPassedMethods,
  stationLimitMethodStatuses,
} from '@evtivity/services/station-limit-check.service';
import { stationRetryInBackoff } from '@evtivity/load-rules/load-limit-backoff';
import { LOAD_ALLOCATION_STRATEGIES } from '@evtivity/lib';
import { chargingNeedsProfileId } from '@evtivity/load-rules/charging-profile-ids';
import type { LoadAllocationReason } from '@evtivity/load-rules/load-allocation-reasons';
import type { StationLimitIssue } from '@evtivity/load-rules/station-limit-status';
import { zodSchema } from '../lib/zod-schema.js';
import { config as apiConfig } from '../lib/config.js';
import { itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import {
  buildLoadManagementProfile,
  limitInUnit,
} from '@evtivity/load-rules/load-management-profiles';
import { clearLoadManagementProfiles } from '@evtivity/services/load-management-send';
import { clearPlanProfilesOnDisable } from '@evtivity/services/load-management-plan-bridge';
import { entriesAfterConfigSave } from '@evtivity/load-rules/load-limit-failures';
import {
  siteStationLimitStatuses,
  evsesAwaitingReading,
  stationLimitRecordView,
  unboundLimitReasons,
} from '@evtivity/load-rules/load-limit-views';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { buildEvseLimitProfile } from '@evtivity/load-rules/evse-limit-profiles';
import { type HierarchyNode } from '@evtivity/load-rules/load-management-model';
import { getUserSiteIds } from '../lib/site-access.js';
import { liveSessions, loadLiveSessionNames } from '../lib/load-management-live-sessions.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { replanSiteAfterWrite } from '../lib/site-plan-stale.js';
import { siteInScope } from '../lib/site-scope.js';
import { changedFields } from '../lib/audit-diff.js';
import { writeSiteLoadManagementAudit } from '../lib/load-management-audit.js';
import {
  annotateHierarchy,
  circuitRotations,
  connectedKwByStation,
  evseLimitTimes,
  idleEvseDefaults,
  loadManagementItem,
  siteAllocationView,
  siteUnmanagedLoads,
  unboundBreachView,
} from '../lib/load-management-site-view.js';
import {
  FLEET_CHARGING_DISABLED,
  loadManagementChargingPlanRoutes,
} from './load-management-charging-plan.js';
import { loadManagementHistoryRoutes } from './load-management-history.js';
import { loadManagementStationRoutes } from './load-management-station-settings.js';

const putBody = z.object({
  strategy: z
    .enum(LOAD_ALLOCATION_STRATEGIES)
    .describe(
      'Load distribution strategy. departure_aware plans charging by each fleet vehicle departure and needs the fleetCharging.enabled setting (400 FLEET_CHARGING_DISABLED while it is off)',
    ),
  isEnabled: z.boolean().describe('Whether load management is active for this site'),
  departureBufferMinutes: z
    .number()
    .int()
    .min(0)
    .max(180)
    .optional()
    .describe(
      'Minutes before a departure the depot plan aims to finish (0 to 180, default 30); omitted keeps the stored value',
    ),
});

const siteLoadManagementRecord = z
  .object({
    id: z.number().describe('Site load management config row ID'),
    siteId: z.string().describe('Site ID'),
    strategy: z.enum(LOAD_ALLOCATION_STRATEGIES).describe('Load distribution strategy'),
    isEnabled: z.boolean().describe('Whether load management is active for this site'),
    departureBufferMinutes: z
      .number()
      .int()
      .describe('Minutes before a departure the depot plan aims to finish'),
    createdAt: z.string().describe('Created timestamp (ISO 8601)'),
    updatedAt: z.string().describe('Updated timestamp (ISO 8601)'),
  })
  .loose();

function toConfigRecord(
  row: typeof siteLoadManagement.$inferSelect | undefined,
): Record<string, unknown> | undefined {
  if (row == null) return undefined;
  return {
    id: row.id,
    siteId: row.siteId,
    strategy: row.strategy,
    isEnabled: row.isEnabled,
    departureBufferMinutes: row.departureBufferMinutes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function loadManagementRoutes(app: FastifyInstance): void {
  // GET /sites/:id/load-management
  app.get(
    '/sites/:id/load-management',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'Get load management config, hierarchy, and station status for a site',
        operationId: 'getSiteLoadManagement',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(loadManagementItem),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [config] = await db
        .select()
        .from(siteLoadManagement)
        .where(eq(siteLoadManagement.siteId, id));

      const strategy = config?.strategy ?? 'equal_share';
      // The same computation as the control loop, with the power it keeps
      // for offline stations, so the UI shows the limits the stations get.
      const {
        status,
        hierarchy,
        managed,
        reservedKw,
        allocations,
        evseLimits,
        evseDefaults,
        raiseHeldBeside,
        heldStations,
        unboundBreaches,
        siteHierarchy,
        delegatedPanels,
      } = await siteAllocationView(id, strategy, config?.appliedAllocations);
      // The tab shows a delegated panel whole, marked with its controller (plan 8.4).
      const shownHierarchy = siteHierarchy ?? hierarchy;

      // Compute current allocations for the UI
      let allocationMap = new Map<string, number>();
      const limitedBy = new Map<string, LoadAllocationReason>();
      const reservedIds = new Set<string>();
      if (config != null && config.isEnabled && hierarchy.length > 0) {
        allocationMap = new Map([
          ...reservedKw,
          ...allocations.map((a): [string, number] => [a.stationDbId, a.allocatedKw]),
        ]);
        const allocated = new Set(allocations.map((a) => a.stationDbId));
        for (const a of allocations) {
          if (a.limitedBy != null) limitedBy.set(a.stationDbId, a.limitedBy);
        }
        for (const stationDbId of reservedKw.keys()) {
          if (!allocated.has(stationDbId)) {
            reservedIds.add(stationDbId);
            limitedBy.set(stationDbId, 'reserved');
          }
        }
      }

      const enabled = config != null && config.isEnabled && hierarchy.length > 0;
      const managedIds = new Set(enabled ? managed.map((s) => s.id) : []);
      // The cycle marks its own stations (a station ranked by tariff priority is limited per EVSE).
      const managedById = new Map(managed.map((s) => [s.id, s]));
      const showSessions = await requestHasPermission(request, 'sessions:read');
      const showPricing = await requestHasPermission(request, 'pricing:read');
      const showDrivers = showSessions && (await requestHasPermission(request, 'drivers:read'));
      const liveShow = { pricing: showPricing, drivers: showDrivers };
      const liveNames = showSessions
        ? await loadLiveSessionNames(
            client,
            status.stations.flatMap((st) => st.sessions ?? []),
            liveShow,
          )
        : null;
      const limitCheckStatuses = await stationLimitMethodStatuses(
        client,
        status.stations.map((st) => st.id),
      );
      const limitCheckPassedMethods = await stationLimitCheckPassedMethods(
        client,
        status.stations.map((st) => st.id),
      );
      const appliedEntries = new Map(
        (parseAppliedAllocations(config?.appliedAllocations) ?? []).map((e) => [e.stationDbId, e]),
      );
      const nowMs = Date.now();
      const nowDate = new Date(nowMs);
      const {
        connected,
        parts: connectedParts,
        kinds: stationKinds,
      } = await connectedKwByStation(shownHierarchy);
      const stationCircuits = new Map<string, { voltageV: number; phases: number }>();
      const walkCircuits = (nodes: readonly HierarchyNode[]): void => {
        for (const node of nodes) {
          if (
            node.type === 'circuit' &&
            typeof node.voltageV === 'number' &&
            typeof node.phases === 'number'
          ) {
            for (const station of node.stations) {
              stationCircuits.set(station.id, { voltageV: node.voltageV, phases: node.phases });
            }
          }
          walkCircuits(node.children);
        }
      };
      walkCircuits(shownHierarchy);
      // The live allocation decides Over Limit and May Exceed Limit (`unboundBreaches`).
      const limitStatuses = enabled
        ? siteStationLimitStatuses({
            allocation: {
              status,
              hierarchy,
              reservedKw,
              allocations,
              heldStations,
              raiseHeldBeside,
              unboundBreaches,
            },
            appliedAllocations: config.appliedAllocations,
            nowMs,
          })
        : new Map<string, StationLimitIssue[]>();
      const evseTimes = await evseLimitTimes(
        id,
        status.stations.map((s) => s.stationId),
      );
      return {
        config:
          config != null
            ? {
                strategy,
                isEnabled: config.isEnabled,
                departureBufferMinutes: config.departureBufferMinutes,
              }
            : null,
        hierarchy: annotateHierarchy(
          shownHierarchy,
          connected,
          await circuitRotations(id),
          await siteUnmanagedLoads(id),
          delegatedPanels,
        ),
        stations: status.stations.map((s) => {
          const allocatedLimitKw = allocationMap.get(s.id) ?? null;
          const limitAppliedAt = toIsoOrNull(config?.appliedAt ?? null);
          const circuit = stationCircuits.get(s.id);
          const stationEntry = appliedEntries.get(s.id);
          const stationLimitView =
            stationEntry != null ? stationLimitRecordView(stationEntry) : null;
          const stationLimit =
            enabled &&
            allocatedLimitKw != null &&
            (s.limitMethod == null || s.limitMethod === 'station_max') &&
            circuit != null
              ? {
                  allocatedKw: allocatedLimitKw,
                  limitA:
                    s.rateUnit === 'A'
                      ? limitInUnit(allocatedLimitKw * 1000, {
                          rateUnit: s.rateUnit,
                          voltageV: circuit.voltageV,
                          phases: circuit.phases,
                        })
                      : null,
                  rateUnit: s.rateUnit,
                  status:
                    stationLimitView?.kind === 'station_limit'
                      ? (stationLimitView.records[0]?.status ?? 'unknown')
                      : 'unknown',
                  profileId: s.profileId,
                  profile: buildLoadManagementProfile(allocatedLimitKw * 1000, nowDate, {
                    rateUnit: s.rateUnit,
                    voltageV: circuit.voltageV,
                    phases: circuit.phases,
                    profileId: s.profileId,
                  }),
                  limitAt: limitAppliedAt,
                  voltageV: circuit.voltageV,
                  phases: circuit.phases,
                }
              : null;
          const parts = connectedParts.get(s.id);
          const awaitingReading = new Set(
            enabled ? evsesAwaitingReading(appliedEntries.get(s.id)) : [],
          );
          return {
            id: s.id,
            stationId: s.stationId,
            chargingKind: stationKinds.get(s.id) ?? 'ac',
            limitAppliedAt,
            currentDrawKw: s.currentDrawKw,
            maxPowerKw: s.maxPowerKw,
            stationMaxKw: connected.get(s.id) ?? s.maxPowerKw,
            maxPowerParts:
              parts == null
                ? null
                : {
                    evses: parts.evses.map((e) => ({
                      evseNumber: e.evseNumber,
                      unitId: e.unitId,
                      kw: e.kw,
                    })),
                    units: parts.units,
                  },
            allocatedLimitKw,
            allocationLimitedBy: allocatedLimitKw != null ? (limitedBy.get(s.id) ?? null) : null,
            stationLimit,
            limitRecords:
              enabled && stationLimitView != null
                ? { kind: stationLimitView.kind, records: stationLimitView.records }
                : null,
            limitReserved: reservedIds.has(s.id),
            loadPriority: s.loadPriority,
            loadMinPowerKw:
              (s.configuredMinPowerKw ?? s.minPowerKw) > 0
                ? (s.configuredMinPowerKw ?? s.minPowerKw)
                : null,
            minPowerApplies: s.hasDcEvse === true,
            rateUnit: s.rateUnit,
            isOnline: s.isOnline,
            hasActiveSession: s.hasActiveSession,
            balancingMode: s.balancingMode ?? 'station',
            effectiveBalancingMode: effectiveBalancingMode(managedById.get(s.id) ?? s),
            loadLimitMethod: s.limitMethod ?? null,
            provenRateUnits: s.provenRateUnits ?? [],
            limitCheckStatus: limitCheckStatuses.get(s.id) ?? 'not_checked',
            limitCheckPassedMethod: limitCheckPassedMethods.get(s.id) ?? null,
            limitRefusalBackoff: enabled && stationRetryInBackoff(appliedEntries.get(s.id), nowMs),
            ocppProtocol: s.ocppProtocol ?? null,
            unitBoxBudgets: (s.unitBudgets ?? []).length > 0,
            usesUnits: s.usesUnits === true,
            limitStatus: limitStatuses.get(s.id) ?? [],
            evseLimits: [
              ...(enabled ? (evseLimits.get(s.id) ?? []) : []).map((l) => {
                const record = appliedEntries
                  .get(s.id)
                  ?.evses?.find((x) => x.sessionId === l.sessionId);
                return {
                  evseNumber: l.evseNumber,
                  unitId: l.unitId,
                  kind: l.kind,
                  limitA: l.limitA,
                  limitKw: l.limitKw,
                  phases: l.phases,
                  reason: l.reason,
                  paused: l.paused,
                  phaseSwitchingSupported:
                    (s.sessions ?? []).find((x) => x.sessionId === l.sessionId)?.phaseSwitching ===
                    true,
                  phaseToUse: l.phaseToUse ?? null,
                  ...(showSessions ? { sessionId: l.sessionId } : {}),
                  idle: false,
                  awaitingReading: awaitingReading.has(l.evseNumber),
                  limitAt: evseTimes.get(s.stationId)?.get(l.evseNumber) ?? null,
                  // The TxProfile id hashes the transaction id, so it stays behind
                  // the session gate like sessionId: inverting the hash would leak it.
                  profileId:
                    !showSessions || record == null
                      ? null
                      : chargingNeedsProfileId(s.stationId, l.transactionId),
                  profile:
                    !showSessions || record == null
                      ? null
                      : buildEvseLimitProfile(s.stationId, l, s.rateUnit, nowDate),
                };
              }),
              ...idleEvseDefaults(
                s.profileId,
                enabled ? appliedEntries.get(s.id) : undefined,
                enabled ? (evseLimits.get(s.id) ?? []) : [],
                evseTimes.get(s.stationId) ?? new Map(),
                nowDate,
                enabled ? (s.sessions ?? []) : [],
                new Map(
                  (evseDefaults.get(s.id) ?? []).flatMap((d) =>
                    d.reason != null ? [[d.evseNumber, d.reason] as const] : [],
                  ),
                ),
                showSessions,
                awaitingReading,
              ),
            ],
            ...(liveNames != null
              ? {
                  sessions: liveSessions(
                    s.sessions ?? [],
                    // A car the depot plan holds at 0 A waits for its slot; it is not paused.
                    new Set(
                      (appliedEntries.get(s.id)?.pauses ?? [])
                        .filter((pz) => pz.plan !== true)
                        .map((pz) => pz.sessionId),
                    ),
                    liveNames,
                    liveShow,
                  ),
                }
              : {}),
            ...(showPricing
              ? {
                  tariffLimitsNotEnforced:
                    !managedIds.has(s.id) &&
                    (s.sessions ?? []).some((x) => x.kind === 'ac' && x.tariffMaxCurrentA != null),
                }
              : {}),
          };
        }),
        unboundBreach: unboundBreachView(
          enabled ? parseUnboundBreach(config.unboundBreach) : null,
          new Map(status.stations.map((s) => [s.id, s.stationId])),
          (stationDbId) => [
            ...(status.stations.find((s) => s.id === stationDbId)?.foreignProfile === true
              ? [{ evseNumber: null, reason: 'foreign_profile' as const }]
              : []),
            ...unboundLimitReasons(appliedEntries.get(stationDbId)),
          ],
        ),
        simulatedEnergyAssetsAllowed: apiConfig.ENERGY_ASSETS_ALLOW_SIMULATED,
      };
    },
  );

  // PUT /sites/:id/load-management
  app.put(
    '/sites/:id/load-management',
    {
      onRequest: [authorize('loadManagement:write')],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Create or update load management config for a site',
        description:
          'Upserts the site-level load management config (strategy, isEnabled, departureBufferMinutes). Toggling isEnabled=true causes the 10-second control loop to start dispatching SetChargingProfile to stations on the next tick. Power limits live on panels and circuits, not on this row. Switching to departure_aware while the fleetCharging.enabled setting is off answers 400 FLEET_CHARGING_DISABLED; a site already on it keeps it.',
        operationId: 'upsertSiteLoadManagement',
        security: [{ bearerAuth: [] }],
        body: zodSchema(putBody),
        response: {
          200: itemResponse(siteLoadManagementRecord),
          201: itemResponse(siteLoadManagementRecord),
          400: errorWith('Validation error or fleet charging off', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.FLEET_CHARGING_DISABLED,
          ]),
          404: errorWith('Site not found', [ERROR_CODES.SITE_NOT_FOUND]),
          409: errorWith('Strategy not supported with a local controller', [
            ERROR_CODES.LOCAL_CONTROLLER_STRATEGY_UNSUPPORTED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as z.infer<typeof putBody>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [existing] = await db
        .select()
        .from(siteLoadManagement)
        .where(eq(siteLoadManagement.siteId, id));

      // Only the switch to Departure Aware waits for the setting: a site already
      // on it keeps saving its other fields.
      if (
        body.strategy === 'departure_aware' &&
        existing?.strategy !== 'departure_aware' &&
        !(await isFleetChargingEnabled())
      ) {
        await reply.status(400).send(FLEET_CHARGING_DISABLED);
        return;
      }
      if (existing != null) {
        // A config change makes the next cycle send every limit again. The
        // station records stay (what a station may hold does not change with a
        // save), written under the site row lock so a reply or a cycle claim
        // in between is kept. Turned off, the limits are removed from the
        // site's stations (a profile stays on a station until cleared and would
        // cap it forever) and every record becomes unknown.
        const turnsOff = existing.isEnabled && !body.isEnabled;
        const updated = await db.transaction(async (tx) => {
          // A site with a panel delegated to a local controller keeps Equal
          // Share or station priority (local controller plan D6), checked
          // under the site row lock the delegation takes.
          if (body.strategy !== existing.strategy) {
            await lockSiteAndAssertStrategy(tx, id, body.strategy);
          }
          const [locked] = await tx
            .select({ appliedAllocations: siteLoadManagement.appliedAllocations })
            .from(siteLoadManagement)
            .where(eq(siteLoadManagement.siteId, id))
            .for('update');
          const [row] = await tx
            .update(siteLoadManagement)
            .set({
              strategy: body.strategy,
              isEnabled: body.isEnabled,
              ...(body.departureBufferMinutes !== undefined
                ? { departureBufferMinutes: body.departureBufferMinutes }
                : {}),
              appliedAllocations: entriesAfterConfigSave(locked?.appliedAllocations ?? null, {
                turnsOff,
              }),
              appliedAt: null,
              updatedAt: new Date(),
            })
            .where(eq(siteLoadManagement.siteId, id))
            .returning();
          return row;
        });
        if (turnsOff) {
          const assigned = await db
            .select({ stationId: chargingStations.stationId })
            .from(chargingStations)
            .where(
              and(
                eq(chargingStations.siteId, id),
                isNotNull(chargingStations.circuitId),
                // Load management never manages a conformance test station.
                isOperatorStation(),
              ),
            );
          const previous = parseAppliedAllocations(existing.appliedAllocations) ?? [];
          await clearLoadManagementProfiles(
            [...assigned.map((s) => s.stationId), ...previous.map((a) => a.stationId)],
            request.log,
          );
          // The depot plan TxProfiles go too: no cycle runs for the site any more.
          await clearPlanProfilesOnDisable(id, request.log);
        }
        const change = changedFields(
          {
            strategy: existing.strategy,
            isEnabled: existing.isEnabled,
            departureBufferMinutes: existing.departureBufferMinutes,
          },
          {
            strategy: body.strategy,
            isEnabled: body.isEnabled,
            departureBufferMinutes: body.departureBufferMinutes ?? existing.departureBufferMinutes,
          },
        );
        if (Object.keys(change.after).length > 0) {
          await writeSiteLoadManagementAudit(request, id, {
            ...change,
            notes: 'load management configuration updated',
          });
        }
        return toConfigRecord(updated);
      }

      const created = await db.transaction(async (tx) => {
        await lockSiteAndAssertStrategy(tx, id, body.strategy);
        const [row] = await tx
          .insert(siteLoadManagement)
          .values({
            siteId: id,
            strategy: body.strategy,
            isEnabled: body.isEnabled,
            ...(body.departureBufferMinutes !== undefined
              ? { departureBufferMinutes: body.departureBufferMinutes }
              : {}),
          })
          .returning();
        return row;
      });

      await writeSiteLoadManagementAudit(request, id, {
        before: null,
        after: {
          strategy: body.strategy,
          isEnabled: body.isEnabled,
          departureBufferMinutes: created?.departureBufferMinutes ?? null,
        },
        notes: 'load management configuration created',
      });

      return reply.status(201).send(toConfigRecord(created));
    },
  );

  loadManagementChargingPlanRoutes(app);
  loadManagementStationRoutes(app);
  loadManagementHistoryRoutes(app);
}
