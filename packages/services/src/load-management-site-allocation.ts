// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PreconditioningWindow } from './charging-plan-stored.js';
import { eq, and, inArray } from 'drizzle-orm';
import { db, chargingProfiles } from '@evtivity/database';
import {
  countedUnbounded,
  unboundEvseDefaults,
  partlyUnboundEvses,
  heldForLimitCheck,
  mayBeCharging,
  limitReservations,
  heldByForeignProfile,
} from './load-limit-reservations.js';
import { creditMayHold, type AppliedCredit } from './load-limit-credit.js';
import {
  mightEnforceInWatts,
  baseMightKw,
  mightEnforceKw,
  evseReadingsChanged,
  withEvseReadings,
  type StoredLimit,
} from './load-limit-might.js';
import { retryStationIds, stationRetryInBackoff } from './load-limit-backoff.js';
import { type AppliedAllocation } from './load-limit-records.js';
import type { LoadAllocationStrategy, ServiceLogger } from '@evtivity/lib';
import { createLogger, isOcpp21 } from '@evtivity/lib';
import { acceptedLimit, UNKNOWN_LIMIT, type LimitRecord } from '@evtivity/lib/load-limit-state';
import type { EvseLimitResult } from './evse-limits.js';
import { stationProfileWatts } from './evse-limits.js';
import type { AppliedEvseLimit, EvseDefaultValue } from './evse-limit-profiles.js';
import {
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
  EPSILON_KW,
  type PhaseLoad,
} from './load-management-model.js';
import { withoutAssetReadings, splitCreditLimits } from './load-management-credit-split.js';
import {
  computeHierarchicalAllocation,
  withSendRateUnits,
  boxCappedKw,
  sessionFloorsKw,
  stationMinKw,
  stationSplitWeights,
} from './load-management-allocation.js';
import {
  type StationRate,
  profileLimitKw,
  profileRateUnit,
  isLoadManagementProfile,
  isLoadManagementCreditProfile,
  loadManagementCreditProfileId,
} from './load-management-profiles.js';
import type { EnergyAssetsKnowledge } from './load-management-energy-assets.js';
import { selectSessionPhases, siteEvseLimits } from './load-management-phase-selection.js';
import { stationRates } from './load-management-send.js';
import { chargingRetryFloorKw, startAllowances } from './load-management-allowances.js';
import { departureAwareOrEqualShare } from './load-management-plan-bridge.js';
import { swappableRejectedUnits } from './load-management-rate-units.js';
import { unitBoxPlan } from './load-management-unit-boxes.js';
import {
  chooseSessionStops,
  sessionStopInFlight,
  unprovenPauses,
  countedLimitKw,
  floorsWhileStoppingKw,
  sentAtFloorsKw,
  type SessionStopChoice,
} from './load-management-unproven-pauses.js';
import {
  evseDefaultLimits,
  connectorFloorsFitBoxes,
  onEvseDefaultsMethod,
} from './load-management-evse-defaults.js';
import { getSitePowerStatus } from './load-management-site-status.js';
import { buildSiteHierarchyWithAssets } from './load-management-hierarchy.js';
import {
  unboundBreaches,
  unitBoxBreaches,
  type PartlyUnboundEvses,
  type UnboundBreachNode,
  type UnboundBreachReason,
} from './load-management-unbound-breach.js';

const logger = createLogger('load-management');

function managedStations(nodes: readonly HierarchyNode[], into: StationPowerInfo[]): void {
  for (const node of nodes) {
    into.push(...node.stations);
    managedStations(node.children, into);
  }
}

/** A copy of the hierarchy without the sessions of `ended` (session ids). */
function withoutSessions(
  nodes: readonly HierarchyNode[],
  ended: ReadonlySet<string>,
): HierarchyNode[] {
  return nodes.map((node) => ({
    ...node,
    stations: node.stations.map((station) =>
      station.sessions?.some((s) => ended.has(s.sessionId)) === true
        ? { ...station, sessions: station.sessions.filter((s) => !ended.has(s.sessionId)) }
        : { ...station },
    ),
    children: withoutSessions(node.children, ended),
  }));
}

