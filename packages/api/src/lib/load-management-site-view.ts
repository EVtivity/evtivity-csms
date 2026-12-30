// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { eq, and, inArray, isNotNull, isNull } from 'drizzle-orm';
import {
  db,
  connectors,
  evses,
  loadAllocationLog,
  loadAllocationEntries,
  circuits as circuitsTable,
  panels as panelsTable,
  unmanagedLoads as unmanagedLoadsTable,
  parseUnboundBreach,
} from '@evtivity/database';
import { LOAD_ALLOCATION_STRATEGIES, LOAD_LIMIT_METHODS } from '@evtivity/lib';
import { LOAD_ALLOCATION_REASONS } from '@evtivity/load-rules/load-allocation-reasons';
import {
  STATION_LIMIT_SEVERITIES,
  STATION_LIMIT_STATES,
} from '@evtivity/load-rules/station-limit-status';
import { loadManagementDefaultProfileId } from '@evtivity/load-rules/charging-profile-ids';
import {
  measuredPhaseLoad,
  nodeCapacityKw,
  ownFixedKw,
} from '@evtivity/load-rules/load-management-rules';
import { evseDefaultViews, type UnboundLimitReason } from '@evtivity/load-rules/load-limit-views';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { type AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { buildEvseDefaultProfile } from '@evtivity/load-rules/evse-limit-profiles';
import { hasKnownAcEvse } from '@evtivity/load-rules/load-management-rate-units';
import {
  stationConnectedParts,
  type StationConnectedParts,
} from '@evtivity/services/load-management-site-status';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/load-rules/load-management-model';
import { continuousLoadItem } from './continuous-load-schema.js';
import { config as apiConfig } from './config.js';
import { computeSiteAllocation } from '@evtivity/services/load-management-site-allocation';
import type { LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';

// The site load management view of GET /v1/sites/:id/load-management: the reply
// schemas, the hierarchy annotations and the station items.

const hierarchyStationSchema = z
  .object({
    id: z.string().describe('Station database ID'),
    stationId: z.string().describe('Human-readable OCPP station ID'),
    currentDrawKw: z.number().describe('Current power draw in kW'),
    allocatedLimitKw: z.number().nullable().describe('Allocated power limit in kW'),
    maxPowerKw: z.number().describe('Maximum power capability in kW'),
    isOnline: z.boolean().describe('Whether the station is online'),
    hasActiveSession: z.boolean().describe('Whether the station has an active charging session'),
  })
  .loose();

const hierarchyCircuitSchema = z
  .object({
    id: z.string().describe('Circuit ID'),
    name: z.string().describe('Circuit name'),
    maxContinuousKw: z.number().describe('Maximum continuous power capacity in kW'),
    totalConnectedKw: z
      .number()
      .describe('Sum of the connected station capacity on this circuit in kW'),
    continuousLoad: continuousLoadItem.nullable(),
    currentDrawKw: z.number().describe('Current power draw in kW'),
    availableKw: z.number().describe('Available power capacity in kW'),
    voltageV: z
      .number()
      .int()
      .nullable()
      .describe('Circuit voltage in volts; null uses the panel voltage'),
    phaseRotation: z
      .string()
      .nullable()
      .describe(
        'Wiring of the stations to the panel phases set by the operator (RST, RTS, SRT, STR, TRS, TSR); null uses the rotation the stations report',
      ),
    stations: z.array(hierarchyStationSchema).describe('Stations attached to this circuit'),
    unmanagedLoads: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Unmanaged loads on this circuit'),
  })
  .loose();

// Mirrors the shape annotateHierarchy() emits: panels carry `circuits` and
// `childPanels`, never `stations`/`children`. A mismatch here makes
// fast-json-stringify reject the response (500) for any site with panels.
// Route schemas are inlined JSON Schema without $ref, which cannot express
// recursion, so a sub-panel is an open object with the same fields.
const hierarchyNodeSchema = z
  .object({
    type: z
      .enum(['panel', 'circuit', 'transformer'])
      .describe(
        'Hierarchy node type: a transformer is a service transformer above the top-level panels that name it, or a step-down transformer between a panel and its sub-panels',
      ),
    id: z.string().describe('Node ID'),
    name: z.string().describe('Node name'),
    localController: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Panels: the OCPP id of the local controller the panel is delegated to (it shares the power below it); null when the CSMS manages it',
      ),
    maxContinuousKw: z.number().describe('Maximum continuous power capacity in kW'),
    continuousLoad: continuousLoadItem
      .nullable()
      .describe('Panels: the Continuous Load (%) of the capacity; null for a transformer'),
    safetyMarginKw: z.number().describe('Safety margin reserved from capacity in kW'),
    unmanagedLoadKw: z.number().describe('Unmanaged load drawing from this node in kW'),
    currentDrawKw: z.number().describe('Current power draw in kW'),
    availableKw: z.number().describe('Available power capacity in kW'),
    capacityKw: z
      .number()
      .describe(
        'Usable capacity in kW as the allocation counts it: maxContinuousKw less safetyMarginKw, plus supplyCreditKw up to what the circuits and sub-panels below can carry',
      ),
    ownFixedKw: z
      .number()
      .describe(
        'Fixed load of the node itself in kW (its unmanaged loads, battery grid charging and reserved local generation); currentDrawKw is this plus the draw of every circuit and sub-panel below',
      ),
    utilization: z.number().describe('Utilization ratio (0 to 1)'),
    totalConnectedKw: z.number().describe('Sum of connected station capacity in kW'),
    phaseConnections: z
      .string()
      .nullable()
      .describe(
        'Phases of the three-phase parent panel that feed this single-phase sub-panel; null when unknown',
      ),
    circuits: z.array(hierarchyCircuitSchema).describe('Circuits on this panel'),
    childPanels: z
      .array(z.record(z.string(), z.unknown()))
      .describe(
        'Nested sub-panels, each with the fields of this node, its own childPanels included',
      ),
    unmanagedLoads: z
      .array(z.record(z.string(), z.unknown()))
      .describe('Unmanaged loads on this panel'),
  })
  .loose();

const evseLimitItem = z
  .object({
    evseNumber: z.number().int().describe('OCPP EVSE number'),
    unitId: z.string().nullable().describe('Station unit of the EVSE, or null'),
    kind: z.enum(['ac', 'dc']).describe('Charging kind of the session'),
    limitA: z.number().nullable().describe('AC limit in A per phase (0.1 A steps); null for DC'),
    limitKw: z.number().describe('Limit in kW'),
    phases: z.number().int().nullable().describe('Phases the AC limit counts; null for DC'),
    reason: z
      .string()
      .describe(
        'What set the limit: tariff_limit, connector_max, station_share, unit_budget, depot_plan, measured_draw or ac_min_pause; evse_default for an idle EVSE on EVSE Default Limits',
      ),
    paused: z.boolean().describe('True when the AC EVSE is paused at 0 A (below 6 A)'),
    phaseSwitchingSupported: z
      .boolean()
      .describe(
        'True when the EVSE reports SmartChargingCtrlr.ACPhaseSwitchingSupported true (OCPP 2.0.1 and 2.1 only): it can move a single-phase car to the phase load management names',
      ),
    phaseToUse: z
      .number()
      .int()
      .nullable()
      .describe(
        'The EVSE phase (1 to 3) the single-phase car is sent to charge on (phaseToUse of the TxProfile); null when none is sent',
      ),
    sessionId: z
      .string()
      .optional()
      .describe('Charging session of the EVSE; only with sessions:read'),
    idle: z
      .boolean()
      .describe(
        'True for an EVSE without a session on a station on EVSE Default Limits: the limit is its current default (TxDefaultProfile). A charging EVSE of such a station is false, with the reason that held its default',
      ),
    limitAt: z
      .string()
      .nullable()
      .describe('When this EVSE limit was last sent (ISO 8601); null when none is recorded'),
    profileId: z
      .number()
      .int()
      .nullable()
      .describe(
        'The profile id load management uses for this limit (TxProfile or TxDefaultProfile); null when the station has no stored limit',
      ),
    profile: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        'The SetChargingProfile load management sends for this limit; null when the station has no stored limit',
      ),
    rateUnit: z
      .enum(['A', 'W'])
      .optional()
      .describe('Rate unit the EVSE default is sent in; only on an idle EVSE'),
    awaitingReading: z
      .boolean()
      .describe(
        'True when load management lowered this EVSE limit and waits for a meter reading taken after the station accepted it that shows the car follows it; until then the EVSE counts at its earlier limit',
      ),
  })
  .loose();

