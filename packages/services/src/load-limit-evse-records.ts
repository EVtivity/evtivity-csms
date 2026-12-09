// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  EVSE_LIMIT_REPLY_BOUND_MS,
  evseReplyMayCome,
  limitCleared,
  limitInBackoff,
  limitMightKw,
  limitPartKw,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import {
  type AppliedEvseDefault,
  type AppliedEvseLimit,
  type EvseDefaultValue,
} from './evse-limit-profiles.js';
import { evseDefaultMightKw } from './load-limit-might.js';
import { type AppliedAllocation, EPSILON_KW } from './load-limit-records.js';
import { clearSent } from './load-limit-clears.js';
import { LOAD_MANAGEMENT_REFRESH_MS } from './load-management-profiles.js';
import type { ChargingRateUnit } from './load-management-model.js';
import type { EvseLimitResult } from './load-management-rules.js';
import { isLimitReserved } from './load-limit-reservations.js';

// The EVSE default and TxProfile records of a station entry: what they may
// hold and when retired ones are cleared.

/**
 * What a station on EVSE defaults might draw (safety spec I8): the sum
 * over its EVSEs of what each default might hold, a default unknown, refused or
 * never sent at the EVSE rating, a retired default still to clear at its rating
 * too; null (unlimited) when an EVSE is unrated or
 * the entry lists none.
 */
export function evseDefaultsMightKw(entry: AppliedAllocation): number | null {
  const defaults = entry.evseDefaults ?? [];
  if (defaults.length === 0) return null;
  let sum = 0;
  for (const d of defaults) {
    const defaultKw = retiredDefaultPending(entry, d.evseNumber)
      ? (d.ratingKw ?? null)
      : (evseDefaultMightKw(d) ?? d.ratingKw ?? null);
    const txKw = retiredEvseMightKw(entry, d.evseNumber, d.ratingKw ?? null);
    if (defaultKw == null || txKw === null) return null;
    sum += Math.max(defaultKw, txKw ?? 0);
  }
  // A TxProfile on an EVSE with no default of its own counts on top.
  const covered = new Set(defaults.map((d) => d.evseNumber));
  for (const e of entry.retiredEvses ?? []) {
    if (covered.has(e.evseNumber)) continue;
    const might = limitMightKw(e.limit ?? UNKNOWN_LIMIT);
    if (might == null) return null;
    sum += might;
  }
  return sum;
}

/**
 * The most the retired TxProfiles the station may still hold on EVSE
 * `evseNumber` might enforce, kW: undefined when none is pending, null when one
 * has no known bound and the EVSE has no rating.
 */
function retiredEvseMightKw(
  entry: AppliedAllocation,
  evseNumber: number,
  ratingKw: number | null,
): number | null | undefined {
  let kw: number | null | undefined;
  for (const e of entry.retiredEvses ?? []) {
    if (e.evseNumber !== evseNumber) continue;
    const might = limitMightKw(e.limit ?? UNKNOWN_LIMIT) ?? ratingKw;
    if (might == null) return null;
    kw = Math.max(kw ?? 0, might);
  }
  return kw;
}

/** The retired EVSE records a cycle's entry carries over from the station's previous one. */
export function carriedRetiredEvses(prev: AppliedAllocation | undefined): {
  retiredEvses?: AppliedEvseLimit[];
} {
  return prev?.retiredEvses != null ? { retiredEvses: prev.retiredEvses } : {};
}

/**
 * The TxProfile record the station may hold for `transactionId`: its EVSE
 * record, else its retired record (a released TxProfile keeps its refusal
 * backoff until it passes, R7).
 */
export function heldTxProfileRecord(
  entry: AppliedAllocation | undefined,
  transactionId: string,
): AppliedEvseLimit | undefined {
  return (
    entry?.evses?.find((e) => e.transactionId === transactionId) ??
    entry?.retiredEvses?.find((e) => e.transactionId === transactionId)
  );
}

/**
 * The entry with `records` (EVSE TxProfiles the send releases) added to its
 * retired EVSE records, replacing any of the same transaction; `clears`: the
 * clear going out for each, by transaction id, recorded as a send of no limit.
 */
export function withRetiredEvses(
  entry: AppliedAllocation,
  records: readonly AppliedEvseLimit[],
  clears: ReadonlyMap<string, string>,
): AppliedAllocation {
  if (records.length === 0) return entry;
  const moved = records.map((e) => {
    const clear = clears.get(e.transactionId);
    if (clear == null) return e;
    const record = e.limit ?? UNKNOWN_LIMIT;
    // The clear keeps a refusal backoff: no TxProfile of the transaction goes out before it (R7).
    const sent = clearSent(record, [clear]);
    // A TxProfile send still unanswered may yet time out or be refused: its
    // backoff must land on this record, so its accepted clear keeps it until then.
    const inFlight =
      (record.state === 'awaiting' || record.state === 'lost') &&
      record.sentKw != null &&
      record.sentAtMs != null;
    return {
      ...e,
      ...(inFlight ? { answerDueUntilMs: (record.sentAtMs ?? 0) + EVSE_LIMIT_REPLY_BOUND_MS } : {}),
      ...(inFlight && record.commandId != null ? { answerCommandId: record.commandId } : {}),
      limit: record.retryAfterMs != null ? { ...sent, retryAfterMs: record.retryAfterMs } : sent,
    };
  });
  const ids = new Set(records.map((e) => e.transactionId));
  const kept = (entry.retiredEvses ?? []).filter((e) => !ids.has(e.transactionId));
  return { ...entry, retiredEvses: [...kept, ...moved] };
}

