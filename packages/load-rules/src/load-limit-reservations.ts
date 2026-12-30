// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  evseReplyMayCome,
  limitInBackoff,
  limitMightKw,
  limitTransition,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from './load-limit-state.js';
import type { StationPowerInfo } from './load-management-model.js';
import { hasOnlyDcEvses } from './load-management-rate-units.js';
import { creditMayHold } from './load-limit-credit.js';
import {
  evseDefaultsMightKw,
  onEvseDefaults,
  retiredDefaultClearsDue,
  retiredEvseClearsDue,
  stationLimitClearDue,
} from './load-limit-evse-records.js';
import {
  drawBoundKw,
  mightEnforceKw,
  stationCredit,
  stationLimitRecord,
  stationMaximumKw,
  type StoredLimit,
} from './load-limit-might.js';
import { type AppliedAllocation } from './load-limit-records.js';
import type { AppliedEvseDefault } from './evse-limit-profiles.js';

// Which stations count as fixed load the allocation cannot move, and the
// confirmation waits that end in a lost record.

/** True when the record is not in force as sent: lost, refused, unknown, or in flight with no known bound. */
export function recordNotInForce(record: LimitRecord): boolean {
  if (record.state === 'awaiting') return limitMightKw(record) == null;
  return record.state === 'lost' || record.state === 'refused' || record.state === 'unknown';
}

/**
 * True while the station's Charging Limit Check holds it: a run is open, or a
 * test profile of a run still awaits its confirmed clear. Load management
 * sends it nothing (`SiteAllocation.heldStations`) and keeps it reserved.
 */
export function heldForLimitCheck(station: Pick<StationPowerInfo, 'limitCheck'>): boolean {
  const check = station.limitCheck;
  return check != null && (check.open || check.pendingTestProfiles > 0);
}

/**
 * True while EVtivity knows the station holds a charging profile load
 * management does not bound (`StationPowerInfo.foreignProfile`), or a zone has
 * no status to count by (Z4): it counts at its rating, unbound, until that ends.
 */
export function heldByForeignProfile(
  station: Partial<Pick<StationPowerInfo, 'foreignProfile' | 'zone'>>,
): boolean {
  return station.foreignProfile === true || station.zone?.status === null;
}

/**
 * Issue 76, I4: every limit record of the station is in force as sent: it is
 * not reserved (`isLimitReserved`), and no EVSE TxProfile, retired TxProfile or
 * retired default of it waits for, lost or was refused its answer. A pause
 * decided while this is false holds no 15 minutes.
 */
export function stationLimitsInForce(
  station: Pick<StationPowerInfo, 'isOnline'> &
    Partial<Pick<StationPowerInfo, 'limitCheck' | 'foreignProfile' | 'zone'>>,
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (isLimitReserved(station, entry, nowMs, storedLimit)) return false;
  if ((entry?.retiredDefaults ?? []).length > 0 || (entry?.retiredEvses ?? []).length > 0) {
    return false;
  }
  return (entry?.evses ?? []).every((e) => e.limit == null || !recordNotInForce(e.limit));
}

type ReservableStation = Pick<StationPowerInfo, 'isOnline'> &
  Partial<Pick<StationPowerInfo, 'limitCheck' | 'foreignProfile' | 'zone'>>;

/** The station is reserved whatever its records say: offline, or held by a Charging Limit Check or a foreign profile. */
function reservedByStation(station: ReservableStation): boolean {
  return !station.isOnline || heldForLimitCheck(station) || heldByForeignProfile(station);
}

/**
 * The records that reserve an online station: the ones not in force as sent, of the method that
 * holds it (its EVSE defaults, or its station limit and credit). Empty: none does. The one place
 * that picks them, for `isLimitReserved` and for `limitSettlesOnReplies`.
 */
function reservingRecords(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null,
): LimitRecord[] {
  if (entry != null && onEvseDefaults(entry)) {
    // Every default must be in force as sent, and no retired default or
    // retired TxProfile may still hold.
    const defaults = entry.evseDefaults ?? [];
    if (defaults.length === 0) return [UNKNOWN_LIMIT];
    return [
      ...[...(entry.retiredDefaults ?? []), ...(entry.retiredEvses ?? [])].map(
        (d) => d.limit ?? UNKNOWN_LIMIT,
      ),
      ...defaults.map((d) => d.limit ?? UNKNOWN_LIMIT).filter(recordNotInForce),
    ];
  }
  if (entry == null && (storedLimit == null || limitMightKw(storedLimit.limit) == null)) {
    return [storedLimit?.limit ?? UNKNOWN_LIMIT];
  }
  const records: LimitRecord[] = [];
  const limit = stationLimitRecord(entry, storedLimit);
  if (recordNotInForce(limit)) records.push(limit);
  const credit = stationCredit(entry, storedLimit);
  if (credit != null && creditMayHold(credit.until, nowMs) && recordNotInForce(credit.limit)) {
    records.push(credit.limit);
  }
  return records;
}