/** One issue of a station limit (`stationLimitStatus`). */
const stationLimitIssueItem = z
  .object({
    state: z
      .enum(STATION_LIMIT_STATES)
      .describe(
        'over_limit (the station is in the recorded breach), above_limit (the station accepted its limit but its measured draw stays above it), refused_retrying, no_reply_retrying, session_stop_refused, other_limit_found (a charging profile set outside load management), offline_power_kept, waiting_for_reply, waiting_for_reading (a lowered EVSE limit no meter reading proves yet), raise_waiting (a higher limit waits for a reading from other stations) or held_for_limit_check',
      ),
    severity: z.enum(STATION_LIMIT_SEVERITIES).describe('error, warning or neutral'),
    stations: z
      .array(z.string())
      .optional()
      .describe('raise_waiting: the OCPP ids of the stations whose reading it waits for'),
    evseNumbers: z
      .array(z.number().int())
      .optional()
      .describe(
        'waiting_for_reading: the EVSEs whose lowered limit no reading proves yet; above_limit: the EVSEs that draw above their own limit (absent: the station draws above the station limit)',
      ),
    cause: z
      .enum(['limit_reset'])
      .optional()
      .describe(
        'waiting_for_reply: limit_reset when the limit was reset (the station rebooted, its limit was cleared, or settings changed)',
      ),
  })
  .loose();

