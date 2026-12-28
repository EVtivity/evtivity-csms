// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  cutAwaitsFollowReading,
  followReadingDue,
  followReadingDueAfter,
  heldLimitOf,
  limitCleared,
  limitMightKw,
  limitPartKw,
  readingAboveHeld,
  type LimitRecord,
} from './load-limit-state.js';
import { evseReadingKw, mightEnforceKw } from './load-limit-might.js';
import {
  EPSILON_KW,
  type AllocationResult,
  type ChargingRateUnit,
  type HierarchyNode,
  type StationPowerInfo,
} from './load-management-model.js';
import { LOAD_MANAGEMENT_STACK_LEVEL } from './load-management-profiles.js';
import { creditMayHold } from './load-limit-credit.js';
import { onEvseDefaults } from './load-limit-evse-records.js';
import {
  nodeCapacityKw,
  stationStopsNotInForce,
  summarizeSiteCapacity,
  type UnboundBreachNode,
} from './load-management-rules.js';
import { parseAppliedAllocations, type AppliedAllocation } from './load-limit-records.js';
import { stationRetryInBackoff } from './load-limit-backoff.js';
import { heldByForeignProfile } from './load-limit-reservations.js';
import {
  orderStationLimitIssues,
  STATION_LIMIT_SEVERITY,
  type SiteLimitHealth,
  type StationLimitIssue,
  type StationLimitState,
} from './station-limit-status.js';

// The views of a station's limit records for the API replies.

/** What a view shows of one limit record. */
export type LimitRecordStatus = 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';

export interface StationLimitRecordView {
  kind: 'evse_defaults' | 'station_limit';
  /** The records of the station's method: the station limit (EVSE 0), else one per connector default. */
  records: Array<{ evseNumber: number; status: LimitRecordStatus }>;
  /**
   * What the station may still hold of the earlier method, each until its clear is accepted:
   * the station limit (EVSE 0) on EVSE defaults, retired EVSE defaults and retired TxProfiles.
   */
  retired: Array<{ evseNumber: number }>;
}

/** A record's status for the views. */
export function limitRecordStatus(record: LimitRecord | undefined): LimitRecordStatus {
  switch (record?.state) {
    case 'accepted':
      return 'accepted';
    case 'awaiting':
      return 'awaiting';
    case 'refused':
      return 'refused';
    case 'lost':
      return 'lost';
    default:
      return 'unknown';
  }
}

/** The view of a station's limit records, for the switch-over of a Charging Limit Check. */
export function stationLimitRecordView(entry: AppliedAllocation): StationLimitRecordView {
  const cleared = limitCleared(entry.limit);
  const retiredEvses = [
    ...(entry.retiredDefaults ?? []),
    ...(entry.retiredEvses ?? []).filter((e) => e.cleared !== true),
  ].map((r) => ({ evseNumber: r.evseNumber }));
  if (onEvseDefaults(entry)) {
    return {
      kind: 'evse_defaults',
      records: (entry.evseDefaults ?? []).map((d) => ({
        evseNumber: d.evseNumber,
        status: limitRecordStatus(d.limit),
      })),
      // A station limit not known to be cleared is owed its clear (`stationLimitClearDue`).
      retired: [...(cleared ? [] : [{ evseNumber: 0 }]), ...retiredEvses],
    };
  }
  return {
    kind: 'station_limit',
    // An accepted clear holds no limit: the next station limit was not sent yet.
    records: [{ evseNumber: 0, status: cleared ? 'unknown' : limitRecordStatus(entry.limit) }],
    retired: retiredEvses,
  };
}

/**
 * True while an EVSE limit was lowered and no reading taken after the station
 * accepted it shows the car follows it (R6): it counts at what the EVSE held
 * before, above what was sent (`limitPartKw`), or with no bound.
 */
function awaitsReadingAfterLowered(record: LimitRecord): boolean {
  if (cutAwaitsFollowReading(record)) return true;
  if (record.state !== 'accepted') return false;
  const part = limitPartKw(record);
  return part != null && record.sentKw != null && part > record.sentKw + EPSILON_KW;
}

