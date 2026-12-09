// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  followReadingDue,
  followReadingDueAfter,
  limitCleared,
  limitMightKw,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { evseReadingKw } from './load-limit-might.js';
import type { ChargingRateUnit } from './load-management-model.js';
import { LOAD_MANAGEMENT_STACK_LEVEL } from './load-management-profiles.js';
import { onEvseDefaults } from './load-limit-evse-records.js';
import { stationStopsNotInForce } from './load-management-rules.js';
import { parseAppliedAllocations, type AppliedAllocation } from './load-limit-records.js';

// The views of a station's limit records for the API replies.

/** What a view shows of one limit record. */
export type LimitRecordStatus = 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';

export interface StationLimitRecordView {
  kind: 'evse_defaults' | 'station_limit';
  /** The records of the station's method: the station limit (EVSE 0), else one per connector default. */
  records: Array<{ evseNumber: number; status: LimitRecordStatus }>;
  /** Retired records of the earlier method still to clear: the station limit (EVSE 0) or EVSE defaults. */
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
  if (onEvseDefaults(entry)) {
    return {
      kind: 'evse_defaults',
      records: (entry.evseDefaults ?? []).map((d) => ({
        evseNumber: d.evseNumber,
        status: limitRecordStatus(d.limit),
      })),
      // The station limit of the earlier method, until its clear is accepted.
      retired:
        entry.limit.state !== 'unknown' && !limitCleared(entry.limit) ? [{ evseNumber: 0 }] : [],
    };
  }
  return {
    kind: 'station_limit',
    records: [{ evseNumber: 0, status: limitRecordStatus(entry.limit) }],
    retired: (entry.retiredDefaults ?? []).map((d) => ({ evseNumber: d.evseNumber })),
  };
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