/** One charging session of a station, for the Station Live View. */
const liveSessionItem = z
  .object({
    sessionId: z.string().describe('Charging session id'),
    evseNumber: z.number().int().describe('EVSE number at the station'),
    startedAt: z.string().describe('When the session started, ISO 8601'),
    drawKw: z
      .number()
      .nullable()
      .describe("The EVSE's latest measured draw in kW; null without a reading"),
    paused: z
      .boolean()
      .describe('Load management holds the session at 0 A (0 W on DC) because the cars do not fit'),
    waiting: z
      .boolean()
      .describe(
        'The session is held at 0 A (0 W on DC) until the stations on its supply confirm the limits sent to them; false for a paused session',
      ),
    pauseHeldUntil: z
      .string()
      .nullable()
      .describe(
        'Until when the pause holds even when there is room again (15 minutes from its start, ISO 8601), sooner when another session on the same supply ends; null when it lifts as soon as the car fits, and for a session that is not paused',
      ),
    tariff: z
      .object({
        id: z.string().describe('Tariff id'),
        name: z.string().describe('Tariff name'),
        loadPriority: z
          .number()
          .int()
          .describe('Tariff load priority in force, 1 (lowest) to 10 (highest)'),
        maxCurrentA: z
          .number()
          .nullable()
          .describe('Tariff current limit in force, A per phase; null for none'),
      })
      .nullable()
      .optional()
      .describe('The tariff the session charges at; null without one. Only with pricing:read'),
    driver: z
      .object({
        id: z.string().describe('Driver id'),
        name: z
          .string()
          .nullable()
          .describe("The driver's first and last name; null without a name"),
      })
      .nullable()
      .optional()
      .describe('The driver of the session; null without one. Only with drivers:read'),
  })
  .loose();

