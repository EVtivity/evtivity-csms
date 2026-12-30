// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  lockSiteAndAssertStrategy,
  lockSiteForSettings,
} from '../lib/local-controller-strategy.js';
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
  readUnitsWithoutRatings,
} from '@evtivity/database';
import {
  effectiveBalancingMode,
  pauseHeldUntilMs,
} from '@evtivity/load-rules/load-management-rules';
import {
  stationLimitCheckPassedMethods,
  stationLimitMethodStatuses,
} from '@evtivity/services/station-limit-check.service';
import { stationRetryInBackoff } from '@evtivity/load-rules/load-limit-backoff';
import { heldByForeignProfile } from '@evtivity/load-rules/load-limit-reservations';
import { LOAD_ALLOCATION_STRATEGIES } from '@evtivity/lib';
import { chargingNeedsProfileId } from '@evtivity/load-rules/charging-profile-ids';
import type { LoadAllocationReason } from '@evtivity/load-rules/load-allocation-reasons';
import type { StationLimitIssue } from '@evtivity/load-rules/station-limit-status';
import { refuseUnmeantFields, zodSchema } from '../lib/zod-schema.js';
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
import { stationRates } from '@evtivity/load-rules/load-management-allocate';
import { swappableRejectedUnits } from '@evtivity/load-rules/load-management-rate-units';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { buildEvseLimitProfile } from '@evtivity/load-rules/evse-limit-profiles';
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
  shownChargingKind,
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

const KEPT = 'Left out keeps the stored value';

