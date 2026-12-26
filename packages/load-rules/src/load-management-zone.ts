// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { mightEnforceKw, type StoredLimit } from './load-limit-might.js';
import { EPSILON_KW, type AppliedAllocation } from './load-limit-records.js';
import { ABOVE_LIMIT_AFTER_MS } from './load-limit-state.js';
import { drawsAboveStationLimit, stationLimitHeldSinceMs } from './load-limit-views.js';
import type {
  AllocationResult,
  StationPowerInfo,
  ZoneCount,
  ZoneLoad,
} from './load-management-model.js';

/** The schema version of the zone configuration and the zone status. */
export const ZONE_SCHEMA_VERSION = 2;

/** The reason of a station that does not report its highest charging profile stack level. */
export const STACK_LEVEL_UNKNOWN = 'level-unknown';

/** What a controller reports about its zone to the CSMS after every cycle (`ZoneStatus`). */
export interface ZoneStatus {
  schemaVersion: typeof ZONE_SCHEMA_VERSION;
  /** The zone configuration it runs; null: none. */
  configHash: string | null;
  /** The zone budget it enforces, kW. */
  budgetKw: number;
  /** What its stations may draw, whatever limit they accepted; null: one has no limit in force. */
  counted: ZoneCount | null;
  members: {
    stationId: string;
    state: string;
    countedKw: number | null;
    /** Why it counts at its full power, not at its limit. */
    reasons?: readonly string[];
  }[];
}

/**
 * Whether the station is a Local Controller with its zone: it takes one budget and decides itself
 * which session gets power, so no pause, verdict or session end is kept for its sessions (safety
 * spec Z1). Only the tree of the CSMS holds one.
 */
export function isZone(station: Pick<StationPowerInfo, 'zone'>): boolean {
  return station.zone !== undefined;
}

/**
 * The entries with only the decisions about sessions that are the station's own to follow (Z1):
 * the pauses of its running sessions, and its session stops. None for a Local Controller, nor
 * for a station no longer on the tree, so a zone switched on or off never hands them over.
 */
export function ownSessionDecisions(
  entries: readonly AppliedAllocation[],
  managed: readonly StationPowerInfo[],
): AppliedAllocation[] {
  const byId = new Map(managed.map((s) => [s.id, s]));
  return entries.map((entry) => {
    if (entry.pauses == null && entry.sessionStops == null) return entry;
    const station = byId.get(entry.stationDbId);
    if (station != null && !isZone(station)) return entry;
    const own = { ...entry };
    delete own.pauses;
    delete own.sessionStops;
    return own;
  });
}

const KEYS = ['kw', 'L1', 'L2', 'L3'] as const;

/** `kw` spread evenly over the phases, as a zone takes its budget. */
export const evenLoad = (kw: number): ZoneLoad => ({ kw, L1: kw / 3, L2: kw / 3, L3: kw / 3 });

const each = (value: (key: (typeof KEYS)[number]) => number): ZoneLoad => ({
  kw: value('kw'),
  L1: value('L1'),
  L2: value('L2'),
  L3: value('L3'),
});

/** The load, held in all and on each phase to `bound`. */
export const loadWithin = (load: ZoneLoad, bound: ZoneLoad): ZoneLoad =>
  each((key) => Math.min(load[key], bound[key]));

/** The highest of the loads, in all and on each phase. */
export const highestLoad = (...loads: readonly ZoneLoad[]): ZoneLoad =>
  each((key) => Math.max(0, ...loads.map((load) => load[key])));

/**
 * Counts a reserved zone at least at `loads`, in all and on each phase, beside what `reservedKw`
 * counts it at already.
 */
export function reserveAtLeast(
  station: StationPowerInfo,
  reservedKw: Map<string, number>,
  ...loads: readonly ZoneLoad[]
): void {
  const kw = reservedKw.get(station.id) ?? 0;
  const { L1, L2, L3 } = station.reservedPhaseShare ?? evenLoad(1);
  const load = highestLoad({ kw, L1: L1 * kw, L2: L2 * kw, L3: L3 * kw }, ...loads);
  const total = Math.max(load.kw, load.L1, load.L2, load.L3);
  if (total <= 0) return;
  reservedKw.set(station.id, total);
  station.reservedPhaseShare = { L1: load.L1 / total, L2: load.L2 / total, L3: load.L3 / total };
}

/** Whether the load is nowhere above `bound`, in all and on each phase. */
export const loadsWithin = (load: ZoneLoad, bound: ZoneLoad): boolean =>
  KEYS.every((key) => load[key] <= bound[key] + EPSILON_KW);

/** Rounding of a budget between A and kW: the larger of this many kW and this share. */
const BUDGET_TOLERANCE_KW = 0.1;
const BUDGET_TOLERANCE_SHARE = 0.01;

/** Whether `kw` is above a budget, past its rounding. */
export const aboveBudgetKw = (kw: number, budgetKw: number): boolean =>
  kw > budgetKw + Math.max(BUDGET_TOLERANCE_KW, budgetKw * BUDGET_TOLERANCE_SHARE);

/** Whether a load is above a zone budget, in all or on one phase. */
export const aboveBudget = (load: ZoneLoad, budgetKw: number): boolean =>
  KEYS.some((key) => aboveBudgetKw(load[key], evenLoad(budgetKw)[key]));

/** Whether a zone stays within its budget by its status, whatever its stations do. */
export const zoneWithinBudget = ({
  counted,
  budgetKw,
}: Pick<ZoneStatus, 'counted' | 'budgetKw'>): boolean =>
  counted !== null && !aboveBudget(counted.most, budgetKw);

/** The zones allocated less than what no budget lowers, in all or on one phase (Z4). */
export function zonesBelowLeast(
  stations: readonly StationPowerInfo[],
  allocations: readonly AllocationResult[],
): string[] {
  const kwOf = new Map(allocations.map((a) => [a.stationDbId, a.allocatedKw]));
  return stations
    .filter((s) => {
      const kw = kwOf.get(s.id);
      return (
        kw != null && s.zone?.status != null && !loadsWithin(s.zone.status.least, evenLoad(kw))
      );
    })
    .map((s) => s.id);
}

/**
 * What a zone counts at when it is above its budget (Z2, Z4); null while it is not: the highest
 * of its budget, what its status counts and its measured draw. `settled`: no status from before
 * the budget took hold, so it is a breach to tell the operator.
 */
export function zoneAboveBudget(
  station: StationPowerInfo,
  entry: AppliedAllocation,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): { load: ZoneLoad; settled: boolean } | null {
  const budgetKw = mightEnforceKw(entry, { nowMs, storedLimit });
  // No budget known: it is reserved at the capacity of its panel already.
  if (budgetKw == null) return null;
  const status = station.zone?.status;
  const countsAbove = status != null && aboveBudget(status.most, budgetKw);
  const drawsAbove = drawsAboveStationLimit(entry, station);
  if (!countsAbove && !drawsAbove) return null;
  const heldSinceMs = stationLimitHeldSinceMs(entry) ?? Number.POSITIVE_INFINITY;
  return {
    load: highestLoad(
      evenLoad(budgetKw),
      ...(countsAbove ? [status.most] : []),
      ...(drawsAbove ? [evenLoad(station.currentDrawKw)] : []),
    ),
    settled: drawsAbove || (status?.atMs ?? 0) >= heldSinceMs + ABOVE_LIMIT_AFTER_MS,
  };
}