const loadStationItem = z
  .object({
    id: z.string().describe('Station identifier'),
    stationId: z.string().describe('OCPP station ID'),
    circuitId: z
      .string()
      .nullable()
      .describe(
        'Circuit the station is on; null when it is on none, so load management does not limit it',
      ),
    chargingKind: z
      .enum(['ac', 'dc'])
      .nullable()
      .describe(
        'Charging kind of the station, from its in-service connectors; null while no connector has a type',
      ),
    limitAppliedAt: z
      .string()
      .nullable()
      .describe(
        'When the applied limits were last sent to the station (ISO 8601); null before the first cycle',
      ),
    stationLimit: z
      .object({
        allocatedKw: z.number().describe('The station limit, in kW'),
        limitA: z
          .number()
          .nullable()
          .describe('The station limit in A when it goes out as current; null otherwise'),
        rateUnit: z.enum(['A', 'W']).describe('Rate unit the station limit goes out in'),
        status: z
          .enum(['accepted', 'awaiting', 'refused', 'lost', 'unknown'])
          .describe(
            'What the station limit record holds: in force, pending, refused, unanswered or unknown',
          ),
        profileId: z.number().int().describe('Charging profile id of the station limit'),
        profile: z.record(z.string(), z.unknown()).describe('The SetChargingProfile sent'),
        limitAt: z.string().nullable().describe('When the limit was last sent (ISO 8601)'),
        voltageV: z.number().describe('Circuit voltage the limit in A is converted with, V'),
        phases: z.number().int().describe('Phases the limit in A is converted with'),
      })
      .nullable()
      .describe(
        'The station limit load management holds the station to; null on EVSE Default Limits or while unmanaged',
      ),
    limitRecords: z
      .object({
        kind: z
          .enum(['station_limit', 'evse_defaults'])
          .describe('How the records hold the station: one station limit, or one default per EVSE'),
        records: z
          .array(
            z.object({
              evseNumber: z
                .number()
                .int()
                .describe('EVSE number of the record; 0 for the station limit'),
              status: z
                .enum(['accepted', 'awaiting', 'refused', 'lost', 'unknown'])
                .describe('In force, waiting for the reply, refused, unanswered or unknown'),
            }),
          )
          .describe('The state of each limit record load management holds for the station'),
      })
      .nullable()
      .describe(
        'The limit records of the station and the state of each reply; null while load management sends the station nothing',
      ),
    currentDrawKw: z.number().describe('Current power draw in kW'),
    maxPowerKw: z
      .number()
      .describe('Sum of the highest connector rating of each EVSE in kW; 0 while one is unrated'),
    stationMaxKw: z
      .number()
      .describe(
        'The most the station can draw as load management counts it, in kW: the highest connector rating of each EVSE, the EVSEs of a unit with a load budget held to 80 percent of it (100 percent when rated for continuous load); 0 while an EVSE has no rating',
      ),
    maxPowerParts: z
      .object({
        evses: z
          .array(
            z
              .object({
                evseNumber: z.number().int().nullable().describe('OCPP EVSE number'),
                unitId: z.string().nullable().describe('Station unit of the EVSE, or null'),
                kw: z
                  .number()
                  .nullable()
                  .describe('Highest connector rating of the EVSE in kW; null when unrated'),
              })
              .loose(),
          )
          .describe('Each EVSE at its highest connector rating'),
        units: z
          .array(
            z
              .object({
                unitId: z.string().describe('Station unit with a load budget'),
                evseKw: z.number().describe('Summed ratings of its EVSEs in kW'),
                capKw: z
                  .number()
                  .nullable()
                  .describe('Continuous limit of its budget in kW; null when it cannot be told'),
                unitName: z.string().nullable().describe('Name of the unit'),
                kind: z.enum(['ac', 'dc']).describe('Kind of the budget'),
                ratingA: z
                  .number()
                  .nullable()
                  .describe('Fuse rating of an AC budget, A per phase; null for DC'),
                ratingKw: z.number().nullable().describe('Power rating of a DC budget, kW'),
                continuousFactor: z
                  .number()
                  .describe(
                    'Share of the rating a continuous load may use: the Continuous Load (%) as a factor',
                  ),
                continuousPercent: z
                  .number()
                  .int()
                  .describe('Continuous Load (%) of the box, 50 to 100'),
                continuousSource: z
                  .enum(['set', 'country'])
                  .describe(
                    'set: the value set on the box; country: the default of the site country',
                  ),
                voltageV: z
                  .number()
                  .nullable()
                  .describe('Circuit voltage of an AC cap, V; null for DC'),
                phaseFactor: z
                  .number()
                  .nullable()
                  .describe('Phase factor of an AC cap (1, √3 or 3); null for DC'),
              })
              .loose(),
          )
          .describe('Each unit with a load budget, its EVSEs held to the lower of the two'),
      })
      .loose()
      .nullable()
      .describe(
        'The parts stationMaxKw adds up, for the calculation the CSMS shows; null when the station has no connector rows',
      ),
    allocatedLimitKw: z
      .number()
      .nullable()
      .describe('Allocated power limit in kW (null when unmanaged)'),
    limitReserved: z
      .boolean()
      .describe(
        'True when allocatedLimitKw is power load management keeps for the station (offline with an active session, or its last limit not confirmed) as a fixed load, not a limit sent to it',
      ),
    allocationLimitedBy: z
      .enum(LOAD_ALLOCATION_REASONS)
      .nullable()
      .describe(
        'What held allocatedLimitKw (circuit_limit, panel_limit, transformer_limit, station_share, station_max, unit_budget, tariff_limit, reserved, idle and so on); null when unmanaged or not known',
      ),
    loadPriority: z.number().describe('Load priority from 1 (lowest) to 10 (highest)'),
    loadMinPowerKw: z
      .number()
      .nullable()
      .describe(
        'Minimum power in kW of a DC charging session at this station, or null for none. It applies to DC EVSEs only.',
      ),
    minPowerApplies: z
      .boolean()
      .describe(
        'True when the station has a DC EVSE, so a minimum power can be set; AC sessions keep their 6 A floor instead',
      ),
    rateUnit: z
      .enum(['A', 'W'])
      .describe(
        'Unit of the limit sent to the station: A when it supports only A, or supports A on a circuit of two or three phases, else W',
      ),
    isOnline: z.boolean().describe('Whether the station is online'),
    hasActiveSession: z.boolean().describe('Whether a charging session is active'),
    balancingMode: z
      .enum(['station', 'evse'])
      .describe('The balancing mode the operator chose for the station'),
    effectiveBalancingMode: z
      .enum(['station', 'evse'])
      .describe(
        'How load management limits the station now: evse when the operator chose it or an AC session has a tariff current limit, station on EVSE Default Limits',
      ),
    loadLimitMethod: z
      .enum(LOAD_LIMIT_METHODS)
      .nullable()
      .describe(
        'How load management holds the station to its allocation, as the operator picked it: station_max (Whole-Station Limit), evse_defaults_l1 or evse_defaults_l0 (one TxDefaultProfile per connector at stack level 1 or 0); null: no pick, the Whole-Station Limit',
      ),
    provenRateUnits: z
      .array(z.enum(['A', 'W']))
      .describe('Rate units the station accepted a load management limit in'),
    limitCheckStatus: z
      .enum(['confirmed', 'not_confirmed', 'not_checked', 'out_of_date', 'failed'])
      .describe(
        'Charging Limit Check status of the method: confirmed by a check, not confirmed, out of date after a firmware change, or failed (the last check found no method)',
      ),
    limitCheckPassedMethod: z
      .enum(LOAD_LIMIT_METHODS)
      .nullable()
      .describe(
        'The method the newest Charging Limit Check on the current firmware passed, so the UI marks that option Confirmed',
      ),
    limitRefusalBackoff: z
      .boolean()
      .describe('The station refused its station limit and waits for the refusal backoff'),
    ocppProtocol: z
      .string()
      .nullable()
      .describe(
        'The OCPP protocol the station speaks (ocpp1.6, ocpp2.0.1, ocpp2.1); null while not known. A 1.6 station limit purpose is ChargePointMaxProfile',
      ),
    limitStatus: z
      .array(stationLimitIssueItem)
      .describe(
        'The status of the station limit: every issue, most severe first (error, warning, then neutral while load management waits); empty while load management is off or every limit is in force. The CSMS shows the first as the badge and lists the rest',
      ),
    evseLimits: z
      .array(evseLimitItem)
      .describe(
        'The limit of each charging EVSE this cycle (empty in station mode), then on a station on EVSE Default Limits each idle EVSE with its current default (idle true)',
      ),
    unitBoxBudgets: z
      .boolean()
      .describe(
        'True when a unit of the station has a load budget; balanced per EVSE, such a station takes EVSE Default Limits only',
      ),
    usesUnits: z
      .boolean()
      .describe(
        'True when the station groups its EVSEs in units, whose budgets GET /v1/sites/:id/stations/:stationId/unit-budgets lists',
      ),
    tariffLimitsNotEnforced: z
      .boolean()
      .optional()
      .describe(
        'True when an AC session at the station has a tariff current limit that load management does not enforce (load management off, or the station on no circuit). Only with pricing:read',
      ),
    sessions: z
      .array(liveSessionItem)
      .optional()
      .describe(
        'The charging sessions at the station, in EVSE order, for the Station Live View. Only with sessions:read',
      ),
  })
  .loose();