/**
 * True when the station is a fixed load at its draw bound: offline (it keeps
 * what it holds and may start a session), held by a Charging Limit Check or a
 * foreign profile, or a record of it is not in force as sent.
 */
export function isLimitReserved(
  station: ReservableStation,
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  return reservedByStation(station) || reservingRecords(entry, nowMs, storedLimit).length > 0;
}

/**
 * True when the next reply can end the reservation by this record: it awaits its answer, or it is
 * sent now (never sent, or a retired profile whose clear is due). A refused or lost record lasts,
 * and so does one whose next send waits for a refusal backoff.
 */
function settlesOnReply(record: LimitRecord, nowMs: number): boolean {
  if (record.state === 'awaiting') return true;
  return (
    (record.state === 'unknown' || record.state === 'accepted') && !limitInBackoff(record, nowMs)
  );
}

/**
 * True while the station is reserved (`isLimitReserved`) only until its next replies: every record
 * that reserves it settles on one. An offline or held station, and one with a refused or lost
 * record, is reserved for longer.
 */
export function limitSettlesOnReplies(
  station: ReservableStation,
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (reservedByStation(station)) return false;
  const records = reservingRecords(entry, nowMs, storedLimit);
  return records.length > 0 && records.every((record) => settlesOnReply(record, nowMs));
}

/**
 * True when the station counts with no bound (its rating): the unavoidable
 * breach (I1) names such a station.
 */
export function countedUnbounded(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  const kw = mightEnforceKw(entry, { nowMs, storedLimit });
  if (kw == null) return true;
  // On EVSE defaults with no default bound and no lower station limit, every EVSE counts at its rating.
  return (
    entry != null &&
    onEvseDefaults(entry) &&
    kw >= (evseDefaultsMightKw(entry) ?? Number.POSITIVE_INFINITY) &&
    (entry.evseDefaults ?? []).every((d) => limitMightKw(d.limit ?? UNKNOWN_LIMIT) == null) &&
    (entry.retiredEvses ?? []).every((e) => limitMightKw(e.limit ?? UNKNOWN_LIMIT) == null)
  );
}

/**
 * The EVSE defaults of a station on EVSE defaults that count with no bound (at
 * their rating) while no lower station limit bounds the station: the same rule
 * as `countedUnbounded`, per EVSE. The unavoidable breach (I1) counts them when
 * the station's other EVSEs have a bound.
 */
export function unboundEvseDefaults(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): AppliedEvseDefault[] {
  if (entry == null || !onEvseDefaults(entry)) return [];
  const kw = mightEnforceKw(entry, { nowMs, storedLimit });
  if (kw != null && kw < (evseDefaultsMightKw(entry) ?? Number.POSITIVE_INFINITY)) return [];
  return (entry.evseDefaults ?? []).filter((d) => limitMightKw(d.limit ?? UNKNOWN_LIMIT) == null);
}

/**
 * The EVSEs of a station on EVSE defaults with only some defaults unbound:
 * the unbound EVSE numbers, and each bounded default at what it
 * might enforce, in A per phase (its A scaled to that kW) and kW.
 */
export function partlyUnboundEvses(
  entry: AppliedAllocation | undefined,
  unbound: readonly AppliedEvseDefault[],
): { unbound: Set<number>; bounded: Map<number, { a: number; kw: number }> } {
  const numbers = new Set(unbound.map((d) => d.evseNumber));
  const bounded = new Map<number, { a: number; kw: number }>();
  for (const d of entry?.evseDefaults ?? []) {
    if (numbers.has(d.evseNumber)) continue;
    const kw = limitMightKw(d.limit ?? UNKNOWN_LIMIT);
    if (kw == null) continue;
    const a = d.limitA != null && d.limitKw > 0 ? (d.limitA * kw) / d.limitKw : 0;
    bounded.set(d.evseNumber, { a, kw });
  }
  return { unbound: numbers, bounded };
}

/** A session is open and some EVSE does not report Available, so a car may be charging. */
export function mayBeCharging(
  station: Pick<StationPowerInfo, 'hasActiveSession' | 'evsesAllAvailable'>,
): boolean {
  return station.hasActiveSession && station.evsesAllAvailable !== true;
}

