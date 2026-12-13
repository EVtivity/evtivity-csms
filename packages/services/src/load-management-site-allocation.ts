// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PreconditioningWindow } from './charging-plan-stored.js';
import { eq, and, inArray } from 'drizzle-orm';
import { db, chargingProfiles } from '@evtivity/database';
import {
  unboundEvseDefaults,
  heldForLimitCheck,
  limitReservations,
  stationLimitsInForce,
} from '@evtivity/load-rules/load-limit-reservations';
import { creditMayHold, type AppliedCredit } from '@evtivity/load-rules/load-limit-credit';
import {
  mightEnforceInWatts,
  baseMightKw,
  mightEnforceKw,
  evseReadingsChanged,
  withEvseReadings,
  type StoredLimit,
} from '@evtivity/load-rules/load-limit-might';
import { retryStationIds, stationRetryInBackoff } from '@evtivity/load-rules/load-limit-backoff';
import { type AppliedAllocation, type AppliedPause } from '@evtivity/load-rules/load-limit-records';
import type { LoadAllocationStrategy, ServiceLogger } from '@evtivity/lib';
import { createLogger, isOcpp21 } from '@evtivity/lib';
import {
  acceptedLimit,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';
import {
  breachInputs,
  capacityReservationsKw,
  chooseSessionEnds,
  computeHierarchicalAllocation,
  decidePauses,
  evseDefaultLimits,
  type EvseLimitResult,
  holdToBoxes,
  idleLimits,
  onEvseDefaultsMethod,
  type PauseShortfalls,
  reservationBoundsKw,
  reservedStationLimitsKw,
  selectSessionPhases,
  shortConnectorBoxesA,
  pauseHeldInForce,
  pauseShortfalls,
  pausesForDecision,
  planZeroSessionIds,
  withPlanZeroRecords,
  stopReservationsKw,
  type SessionEndChoice,
  sessionFloorsKw,
  siteEvseLimits,
  splitCreditLimits,
  tariffRanked,
  unboundBreaches,
  type UnboundBreachNode,
  unitBoxBreaches,
  unitBoxPlan,
  withBreachReasons,
  withinFloor,
  withoutPausedSessions,
  withoutPlanZeroSessions,
  withPauseVerdicts,
  withPhaseWeights,
  withSendRateUnits,
  raisesHeldBesideUnfollowed,
  raiseHoldSources,
} from '@evtivity/load-rules/load-management-rules';
import { evseDefaultsCountAfterSendKw } from '@evtivity/load-rules/load-limit-evse-records';
import type { AppliedEvseLimit, EvseDefaultValue } from '@evtivity/load-rules/evse-limit-profiles';
import {
  EPSILON_KW,
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import {
  type StationRate,
  profileLimitKw,
  profileRateUnit,
  isLoadManagementProfile,
  isLoadManagementCreditProfile,
  loadManagementCreditProfileId,
} from '@evtivity/load-rules/load-management-profiles';
import type { EnergyAssetsKnowledge } from './load-management-energy-assets.js';
import { stationRates } from './load-management-send.js';
import { departureAwareOrEqualShare } from './load-management-plan-bridge.js';
import { getSitePowerStatus } from './load-management-site-status.js';
import { buildSiteHierarchyWithAssets } from './load-management-hierarchy.js';

const logger = createLogger('load-management');

function managedStations(nodes: readonly HierarchyNode[], into: StationPowerInfo[]): void {
  for (const node of nodes) {
    into.push(...node.stations);
    managedStations(node.children, into);
  }
}

/**
 * The stored accepted load management profiles of stations without an entry
 * (`charging_profiles`, source csms_set), as the records a first entry starts
 * from: the stack level 1 limit as a profiled record in the unit it was sent
 * in, and a credit profile (stack level 2) that may still hold as the credit
 * record until its `validTo`, so the credit path replaces or ends it.
 */
export async function storedLimitsOf(
  stations: readonly StationPowerInfo[],
  rates: ReadonlyMap<string, StationRate>,
  nowMs: number = Date.now(),
): Promise<Map<string, StoredLimit>> {
  const result = new Map<string, StoredLimit>();
  if (stations.length === 0) return result;
  const byId = new Map(stations.map((s) => [s.id, s]));
  const rows = await db
    .select({ stationId: chargingProfiles.stationId, profileData: chargingProfiles.profileData })
    .from(chargingProfiles)
    .where(
      and(
        inArray(chargingProfiles.stationId, [...byId.keys()]),
        eq(chargingProfiles.source, 'csms_set'),
      ),
    );
  const bases = new Map<string, LimitRecord>();
  const credits = new Map<string, AppliedCredit>();
  for (const row of rows) {
    const station = byId.get(row.stationId);
    const data = row.profileData as Record<string, unknown> | null;
    if (station == null || data == null) continue;
    const id = data['id'] ?? data['chargingProfileId'];
    const kw = profileLimitKw(data, rates.get(row.stationId));
    if (kw == null) continue;
    const watts = profileRateUnit(data) !== 'A';
    if (isLoadManagementProfile(data) && id === station.profileId) {
      bases.set(row.stationId, acceptedLimit(kw, watts));
      continue;
    }
    const validTo = data['validTo'];
    if (
      isLoadManagementCreditProfile(data) &&
      id === loadManagementCreditProfileId(station.profileId) &&
      typeof validTo === 'string' &&
      creditMayHold(validTo, nowMs)
    ) {
      // The stored profile names its id: a clear of it needs no other.
      credits.set(row.stationId, {
        limit: { ...acceptedLimit(kw, watts), sentProfileIds: [id], sentUntil: validTo },
        until: validTo,
      });
    }
  }
  for (const stationId of new Set([...bases.keys(), ...credits.keys()])) {
    const credit = credits.get(stationId);
    // A credit profile alone: the stack level 1 limit is not known.
    result.set(stationId, {
      limit: bases.get(stationId) ?? UNKNOWN_LIMIT,
      ...(credit != null ? { credit } : {}),
    });
  }
  return result;
}

/** What `allocateSite` returns: the allocation of one cycle. */
export interface SiteAllocation {
  hierarchy: HierarchyNode[];
  managed: StationPowerInfo[];
  reservedKw: Map<string, number>;
  allocations: AllocationResult[];
  /**
   * The limit without readings of each station whose allocation rests on a
   * fresh battery or solar reading (`splitCreditLimits`, security case 334).
   */
  baseKw: Map<string, number>;
  /** End of the credit limits, ms; null without one. */
  creditValidToMs: number | null;
  /**
   * The limit of each charging EVSE of the managed stations limited per EVSE
   * (`effectiveBalancingMode`), by station database id, split from the
   * station's allocation.
   */
  evseLimits: Map<string, EvseLimitResult[]>;
  /**
   * The EVSE defaults of each online station on the connector method.
   */
  evseDefaults: Map<string, EvseDefaultValue[]>;
  /** Managed stations on the connector method: sent no station limit and no credit profile. */
  connectorStations: Set<string>;
  /** The retry limit of each reserved online station, fitted with the other reserved ones. */
  retries: AllocationResult[];
  /**
   * Stations a Charging Limit Check holds: reserved and sent nothing, no limit,
   * default, credit profile or clear, until the check ends.
   */
  heldStations: Set<string>;
  /** The stored accepted profile of each managed station without an entry. */
  storedLimits: Map<string, StoredLimit>;
  /** Energy assets were not read and are not known: the send holds every raise. */
  holdRaises: boolean;
  /** The paused sessions of each station (R3), with their R4 verdicts, recorded before the send. */
  pauses?: Map<string, AppliedPause[]>;
  /** Sessions to end this cycle (R4): their station kept them drawing after accepting the pause. */
  sessionEnds?: SessionEndChoice[];
  /** Nodes the charging stations no limit bounds put over their limit (I1 unavoidable breach). */
  unboundBreaches?: UnboundBreachNode[];
  /** The EVSE readings changed a record the cycle read: the cycle stores them (`withEvseReadings`). */
  readingsChanged?: true;
  /** Stations whose raises wait beside a car that may not follow its cut default (R6, R8). */
  raiseHeld?: Set<string>;
  /** With `raiseHeld`: for each held station, the stations whose cars its raises wait for a reading from. */
  raiseHeldBeside?: Map<string, string[]>;
}

export async function allocateSite(input: {
  siteId: string;
  strategy: LoadAllocationStrategy;
  hierarchy: HierarchyNode[];
  stations: StationPowerInfo[];
  previous: readonly AppliedAllocation[] | null;
  storedLimits: Map<string, StoredLimit>;
  energyAssets: EnergyAssetsKnowledge;
  nowMs: number;
  replan?: boolean;
  log?: ServiceLogger;
}): Promise<SiteAllocation> {
  const { siteId, strategy, hierarchy, storedLimits, nowMs } = input;
  const managed: StationPowerInfo[] = [];
  managedStations(hierarchy, managed);
  // Every EVSE counts at least at its latest reading, read once here for the whole cycle.
  const previous = input.previous == null ? null : withEvseReadings(input.previous, managed, nowMs);
  withSendRateUnits(managed, previous);
  const previousEntries = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  for (const station of managed) {
    const storedLimit = storedLimits.get(station.id) ?? null;
    station.heldWattLimit = mightEnforceInWatts(previousEntries.get(station.id), {
      nowMs,
      storedLimit,
    });
    // An unbound EVSE default holds its rating in its unit box.
    const unbound = unboundEvseDefaults(previousEntries.get(station.id), nowMs, storedLimit);
    if (unbound.length > 0) station.unboundEvseNumbers = unbound.map((d) => d.evseNumber);
    else delete station.unboundEvseNumbers;
    // Sessions of different tariff priorities under the Priority strategy get a limit each.
    if (tariffRanked(station, strategy)) station.tariffRanked = true;
    else delete station.tariffRanked;
  }
  const reservedKw = limitReservations(managed, previous, { nowMs, storedLimits });
  // A station whose stop was refused or not answered counts at its rating until it answers (R7).
  const stopsUnanswered = new Set<string>();
  for (const [id, kw] of stopReservationsKw(managed, previousEntries)) {
    stopsUnanswered.add(id);
    reservedKw.set(id, Math.max(reservedKw.get(id) ?? 0, kw));
  }
  // LM-L2: the same reservations without live draws, for the depot plan's capacity return.
  const reservationBounds = reservationBoundsKw(managed, previous, previousEntries, {
    nowMs,
    storedLimits,
  });
  withHeldEvseLimits(managed, previous);
  selectSessionPhases(hierarchy, nowMs);
  const rates = stationRates(hierarchy);
  // A box-held limit goes out unsplit, so the floors it must carry are the unsplit ones.
  const boxPlanOf = (station: StationPowerInfo) =>
    unitBoxPlan(station, rates.get(station.id), sessionFloorsKw({ ...station, phaseSplit: false }));
  const byStation = new Map(managed.map((s) => [s.id, s]));
  const heldStations = new Set(managed.filter((s) => heldForLimitCheck(s)).map((s) => s.id));
  const sessionPlanKw = new Map<string, number>();
  const sessionPreconditioning = new Map<string, PreconditioningWindow>();
  // Unit boxes that cannot carry their floors: on EVSE defaults each box is its own
  // node (I3), else the box hold limits the whole station.
  const floorsFitBoxes = (station: StationPowerInfo): boolean =>
    onEvseDefaultsMethod(station) || boxPlanOf(station).carriesMinimum;
  const boxesShort = (station: StationPowerInfo, countUnbound: boolean): Map<string, number> =>
    shortConnectorBoxesA(station, rates.get(station.id), { countUnbound });
  const boxedKw = (a: AllocationResult, station: StationPowerInfo): number => {
    if (onEvseDefaultsMethod(station)) return a.allocatedKw;
    const plan = boxPlanOf(station);
    return holdToBoxes(a, station, plan.capKw ?? undefined, plan.carriesMinimum).allocatedKw;
  };
  const fitStrategy = strategy === 'departure_aware' ? 'equal_share' : strategy;
  const committedKw = new Map<string, number>();
  const reservedMightKw = new Map<string, number>();
  for (const station of managed) {
    const entry = previousEntries.get(station.id);
    const storedLimit = storedLimits.get(station.id) ?? null;
    if (reservedKw.has(station.id)) {
      // Its retry is a station limit: never above the stack level 1 limit it may hold.
      const base = baseMightKw(entry, storedLimit);
      if (base != null) reservedMightKw.set(station.id, base);
      continue;
    }
    const kw = mightEnforceKw(entry, { nowMs, storedLimit });
    if (kw != null) committedKw.set(station.id, kw);
  }
  // One allocation with the `paused` sessions taken out, and the stations whose floors do not fit.
  interface Fitted {
    tree: HierarchyNode[];
    stations: StationPowerInfo[];
    allocations: AllocationResult[];
    allowances: AllocationResult[];
    fixedKw: Map<string, number>;
    short: PauseShortfalls;
  }
  const fittedBy = new Map<string, Fitted>();
  let firstPass = true;
  const allocateWith = async (atZero: ReadonlySet<string>): Promise<Fitted> => {
    const key = [...atZero].sort().join(',');
    const cached = fittedBy.get(key);
    if (cached != null) return cached;
    const tree = withoutPausedSessions(hierarchy, atZero);
    const stations: StationPowerInfo[] = [];
    managedStations(tree, stations);
    const allowances = idleLimits(managed, reservedKw, atZero);
    const fixedKw = new Map(reservedKw);
    for (const a of allowances) fixedKw.set(a.stationDbId, a.allocatedKw);
    // D10a: the capacity view counts a station reserved only for send state at what it carries.
    const capacityReservedKw = capacityReservationsKw(stations, reservedKw, stopsUnanswered);
    const capacityFixedKw = new Map(capacityReservedKw);
    for (const a of allowances) capacityFixedKw.set(a.stationDbId, a.allocatedKw);
    const sameFixed = [...capacityReservedKw].every(
      ([id, kw]) => Math.abs(kw - (reservedKw.get(id) ?? 0)) <= EPSILON_KW,
    );
    const replan = input.replan === true && firstPass;
    firstPass = false;
    const planKw = new Map<string, number>();
    const capacityOut: AllocationResult[] = [];
    const allocations =
      tree.length === 0
        ? []
        : strategy === 'departure_aware'
          ? await departureAwareOrEqualShare(siteId, input.stations, tree, fixedKw, previous, {
              replan,
              log: input.log ?? logger,
              nowMs,
              sessionPlanKw: planKw,
              sessionPreconditioning,
              reservationBoundsKw: reservationBounds,
              ...(sameFixed ? {} : { capacityReservedKw: capacityFixedKw, capacityOut }),
            })
          : computeHierarchicalAllocation(tree, strategy, fixedKw);
    for (const [id, kw] of planKw) sessionPlanKw.set(id, kw);
    const capacityAllocations =
      sameFixed || tree.length === 0
        ? allocations
        : strategy === 'departure_aware'
          ? capacityOut
          : computeHierarchicalAllocation(tree, strategy, capacityFixedKw);
    // D12b: a session the plan holds at 0 kW is waiting, not short.
    const viewTree = withoutPlanZeroSessions(tree, planKw);
    const viewStations: StationPowerInfo[] = [];
    managedStations(viewTree, viewStations);
    const short: PauseShortfalls = pauseShortfalls({
      tree: viewTree,
      stations: viewStations,
      allocations,
      capacity: { allocations: capacityAllocations, reservedKw: capacityReservedKw },
      allowances,
      reservedKw,
      strategy: fitStrategy,
      boxedKw,
      floorsFitBoxes,
      boxesShort,
      committedKw,
      retryBoundKw: reservedMightKw,
    });
    const fitted = { tree, stations, allocations, allowances, fixedKw, short };
    fittedBy.set(key, fitted);
    return fitted;
  };
  const rootOf = new Map<string, string>();
  for (const root of hierarchy) {
    const under: StationPowerInfo[] = [];
    managedStations([root], under);
    for (const s of under) rootOf.set(s.id, root.id);
  }
  const heldPauses = (previous ?? []).flatMap((e) => e.pauses ?? []);
  const decision = await decidePauses({
    stations: managed,
    limitCheckHeld: heldStations,
    pauses: pausesForDecision(heldPauses),
    nowMs,
    shortWith: async (set) => (await allocateWith(set)).short,
    strategy: fitStrategy,
    // Every limit record in force (I4); a reserved station never is.
    inForce: (id) => {
      const station = byStation.get(id);
      return (
        station != null &&
        pauseHeldInForce(
          reservedKw.has(id),
          stationLimitsInForce(
            station,
            previousEntries.get(id),
            nowMs,
            storedLimits.get(id) ?? null,
          ),
        )
      );
    },
    rootOf: (id) => rootOf.get(id) ?? id,
  });
  // Every session sent 0 A this cycle: the paused ones, those waiting for a reply (I5) and
  // those the depot plan holds at 0 kW this slot (D12b).
  const planZero = planZeroSessionIds(sessionPlanKw);
  const paused = new Set([...decision.paused, ...decision.waiting, ...planZero]);
  const fitted = await allocateWith(paused);
  const { tree, allowances, fixedKw } = fitted;
  const treeManaged = fitted.stations;
  const treeById = new Map(treeManaged.map((s) => [s.id, s]));
  // LM-L1: a plan-zero session is judged by R4 like a pause.
  const pauses = withPauseVerdicts(
    withPlanZeroRecords(decision.records, managed, planZero, heldPauses, nowMs),
    previousEntries,
    byStation,
    // The share each station's limit carries this cycle, its paused sessions left out.
    new Map([...fitted.allocations, ...allowances].map((a) => [a.stationDbId, a.allocatedKw])),
  );
  const sessionEnds = chooseSessionEnds(pauses, previousEntries, byStation, nowMs);
  const split = splitCreditLimits(tree, strategy, fixedKw, fitted.allocations, treeManaged, nowMs);
  // The depot plan checks its slots per phase evenly, so its stations keep the even spread.
  const weighted =
    strategy === 'departure_aware' ? split.allocations : withPhaseWeights(split.allocations, tree);
  const allocated = [...weighted, ...allowances];
  // A reserved online station is sent a retry limit that fits whatever the
  // other stations still enforce, whether or not this cycle's cuts land.
  // A retry held only by a credit profile's wait is fitted too: it goes out when it is a cut.
  const retryIds = retryStationIds(managed, previous, nowMs, storedLimits, {
    includeCreditHeld: true,
  }).filter((id) => !stopsUnanswered.has(id));
  const retryLimits = reservedStationLimitsKw(
    tree,
    strategy,
    reservedKw,
    allocated,
    retryIds,
    committedKw,
    reservedMightKw,
  );
  const breach = breachInputs(managed, previousEntries, reservedKw, stopsUnanswered, {
    nowMs,
    storedLimits,
  });
  const retries: AllocationResult[] = retryIds
    .filter((id) => retryLimits.has(id))
    .filter(
      (id) =>
        !stationRetryInBackoff(
          previousEntries.get(id),
          nowMs,
          storedLimits.get(id) ?? null,
          retryLimits.get(id) ?? null,
        ),
    )
    .map((id) => ({
      stationId: byStation.get(id)?.stationId ?? id,
      stationDbId: id,
      allocatedKw: retryLimits.get(id) ?? 0,
      currentDrawKw: byStation.get(id)?.currentDrawKw ?? 0,
    }));
  // A load-managed station takes no plan TxProfile: each session's plan power goes into
  // load management's own value for it, its EVSE limit or its connector default.
  const withPlan = (station: StationPowerInfo): StationPowerInfo =>
    sessionPlanKw.size === 0
      ? station
      : {
          ...station,
          sessions: (station.sessions ?? []).map((s) => {
            // The plan's preconditioning request rides on load management's own TxProfile;
            // OCPP 2.1 only (1.6 and 2.0.1 have no such field).
            const window = isOcpp21(station.ocppProtocol)
              ? sessionPreconditioning.get(s.sessionId)
              : undefined;
            return {
              ...s,
              planKw: sessionPlanKw.get(s.sessionId) ?? null,
              ...(window != null ? { preconditioning: window } : {}),
            };
          }),
        };
  // A retried station limited per EVSE gets its TxProfiles with the retry; a station
  // whose every session is at 0 A (paused, waiting, held at 0 kW by its plan) gets
  // a TxProfile at 0 for each, its sessions' own limit (one TxProfile per session).
  const evseLimits = siteEvseLimits(
    managed.map(withPlan),
    [...weighted, ...allowances, ...retries],
    rates,
    strategy,
    nowMs,
    paused,
  );
  const boxCaps = new Map<string, number>();
  const boxShort = new Set<string>();
  const evseDefaults = new Map<string, EvseDefaultValue[]>();
  // A station on EVSE defaults is sent its allocation (without battery and
  // solar readings) or its retry as one TxDefaultProfile per EVSE.
  const connectorStations = new Set<string>();
  const connectorKw = new Map<string, number>();
  for (const a of allocated) {
    if (!reservedKw.has(a.stationDbId)) {
      connectorKw.set(a.stationDbId, split.baseKw.get(a.stationDbId) ?? a.allocatedKw);
    }
  }
  for (const r of retries) connectorKw.set(r.stationDbId, r.allocatedKw);
  for (const station of managed) {
    if (onEvseDefaultsMethod(station)) {
      connectorStations.add(station.id);
      const kw = connectorKw.get(station.id);
      if (!station.isOnline || kw == null) continue;
      const pausedEvses = new Set(
        (station.sessions ?? []).filter((x) => paused.has(x.sessionId)).map((x) => x.evseNumber),
      );
      const values = evseDefaultLimits(
        withPlan(station),
        kw,
        rates.get(station.id),
        pausedEvses,
        strategy,
      );
      if (values.length > 0) evseDefaults.set(station.id, values);
      continue;
    }
    const plan = boxPlanOf(treeById.get(station.id) ?? station);
    if (plan.capKw != null) boxCaps.set(station.id, plan.capKw);
    if (!plan.carriesMinimum) boxShort.add(station.id);
  }
  // A car that may not follow its cut default holds only the raises it shares a node with (M2).
  const countAfterKw = new Map<string, { kw: number | null; raises: boolean; pending?: true }>();
  for (const [id, values] of evseDefaults) {
    if (reservedKw.has(id)) continue;
    const kw = evseDefaultsCountAfterSendKw(previousEntries.get(id), values);
    if (kw !== undefined) countAfterKw.set(id, kw);
  }
  const raiseHeld = raisesHeldBesideUnfollowed(tree, strategy, fixedKw, allocated, countAfterKw);
  const heldToBoxes = (a: AllocationResult): AllocationResult =>
    holdToBoxes(
      a,
      treeById.get(a.stationDbId),
      boxCaps.get(a.stationDbId),
      !boxShort.has(a.stationDbId),
    );
  // The floors in the terms the limit goes out in: split per phase only when its
  // allocation carries the phase weights (a credit split base goes out unsplit).
  const sentAs = (id: string, split: boolean): StationPowerInfo | undefined => {
    const station = treeById.get(id);
    return station == null || split ? station : { ...station, phaseSplit: false };
  };
  // R1: every station limit is 0 or at least the floors of the sessions it carries.
  const floored = (id: string, kw: number, split: boolean): number => {
    const station = sentAs(id, split);
    return station?.isOnline === true ? withinFloor(station, kw) : kw;
  };
  const capped = (list: AllocationResult[]): AllocationResult[] =>
    list.map((a) => {
      if (connectorStations.has(a.stationDbId)) return a;
      const held = heldToBoxes(a);
      return {
        ...held,
        allocatedKw: floored(a.stationDbId, held.allocatedKw, held.phaseWeights != null),
      };
    });
  const baseKw = new Map(split.baseKw);
  for (const id of connectorStations) baseKw.delete(id);
  for (const [id, kw] of baseKw) {
    const cap = boxCaps.get(id);
    const base = cap != null && kw > cap ? cap : kw;
    // The base is in force once the credit ends: it is a station limit too.
    baseKw.set(id, floored(id, base, false));
  }
  return {
    hierarchy,
    managed,
    reservedKw,
    allocations: capped(allocated),
    baseKw,
    creditValidToMs: split.validToMs,
    evseLimits,
    evseDefaults,
    connectorStations,
    retries: capped(retries),
    heldStations,
    storedLimits,
    holdRaises: input.energyAssets === 'unknown',
    ...(raiseHeld.size > 0
      ? { raiseHeld, raiseHeldBeside: raiseHoldSources(tree, allocated, countAfterKw, raiseHeld) }
      : {}),
    pauses,
    sessionEnds,
    ...(input.previous != null && previous != null && evseReadingsChanged(input.previous, previous)
      ? { readingsChanged: true as const }
      : {}),
    unboundBreaches: withBreachReasons(
      [
        ...unboundBreaches(hierarchy, breach.unboundKw, new Set(breach.reasons.keys())),
        ...unitBoxBreaches(managed, breach.unboundStations, breach.partlyUnbound),
      ],
      breach.reasons,
    ),
  };
}

/**
 * Current allocation of a site: its power status, its hierarchy, the power
 * kept for offline stations and for stations with an unconfirmed limit, and
 * the allocations of the others.
 *
 * A `departure_aware` site with fleet charging on follows its depot plan
 * (`departureAwareAllocation`); with it off, or when planning fails, it shares
 * power equally. `replan` (the cycle only) lets the planner bind sessions and
 * write a new plan; without it the stored plan is only read.
 */
export async function computeSiteAllocation(
  siteId: string,
  strategy: LoadAllocationStrategy,
  previous: readonly AppliedAllocation[] | null,
  options: {
    replan?: boolean;
    log?: ServiceLogger;
    nowMs?: number;
    /** ENERGY_ASSETS_ALLOW_SIMULATED of the calling process. */
    allowSimulatedEnergyAssets?: boolean;
  } = {},
): Promise<SiteAllocation & { status: { totalDrawKw: number; stations: StationPowerInfo[] } }> {
  const nowMs = options.nowMs ?? Date.now();
  const status = await getSitePowerStatus(siteId);
  const { roots: hierarchy, energyAssets } = await buildSiteHierarchyWithAssets(
    siteId,
    status.stations,
    {
      ...(options.nowMs != null ? { nowMs: options.nowMs } : {}),
      ...(options.log != null ? { log: options.log } : {}),
      allowSimulatedEnergyAssets: options.allowSimulatedEnergyAssets === true,
    },
  );
  const managed: StationPowerInfo[] = [];
  managedStations(hierarchy, managed);
  // A station without an entry holds what its stored accepted profile holds
  // (one read per cycle); a failed read leaves those stations unknown.
  const withEntry = new Set((previous ?? []).map((a) => a.stationDbId));
  // A station on EVSE defaults never counts a stored station limit: the
  // method clears it, so without an entry it is unknown (reserved at its maximum).
  const withoutEntry = managed.filter((s) => !withEntry.has(s.id) && !onEvseDefaultsMethod(s));
  let storedLimits = new Map<string, StoredLimit>();
  if (withoutEntry.length > 0) {
    try {
      storedLimits = await storedLimitsOf(withoutEntry, stationRates(hierarchy), nowMs);
    } catch (err: unknown) {
      (options.log ?? logger).warn(
        { err, siteId },
        'Stored station limits not read, those stations count as unlimited',
      );
    }
  }
  const allocation = await allocateSite({
    siteId,
    strategy,
    hierarchy,
    stations: status.stations,
    previous,
    storedLimits,
    energyAssets,
    nowMs,
    replan: options.replan === true,
    ...(options.log != null ? { log: options.log } : {}),
  });
  return { status, ...allocation };
}

/**
 * Marks each session with the EVSE limit last sent for it (`heldLimitKw`)
 * and the phase it was sent to charge on (`phaseToUse`, since when, and
 * whether the station refused or did not follow it).
 */
function withHeldEvseLimits(
  managed: StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
): void {
  const held = new Map<string, AppliedEvseLimit>();
  for (const entry of previous ?? []) {
    for (const e of entry.evses ?? []) held.set(e.sessionId, e);
  }
  for (const station of managed) {
    if (station.sessions == null) continue;
    station.sessions = station.sessions.map((s) => {
      const e = held.get(s.sessionId);
      return {
        ...s,
        heldLimitKw: e?.limitKw ?? null,
        heldLimitA: e?.rateUnit === 'A' ? e.limitA : null,
        phaseToUse: e?.phaseToUse ?? null,
        phaseToUseSinceMs: e?.phaseToUseSinceMs ?? null,
        phaseToUseRefused: e?.phaseToUseRefused === true,
      };
    });
  }
}