/**
 * The EVSE defaults of a station on EVSE Default Limits that have no TxProfile
 * row this cycle: each charging EVSE (a session on it) with the reason that
 * held its default, then each idle EVSE (idle true, reason `evse_default`).
 */
export function idleEvseDefaults(
  stationProfileId: number,
  entry: AppliedAllocation | undefined,
  charging: ReadonlyArray<{ evseNumber: number }>,
  times: ReadonlyMap<number, string>,
  now: Date,
  sessions: ReadonlyArray<{ evseNumber: number; sessionId: string }> = [],
  cycleReasons: ReadonlyMap<number, string> = new Map(),
  showSessions = false,
  awaitingReading: ReadonlySet<number> = new Set(),
): Array<Record<string, unknown>> {
  const busy = new Set(charging.map((l) => l.evseNumber));
  const sessionByEvse = new Map(sessions.map((s) => [s.evseNumber, s.sessionId]));
  return evseDefaultViews(entry)
    .filter((d) => !busy.has(d.evseNumber))
    .sort((a, b) => a.evseNumber - b.evseNumber)
    .map((d) => {
      const sessionId = sessionByEvse.get(d.evseNumber);
      const idle = sessionId == null;
      const reason = idle
        ? 'evse_default'
        : (cycleReasons.get(d.evseNumber) ?? d.reason ?? 'station_share');
      const profileId = loadManagementDefaultProfileId(stationProfileId, d.evseNumber);
      return {
        evseNumber: d.evseNumber,
        unitId: d.unitId,
        kind: d.kind,
        limitA: d.limitA,
        limitKw: d.limitKw,
        phases: null,
        reason,
        paused: false,
        phaseSwitchingSupported: false,
        phaseToUse: null,
        ...(showSessions && sessionId != null ? { sessionId } : {}),
        idle,
        awaitingReading: awaitingReading.has(d.evseNumber),
        rateUnit: d.rateUnit,
        limitAt: times.get(d.evseNumber) ?? null,
        profileId,
        profile:
          profileId == null
            ? null
            : buildEvseDefaultProfile(
                profileId,
                {
                  evseNumber: d.evseNumber,
                  unitId: d.unitId,
                  kind: d.kind,
                  limitA: d.limitA,
                  limitKw: d.limitKw,
                  rateUnit: d.rateUnit,
                  stackLevel: d.stackLevel,
                },
                now,
              ),
      };
    });
}

/**
 * The site allocation of a site from its stored records, as the GET of the
 * Load Management tab computes it (with the power kept for offline stations).
 */
export function siteAllocationView(
  siteId: string,
  strategy: LoadAllocationStrategy,
  appliedAllocations: unknown,
): ReturnType<typeof computeSiteAllocation> {
  return computeSiteAllocation(siteId, strategy, parseAppliedAllocations(appliedAllocations), {
    allowSimulatedEnergyAssets: apiConfig.ENERGY_ASSETS_ALLOW_SIMULATED,
  });
}