/**
 * The room a reserved station gets on the tree without battery and solar
 * readings (`base`): every other reserved station at its reservation, every
 * other station at the higher of this cycle's allocation and what it might
 * enforce now (`committedKw`), capped at its own reservation. Null when the
 * station is not on the tree.
 */
function reservedRoomKw(
  base: HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number>,
  allocations: readonly AllocationResult[],
  id: string,
  committedKw: ReadonlyMap<string, number>,
): { limit: number; original: StationPowerInfo; retried: StationPowerInfo } | null {
  const tree = structuredClone(base);
  const found: { original: StationPowerInfo | null; retried: StationPowerInfo | null } = {
    original: null,
    retried: null,
  };
  const walk = (nodes: HierarchyNode[]): void => {
    for (const node of nodes) {
      node.stations = node.stations.map((station) => {
        if (station.id !== id) return station;
        const retried: StationPowerInfo = {
          ...station,
          isOnline: true,
          hasActiveSession: true,
          // Fitted at its session floors: its DC minimum is compared with the room after
          // (an allocation holding it would give no room at all when it does not fit, M2).
          minPowerKw: 0,
        };
        found.original = station;
        found.retried = retried;
        return retried;
      });
      walk(node.children);
    }
  };
  walk(tree);
  const { original, retried } = found;
  if (original == null || retried == null) return null;
  const fixed = new Map(reservedKw);
  fixed.delete(id);
  for (const [other, kw] of committedKw) {
    if (other !== id && !reservedKw.has(other)) fixed.set(other, kw);
  }
  for (const allocation of allocations) {
    const other = allocation.stationDbId;
    if (other !== id && !reservedKw.has(other)) {
      fixed.set(other, Math.max(allocation.allocatedKw, committedKw.get(other) ?? 0));
    }
  }
  const reservation = reservedKw.get(id) ?? 0;
  const result = computeHierarchicalAllocation(tree, strategy, fixed, {
    kw: new Map([[id, reservation]]),
  }).find((a) => a.stationDbId === id);
  const limit = Math.max(0, Math.min(reservation, result?.allocatedKw ?? 0));
  return { limit, original, retried };
}

/**
 * The limits sent to the stations counted at their reservation (an
 * unconfirmed, refused or unknown limit). Each is fitted alone: it takes part
 * at its reservation as a cap, every other reserved station stays at its
 * reservation (it may not apply what it is sent, which is why it is reserved)
 * and every other station at the higher of what this cycle gives it and the
 * limit it might enforce now (`committedKw`). A retry goes out unordered (a
 * reserved station's limit is not awaited), so it never rests on a cut of the
 * same cycle, which may not land: two reserved stations fitted together, or a
 * retry fitted on another station's unconfirmed cut, put both shares on one
 * circuit when the other kept its old limit (found by the property test). Room
 * a cut frees reaches the retry in the next cycle, once the cut is confirmed.
 * Computed on the tree without battery and solar readings, since the limit
 * goes out without readings.
 *
 * A station with an AC charging session is never sent 0 W and never less than
 * its floor (a DC-only station with no room is sent 0 W, a safe pause for DC,
 * and a DC minimum the room cannot carry pauses the DC part): a station limited as a whole its start allowance (its minimum and
 * 6 A on its circuit phases per session, in the terms of the limit it is sent:
 * an A limit holds every phase), a station limited per EVSE its stop floor (one
 * session's 6 A; its TxProfiles pause the other sessions, as a normal
 * allocation does). One no limit bounds (`mightKw` unknown) is sent that floor
 * at once, at least its start allowance, even above the room it is fitted to
 * (R3); a bounded one gets at most what it might enforce now, so its retry only
 * lowers what it may enforce. Never more than its reservation.
 */
