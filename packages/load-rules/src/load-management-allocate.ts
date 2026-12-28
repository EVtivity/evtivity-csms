// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  unboundEvseDefaults,
  heldByForeignProfile,
  heldForLimitCheck,
  limitReservations,
  stationLimitsInForce,
} from './load-limit-reservations.js';
import {
  mightEnforceInWatts,
  baseMightKw,
  stationMaximumKw,
  mightEnforceKw,
  evseReadingsChanged,
  withEvseReadings,
  type StoredLimit,
} from './load-limit-might.js';
import { retryStationIds, stationRetryInBackoff } from './load-limit-backoff.js';
import { type AppliedAllocation, type AppliedPause } from './load-limit-records.js';
import {
  isZone,
  ownSessionDecisions,
  reserveAtLeast,
  zoneAboveBudget,
  zonesBelowLeast,
} from './load-management-zone.js';
import type { LoadAllocationStrategy } from './load-allocation.js';
import { circuitConductorPhases } from './load-allocation.js';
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
} from './load-management-rules.js';
import { evseDefaultsCountAfterSendKw } from './load-limit-evse-records.js';
import type { AppliedEvseLimit, EvseDefaultValue } from './evse-limit-profiles.js';
import {
  EPSILON_KW,
  type ChargingRateUnit,
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from './load-management-model.js';
import { type StationRate } from './load-management-profiles.js';
import { sendRateUnit } from './load-management-rate-units.js';

// One allocation of a site or a Local Controller zone (R1 to R11 in their
// order, the rules of load-management-rules.ts applied to the records): the
// CSMS cycle and the Local Controller cycle call this one function (plan
// 2026-12-12 I2). Pure: the inputs are read by the caller.

/** A preconditioning window of the depot plan, ms. */
export interface PreconditioningWindow {
  fromMs: number;
  toMs: number;
}

/** What a Departure Aware planner is given (the CSMS depot plan). */
export interface ZonePlanInput {
  stations: StationPowerInfo[];
  tree: HierarchyNode[];
  fixedKw: Map<string, number>;
  previous: readonly AppliedAllocation[] | null;
  replan: boolean;
  nowMs: number;
  /** Filled by the planner: each session's plan power this slot, kW. */
  sessionPlanKw: Map<string, number>;
  /** Filled by the planner: each OCPP 2.1 session's preconditioning window. */
  sessionPreconditioning: Map<string, PreconditioningWindow>;
  reservationBoundsKw: ReadonlyMap<string, number>;
  /** D10a: the capacity view's fixed loads; its allocation is pushed into `out`. */
  capacity?: { reservedKw: Map<string, number>; out: AllocationResult[] };
}

/** A Departure Aware planner; without one a `departure_aware` zone shares power equally. */
export type ZonePlanner = (input: ZonePlanInput) => Promise<AllocationResult[]>;

/** Equal Share, the fallback of a `departure_aware` zone without a planner. */
function planFallback(args: ZonePlanInput): AllocationResult[] {
  if (args.capacity != null) {
    args.capacity.out.length = 0;
    args.capacity.out.push(
      ...computeHierarchicalAllocation(args.tree, 'equal_share', args.capacity.reservedKw),
    );
  }
  return computeHierarchicalAllocation(args.tree, 'equal_share', args.fixedKw);
}

export interface ZoneAllocationInput {
  strategy: LoadAllocationStrategy;
  hierarchy: HierarchyNode[];
  /** The stations the planner reads; the managed stations of `hierarchy` by default. */
  stations?: StationPowerInfo[];
  previous: readonly AppliedAllocation[] | null;
  /** The stored accepted profile of each managed station without an entry. */
  storedLimits: Map<string, StoredLimit>;
  nowMs: number;
  /** The planner may bind sessions and write a new plan (the cycle only). */
  replan?: boolean;
  /** Energy assets were not read: the send holds every raise. */
  holdRaises?: boolean;
  planner?: ZonePlanner;
}

/** The managed stations of a tree, depth first. */
export function zoneStations(
  nodes: readonly HierarchyNode[],
  into: StationPowerInfo[] = [],
): StationPowerInfo[] {
  for (const node of nodes) {
    into.push(...node.stations);
    zoneStations(node.children, into);
  }
  return into;
}

/**
 * Unit and circuit of each managed station, for a limit in A: the circuit's
 * panel voltage and the conductor phases of the circuit. `rejected` holds the
 * units each station rejected (`sendRateUnit`).
 */
export function stationRates(
  nodes: readonly HierarchyNode[],
  rejected: ReadonlyMap<string, readonly ChargingRateUnit[]> = new Map(),
): Map<string, StationRate> {
  const rates = new Map<string, StationRate>();
  const walk = (list: readonly HierarchyNode[]): void => {
    for (const node of list) {
      if (node.type === 'circuit') {
        const phases = circuitConductorPhases(node.phaseConnections, node.phases);
        for (const station of node.stations) {
          rates.set(station.id, {
            rateUnit: sendRateUnit(station, rejected.get(station.id) ?? []),
            voltageV: node.voltageV,
            phases: station.singlePhaseOnThreePhase === true ? 1 : phases,
            profileId: station.profileId,
          });
        }
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return rates;
}

/** What `allocateZone` returns: the allocation of one cycle. */
export interface ZoneAllocation {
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
  /**
   * The sessions at 0 A until limits already sent are confirmed (I5). They have no pause
   * record: for the page that explains them, nothing decides by it.
   */
  waitingSessionIds?: string[];
  /** Nodes the charging stations no limit bounds put over their limit (I1 unavoidable breach). */
  unboundBreaches?: UnboundBreachNode[];
  /** The EVSE readings changed a record the cycle read: the cycle stores them (`withEvseReadings`). */
  readingsChanged?: true;
  /** Stations whose raises wait beside a car that may not follow its cut default (R6, R8). */
  raiseHeld?: Set<string>;
  /** With `raiseHeld`: for each held station, the stations whose cars its raises wait for a reading from. */
  raiseHeldBeside?: Map<string, string[]>;
}

export async function allocateZone(input: ZoneAllocationInput): Promise<ZoneAllocation> {
  // Z4: a budget below the power no budget lowers is not what the zone will draw. The site is
  // allocated again with that zone counted at it, so the others make room in this cycle, until
  // no other zone comes below: each round adds one, whatever the numbers say.
  const atLeast = new Set<string>();
  for (;;) {
    const result = await runAllocation(input, atLeast);
    const below = zonesBelowLeast(result.managed, result.allocations).filter(
      (id) => !atLeast.has(id),
    );
    if (below.length === 0) return result;
    for (const id of below) atLeast.add(id);
  }
}

async function runAllocation(
  input: ZoneAllocationInput,
  atLeast: ReadonlySet<string>,
): Promise<ZoneAllocation> {
  const { strategy, hierarchy, storedLimits, nowMs } = input;
  const managed: StationPowerInfo[] = [];
  zoneStations(hierarchy, managed);
  // Every EVSE counts at least at its latest reading, read once here for the whole cycle.
  // Only the decisions about sessions that are a station's own to follow are read (Z1).
  const stored = input.previous == null ? null : ownSessionDecisions(input.previous, managed);
  const previous = stored == null ? null : withEvseReadings(stored, managed, nowMs);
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
    delete station.reservedPhaseShare;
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
  // Z2, Z4: a zone counts at the highest of its budget, what its status counts and its draw above
  // the budget. Above its budget it is unbound, whichever of its cars it is.
  const zonesAboveBudget = new Set<string>();
  const zonesInBreach = new Set<string>();
  for (const station of managed) {
    if (!isZone(station)) continue;
    // Reserved at the capacity of its panel already, and no lower than what it counted last.
    if (station.zone?.status === null && station.zone.last != null) {
      reserveAtLeast(station, reservedKw, station.zone.last);
    }
    const entry = previousEntries.get(station.id);
    if (entry == null) continue;
    const above = zoneAboveBudget(station, entry, nowMs, storedLimits.get(station.id) ?? null);
    const least = atLeast.has(station.id) ? station.zone?.status?.least : undefined;
    if (above == null && least == null) continue;
    zonesAboveBudget.add(station.id);
    if (above?.settled === true) zonesInBreach.add(station.id);
    reserveAtLeast(
      station,
      reservedKw,
      ...(above == null ? [] : [above.load]),
      ...(least == null ? [] : [least]),
    );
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
  const planned = (args: ZonePlanInput): Promise<AllocationResult[]> =>
    input.planner != null ? input.planner(args) : Promise.resolve(planFallback(args));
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
      // Its retry is a station limit: never above the stack level 1 limit it may hold. A limit may
      // go up where the count does not rest on it: a zone counts at its reservation whatever its
      // budget is (Z3), a station held by a foreign profile at its rating whatever its limit is.
      const base =
        isZone(station) || heldByForeignProfile(station) ? null : baseMightKw(entry, storedLimit);
      if (base != null) reservedMightKw.set(station.id, base);
      continue;
    }
    // What it draws counts too while its car does not follow a lowered limit; no bound: its rating.
    const kw = mightEnforceKw(entry, { nowMs, storedLimit });
    committedKw.set(station.id, kw ?? stationMaximumKw(station));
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
    zoneStations(tree, stations);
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
          ? await planned({
              stations: input.stations ?? managed,
              tree,
              fixedKw,
              previous,
              replan,
              nowMs,
              sessionPlanKw: planKw,
              sessionPreconditioning,
              reservationBoundsKw: reservationBounds,
              ...(sameFixed ? {} : { capacity: { reservedKw: capacityFixedKw, out: capacityOut } }),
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
    zoneStations(viewTree, viewStations);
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
    zoneStations([root], under);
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
  // Z1: the sessions of a zone left out of its budget are no pauses, nothing is kept for them.
  const pauses = withPauseVerdicts(
    new Map(
      [...withPlanZeroRecords(decision.records, managed, planZero, heldPauses, nowMs)].filter(
        ([id]) => {
          const station = byStation.get(id);
          return station != null && !isZone(station);
        },
      ),
    ),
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
  const retryIds = [
    ...new Set([
      ...retryStationIds(managed, previous, nowMs, storedLimits, { includeCreditHeld: true }),
      // Its budget is in force and not followed: lowered as far as the others need, sent again.
      ...[...zonesAboveBudget].filter((id) => byStation.get(id)?.isOnline === true),
    ]),
  ].filter((id) => !stopsUnanswered.has(id));
  const retryLimits = reservedStationLimitsKw(
    tree,
    strategy,
    reservedKw,
    allocated,
    retryIds,
    committedKw,
    reservedMightKw,
  );
  const breach = breachInputs(
    managed,
    previousEntries,
    reservedKw,
    new Set([...stopsUnanswered, ...zonesInBreach]),
    { nowMs, storedLimits },
  );
  const retries: AllocationResult[] = retryIds
    .filter((id) => retryLimits.has(id))
    .filter(
      (id) =>
        !stationRetryInBackoff(
          previousEntries.get(id),
          nowMs,
          storedLimits.get(id) ?? null,
          retryLimits.get(id) ?? null,
          byStation.get(id),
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
            // the planner gives windows for OCPP 2.1 stations only (1.6 and 2.0.1 have no such field).
            const window = sessionPreconditioning.get(s.sessionId);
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
    holdRaises: input.holdRaises === true,
    ...(raiseHeld.size > 0
      ? { raiseHeld, raiseHeldBeside: raiseHoldSources(tree, allocated, countAfterKw, raiseHeld) }
      : {}),
    pauses,
    sessionEnds,
    ...(decision.waiting.size > 0 ? { waitingSessionIds: [...decision.waiting] } : {}),
    ...(stored != null && previous != null && evseReadingsChanged(stored, previous)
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