/** The last time each EVSE of the site's stations received its limit, from the allocation log. */
export async function evseLimitTimes(
  siteId: string,
  stationOcppIds: readonly string[],
): Promise<Map<string, Map<number, string>>> {
  const result = new Map<string, Map<number, string>>();
  if (stationOcppIds.length === 0) return result;
  const rows = await db
    .select({
      stationOcppId: loadAllocationEntries.stationOcppId,
      evseNumber: loadAllocationEntries.evseNumber,
      at: loadAllocationLog.createdAt,
    })
    .from(loadAllocationEntries)
    .innerJoin(loadAllocationLog, eq(loadAllocationEntries.logId, loadAllocationLog.id))
    .where(
      and(
        eq(loadAllocationEntries.siteId, siteId),
        inArray(loadAllocationEntries.stationOcppId, [...stationOcppIds]),
        isNotNull(loadAllocationEntries.evseNumber),
      ),
    );
  for (const row of rows) {
    if (row.evseNumber == null) continue;
    const perEvse = result.get(row.stationOcppId) ?? new Map<number, string>();
    const iso = row.at.toISOString();
    const current = perEvse.get(row.evseNumber);
    if (current == null || iso > current) perEvse.set(row.evseNumber, iso);
    result.set(row.stationOcppId, perEvse);
  }
  return result;
}

/** Why a limit of a station in the breach has no bound, by EVSE (null: the station limit). */
export type UnboundLimitView = {
  evseNumber: number | null;
  reason: UnboundLimitReason | 'foreign_profile';
};

export function unboundBreachView(
  breach: ReturnType<typeof parseUnboundBreach>,
  ocppIds: ReadonlyMap<string, string>,
  limitReasons: (stationDbId: string) => UnboundLimitView[] = () => [],
): {
  since: string;
  nodes: { nodeId: string; nodeName: string; nodeType: string; stationIds: string[] }[];
  stations: { stationId: string; limits: UnboundLimitView[] }[];
} | null {
  if (breach == null || breach.nodes.length === 0) return null;
  const stationDbIds = [...new Set(breach.nodes.flatMap((n) => n.stationDbIds))];
  return {
    since: breach.since,
    nodes: breach.nodes.map((n) => ({
      nodeId: n.nodeId,
      nodeName: n.nodeName,
      nodeType: n.nodeType,
      stationIds: n.stationDbIds.map((id) => ocppIds.get(id) ?? id),
    })),
    // Only stations the site status knows: never an internal id.
    stations: stationDbIds.flatMap((id) => {
      const stationId = ocppIds.get(id);
      return stationId == null ? [] : [{ stationId, limits: limitReasons(id) }];
    }),
  };
}

export const loadManagementItem = z
  .object({
    config: z
      .object({
        strategy: z.enum(LOAD_ALLOCATION_STRATEGIES).describe('Load distribution strategy'),
        isEnabled: z.boolean().describe('Whether load management is active'),
        departureBufferMinutes: z
          .number()
          .int()
          .describe('Minutes before a departure the depot plan aims to finish'),
      })
      .nullable()
      .describe('Site load management configuration, or null when not configured'),
    hierarchy: z
      .array(hierarchyNodeSchema)
      .describe('Electrical hierarchy of panels and circuits at the site'),
    stations: z.array(loadStationItem).describe('Stations and their current allocation state'),
    unboundBreach: z
      .object({
        since: z.string().describe('When the breach was first recorded (ISO time)'),
        nodes: z
          .array(
            z.object({
              nodeId: z.string(),
              nodeName: z.string(),
              nodeType: z
                .string()
                .describe('panel, circuit, transformer, or unit (a Station Unit box)'),
              stationIds: z
                .array(z.string())
                .describe('OCPP ids of the stations no limit bounds below the node'),
            }),
          )
          .describe('The nodes over their limit'),
        stations: z
          .array(
            z.object({
              stationId: z.string().describe('OCPP id of a station no limit bounds'),
              limits: z
                .array(
                  z.object({
                    evseNumber: z
                      .number()
                      .int()
                      .nullable()
                      .describe('The EVSE whose limit has no bound; null for the station limit'),
                    reason: z
                      .enum([
                        'late_answer',
                        'refused',
                        'limit_reset',
                        'above_accepted_limit',
                        'never_sent',
                        'clear_not_answered',
                        'stop_not_answered',
                        'foreign_profile',
                      ])
                      .describe(
                        'late_answer: no answer in time; refused: the station refused it; limit_reset: the station rebooted, the profile was cleared or the load management settings or limit method changed; above_accepted_limit: the car draws above an accepted limit with no earlier bound; never_sent: no limit sent yet; clear_not_answered: the clear of an earlier limit was not answered; stop_not_answered: the stop of a session that ignored its pause was refused or not answered; foreign_profile: a charging profile set outside load management',
                      ),
                  }),
                )
                .describe('The limits of the station with no bound, each with its reason'),
            }),
          )
          .describe('Every station of the breach once, with its unconfirmed limits'),
      })
      .nullable()
      .describe(
        'Charging stations load management cannot bound put these nodes over their limit, with no lever left (I1 unavoidable breach); null when none',
      ),
    unitsWithoutRatings: z
      .array(
        z.object({
          stationDbId: z.string().describe('Station ID'),
          stationId: z.string().describe('OCPP station identifier'),
          unitId: z.string().describe('Station Unit ID'),
          unitName: z.string().describe('Unit name'),
          evseNumbers: z
            .array(z.number().int())
            .describe('OCPP EVSE numbers with a connector without the value'),
        }),
      )
      .describe(
        'Units with a fuse or power rating and an EVSE whose connector lacks the value the rating counts it by (AC: maximum current or power, DC: maximum power). Their rating may not be held until the value is entered',
      ),
    simulatedEnergyAssetsAllowed: z
      .boolean()
      .describe(
        'Whether this installation accepts simulated battery and solar readings (telemetry simulated, development and demos only)',
      ),
  })
  .loose();