export function reservedStationLimitsKw(
  roots: readonly HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number>,
  allocations: readonly AllocationResult[],
  stationDbIds: readonly string[],
  committedKw: ReadonlyMap<string, number> = new Map(),
  rates: ReadonlyMap<string, StationRate> = new Map(),
  mightKw: ReadonlyMap<string, number> = new Map(),
  stopping: ReadonlySet<string> = new Set(),
): Map<string, number> {
  const limits = new Map<string, number>();
  const ids = stationDbIds.filter((id) => (reservedKw.get(id) ?? 0) > 0);
  for (const id of stationDbIds) limits.set(id, 0);
  if (ids.length === 0) return limits;
  const base = withoutAssetReadings(roots);
  for (const id of ids) {
    const room = reservedRoomKw(base, strategy, reservedKw, allocations, id, committedKw);
    if (room == null) continue;
    const { limit, original: charging, retried } = room;
    const reservation = reservedKw.get(id) ?? 0;
    if (mayBeCharging(charging)) {
      const sessions = Math.max(1, (charging.sessions ?? []).length);
      const rate = rates.get(id);
      const might = mightKw.get(id);
      // Only the 6 A session floors go out above the room (R3), a session D6 ends
      // keeping only its own (I11). The minimum power and the start allowance go
      // out only within the room, which counts a W limit as the hierarchy does
      // (`wattLimitPhaseLoad`: in full on one phase for a station with an AC EVSE).
      const floor = Math.max(
        chargingRetryFloorKw({ ...charging, minPowerKw: 0 }, rate, sessions),
        floorsWhileStoppingKw(retried, stopping),
      );
      // A DC minimum the room cannot carry pauses the DC part at 0 W (safe for DC, M2):
      // only the AC session floors go out, never a limit between 0 and the minimum.
      const dcPaused =
        limit < stationMinKw({ ...retried, minPowerKw: charging.minPowerKw }) - EPSILON_KW;
      const roomKw = dcPaused ? 0 : limit;
      // No bound: its floor even above the room (R3).
      // Bounded: the room, or its floor up to what it might enforce (a send that only lowers).
      const retry = Math.min(
        reservation,
        might == null ? Math.max(roomKw, floor) : Math.max(roomKw, Math.min(floor, might)),
      );
      if (retry > EPSILON_KW) limits.set(id, retry);
      // A DC-only charging station with no room is sent 0 W, a bounded pause (D4, M2).
      else if (!(charging.sessions ?? []).some((x) => x.kind !== 'dc')) limits.set(id, 0);
      // Never 0 W beside an AC car: with no floor and no room it is held.
      else limits.delete(id);
      continue;
    }
    // An idle station's retry held below its minimum (by its reservation) is 0.
    limits.set(id, limit < stationMinKw(retried) - EPSILON_KW ? 0 : limit);
  }
  return limits;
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
  /**
   * Sessions to end this cycle (D6): their station cannot pause them, so it is
   * counted at its floors, and those floors do not fit.
   */
  sessionStops?: SessionStopChoice[];
  /** Nodes the charging stations no limit bounds put over their limit (I1 unavoidable breach). */
  unboundBreaches?: UnboundBreachNode[];
  /** The EVSE readings changed a record the cycle read: the cycle stores them (`withEvseReadings`). */
  readingsChanged?: true;
}

/**
 * The allocation of one cycle over a site tree already read: reservations,
 * held EVSE limits, phase selection, start allowances, the allocation, the
 * credit split, the per-phase weights, the retries and the EVSE limits.
 * `storedLimits` is the stored accepted profile of each managed station
 * without an entry. Reads the database only for a departure-aware site.
 */
/**
 * An allocation held to the station's unit boxes: at most the box cap (`capKw`),
 * or 0 when its boxes cannot carry its minimum (`UnitBoxPlan.carriesMinimum`).
 */