// Every field may be left out: a save changes only what it names, so it never puts
// back what somebody else changed meanwhile.
const putBody = z.object({
  strategy: z
    .enum(LOAD_ALLOCATION_STRATEGIES)
    .optional()
    .describe(
      `Load distribution strategy. departure_aware plans charging by each fleet vehicle departure and needs the fleetCharging.enabled setting (400 FLEET_CHARGING_DISABLED while it is off). ${KEPT} (equal_share on a new configuration)`,
    ),
  isEnabled: z
    .boolean()
    .optional()
    .describe(
      `Whether load management is active for this site. ${KEPT} (off on a new configuration)`,
    ),
  departureBufferMinutes: z
    .number()
    .int()
    .min(0)
    .max(180)
    .optional()
    .describe(
      `Minutes before a departure the depot plan aims to finish (0 to 180, default 30). ${KEPT}`,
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
        waitingSessionIds,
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
      const waitingSessions = new Set(enabled ? waitingSessionIds : []);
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
      const { connected, parts: connectedParts } = await connectedKwByStation(shownHierarchy);
      // The unit, voltage and phases the cycle sends each station limit with.
      const sentRates = stationRates(
        shownHierarchy,
        swappableRejectedUnits(
          [...appliedEntries.values()],
          new Map(status.stations.map((s) => [s.id, s])),
        ),
      );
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
          const rate = sentRates.get(s.id);
          const stationEntry = appliedEntries.get(s.id);
          const stationLimitView =
            stationEntry != null ? stationLimitRecordView(stationEntry) : null;
          const stationLimit =
            enabled &&
            allocatedLimitKw != null &&
            (s.limitMethod == null || s.limitMethod === 'station_max') &&
            rate != null
              ? {
                  allocatedKw: allocatedLimitKw,
                  limitA: rate.rateUnit === 'A' ? limitInUnit(allocatedLimitKw * 1000, rate) : null,
                  rateUnit: rate.rateUnit,
                  status:
                    stationLimitView?.kind === 'station_limit'
                      ? (stationLimitView.records[0]?.status ?? 'unknown')
                      : 'unknown',
                  profileId: s.profileId,
                  profile: buildLoadManagementProfile(allocatedLimitKw * 1000, nowDate, rate),
                  limitAt: limitAppliedAt,
                  voltageV: rate.voltageV,
                  phases: rate.phases,
                }
              : null;
          const parts = connectedParts.get(s.id);
          const awaitingReading = new Set(
            enabled ? evsesAwaitingReading(appliedEntries.get(s.id)) : [],
          );
          return {
            id: s.id,
            stationId: s.stationId,
            circuitId: s.circuitId,
            chargingKind: shownChargingKind(s),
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
                    new Map(
                      (appliedEntries.get(s.id)?.pauses ?? [])
                        .filter((pz) => pz.plan !== true)
                        .map((pz) => [pz.sessionId, pauseHeldUntilMs(pz, nowMs)]),
                    ),
                    waitingSessions,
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
            ...(heldByForeignProfile(status.stations.find((s) => s.id === stationDbId) ?? {})
              ? [{ evseNumber: null, reason: 'foreign_profile' as const }]
              : []),
            ...unboundLimitReasons(appliedEntries.get(stationDbId)),
          ],
        ),
        unitsWithoutRatings: await readUnitsWithoutRatings(status.stations.map((s) => s.id)),
        simulatedEnergyAssetsAllowed: apiConfig.ENERGY_ASSETS_ALLOW_SIMULATED,
      };
    },
  );

  // PUT /sites/:id/load-management
  app.put(
    '/sites/:id/load-management',
    {
      onRequest: [authorize('loadManagement:write')],
      preValidation: [refuseUnmeantFields(putBody)],
      onResponse: [replanSiteAfterWrite('load_management_changed', 'id')],
      schema: {
        tags: ['Load Management'],
        summary: 'Create or update load management config for a site',
        description:
          'Upserts the site-level load management config (strategy, isEnabled, departureBufferMinutes). A field left out keeps its stored value, so two people who change different fields keep both changes; a save without a field changes no stored value and sends the limits again. A site without a configuration gets one from any save, also from one without a field: equal_share and off, apart from the fields sent. Toggling isEnabled=true causes the 10-second control loop to start dispatching SetChargingProfile to stations on the next tick. Power limits live on panels and circuits, not on this row. Switching to departure_aware while the fleetCharging.enabled setting is off answers 400 FLEET_CHARGING_DISABLED; a site already on it keeps it.',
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

      const fleetChargingOn =
        body.strategy !== 'departure_aware' || (await isFleetChargingEnabled());

      // The row is read under the lock that covers its write, so a field left
      // out keeps what another save stored a moment before. The site row comes
      // first, the lock a delegation and a first save take.
      const outcome = await db.transaction(async (tx) => {
        if (!(await lockSiteForSettings(tx, id))) return { kind: 'not_found' as const };
        const [existing] = await tx
          .select()
          .from(siteLoadManagement)
          .where(eq(siteLoadManagement.siteId, id))
          .for('update');
        const strategy = body.strategy ?? existing?.strategy ?? 'equal_share';
        const isEnabled = body.isEnabled ?? existing?.isEnabled ?? false;
        if (strategy !== existing?.strategy) {
          // Only the switch to Departure Aware waits for the setting: a site
          // already on it keeps saving its other fields.
          if (!fleetChargingOn) return { kind: 'fleet_charging_off' as const };
          // A site with a panel delegated to a local controller keeps Equal
          // Share or station priority (local controller plan D6), checked
          // under the site row lock the delegation takes.
          await lockSiteAndAssertStrategy(tx, id, strategy);
        }
        const values = {
          strategy,
          isEnabled,
          ...(body.departureBufferMinutes !== undefined
            ? { departureBufferMinutes: body.departureBufferMinutes }
            : {}),
        };
        if (existing == null) {
          const [created] = await tx
            .insert(siteLoadManagement)
            .values({ siteId: id, ...values })
            .returning();
          return { kind: 'created' as const, row: created };
        }
        // A config change makes the next cycle send every limit again. The
        // station records stay (what a station may hold does not change with a
        // save), written under the site row lock so a reply or a cycle claim
        // in between is kept. Turned off, the limits are removed from the
        // site's stations (a profile stays on a station until cleared and would
        // cap it forever) and every record becomes unknown.
        const turnsOff = existing.isEnabled && !isEnabled;
        const [row] = await tx
          .update(siteLoadManagement)
          .set({
            ...values,
            appliedAllocations: entriesAfterConfigSave(existing.appliedAllocations, { turnsOff }),
            appliedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(siteLoadManagement.siteId, id))
          .returning();
        return { kind: 'updated' as const, row, existing, turnsOff };
      });

      if (outcome.kind === 'not_found') {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }
      if (outcome.kind === 'fleet_charging_off') {
        await reply.status(400).send(FLEET_CHARGING_DISABLED);
        return;
      }
      const { row } = outcome;
      const auditValues = (stored: typeof row) => ({
        strategy: stored?.strategy,
        isEnabled: stored?.isEnabled,
        departureBufferMinutes: stored?.departureBufferMinutes,
      });
      if (outcome.kind === 'created') {
        await writeSiteLoadManagementAudit(request, id, {
          before: null,
          after: auditValues(row),
          notes: 'load management configuration created',
        });
        return reply.status(201).send(toConfigRecord(row));
      }

      const { existing, turnsOff } = outcome;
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
      const change = changedFields(auditValues(existing), auditValues(row));
      if (Object.keys(change.after).length > 0) {
        await writeSiteLoadManagementAudit(request, id, {
          ...change,
          notes: 'load management configuration updated',
        });
      }
      return toConfigRecord(row);
    },
  );

  loadManagementChargingPlanRoutes(app);
  loadManagementStationRoutes(app);
  loadManagementHistoryRoutes(app);
}