type HierarchyStation = HierarchyNode['stations'][number];

function hierarchyStations(nodes: readonly HierarchyNode[]): HierarchyStation[] {
  return nodes.flatMap((node) => [...node.stations, ...hierarchyStations(node.children)]);
}

/** DC with a DC EVSE, else AC with a typed AC connector; null while no connector has a type. */
export function shownChargingKind(
  station: Pick<StationPowerInfo, 'hasDcEvse' | 'stationEvses'>,
): 'ac' | 'dc' | null {
  if (station.hasDcEvse === true) return 'dc';
  return hasKnownAcEvse(station) ? 'ac' : null;
}

/** Connected kW of each station of the tree, its Station Units held to their budgets. */
export async function connectedKwByStation(nodes: readonly HierarchyNode[]): Promise<{
  connected: Map<string, number>;
  parts: Map<string, StationConnectedParts>;
}> {
  const stations = new Map(hierarchyStations(nodes).map((s) => [s.id, s]));
  const connected = new Map<string, number>();
  const parts = new Map<string, StationConnectedParts>();
  if (stations.size === 0) return { connected, parts };
  const rows = await db
    .select({
      stationId: evses.stationId,
      evseDbId: evses.id,
      evseNumber: evses.evseId,
      unitId: evses.unitId,
      maxPowerKw: connectors.maxPowerKw,
    })
    .from(connectors)
    .innerJoin(evses, eq(connectors.evseId, evses.id))
    .where(
      and(
        inArray(evses.stationId, [...stations.keys()]),
        isNull(evses.retiredAt),
        isNull(connectors.retiredAt),
      ),
    );
  for (const [id, station] of stations) {
    const stationRows = rows.filter((r) => r.stationId === id);
    if (stationRows.length === 0) continue;
    const stationParts = stationConnectedParts(
      stationRows,
      station.unitBudgets ?? [],
      station.circuitVoltageV,
      station.circuitPhases ?? 1,
    );
    connected.set(id, stationParts.totalKw);
    parts.set(id, stationParts);
  }
  return { connected, parts };
}

/**
 * Annotate hierarchy nodes with computed availableKw and utilization.
 */
/** The unmanaged loads of the site, by their panel or circuit. */
export async function siteUnmanagedLoads(siteId: string): Promise<
  Array<{
    id: number;
    name: string;
    estimatedDrawKw: number;
    panelId: string | null;
    circuitId: string | null;
  }>
> {
  const rows = await db
    .select({
      id: unmanagedLoadsTable.id,
      name: unmanagedLoadsTable.name,
      estimatedDrawKw: unmanagedLoadsTable.estimatedDrawKw,
      panelId: unmanagedLoadsTable.panelId,
      circuitId: unmanagedLoadsTable.circuitId,
    })
    .from(unmanagedLoadsTable)
    .leftJoin(panelsTable, eq(unmanagedLoadsTable.panelId, panelsTable.id))
    .where(eq(panelsTable.siteId, siteId));
  const circuitRows = await db
    .select({
      id: unmanagedLoadsTable.id,
      name: unmanagedLoadsTable.name,
      estimatedDrawKw: unmanagedLoadsTable.estimatedDrawKw,
      panelId: unmanagedLoadsTable.panelId,
      circuitId: unmanagedLoadsTable.circuitId,
    })
    .from(unmanagedLoadsTable)
    .leftJoin(circuitsTable, eq(unmanagedLoadsTable.circuitId, circuitsTable.id))
    .leftJoin(panelsTable, eq(circuitsTable.panelId, panelsTable.id))
    .where(eq(panelsTable.siteId, siteId));
  const byId = new Map<number, (typeof rows)[number]>();
  for (const row of [...rows, ...circuitRows]) byId.set(row.id, row);
  // In a fixed order: a changed load would move in the order of the database.
  const ordered = [...byId.values()].sort((a, b) => a.id - b.id);
  return ordered.map((row) => ({
    id: row.id,
    name: row.name,
    estimatedDrawKw: Number(row.estimatedDrawKw),
    panelId: row.panelId,
    circuitId: row.circuitId,
  }));
}

/** The operator phase rotation of each circuit of the site, by circuit id. */
export async function circuitRotations(siteId: string): Promise<Map<string, string | null>> {
  const rows = await db
    .select({ id: circuitsTable.id, phaseRotation: circuitsTable.phaseRotation })
    .from(circuitsTable)
    .innerJoin(panelsTable, eq(panelsTable.id, circuitsTable.panelId))
    .where(eq(panelsTable.siteId, siteId));
  return new Map(rows.map((r) => [r.id, r.phaseRotation]));
}