export function holdToBoxes(
  a: AllocationResult,
  station: StationPowerInfo | undefined,
  capKw: number | undefined,
  carries: boolean,
): AllocationResult {
  // The cap holds what the station is sent: a limit split per phase goes out
  // at three times its busiest share.
  const sentKw = stationProfileWatts(a.allocatedKw, a.phaseWeights) / 1000;
  if (carries && (capKw == null || sentKw <= capKw + EPSILON_KW)) return a;
  // Never above the allocation the hierarchy counted, nor the box cap.
  const capped =
    capKw == null ? a.allocatedKw : station != null ? boxCappedKw(station, capKw) : capKw;
  const kw = carries ? Math.min(a.allocatedKw, capped) : 0;
  // Sent as is (no per-phase split, which would send it above the box again).
  const held: AllocationResult = { ...a, allocatedKw: kw, limitedBy: 'unit_budget' };
  delete held.phaseWeights;
  return held;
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
    station.heldWattLimit = mightEnforceInWatts(previousEntries.get(station.id), {
      nowMs,
      storedLimit: storedLimits.get(station.id) ?? null,
    });
  }
  const reservedKw = limitReservations(managed, previous, { nowMs, storedLimits });
  for (const station of managed) {
    const kw = reservedKw.get(station.id);
    if (kw != null) reservedKw.set(station.id, countedLimitKw(station, kw));
  }
  withHeldEvseLimits(managed, previous);
  selectSessionPhases(hierarchy, nowMs);
  // Idle stations hold their start allowance, as far as it fits after the
  // active sessions: counted as fixed load, so the first session of any of
  // them starts inside the budget. It goes out with no end, so it never rests
  // on a battery or solar credit, which ends with its reading.
  const rates = stationRates(hierarchy);
  // An idle station's allowance is held to its unit boxes before it counts as
  // fixed load, so the others never leave room for power it is not sent.
  const byStation = new Map(managed.map((s) => [s.id, s]));
  const allowances = startAllowances(
    withoutAssetReadings(hierarchy),
    strategy,
    managed,
    reservedKw,
    rates,
  ).map((a) => {
    const station = byStation.get(a.stationDbId);
    // EVSE defaults hold each box by themselves (`evseDefaultLimits`).
    if (station == null || onEvseDefaultsMethod(station)) return a;
    const plan = unitBoxPlan(station, rates.get(station.id));
    return holdToBoxes(a, station, plan.capKw ?? undefined, plan.carriesMinimum);
  });
  const fixedKw = new Map(reservedKw);
  for (const a of allowances) fixedKw.set(a.stationDbId, a.allocatedKw);
  let allocations: AllocationResult[] = [];
  const sessionPlanKw = new Map<string, number>();
  const sessionPreconditioning = new Map<string, PreconditioningWindow>();
  // A station allocated below its session floors is sent and counted at them, and the
  // others are allocated again around it (D6 ends a session where they do not fit).
  const pinned = new Map<string, { allocation: AllocationResult; floorKw: number }>();
  const countedFixedKw = new Map(fixedKw);
  const boxedKw = (a: AllocationResult, station: StationPowerInfo): number => {
    // Floors a unit box cannot carry count as not fitting: D6 ends a session there.
    if (onEvseDefaultsMethod(station)) {
      return connectorFloorsFitBoxes(station, rates.get(station.id)) ? a.allocatedKw : 0;
    }
    const plan = unitBoxPlan(station, rates.get(station.id));
    return holdToBoxes(a, station, plan.capKw ?? undefined, plan.carriesMinimum).allocatedKw;
  };
  for (let pass = 0; hierarchy.length > 0 && pass <= managed.length; pass++) {
    allocations =
      strategy === 'departure_aware'
        ? await departureAwareOrEqualShare(
            siteId,
            input.stations,
            hierarchy,
            countedFixedKw,
            previous,
            {
              replan: input.replan === true && pass === 0,
              log: input.log ?? logger,
              nowMs,
              sessionPlanKw,
              sessionPreconditioning,
            },
          )
        : computeHierarchicalAllocation(hierarchy, strategy, countedFixedKw);
    const found = unprovenPauses(allocations, byStation, boxedKw);
    if (found.size === 0) break;
    for (const [id, p] of found) {
      pinned.set(id, p);
      countedFixedKw.set(id, p.floorKw);
    }
  }
  allocations = [
    ...allocations.filter((a) => !pinned.has(a.stationDbId)),
    ...[...pinned.values()].map((p) => ({
      ...p.allocation,
      allocatedKw: Math.max(p.allocation.allocatedKw, p.floorKw),
    })),
  ];
  const split = splitCreditLimits(hierarchy, strategy, countedFixedKw, allocations, managed, nowMs);
  // The depot plan checks its slots per phase evenly, so its stations keep the even spread.
  const weighted =
    strategy === 'departure_aware'
      ? split.allocations
      : withPhaseWeights(split.allocations, hierarchy);
  const allocated = [...weighted, ...allowances];
  // A reserved online station is sent a retry limit that fits whatever the
  // other stations still enforce, whether or not this cycle's cuts land.
  // A retry held only by a credit profile's wait is fitted too: it goes out when it is a cut.
  const retryIds = retryStationIds(managed, previous, nowMs, storedLimits, {
    includeCreditHeld: true,
  });
  const heldStations = new Set(managed.filter((s) => heldForLimitCheck(s)).map((s) => s.id));
  const previousById = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  const committedKw = new Map<string, number>();
  const reservedMightKw = new Map<string, number>();
  for (const station of managed) {
    const entry = previousById.get(station.id);
    const storedLimit = storedLimits.get(station.id) ?? null;
    if (reservedKw.has(station.id)) {
      // Its retry is a station limit: never above the stack level 1 limit it may hold.
      const base = baseMightKw(entry, storedLimit);
      if (base != null) reservedMightKw.set(station.id, countedLimitKw(station, base));
      continue;
    }
    const kw = mightEnforceKw(entry, { nowMs, storedLimit });
    const floorKw = pinned.get(station.id)?.floorKw;
    if (kw != null)
      committedKw.set(station.id, Math.max(countedLimitKw(station, kw), floorKw ?? 0));
  }
  const recordedStops = (previous ?? []).flatMap((e) => e.sessionStops ?? []);
  const stoppedSessions = new Set(recordedStops.map((stop) => stop.sessionId));
  const inFlightStops = new Set(
    recordedStops.filter((stop) => sessionStopInFlight(stop, nowMs)).map((s) => s.sessionId),
  );
  // A stop is safe whatever limit the station holds: D6 may end any online station's
  // sessions (a Charging Limit Check holds profiles only).
  const unstoppable = new Set<string>();
  const reservedCharging = managed.filter(
    (s) => s.isOnline && reservedKw.has(s.id) && mayBeCharging(s),
  );
  const fitStrategy = strategy === 'departure_aware' ? 'equal_share' : strategy;
  // Reserved charging stations whose session floors get no room beside the others, at
  // this cycle's allocations as the short stations are found.
  const reservedShort = (
    roots: readonly HierarchyNode[],
    others: readonly AllocationResult[],
  ): string[] => {
    if (reservedCharging.length === 0) return [];
    const base = withoutAssetReadings(roots);
    const stations: StationPowerInfo[] = [];
    managedStations(base, stations);
    const byId = new Map(stations.map((st) => [st.id, st]));
    return reservedCharging
      .filter((s) => {
        const station = byId.get(s.id);
        if (station == null) return false;
        const room = reservedRoomKw(base, fitStrategy, reservedKw, others, s.id, new Map());
        // Short only by its AC session floors: a DC minimum the room cannot carry pauses
        // the DC part at 0 W instead (M2), so D6 never ends an AC session for it.
        return room != null && room.limit < sessionFloorsKw(station) - EPSILON_KW;
      })
      .map((s) => s.id);
  };
  // The stations whose floors still do not fit with `ended` ended, allocated as above.
  const shortWith = (ended: ReadonlySet<string>): ReadonlySet<string> => {
    if (ended.size === 0) {
      return new Set([...pinned.keys(), ...reservedShort(hierarchy, allocated)]);
    }
    const roots = withoutSessions(hierarchy, ended);
    const stations: StationPowerInfo[] = [];
    managedStations(roots, stations);
    const byId = new Map(stations.map((st) => [st.id, st]));
    const fixed = new Map(fixedKw);
    const short = new Set<string>();
    let fitted: AllocationResult[] = [];
    for (let pass = 0; pass <= managed.length; pass++) {
      fitted = computeHierarchicalAllocation(roots, fitStrategy, fixed);
      const found = unprovenPauses(fitted, byId, boxedKw);
      if (found.size === 0) break;
      for (const [id, p] of found) {
        short.add(id);
        fixed.set(id, p.floorKw);
      }
    }
    const others = [
      ...fitted.map((a) => ({
        ...a,
        allocatedKw: Math.max(a.allocatedKw, fixed.get(a.stationDbId) ?? 0),
      })),
      ...allowances,
    ];
    for (const id of reservedShort(roots, others)) short.add(id);
    return short;
  };
  const sessionStops = chooseSessionStops(
    [
      ...[...pinned.keys()].flatMap((id) => {
        const station = byStation.get(id);
        return station != null ? [station] : [];
      }),
      ...reservedCharging,
    ],
    unstoppable,
    stoppedSessions,
    inFlightStops,
    shortWith,
    new Set(reservedCharging.map((s) => s.id)),
  );
  // A session being ended keeps only its own floor (I11 bounded D6 window): the
  // retries and every send go out at the floors left while it ends.
  const stopping = new Set([...inFlightStops, ...sessionStops.map((s) => s.sessionId)]);
  const retryLimits = reservedStationLimitsKw(
    hierarchy,
    strategy,
    reservedKw,
    allocated,
    retryIds,
    committedKw,
    // The unit each retry goes out in: after a refused unit, the other one.
    stationRates(hierarchy, swappableRejectedUnits(previous ?? [], byStation)),
    reservedMightKw,
    stopping,
  );
  // The stations no lever bounds (I1 unavoidable breach), each with its reason.
  const breachReasons = new Map<string, UnboundBreachReason>();
  // What no lever bounds of each such station: its reservation, or only the
  // EVSEs counted at their rating when its other EVSEs have a bound.
  const unboundKw = new Map<string, number>();
  const unboundStations = new Set<string>();
  const partlyUnbound = new Map<string, PartlyUnboundEvses>();
  for (const s of managed) {
    const entry = previousEntries.get(s.id);
    const storedLimit = storedLimits.get(s.id) ?? null;
    const kw = reservedKw.get(s.id);
    if (heldByForeignProfile(s)) breachReasons.set(s.id, 'foreign_profile');
    else if (countedUnbounded(entry, nowMs, storedLimit)) breachReasons.set(s.id, 'no_answer');
    else {
      const evses = unboundEvseDefaults(entry, nowMs, storedLimit);
      if (evses.length === 0 || kw == null) continue;
      breachReasons.set(s.id, 'no_answer');
      partlyUnbound.set(s.id, partlyUnboundEvses(entry, evses));
      unboundKw.set(
        s.id,
        Math.min(
          kw,
          evses.reduce((sum, d) => sum + (d.ratingKw ?? kw), 0),
        ),
      );
      continue;
    }
    unboundStations.add(s.id);
    if (kw != null) unboundKw.set(s.id, kw);
  }
  const byId = new Map(managed.map((s) => [s.id, s]));
  // A station with an AC car and neither room nor a floor is held: no retry, never 0 W.
  const retries: AllocationResult[] = retryIds
    .filter((id) => retryLimits.has(id))
    .filter(
      (id) =>
        !stationRetryInBackoff(
          previousById.get(id),
          nowMs,
          storedLimits.get(id) ?? null,
          retryLimits.get(id) ?? null,
        ),
    )
    .map((id) => ({
      stationId: byId.get(id)?.stationId ?? id,
      stationDbId: id,
      allocatedKw: retryLimits.get(id) ?? 0,
      currentDrawKw: byId.get(id)?.currentDrawKw ?? 0,
    }));
  // A retried station limited per EVSE gets its TxProfiles with the retry, so its
  // sessions are paused down to its stop floor as in a normal allocation.
  // A load-managed station takes no plan TxProfile: each session's plan power goes into
  // load management's own value for it, its EVSE limit or its connector default.
  const withPlan = (station: StationPowerInfo): StationPowerInfo =>
    sessionPlanKw.size === 0
      ? station
      : {
          ...station,
          sessions: (station.sessions ?? []).map((s) => {
            // The plan's preconditioning request rides on load management's own TxProfile;
            // OCPP 2.1 only (1.6 and 2.0.1 have no such field, review M4).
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
  const evseLimits = siteEvseLimits(
    managed.map(withPlan),
    [...weighted, ...retries],
    rates,
    strategy,
  );
  const boxCaps = new Map<string, number>();
  const boxShort = new Set<string>();
  const evseDefaults = new Map<string, EvseDefaultValue[]>();
  // A station on EVSE defaults is sent its allocation (without battery and
  // solar readings, D7) or its retry as one TxDefaultProfile per EVSE.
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
      const values = evseDefaultLimits(withPlan(station), kw, rates.get(station.id));
      if (values.length > 0) evseDefaults.set(station.id, values);
      continue;
    }
    const plan = unitBoxPlan(station, rates.get(station.id));
    if (plan.capKw != null) boxCaps.set(station.id, plan.capKw);
    if (!plan.carriesMinimum) boxShort.add(station.id);
  }
  // The floors in the terms the limit goes out in: split per phase only when its
  // allocation carries the phase weights (a credit split base goes out unsplit).
  const heldToBoxes = (a: AllocationResult): AllocationResult =>
    holdToBoxes(
      a,
      byId.get(a.stationDbId),
      boxCaps.get(a.stationDbId),
      !boxShort.has(a.stationDbId),
    );
  const weightedIds = new Set(
    allocated
      .filter((a) => !connectorStations.has(a.stationDbId) && heldToBoxes(a).phaseWeights != null)
      .map((a) => a.stationDbId),
  );
  const sentAs = (station: StationPowerInfo): StationPowerInfo =>
    weightedIds.has(station.id) ? station : { ...station, phaseSplit: false };
  const atFloors = (id: string, kw: number): number => {
    const station = byId.get(id);
    return station?.isOnline === true ? sentAtFloorsKw(sentAs(station), kw, stopping) : kw;
  };
  // A station raised to its floors whose sessions D6 is ending is sent only the
  // floors left while they end (its allocation below them, raised to those).
  const stoppingCapKw = (id: string): number | null => {
    const p = pinned.get(id);
    const station = byId.get(id);
    if (p == null || station?.isOnline !== true) return null;
    if (!(station.sessions ?? []).some((s) => stopping.has(s.sessionId))) return null;
    return sentAtFloorsKw(sentAs(station), p.allocation.allocatedKw, stopping);
  };
  const capped = (list: AllocationResult[]): AllocationResult[] =>
    list.map((a) => {
      if (connectorStations.has(a.stationDbId)) return a;
      const held = heldToBoxes(a);
      const cap = stoppingCapKw(a.stationDbId);
      const kw = cap == null ? held.allocatedKw : Math.min(held.allocatedKw, cap);
      return { ...held, allocatedKw: atFloors(a.stationDbId, kw) };
    });
  const baseKw = new Map(split.baseKw);
  for (const id of connectorStations) baseKw.delete(id);
  for (const [id, kw] of baseKw) {
    const cap = boxCaps.get(id);
    if (cap != null && kw > cap) baseKw.set(id, atFloors(id, cap));
    const stopCap = stoppingCapKw(id);
    const base = baseKw.get(id) ?? kw;
    if (stopCap != null && base > stopCap) baseKw.set(id, atFloors(id, stopCap));
    // The base is in force once the credit ends: it is a station limit too (I11).
    baseKw.set(id, atFloors(id, baseKw.get(id) ?? kw));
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
    sessionStops,
    ...(input.previous != null && previous != null && evseReadingsChanged(input.previous, previous)
      ? { readingsChanged: true as const }
      : {}),
    unboundBreaches: withBreachReasons(
      [
        ...unboundBreaches(hierarchy, unboundKw, new Set(breachReasons.keys())),
        ...unitBoxBreaches(managed, unboundStations, partlyUnbound),
      ],
      breachReasons,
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

/** Marks the allocations of the stations split per phase with their phase shares. */
export function withPhaseWeights(
  allocations: readonly AllocationResult[],
  hierarchy: readonly HierarchyNode[],
): AllocationResult[] {
  const weightsById = new Map<string, PhaseLoad>();
  const visit = (node: HierarchyNode): void => {
    const [lone] = node.stations;
    if (lone != null) {
      const weights = stationSplitWeights(node, lone);
      if (weights != null) weightsById.set(lone.id, weights);
    }
    for (const child of node.children) visit(child);
  };
  for (const root of hierarchy) visit(root);
  return allocations.map((a) => {
    const weights = weightsById.get(a.stationDbId);
    return weights != null ? { ...a, phaseWeights: weights } : a;
  });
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

function withBreachReasons(
  nodes: UnboundBreachNode[],
  reasons: ReadonlyMap<string, UnboundBreachReason>,
): UnboundBreachNode[] {
  return nodes.map((n) => ({
    ...n,
    reasons: Object.fromEntries(n.stationDbIds.map((id) => [id, reasons.get(id) ?? 'no_answer'])),
  }));
}