/** The exact profile id of a retired EVSE record: its transaction's one TxProfile id. */
export function retiredEvseProfileId(stationOcppId: string, e: AppliedEvseLimit): number {
  return chargingNeedsProfileId(stationOcppId, e.transactionId);
}

/** True while a record waits for the answer to its clear (a send of no limit). */
export function clearPending(record: LimitRecord): boolean {
  return record.state === 'awaiting' && record.sentKw == null;
}

/** True while a retired EVSE record may be cleared now: no clear waiting, not in a backoff. */
export function retiredEvseClearable(e: AppliedEvseLimit, nowMs: number): boolean {
  if (e.cleared === true) return false;
  const record = e.limit ?? UNKNOWN_LIMIT;
  return !clearPending(record) && !limitInBackoff(record, nowMs);
}

/**
 * The retired EVSE TxProfiles due a ClearChargingProfile by their exact id
 * now: none clearing, none in a refusal backoff. On EVSE defaults every such
 * record; on the station limit only the records of transactions not in
 * `activeTransactions` (a session the station or the CSMS ended), so the list
 * of a station-limit station stays bounded, and none when the caller does not
 * know the active transactions. A record stays counted until its clear is
 * answered.
 */
export function retiredEvseClearsDue(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  activeTransactions?: ReadonlySet<string>,
): AppliedEvseLimit[] {
  const records = entry?.retiredEvses ?? [];
  if (onEvseDefaults(entry)) return records.filter((e) => retiredEvseClearable(e, nowMs));
  if (activeTransactions == null) return [];
  return records.filter(
    (e) => retiredEvseClearable(e, nowMs) && !activeTransactions.has(e.transactionId),
  );
}

/** True while a retired default of EVSE `evseNumber` may still hold: its clear is not confirmed. */
export function retiredDefaultPending(
  entry: AppliedAllocation | undefined,
  evseNumber: number,
): boolean {
  return (entry?.retiredDefaults ?? []).some((d) => d.evseNumber === evseNumber);
}

/** The retired defaults of the entry due a ClearChargingProfile now: none waits for an answer or a backoff. */
export function retiredDefaultClearsDue(
  entry: AppliedAllocation | undefined,
  nowMs: number,
): AppliedEvseDefault[] {
  return (entry?.retiredDefaults ?? []).filter((d) => {
    const record = d.limit ?? UNKNOWN_LIMIT;
    return !clearPending(record) && !limitInBackoff(record, nowMs);
  });
}

/**
 * True when a station on EVSE defaults clears the station limit of its earlier
 * method now. The clear is a raise: the station counts at the lower of that
 * limit and its defaults until the clear is recorded, then at its defaults. It
 * is due once every connector default is in force, no clear waits for an
 * answer, no backoff runs, and every EVSE counts at no more than its new
 * default limit (what it held before included; no known bound: its rating),
 * so the room the allocation gave the defaults holds the station after the
 * clear. It goes out with the raises, after the cuts.
 */
export function stationLimitClearDue(entry: AppliedAllocation | undefined, nowMs: number): boolean {
  if (entry == null || !onEvseDefaults(entry)) return false;
  const record = entry.limit;
  if (limitCleared(record) || clearPending(record) || limitInBackoff(record, nowMs)) return false;
  const fits = (entry.evseDefaults ?? []).every(
    (d) =>
      (evseDefaultMightKw(d) ?? d.ratingKw ?? Number.POSITIVE_INFINITY) <= d.limitKw + EPSILON_KW,
  );
  return fits && !isLimitReserved({ isOnline: true }, entry, nowMs);
}

/** True for an entry of a station held by its EVSE defaults. */
export function onEvseDefaults(entry: AppliedAllocation | undefined): boolean {
  return entry?.method === 'evse_defaults';
}

/**
 * The record holds this send already: the station accepted it, or its CALL may
 * still be answered (it may wait in the station's queue, one CALL at a time).
 * Only the record counts, never the entry's value fields, which may hold a
 * value that did not go out (a raise held back).
 */
function recordHasSend(
  record: LimitRecord | undefined,
  kw: number,
  watts: boolean,
  profileId: number | null,
  nowMs: number,
): boolean {
  return (
    record != null &&
    (record.state === 'accepted' || evseReplyMayCome(record, nowMs)) &&
    // Sent within the refresh period: a profile lost without a boot is sent again after it.
    record.sentAtMs != null &&
    nowMs - record.sentAtMs < LOAD_MANAGEMENT_REFRESH_MS &&
    record.sentKw != null &&
    Math.abs(record.sentKw - kw) <= EPSILON_KW &&
    (record.sentInW === true) === watts &&
    (profileId == null || (record.sentProfileIds ?? []).includes(profileId))
  );
}