export function annotateHierarchy(
  nodes: HierarchyNode[],
  connectedKw: ReadonlyMap<string, number>,
  rotations: ReadonlyMap<string, string | null> = new Map(),
  loads: ReadonlyArray<{
    id: number;
    name: string;
    estimatedDrawKw: number;
    panelId: string | null;
    circuitId: string | null;
  }> = [],
  delegatedPanels: ReadonlyMap<string, string> = new Map(),
): unknown[] {
  return nodes.map((node) => {
    // currentDrawKw already holds the unmanaged loads of the node and of every
    // node below it, so they are not subtracted from the capacity again.
    // A battery or solar credit raises what the node can carry
    // (nodeCapacityKw, the allocation's rule).
    const effectiveCapacity = nodeCapacityKw(node);
    const availableKw = Math.max(0, effectiveCapacity - node.currentDrawKw);
    const utilization =
      effectiveCapacity > 0 ? Math.min(1, node.currentDrawKw / effectiveCapacity) : 0;

    // Separate children into circuits and child panels (or the step-down
    // transformers between a panel and its sub-panels) for the frontend
    const circuitChildren = node.children.filter((c) => c.type === 'circuit');
    const panelChildren = node.children.filter((c) => c.type !== 'circuit');

    let totalConnectedKw = 0;
    for (const child of node.children) {
      if (child.type === 'circuit') {
        for (const s of child.stations) {
          totalConnectedKw += connectedKw.get(s.id) ?? s.maxPowerKw;
        }
      }
    }

    return {
      type: node.type,
      id: node.id,
      name: node.name,
      localController: node.type === 'panel' ? (delegatedPanels.get(node.id) ?? null) : null,
      maxContinuousKw: node.maxContinuousKw,
      continuousLoad: node.continuousLoad ?? null,
      safetyMarginKw: node.safetyMarginKw,
      unmanagedLoadKw: node.unmanagedLoadKw,
      currentDrawKw: node.currentDrawKw,
      availableKw,
      capacityKw: effectiveCapacity,
      ownFixedKw: ownFixedKw(node),
      utilization,
      totalConnectedKw,
      phases: node.phases,
      breakerRatingAmps: node.breakerRatingAmps,
      voltageV: node.voltageV,
      oversubscriptionRatio: node.oversubscriptionRatio,
      phaseConnections: node.phaseConnections,
      // The node's own phaseLoad spreads a circuit evenly (it feeds the phase choice only).
      phaseLoad: node.phaseLoad == null ? null : measuredPhaseLoad(node),
      perPhaseCapacityKw: node.perPhaseCapacityKw,
      ...(node.transformerKind != null ? { transformerKind: node.transformerKind } : {}),
      supplyCreditKw: node.supplyCreditKw ?? 0,
      supplyLoadKw: node.supplyLoadKw ?? 0,
      energyAssets: (node.energyAssets ?? []).map((asset) => ({
        id: asset.id,
        name: asset.name,
        type: asset.type,
        connection: asset.connection,
        supply: {
          state: asset.state,
          creditKw: asset.creditKw,
          loadKw: asset.loadKw,
          creditApplied: asset.creditApplied,
          readingReceivedAt: asset.readingReceivedAt?.toISOString() ?? null,
          socPercent: asset.socPercent,
        },
      })),
      circuits: circuitChildren.map((circuit) => {
        return {
          id: circuit.id,
          name: circuit.name,
          breakerRatingAmps: circuit.breakerRatingAmps,
          maxContinuousKw: circuit.maxContinuousKw,
          continuousLoad: circuit.continuousLoad ?? null,
          totalConnectedKw: circuit.stations.reduce(
            (sum, s) => sum + (connectedKw.get(s.id) ?? s.maxPowerKw),
            0,
          ),
          currentDrawKw: circuit.currentDrawKw,
          availableKw: Math.max(0, circuit.maxContinuousKw - circuit.currentDrawKw),
          phaseConnections: circuit.phaseConnections,
          voltageV: circuit.ownVoltageV ?? null,
          phaseRotation: rotations.get(circuit.id) ?? null,
          stations: circuit.stations.map((s) => ({
            id: s.id,
            stationId: s.stationId,
            currentDrawKw: s.currentDrawKw,
            allocatedLimitKw: null,
            maxPowerKw: s.maxPowerKw,
            isOnline: s.isOnline,
            hasActiveSession: s.hasActiveSession,
          })),
          unmanagedLoads: loads
            .filter((load) => load.circuitId === circuit.id)
            .map(({ id, name, estimatedDrawKw }) => ({ id, name, estimatedDrawKw })),
        };
      }),
      childPanels: annotateHierarchy(panelChildren, connectedKw, rotations, loads, delegatedPanels),
      unmanagedLoads: loads
        .filter((load) => load.panelId === node.id)
        .map(({ id, name, estimatedDrawKw }) => ({ id, name, estimatedDrawKw })),
    };
  });
}