/**
 * The EVSE numbers of a station whose lowered limit waits for a meter reading
 * that shows the car follows it, in EVSE order: its EVSE defaults on EVSE
 * defaults, else its TxProfiles.
 */
export function evsesAwaitingReading(entry: AppliedAllocation | undefined): number[] {
  if (entry == null) return [];
  const records: Array<{ evseNumber: number; limit?: LimitRecord }> = onEvseDefaults(entry)
    ? (entry.evseDefaults ?? [])
    : (entry.evses ?? []).filter((e) => e.cleared !== true);
  const numbers = records
    .filter((r) => r.limit != null && awaitsReadingAfterLowered(r.limit))
    .map((r) => r.evseNumber);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** What the check of a draw above its limit reads of a station. */
export type StationDraw = Pick<
  StationPowerInfo,
  'currentDrawKw' | 'drawMeasured' | 'localGenerationKw' | 'sessions'
>;

/** Since when the station holds no higher limit than now, epoch ms; null: not known. */
export function stationLimitHeldSinceMs(entry: AppliedAllocation): number | null {
  return heldLimitOf(entry.limit)?.sinceMs ?? null;
}

/**
 * True when the station's measured draw stays above the station limit it holds
 * (`readingAboveHeld`). Judged on the oldest reading of its charging EVSEs, so
 * no reading from before the limit counts. A credit profile that may still hold
 * and the local generation the station reports (K27) add to the limit. A
 * station on EVSE defaults holds no station limit.
 */
export function drawsAboveStationLimit(entry: AppliedAllocation, station: StationDraw): boolean {
  if (onEvseDefaults(entry) || station.drawMeasured === false) return false;
  let held = heldLimitOf(entry.limit);
  if (held == null) return false;
  let readAtMs = Number.POSITIVE_INFINITY;
  for (const s of station.sessions ?? []) {
    if (s.drawKw == null || s.drawKw <= 0) continue;
    readAtMs = Math.min(readAtMs, s.drawAtMs ?? Number.NEGATIVE_INFINITY);
  }
  if (!Number.isFinite(readAtMs)) return false;
  if (entry.credit != null && creditMayHold(entry.credit.until, readAtMs)) {
    const credit = heldLimitOf(entry.credit.limit);
    if (credit == null) return false;
    held = {
      kw: Math.max(held.kw, credit.kw),
      sinceMs: Math.max(held.sinceMs, credit.sinceMs),
    };
  }
  return readingAboveHeld(held, {
    kw: station.currentDrawKw - (station.localGenerationKw ?? 0),
    atMs: readAtMs,
  });
}

/** The EVSEs whose reading stays above the EVSE limit they hold, in EVSE order. */
export function evsesAboveLimit(entry: AppliedAllocation): number[] {
  const records: Array<{ evseNumber: number; limit?: LimitRecord }> = onEvseDefaults(entry)
    ? (entry.evseDefaults ?? [])
    : (entry.evses ?? []).filter((e) => e.cleared !== true);
  const numbers = records
    .filter(({ limit }) => {
      const held = limit == null ? undefined : heldLimitOf(limit);
      return held != null && limit?.reading != null && readingAboveHeld(held, limit.reading);
    })
    .map((r) => r.evseNumber);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** Every EVSE of a site whose lowered limit waits for a reading, from the stored `applied_allocations`. */
export function siteEvsesAwaitingReading(
  applied: unknown,
): Array<{ stationDbId: string; evseNumber: number }> {
  return (parseAppliedAllocations(applied) ?? []).flatMap((entry) =>
    evsesAwaitingReading(entry).map((evseNumber) => ({
      stationDbId: entry.stationDbId,
      evseNumber,
    })),
  );
}

/**
 * When the oldest lowered EVSE limit of the station that still waits for a
 * reading was accepted (epoch ms); null when none waits.
 */
export function awaitingReadingSinceMs(entry: AppliedAllocation | undefined): number | null {
  if (entry == null) return null;
  const records: Array<{ limit?: LimitRecord }> = onEvseDefaults(entry)
    ? (entry.evseDefaults ?? [])
    : (entry.evses ?? []).filter((e) => e.cleared !== true);
  let since: number | null = null;
  for (const { limit } of records) {
    if (limit == null || !awaitsReadingAfterLowered(limit) || limit.acceptedAtMs == null) continue;
    since = since == null ? limit.acceptedAtMs : Math.min(since, limit.acceptedAtMs);
  }
  return since;
}

/** What the site health derivation reads of a site allocation (the cycle's or the GET's). */
export interface SiteLimitHealthAllocation {
  status: { totalDrawKw: number; stations: readonly StationPowerInfo[] };
  hierarchy: readonly HierarchyNode[];
  reservedKw: ReadonlyMap<string, number>;
  allocations: readonly AllocationResult[];
  heldStations: ReadonlySet<string>;
  raiseHeldBeside?: ReadonlyMap<string, string[]> | undefined;
  unboundBreaches?: readonly UnboundBreachNode[] | undefined;
}

/**
 * The limit status of every station of a site from its live allocation and
 * its records: the Load Management tab, the Dashboard snapshot the cycle
 * stores and the metrics read it alike. A station unbound below a node the
 * live breach names is Over Limit while that node measures a draw above its
 * capacity, else May Exceed Limit.
 */
export function siteStationLimitStatuses(input: {
  allocation: SiteLimitHealthAllocation;
  appliedAllocations: unknown;
  nowMs: number;
}): Map<string, StationLimitIssue[]> {
  const { allocation, nowMs } = input;
  const entries = new Map(
    (parseAppliedAllocations(input.appliedAllocations) ?? []).map((e) => [e.stationDbId, e]),
  );
  const allocated = new Map<string, number>([
    ...allocation.reservedKw,
    ...allocation.allocations.map((a): [string, number] => [a.stationDbId, a.allocatedKw]),
  ]);
  const ocppIdOf = new Map(allocation.status.stations.map((st) => [st.id, st.stationId]));
  // A held station shows the wait only while its allocation is a raise.
  const raiseWaits = new Map(
    [...(allocation.raiseHeldBeside ?? new Map<string, string[]>())].filter(([id]) => {
      const kw = allocated.get(id);
      return kw != null && stationRaisePending(entries.get(id), kw, nowMs);
    }),
  );
  const nodes = new Map<string, HierarchyNode>();
  const walk = (list: readonly HierarchyNode[]): void => {
    for (const node of list) {
      nodes.set(node.id, node);
      walk(node.children);
    }
  };
  walk(allocation.hierarchy);
  const over = new Set<string>();
  const mayExceed = new Set<string>();
  for (const breach of allocation.unboundBreaches ?? []) {
    const node = nodes.get(breach.nodeId);
    const measuredOver = node != null && node.currentDrawKw > nodeCapacityKw(node) + EPSILON_KW;
    for (const id of breach.stationDbIds) (measuredOver ? over : mayExceed).add(id);
  }
  return new Map(
    allocation.status.stations.map((s) => [
      s.id,
      stationLimitStatus({
        entry: entries.get(s.id),
        nowMs,
        isOnline: s.isOnline,
        reserved: allocation.reservedKw.has(s.id),
        heldForLimitCheck: allocation.heldStations.has(s.id),
        foreignProfile: heldByForeignProfile(s),
        overLimit: over.has(s.id),
        mayExceedLimit: mayExceed.has(s.id),
        station: s,
        raiseWaitsFor: (raiseWaits.get(s.id) ?? []).map((id) => ocppIdOf.get(id) ?? id),
      }),
    ]),
  );
}

/**
 * The health snapshot of a site for the Dashboard and the metrics: its draw
 * against its capacity and the limit status of every station on a circuit,
 * from the same derivation as the Load Management tab.
 */
export function siteLimitHealth(input: {
  allocation: SiteLimitHealthAllocation;
  appliedAllocations: unknown;
  nowMs: number;
}): SiteLimitHealth {
  const { allocation, nowMs } = input;
  const statuses = siteStationLimitStatuses(input);
  const entries = new Map(
    (parseAppliedAllocations(input.appliedAllocations) ?? []).map((e) => [e.stationDbId, e]),
  );
  const { siteLimitKw } = summarizeSiteCapacity([...allocation.hierarchy], allocation.reservedKw);
  const drawKw = allocation.status.totalDrawKw;
  return {
    version: 1,
    at: new Date(nowMs).toISOString(),
    drawKw,
    capacityKw: siteLimitKw,
    overCapacity: allocation.hierarchy.length > 0 && drawKw > siteLimitKw + EPSILON_KW,
    stations: allocation.status.stations
      .filter((s) => s.circuitId != null)
      .map((s) => {
        const since = awaitingReadingSinceMs(entries.get(s.id));
        return {
          id: s.id,
          stationId: s.stationId,
          limitStatus: statuses.get(s.id) ?? [],
          ...(since != null ? { awaitingReadingSinceMs: since } : {}),
        };
      }),
  };
}

/**
 * True when the allocation of a station goes above the highest limit it might
 * enforce now (`mightEnforceKw`), so sending it is a raise. A station with no
 * known bound has none.
 */
export function stationRaisePending(
  entry: AppliedAllocation | undefined,
  allocatedKw: number,
  nowMs: number,
): boolean {
  const might = mightEnforceKw(entry, { nowMs });
  return might != null && allocatedKw > might + EPSILON_KW;
}

/** What the station limit status reads beside the station's records. */
export interface StationLimitStatusInput {
  /** The station's load management entry; undefined: none yet. */
  entry: AppliedAllocation | undefined;
  nowMs: number;
  isOnline: boolean;
  /** Load management keeps power for the station as a fixed load (`limitReservations`). */
  reserved: boolean;
  /** A Charging Limit Check holds the station (`heldForLimitCheck`). */
  heldForLimitCheck: boolean;
  /** The station holds a charging profile load management does not bound. */
  foreignProfile: boolean;
  /** A node over the station measures a draw above its capacity now, with this station unbound below it. */
  overLimit: boolean;
  /** Counted at its rating, the unbound station could put a node over its capacity (the live breach). */
  mayExceedLimit: boolean;
  /** The station's measured draw, to tell one that stays above its limit. */
  station: StationDraw;
  /** OCPP ids of the stations whose reading a held raise of this station waits for. */
  raiseWaitsFor: readonly string[];
}

/**
 * The one status of a station's load management limit, from its records
 * through the state model: every issue it has, most severe first (error,
 * warning, then neutral while load management waits). Empty: every limit is
 * in force. Display only.
 */
export function stationLimitStatus(input: StationLimitStatusInput): StationLimitIssue[] {
  const { entry } = input;
  const issue = (state: StationLimitState, extra: Partial<StationLimitIssue> = {}) => ({
    state,
    severity: STATION_LIMIT_SEVERITY[state],
    ...extra,
  });
  const statuses = recordStatuses(entry);
  const issues: StationLimitIssue[] = [];
  if (statuses.includes('refused') || stationRetryInBackoff(entry, input.nowMs)) {
    issues.push(issue('refused_retrying'));
  }
  if (statuses.includes('lost')) issues.push(issue('no_reply_retrying'));
  if (entry != null && stationStopsNotInForce(entry)) issues.push(issue('session_stop_refused'));
  if (input.foreignProfile) issues.push(issue('other_limit_found'));
  if (!input.isOnline && input.reserved) issues.push(issue('offline_power_kept'));
  if (input.heldForLimitCheck) issues.push(issue('held_for_limit_check'));
  // Reserved online with no other cause: its limit goes out every cycle until it answers.
  const otherReserveCause = issues.length > 0;
  // A cleared station limit under the Whole-Station Limit keeps no power, but nothing is in force.
  const notSentYet = entry != null && !onEvseDefaults(entry) && limitCleared(entry.limit);
  if (
    statuses.includes('awaiting') ||
    (input.isOnline && (input.reserved || notSentYet) && !otherReserveCause)
  ) {
    const reset =
      entry != null && unboundLimitReasons(entry).some((r) => r.reason === 'limit_reset');
    issues.push(issue('waiting_for_reply', reset ? { cause: 'limit_reset' } : {}));
  }
  // A Charging Limit Check runs its own profiles on the station: nothing to judge.
  const above = entry == null || input.heldForLimitCheck ? [] : evsesAboveLimit(entry);
  const stationAbove =
    entry != null && !input.heldForLimitCheck && drawsAboveStationLimit(entry, input.station);
  if (above.length > 0) issues.push(issue('above_limit', { evseNumbers: above }));
  else if (stationAbove) issues.push(issue('above_limit'));
  // An EVSE proven above its limit no longer waits for a reading.
  const evseNumbers = evsesAwaitingReading(entry).filter((n) => !above.includes(n));
  if (evseNumbers.length > 0) issues.push(issue('waiting_for_reading', { evseNumbers }));
  if (input.raiseWaitsFor.length > 0) {
    issues.push(issue('raise_waiting', { stations: [...input.raiseWaitsFor] }));
  }
  if (input.overLimit) issues.push(issue('over_limit'));
  else if (input.mayExceedLimit) issues.push(issue('may_exceed_limit'));
  return orderStationLimitIssues(issues);
}

/** The reply states of a station's limit records: its method's records and its TxProfiles. */
function recordStatuses(entry: AppliedAllocation | undefined): LimitRecordStatus[] {
  if (entry == null) return [];
  return [
    ...stationLimitRecordView(entry).records.map((r) => r.status),
    ...(entry.evses ?? [])
      .filter((e) => e.cleared !== true && e.limit != null)
      .map((e) => limitRecordStatus(e.limit)),
  ];
}

/** The value of one EVSE default of a station on EVSE defaults, for the views. */
export interface EvseDefaultView {
  evseNumber: number;
  unitId: string | null;
  kind: 'ac' | 'dc';
  limitA: number | null;
  limitKw: number;
  rateUnit: ChargingRateUnit;
  /** The stack level the default goes out at (0: Relative, 1: Absolute). */
  stackLevel: 0 | 1;
  /** What held the default when it was sent; null for a record without one. */
  reason: string | null;
}

/** The EVSE defaults of a station on EVSE defaults; empty on a station limit. */
export function evseDefaultViews(entry: AppliedAllocation | undefined): EvseDefaultView[] {
  if (entry == null || !onEvseDefaults(entry)) return [];
  return (entry.evseDefaults ?? []).map((d) => ({
    evseNumber: d.evseNumber,
    unitId: d.unitId,
    kind: d.kind,
    limitA: d.limitA,
    limitKw: d.limitKw,
    rateUnit: d.rateUnit,
    stackLevel: d.stackLevel ?? LOAD_MANAGEMENT_STACK_LEVEL,
    reason: d.reason ?? null,
  }));
}

/**
 * Why a limit of a station has no bound the CSMS can count (issue 76): its
 * answer did not come in time, the station refused it, it was reset (a reboot,
 * a cleared profile, a load management settings or limit method change), the
 * car draws above an accepted limit with no earlier bound, it was never sent,
 * the clear of an earlier limit was not answered, or the stop of a session that
 * ignored its pause was refused or not answered (R7).
 */
export type UnboundLimitReason =
  | 'late_answer'
  | 'refused'
  | 'limit_reset'
  | 'above_accepted_limit'
  | 'never_sent'
  | 'clear_not_answered'
  | 'stop_not_answered';

function unboundReason(record: LimitRecord | undefined): UnboundLimitReason | null {
  if (record == null) return 'never_sent';
  if (limitMightKw(record) != null) return null;
  switch (record.state) {
    case 'awaiting':
    case 'lost':
      // A send of no limit is a clear: until it is answered the earlier limit may hold.
      return record.sentKw == null && record.commandId != null
        ? 'clear_not_answered'
        : 'late_answer';
    case 'refused':
      return 'refused';
    case 'accepted':
      return limitCleared(record) ? 'limit_reset' : 'above_accepted_limit';
    case 'unknown':
      return (record.sentProfileIds ?? []).length > 0 ? 'limit_reset' : 'never_sent';
  }
}

/**
 * The limits of a station that count with no bound, each with its reason: on
 * EVSE defaults one per EVSE (a retired default still to clear too), else the
 * station limit and its credit profile (EVSE null).
 */
export function unboundLimitReasons(
  entry: AppliedAllocation | undefined,
): Array<{ evseNumber: number | null; reason: UnboundLimitReason }> {
  if (entry == null) return [{ evseNumber: null, reason: 'never_sent' }];
  // A stop refused or not answered counts the station at its rating (R7).
  const stop: Array<{ evseNumber: number | null; reason: UnboundLimitReason }> =
    stationStopsNotInForce(entry) ? [{ evseNumber: null, reason: 'stop_not_answered' }] : [];
  return [...stop, ...recordReasons(entry)];
}

function recordReasons(
  entry: AppliedAllocation,
): Array<{ evseNumber: number | null; reason: UnboundLimitReason }> {
  const result: Array<{ evseNumber: number | null; reason: UnboundLimitReason }> = [];
  if (onEvseDefaults(entry)) {
    const seen = new Set<number>();
    for (const d of [...(entry.evseDefaults ?? []), ...(entry.retiredDefaults ?? [])]) {
      if (seen.has(d.evseNumber)) continue;
      const reason = unboundReason(d.limit);
      if (reason == null) continue;
      seen.add(d.evseNumber);
      result.push({ evseNumber: d.evseNumber, reason });
    }
    return result.sort((a, b) => (a.evseNumber ?? 0) - (b.evseNumber ?? 0));
  }
  const station = unboundReason(entry.limit);
  if (station != null) return [{ evseNumber: null, reason: station }];
  // A credit profile adds while it may hold; an accepted clear holds none.
  const credit =
    entry.credit != null && entry.credit.limit.state !== 'accepted'
      ? unboundReason(entry.credit.limit)
      : null;
  return credit != null ? [{ evseNumber: null, reason: credit }] : result;
}

/** The EVSE limit a reply answers: an EVSE default by EVSE number, a TxProfile by transaction. */
export type EvseLimitTarget = { evseNumber: number } | { transactionId: string };

/** An EVSE's latest reading as the projection reads it back (receipt time, epoch ms). */
export interface EvseFollowReading {
  drawKw: number | null;
  drawAtMs: number | null;
  drawA: number | null;
  drawAAtMs: number | null;
}

/**
 * D6 and D9: the EVSE number to ask a reading of when the station accepted the
 * EVSE limit of `target` sent as `commandId` and its record waits for one (no
 * session bound yet, or a cut not yet followed); null when none is due. With
 * `read` (the second ask) the EVSE's latest reading is read first, so a reading
 * that proves the car follows asks nothing (`applied` is the stored
 * `applied_allocations`).
 */
export function evseLimitAwaitsReading(
  applied: unknown,
  stationDbId: string,
  target: EvseLimitTarget,
  commandId: string,
  read?: { reading: EvseFollowReading; nowMs: number },
): { evseNumber: number } | null {
  const entry = (parseAppliedAllocations(applied) ?? []).find((e) => e.stationDbId === stationDbId);
  const limit =
    'transactionId' in target
      ? entry?.evses?.find((e) => e.transactionId === target.transactionId)
      : entry?.evseDefaults?.find((d) => d.evseNumber === target.evseNumber);
  if (limit?.limit == null) return null;
  const reading =
    read == null
      ? null
      : evseReadingKw(read.reading, limit, 'phases' in limit ? (limit.phases ?? 3) : 3, undefined);
  const due =
    read == null
      ? followReadingDue(limit.limit, commandId)
      : followReadingDueAfter(limit.limit, commandId, reading, read.nowMs);
  return due ? { evseNumber: limit.evseNumber } : null;
}