/**
 * True while the send of this TxProfile, exactly as it would go out now, may
 * still be answered (`evseReplyMayCome`): it is not sent again behind itself on
 * the station's one connection (issue 76, review L4). An accepted TxProfile is
 * sent again as before.
 */
export function evseLimitInFlight(
  held: AppliedEvseLimit | undefined,
  next: EvseLimitResult,
  rateUnit: ChargingRateUnit,
  nowMs: number,
): boolean {
  const record = held?.limit;
  return (
    held != null &&
    record != null &&
    evseReplyMayCome(record, nowMs) &&
    record.sentKw != null &&
    Math.abs(record.sentKw - next.limitKw) <= EPSILON_KW &&
    (record.sentInW === true) === (rateUnit === 'W') &&
    (held.phaseToUse ?? null) === (next.phaseToUse ?? null)
  );
}

/**
 * True when the station accepted this TxDefaultProfile exactly as it would go
 * out now, or that send may still be answered: the same kW, unit and profile id
 * (issue 76).
 */
export function evseDefaultUnchanged(
  held: AppliedEvseDefault | undefined,
  next: EvseDefaultValue,
  profileId: number,
  nowMs: number,
): boolean {
  return (
    held != null &&
    held.evseNumber === next.evseNumber &&
    recordHasSend(held.limit, next.limitKw, next.rateUnit === 'W', profileId, nowMs)
  );
}
/**
 * True unless a station on EVSE defaults that holds no reservation counts above
 * its allocation by its defaults' limit parts: each at the higher of its limit
 * and what its EVSE held before, until a reading shows the car follows it (R6).
 * A default with no bound never fits. Readings are left out: the hierarchy
 * counts a draw above a limit as the draw.
 */
export function evseDefaultsWithinAllocation(entry: AppliedAllocation): boolean {
  if (!onEvseDefaults(entry) || entry.reserved === true) return true;
  let sumKw = 0;
  for (const d of entry.evseDefaults ?? []) {
    const part = d.limit == null ? null : limitPartKw(d.limit);
    if (part == null) return false;
    sumKw += part;
  }
  return sumKw <= entry.allocatedKw + EPSILON_KW * Math.max(1, (entry.evseDefaults ?? []).length);
}

/**
 * What a station on EVSE defaults counts once `values` went out, while a car
 * may not follow one of its defaults: each EVSE at the higher of its new value
 * and its part now, since a send keeps the part as the EVSE's earlier bound
 * (`kw`, null when one has no bound), and whether this send raises one of its
 * defaults (`raises`). A car may not follow when a default counts above what
 * it sent (R6), or when this send cuts a default below its part (D11): an
 * accepted cut counts at the part before it until a reading shows the car
 * follows, so it is counted so before the raises beside it go out
 * (`pending`: only this send's cuts count above). Undefined while every
 * default counts, after the send, at what it sent.
 */
export function evseDefaultsCountAfterSendKw(
  entry: AppliedAllocation | undefined,
  values: readonly EvseDefaultValue[],
): { kw: number | null; raises: boolean; pending?: true } | undefined {
  if (entry == null || !onEvseDefaults(entry)) return undefined;
  const held = new Map((entry.evseDefaults ?? []).map((d) => [d.evseNumber, d.limit]));
  const above = [...held.values()].some((limit) => {
    const part = limit == null ? null : limitPartKw(limit);
    return part != null && limit?.sentKw != null && part > limit.sentKw + EPSILON_KW;
  });
  const cuts = values.some((value) => {
    const limit = held.get(value.evseNumber);
    const part = limit == null ? null : limitPartKw(limit);
    return part != null && value.limitKw < part - EPSILON_KW;
  });
  const bounded = values.every((value) => {
    const limit = held.get(value.evseNumber);
    return limit != null && limitPartKw(limit) != null;
  });
  if (!above && !(cuts && bounded)) return undefined;
  const raises = values.some((value) => {
    const sent = held.get(value.evseNumber)?.sentKw;
    return sent == null || value.limitKw > sent + EPSILON_KW;
  });
  let sumKw = 0;
  for (const value of values) {
    const limit = held.get(value.evseNumber);
    const part = limit == null ? null : limitPartKw(limit);
    if (part == null) return { kw: null, raises };
    sumKw += Math.max(value.limitKw, part);
  }
  return above ? { kw: sumKw, raises } : { kw: sumKw, raises, pending: true };
}

/** An EVSE default value with the record its EVSE holds (a skipped, unchanged default). */
export function defaultWithRecord(
  value: EvseDefaultValue,
  held: AppliedEvseDefault | undefined,
): AppliedEvseDefault {
  return held?.limit != null ? { ...value, limit: held.limit } : { ...value };
}