/** The fixed load of every reserved station (`isLimitReserved`), at its draw bound. */
export function limitReservations(
  stations: readonly StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
  options: { nowMs: number; storedLimits?: ReadonlyMap<string, StoredLimit> },
): Map<string, number> {
  const byId = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  const reserved = new Map<string, number>();
  for (const station of stations) {
    const entry = byId.get(station.id);
    const storedLimit = options.storedLimits?.get(station.id) ?? null;
    if (!isLimitReserved(station, entry, options.nowMs, storedLimit)) continue;
    const kw =
      (entry?.limit.state === 'refused' && !onEvseDefaults(entry)) || heldByForeignProfile(station)
        ? Math.max(stationMaximumKw(station), station.currentDrawKw, 0)
        : drawBoundKw(station, entry, { nowMs: options.nowMs, storedLimit });
    // A test profile is sent at each connector's own rating, so the station counts at its maximum.
    const testKw =
      (station.limitCheck?.pendingTestProfiles ?? 0) > 0 ? stationMaximumKw(station) : 0;
    reserved.set(station.id, Math.max(kw, testKw));
  }
  return reserved;
}

/**
 * The entries with every record that still awaits a reply moved to lost
 * (no answer within the confirmation wait), clears included, so the station
 * is reserved and sent again.
 */
export function expireWaits(
  entries: readonly AppliedAllocation[],
  nowMs: number,
): AppliedAllocation[] {
  const expire = (record: LimitRecord): LimitRecord =>
    record.state === 'awaiting' && record.commandId != null
      ? limitTransition(record, { type: 'timeout', commandId: record.commandId, atMs: nowMs })
      : record;
  // An EVSE limit (connector default or TxProfile) whose CALL may still wait in
  // the station's queue keeps awaiting it: its answer settles it, and it is not
  // sent again behind itself (issue 76).
  const expireDefault = (record: LimitRecord): LimitRecord =>
    evseReplyMayCome(record, nowMs) ? record : expire(record);
  return entries.map((entry) => ({
    ...entry,
    limit: expire(entry.limit),
    ...(entry.credit != null
      ? { credit: { ...entry.credit, limit: expire(entry.credit.limit) } }
      : {}),
    ...(entry.evses != null
      ? {
          evses: entry.evses.map((e) =>
            e.limit != null ? { ...e, limit: expireDefault(e.limit) } : e,
          ),
        }
      : {}),
    ...(entry.evseDefaults != null
      ? {
          evseDefaults: entry.evseDefaults.map((d) =>
            d.limit != null ? { ...d, limit: expireDefault(d.limit) } : d,
          ),
        }
      : {}),
    ...(entry.retiredDefaults != null
      ? {
          retiredDefaults: entry.retiredDefaults.map((d) =>
            d.limit != null ? { ...d, limit: expire(d.limit) } : d,
          ),
        }
      : {}),
    ...(entry.retiredEvses != null
      ? {
          retiredEvses: entry.retiredEvses.map((e) =>
            e.limit != null ? { ...e, limit: expire(e.limit) } : e,
          ),
        }
      : {}),
  }));
}

/**
 * True while any limit of the entry is sent and not confirmed (awaiting a
 * reply, or lost) and not waiting for a refusal backoff: the station limit,
 * the credit, an EVSE limit or a box default.
 */
export function hasUnconfirmedLimit(entry: AppliedAllocation | undefined, nowMs: number): boolean {
  if (entry == null) return false;
  const records = [
    entry.limit,
    entry.credit?.limit,
    ...(entry.evses ?? []).map((e) => e.limit),
    ...(entry.evseDefaults ?? []).map((d) => d.limit),
  ];
  // A retired profile due its clear is sent at once, not at the refresh.
  if (
    retiredDefaultClearsDue(entry, nowMs).length > 0 ||
    stationLimitClearDue(entry, nowMs) ||
    retiredEvseClearsDue(entry, nowMs).length > 0
  ) {
    return true;
  }
  // A refused record whose backoff passed is due its retry now, not at the refresh.
  return records.some(
    (r) =>
      (r?.state === 'awaiting' || r?.state === 'lost' || r?.state === 'refused') &&
      !limitInBackoff(r, nowMs),
  );
}

/**
 * True while a DC-only station holds an accepted station limit in the other
 * unit than its next one goes out in (it moves from A to W, or its firmware
 * reports other units): the cycle sends it now, not at the refresh. A limit
 * waiting, refused or lost is sent for its own reason. Every other station keeps
 * its unit until its limits are due.
 */
export function stationUnitDue(
  entry: AppliedAllocation | undefined,
  station: Pick<StationPowerInfo, 'rateUnit' | 'stationEvses' | 'hasUntypedEvse'>,
): boolean {
  if (entry == null || onEvseDefaults(entry) || !hasOnlyDcEvses(station)) return false;
  const { limit } = entry;
  return (
    limit.state === 'accepted' &&
    limit.sentKw != null &&
    (limit.sentInW === true) !== (station.rateUnit === 'W')
  );
}
