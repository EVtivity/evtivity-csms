// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LOAD_MANAGEMENT_CYCLE_MS } from './load-management-model.js';

/**
 * What the CSMS knows about one load management limit at a station (the
 * station limit at stack level 1, the credit profile at stack level 2, a
 * connector default or the TxProfile of one transaction): the state machine of
 * the load management safety spec. Pure: the cycle, the station reply writers
 * and the send outcome use the same transitions.
 *
 * - `unknown`: no limit of ours is known to hold (never sent, a boot, a
 *   cleared profile): no bound.
 * - `awaiting`: `sentKw` went out as `commandId` and has no reply yet; the
 *   station may hold it or anything up to `mightKw` from before. A send with
 *   no `sentKw` is a clear: no bound until it is accepted.
 * - `accepted`: the reply to `commandId` accepted `sentKw` (a clear: no limit held).
 * - `lost`: the send got no answer in time or was never published; the station
 *   may hold up to `mightKw` (null: no bound).
 * - `refused`: the station refused the send and may run without our limit.
 */
type LimitState = 'unknown' | 'awaiting' | 'accepted' | 'lost' | 'refused';

const LIMIT_STATES: readonly LimitState[] = ['unknown', 'awaiting', 'accepted', 'lost', 'refused'];

export interface LimitRecord {
  state: LimitState;
  /** The command of the last send; a reply changes the record only for it. */
  commandId?: string;
  /** The limit of the last send, in kW; absent for a clear. */
  sentKw?: number;
  /** A clear sent as one command per profile id: the commands before `commandId`. */
  clearCommandIds?: string[];
  /** The highest limit the station might hold apart from `sentKw`; null: no bound. */
  mightKw: number | null;
  /** `sentKw` went out as a W limit. */
  sentInW?: true;
  /** `mightKw` may be a W limit. */
  mightInW?: true;
  /** The station refused or let time out this many sends in a row (reset by an accepted reply or a boot). */
  refusals?: number;
  /** After a refusal or a timeout: the record is not sent again before this time (epoch ms). */
  retryAfterMs?: number;
  /** Every profile id the station may still hold from a send of this record (the ids a clear names). */
  sentProfileIds?: number[];
  /** The validTo the last send went out with (a credit profile: the latest end it may hold). */
  sentUntil?: string;
  /** When the station accepted `sentKw` (epoch ms, CSMS time). */
  acceptedAtMs?: number;
  /** An EVSE limit: when its last send was recorded (epoch ms, CSMS time). */
  sentAtMs?: number;
  /**
   * An EVSE limit: what the EVSE might hold before the last send by the limits
   * it was sent, its reading left out, kW (null: no bound, its rating). It
   * counts until a reading taken after the acceptance comes in or the EVSE's
   * session ends: firmware may accept a lower limit and keep a running
   * transaction at the old one.
   */
  priorLimitKw?: number | null;
  /**
   * An EVSE limit: the session's bound, kW (null: no bound). The first read that
   * finds the session sets it to the bound in force then; a reading after an
   * accepted limit at or below it (within the tolerance) raises it to that limit
   * for the rest of the session (D5). A car kept at its start default (OCPP 1.6
   * before errata 3.8) never draws above it.
   */
  sessionStartKw?: number | null;
  /** An EVSE limit: the EVSE's latest meter reading in the limit's terms (kW, all its phases). */
  reading?: EvseReading;
  /**
   * A cut went out before `commandId` and was not answered when it did: a
   * timeout while this is set leaves the station with no bound until the
   * answer to the newest send.
   */
  cutUnanswered?: true;
  /**
   * For the warning of a station above its limit only: the highest limit the
   * station may hold and since when it holds none higher, kept while a refresh or
   * a raise is sent. Absent: `sentKw` since `acceptedAtMs` (`heldLimitOf`). No
   * allocation reads it.
   */
  heldLimit?: HeldLimit;
}

/** The highest limit a station may hold (kW), and since when it holds none higher (epoch ms). */
export interface HeldLimit {
  kw: number;
  sinceMs: number;
}

/** One meter reading of an EVSE, converted to the terms its limit counts in. */
export interface EvseReading {
  kw: number;
  /** When EVtivity received it (epoch ms, `meter_values.created_at`). */
  atMs: number;
}

/**
 * How long the answer to an EVSE limit send may still come. A station's lane
 * holds at most one keyed CALL per profile (18 on a 16-EVSE master), and the
 * reading requests of accepted limits go ahead of them: at most one per accepted
 * limit, two when the first was answered within 6 s. Unkeyed CALLs leave the
 * queue within 30 s, and the first response timeout drops every queued keyed
 * CALL. With every answer taking `a` seconds the last limit is answered within
 * 30 + 55a s (a <= 6 s) or 30 + 37a s: inside 10 minutes while a <= 15 s. A
 * slower station passes it: its record is then lost and resent in place,
 * counted at the higher of sent and held. Every end (an answer, a replacement, a
 * drop, a disconnect) reports a result; this bound only covers a lost one. Until
 * then the record keeps awaiting its answer and the same limit is not resent.
 */
export const EVSE_LIMIT_REPLY_BOUND_MS = 10 * 60_000;

/** True while an EVSE limit record awaits an answer that may still come (`EVSE_LIMIT_REPLY_BOUND_MS`). */
export function evseReplyMayCome(record: LimitRecord, nowMs: number): boolean {
  return (
    record.state === 'awaiting' &&
    record.priorLimitKw !== undefined &&
    record.sentAtMs != null &&
    nowMs - record.sentAtMs < EVSE_LIMIT_REPLY_BOUND_MS
  );
}

/** The wait before a refused limit is sent again: 30 s, doubling per refusal in a row. */
export const REFUSAL_BACKOFF_FIRST_MS = 30_000;
/** The longest wait before a refused limit is sent again. */
export const REFUSAL_BACKOFF_MAX_MS = 5 * 60_000;

/** The wait after the `refusals`-th refusal in a row. */
export function refusalBackoffMs(refusals: number): number {
  const n = Math.max(1, Math.floor(refusals));
  return Math.min(REFUSAL_BACKOFF_MAX_MS, REFUSAL_BACKOFF_FIRST_MS * 2 ** Math.min(n - 1, 16));
}

/** True while a refused limit waits for its backoff to pass: it is not sent again yet. */
export function limitInBackoff(record: LimitRecord, nowMs: number): boolean {
  return record.retryAfterMs != null && nowMs < record.retryAfterMs;
}

/** True for a record whose clear the station accepted: it holds no limit of this record. */
export function limitCleared(record: LimitRecord): boolean {
  return record.state === 'accepted' && record.sentKw == null;
}

function refusalsOf(record: LimitRecord): Pick<LimitRecord, 'refusals'> {
  return record.refusals != null ? { refusals: record.refusals } : {};
}

function sentOf(record: LimitRecord): Pick<LimitRecord, 'sentProfileIds' | 'sentUntil'> {
  return {
    ...(record.sentProfileIds != null && record.sentProfileIds.length > 0
      ? { sentProfileIds: [...record.sentProfileIds] }
      : {}),
    ...(record.sentUntil != null ? { sentUntil: record.sentUntil } : {}),
  };
}

function withSentId(ids: readonly number[] | undefined, id: number | undefined): number[] {
  const all = [...(ids ?? [])];
  if (id != null && !all.includes(id)) all.push(id);
  return all;
}

function backoffOf(record: LimitRecord): Pick<LimitRecord, 'refusals' | 'retryAfterMs'> {
  return {
    ...refusalsOf(record),
    ...(record.retryAfterMs != null ? { retryAfterMs: record.retryAfterMs } : {}),
  };
}

export type LimitEvent =
  /**
   * `kw` absent: a clear (a send of no limit). `watts`: the limit goes out in W
   * (a W limit may land in full on one phase). `profileId` and `until`: the
   * profile id and validTo it goes out with.
   */
  | {
      type: 'send';
      commandId: string;
      kw?: number;
      watts?: boolean;
      profileId?: number;
      until?: string;
      /** An EVSE limit: the EVSE counts at what it might hold before, until a reading after the acceptance. */
      evse?: true;
      /** When the send is recorded (epoch ms, CSMS time). */
      atMs?: number;
    }
  /** `atMs`: when the reply arrived. */
  | { type: 'accepted'; commandId: string; atMs?: number }
  /** `atMs`: when the refusal arrived; the backoff runs from it. */
  | { type: 'rejected'; commandId: string; atMs: number }
  /**
   * No answer: the confirmation wait ended, the command was never published or
   * the station was offline. `backoff`: the OCPP server reports the command
   * timed out; it starts a backoff from `atMs` like a refusal, on the record
   * of that target whatever send it waits on now.
   */
  | { type: 'timeout'; commandId: string; atMs?: number; backoff?: true }
  /** The station booted: profiles it held may be gone. */
  | { type: 'boot' }
  /**
   * An EVSE limit: what a cycle read of its EVSE at `atMs` (CSMS time). `session`
   * false: no session runs there; what it held before stops counting only once
   * the limit was accepted by then.
   */
  | { type: 'read'; session: boolean; reading: EvseReading | null; atMs: number }
  /**
   * A clear of the load management profile was accepted. `answered`: the station
   * answered that ClearChargingProfile; it answers in order, so a send still
   * waiting then went out after the clear and decides.
   */
  | { type: 'cleared'; answered?: true };

export const UNKNOWN_LIMIT: LimitRecord = { state: 'unknown', mightKw: null };

/** An accepted limit of `kw` known from a stored profile (in W: `watts`). */
export function acceptedLimit(kw: number, watts = false): LimitRecord {
  return {
    state: 'accepted',
    sentKw: kw,
    mightKw: kw,
    ...(watts ? { sentInW: true as const, mightInW: true as const } : {}),
  };
}

/**
 * True while the limit the station might enforce may be a W limit. A W limit
 * bounds the total only, so its kW count in full on every phase the station may use.
 */
export function limitMayBeWatts(record: LimitRecord): boolean {
  switch (record.state) {
    case 'unknown':
    case 'refused':
      return false;
    case 'accepted':
      return record.sentInW === true;
    case 'awaiting':
    case 'lost':
      return record.sentInW === true || record.mightInW === true;
  }
}

function inW(sent: boolean, might: boolean): Pick<LimitRecord, 'sentInW' | 'mightInW'> {
  return {
    ...(sent ? { sentInW: true as const } : {}),
    ...(might ? { mightInW: true as const } : {}),
  };
}

/**
 * The one counting function: the highest limit the station might enforce by
 * this record, in kW; null when it has no bound (its rating). Never below the
 * record's latest reading.
 */
export function limitMightKw(record: LimitRecord): number | null {
  const kw = limitPartKw(record);
  return kw == null ? null : Math.max(kw, record.reading?.kw ?? 0);
}

/**
 * The limit part of `limitMightKw`, without the reading. A cut and what an EVSE
 * held before a send are decided on it, so a car drawing a little above its
 * limit never turns a refresh at the same value into a cut.
 */
export function limitPartKw(record: LimitRecord): number | null {
  const kw = recordLimitKw(record);
  if (kw == null) return null;
  if (
    record.state !== 'accepted' ||
    record.priorLimitKw === undefined ||
    followedSinceAccepted(record, kw)
  ) {
    return kw;
  }
  // The car does not follow this limit: it keeps what it held before, or the
  // default in force when its session started.
  if (record.priorLimitKw == null || record.sessionStartKw === null) return null;
  return Math.max(kw, record.priorLimitKw, record.sessionStartKw ?? 0);
}

/**
 * An accepted EVSE limit whose session has no bound yet (it ran through a boot):
 * a reading after this acceptance at or below the limit gives it one (D5), so the
 * CSMS asks the station for that reading at once (D6).
 */
export function awaitsFollowReading(record: LimitRecord): boolean {
  return record.state === 'accepted' && record.sessionStartKw === null;
}

/**
 * An accepted EVSE limit that cut what the EVSE held before (`priorLimitKw`, or
 * a prior with no bound) for a session the last read found, while no reading
 * after the acceptance shows the car follows it: it counts at the prior limit
 * (R6) and holds the raises beside it, so the CSMS asks for that reading at once (D9).
 */
export function cutAwaitsFollowReading(record: LimitRecord): boolean {
  if (record.state !== 'accepted' || record.sentKw == null) return false;
  if (record.priorLimitKw === undefined || record.sessionStartKw === undefined) return false;
  const cut = record.priorLimitKw === null || record.sentKw < record.priorLimitKw;
  return cut && !followedSinceAccepted(record, record.sentKw);
}

/**
 * True when the accepted reply of `commandId` leaves its EVSE record waiting for
 * a reading the CSMS asks for (D6, D9): only the reply of the record's own send.
 */
export function followReadingDue(record: LimitRecord, commandId: string): boolean {
  return (
    record.commandId === commandId &&
    (awaitsFollowReading(record) || cutAwaitsFollowReading(record))
  );
}

/**
 * `followReadingDue` once the EVSE's latest reading is read as a cycle would
 * read it (`atMs`: now, CSMS time): the second ask (D9) goes out only when no
 * reading since the acceptance proves the car follows. An EVSE the last read
 * found no session on asks nothing.
 */
export function followReadingDueAfter(
  record: LimitRecord,
  commandId: string,
  reading: EvseReading | null,
  atMs: number,
): boolean {
  if (reading == null || record.sessionStartKw === undefined) {
    return followReadingDue(record, commandId);
  }
  return followReadingDue(readTransition(record, { session: true, reading, atMs }), commandId);
}

function recordLimitKw(record: LimitRecord): number | null {
  switch (record.state) {
    case 'unknown':
    case 'refused':
      return null;
    case 'lost':
      return record.mightKw;
    case 'accepted':
      return record.sentKw ?? null;
    case 'awaiting':
      return record.mightKw == null || record.sentKw == null
        ? null
        : Math.max(record.sentKw, record.mightKw);
  }
}

/**
 * How far a reading may lie above its limit and still show the car follows it,
 * kW: 1 A (the R4 tolerance) on three phases at 230 V.
 */
export const EVSE_FOLLOW_TOLERANCE_KW = 0.69;

/**
 * A reading after the acceptance at or below the limit (within the tolerance)
 * proves the car follows it. One above it does not: the car keeps what it held
 * before (a 1.6 firmware kept at its start default, or a car that started before
 * any default, which then counts with no bound and is recorded in the breach).
 */
function followedSinceAccepted(record: LimitRecord, limitKw: number): boolean {
  return (
    readSinceAccepted(record) && (record.reading?.kw ?? 0) <= limitKw + EVSE_FOLLOW_TOLERANCE_KW
  );
}

function readSinceAccepted(record: LimitRecord): boolean {
  return (
    record.reading != null &&
    record.acceptedAtMs != null &&
    record.reading.atMs >= record.acceptedAtMs
  );
}

/**
 * D8: a reading proves the car follows a limit only when it is near the limit
 * and shows a draw (not near 0 kW, which a car in SuspendedEV reads under any
 * limit), or when it came down to the limit from the reading before.
 */
function provesFollow(
  reading: EvseReading,
  limitKw: number,
  before: EvseReading | undefined,
): boolean {
  if (Math.abs(reading.kw - limitKw) > EVSE_FOLLOW_TOLERANCE_KW) return false;
  if (reading.kw > EVSE_FOLLOW_TOLERANCE_KW) return true;
  return (
    before != null && before.atMs < reading.atMs && before.kw > limitKw + EVSE_FOLLOW_TOLERANCE_KW
  );
}

/** The bound of a record for the warning: its `heldLimit`, else its accepted limit; undefined: none. */
export function heldLimitOf(record: LimitRecord): HeldLimit | undefined {
  if (record.heldLimit != null) return record.heldLimit;
  return record.state === 'accepted' && record.sentKw != null && record.acceptedAtMs != null
    ? { kw: record.sentKw, sinceMs: record.acceptedAtMs }
    : undefined;
}

/**
 * How long after a limit took hold a reading proves the draw stays above it:
 * the window of a breach (R9), the cycle that reads it and the next.
 */
export const ABOVE_LIMIT_AFTER_MS = 2 * LOAD_MANAGEMENT_CYCLE_MS;

/**
 * The share a draw may lie above its limit: a station that holds an A limit
 * draws up to 10 percent more power on a supply at the top of its voltage band
 * (EN 50160, 230 V plus or minus 10 percent).
 */
export const ABOVE_LIMIT_VOLTAGE_SHARE = 0.1;

/** True when a draw of `reading` proves that the station does not hold `held`. Display only. */
export function readingAboveHeld(held: HeldLimit, reading: EvseReading): boolean {
  const toleranceKw = Math.max(EVSE_FOLLOW_TOLERANCE_KW, ABOVE_LIMIT_VOLTAGE_SHARE * held.kw);
  return reading.atMs >= held.sinceMs + ABOVE_LIMIT_AFTER_MS && reading.kw > held.kw + toleranceKw;
}

/** The held limit after a send of `kw` (absent: a clear, no bound until it is accepted). */
function heldAfterSend(
  record: LimitRecord,
  kw: number | undefined,
): Pick<LimitRecord, 'heldLimit'> {
  const held = heldLimitOf(record);
  if (held == null || kw == null) return {};
  return { heldLimit: { kw: Math.max(held.kw, kw), sinceMs: held.sinceMs } };
}

/** The held limit after `kw` was accepted: a refresh or a raise keeps its start, a lower limit starts anew. */
function heldAfterAccepted(record: LimitRecord, kw: number): Pick<LimitRecord, 'heldLimit'> {
  const held = record.heldLimit;
  return held != null && kw >= held.kw ? { heldLimit: { kw, sinceMs: held.sinceMs } } : {};
}

/** The record is accepted and its acceptance was at or before `atMs`. */
function acceptedBy(record: LimitRecord, atMs: number): boolean {
  return (
    record.state === 'accepted' && (record.acceptedAtMs == null || record.acceptedAtMs <= atMs)
  );
}

/** The EVSE fields an EVSE limit record keeps through a transition. */
function evseOf(
  record: LimitRecord,
): Pick<LimitRecord, 'priorLimitKw' | 'sessionStartKw' | 'reading'> {
  return {
    ...(record.priorLimitKw !== undefined ? { priorLimitKw: record.priorLimitKw } : {}),
    ...(record.sessionStartKw !== undefined ? { sessionStartKw: record.sessionStartKw } : {}),
    ...(record.reading != null ? { reading: { ...record.reading } } : {}),
  };
}

function readTransition(
  record: LimitRecord,
  event: { session: boolean; reading: EvseReading | null; atMs: number },
): LimitRecord {
  const next: LimitRecord = { ...record };
  if (!event.session) {
    delete next.reading;
    delete next.sessionStartKw;
    if (acceptedBy(record, event.atMs)) delete next.priorLimitKw;
  } else {
    // The first read of a session records the bound in force when it started.
    if (record.sessionStartKw === undefined) next.sessionStartKw = limitPartKw(record);
    if (event.reading != null) next.reading = { kw: event.reading.kw, atMs: event.reading.atMs };
    // A car seen following an accepted limit keeps it as its bound until the session
    // ends, a boot or an accepted clear: a later send no longer leaves it unbound (D5).
    const sentKw = next.state === 'accepted' ? next.sentKw : undefined;
    if (
      sentKw != null &&
      event.reading != null &&
      readSinceAccepted(next) &&
      provesFollow(event.reading, sentKw, record.reading)
    ) {
      next.sessionStartKw = Math.max(next.sessionStartKw ?? sentKw, sentKw);
    }
  }
  // A read that finds the session but no new reading (the station offline, a
  // meter value not yet sent) keeps the last one: the car may still draw it (R6).
  const same =
    next.priorLimitKw === record.priorLimitKw &&
    next.sessionStartKw === record.sessionStartKw &&
    next.reading?.kw === record.reading?.kw &&
    next.reading?.atMs === record.reading?.atMs;
  return same ? record : next;
}

/** The record's last send lowered what the station might hold (its limit part, never the reading). */
function sentCut(record: LimitRecord): boolean {
  const before = record.priorLimitKw !== undefined ? record.priorLimitKw : record.mightKw;
  return record.sentKw != null && before != null && record.sentKw < before;
}

/** An EVSE limit record (a connector default or a TxProfile): its sends carry `evse`. */
function isEvseRecord(record: LimitRecord): boolean {
  return record.priorLimitKw !== undefined;
}

/**
 * What an unanswered send leaves the record bounded at: the higher of what was
 * sent and what the station might hold before it:
 * the station holds one of the two, and only a boot, a refusal or a
 * cleared profile may leave it with none. An unanswered clear has no bound.
 */
function unansweredBoundKw(record: LimitRecord): number | null {
  if (record.sentKw == null) return limitMightKw(record);
  if (isEvseRecord(record)) {
    return record.priorLimitKw == null ? null : Math.max(record.sentKw, record.priorLimitKw);
  }
  return record.mightKw == null ? null : Math.max(record.sentKw, record.mightKw);
}

/** True when a new send over `record` leaves an earlier cut unanswered. */
function cutUnansweredOver(record: LimitRecord): boolean {
  if (record.state !== 'awaiting' && record.state !== 'lost') return false;
  return record.cutUnanswered === true || (record.state === 'awaiting' && sentCut(record));
}

function answers(record: LimitRecord, commandId: string): boolean {
  return (record.state === 'awaiting' || record.state === 'lost') && record.commandId === commandId;
}

/** The record after `event`; an event that does not apply returns `record` unchanged. */
export function limitTransition(record: LimitRecord, event: LimitEvent): LimitRecord {
  switch (event.type) {
    case 'send':
      return {
        state: 'awaiting',
        commandId: event.commandId,
        ...(event.kw != null ? { sentKw: event.kw } : {}),
        mightKw: limitMightKw(record),
        ...inW(event.kw != null && event.watts === true, limitMayBeWatts(record)),
        ...refusalsOf(record),
        ...sentOf({
          ...record,
          sentProfileIds: withSentId(record.sentProfileIds, event.profileId),
          ...(event.until != null ? { sentUntil: event.until } : {}),
        }),
        ...(event.evse === true
          ? {
              ...(event.atMs != null ? { sentAtMs: event.atMs } : {}),
              priorLimitKw: limitPartKw(record),
              ...(record.sessionStartKw !== undefined
                ? { sessionStartKw: record.sessionStartKw }
                : {}),
              ...(record.reading != null ? { reading: { ...record.reading } } : {}),
            }
          : {}),
        ...(cutUnansweredOver(record) ? { cutUnanswered: true as const } : {}),
        ...heldAfterSend(record, event.kw),
      };
    case 'accepted':
      if (!answers(record, event.commandId)) return record;
      if (record.sentKw == null) {
        return { state: 'accepted', commandId: event.commandId, mightKw: null, ...sentOf(record) };
      }
      return {
        state: 'accepted',
        commandId: event.commandId,
        sentKw: record.sentKw,
        mightKw: record.sentKw,
        ...inW(record.sentInW === true, record.sentInW === true),
        ...sentOf(record),
        ...(event.atMs != null ? { acceptedAtMs: event.atMs } : {}),
        // An EVSE limit keeps when it went out: an equal limit skipped later is sent again at the refresh.
        ...(isEvseRecord(record) && record.sentAtMs != null ? { sentAtMs: record.sentAtMs } : {}),
        ...evseOf(record),
        ...heldAfterAccepted(record, record.sentKw),
      };
    case 'read':
      return readTransition(record, event);
    case 'rejected': {
      if (!answers(record, event.commandId)) return record;
      const refusals = (record.refusals ?? 0) + 1;
      const refused: LimitRecord = {
        ...record,
        state: 'refused',
        mightKw: null,
        refusals,
        retryAfterMs: event.atMs + refusalBackoffMs(refusals),
      };
      delete refused.priorLimitKw;
      delete refused.cutUnanswered;
      delete refused.clearCommandIds;
      delete refused.heldLimit;
      return refused;
    }
    case 'timeout': {
      const pending = record.state === 'awaiting' || record.state === 'lost';
      const backoff =
        event.backoff === true && event.atMs != null && pending
          ? {
              refusals: (record.refusals ?? 0) + 1,
              retryAfterMs: event.atMs + refusalBackoffMs((record.refusals ?? 0) + 1),
            }
          : {};
      if (pending && record.commandId !== event.commandId && record.cutUnanswered === true) {
        // An earlier cut timed out: the record keeps the bound of its last send,
        // which counts the earlier cut's bound too; the timeout backs it off.
        const timedOut: LimitRecord = { ...record, ...backoff };
        delete timedOut.cutUnanswered;
        return timedOut;
      }
      if (record.state !== 'awaiting' || record.commandId !== event.commandId) {
        return Object.keys(backoff).length > 0 ? { ...record, ...backoff } : record;
      }
      return {
        ...record,
        state: 'lost',
        mightKw: unansweredBoundKw(record),
        ...inW(record.sentInW === true, limitMayBeWatts(record)),
        ...backoff,
      };
    }
    case 'boot':
      return { ...UNKNOWN_LIMIT, ...sentOf(record) };
    case 'cleared':
      if (event.answered === true && record.state === 'awaiting') {
        const rest: LimitRecord = { ...record, mightKw: null };
        delete rest.mightInW;
        delete rest.heldLimit;
        return rest;
      }
      // Only an accepted reply or a boot ends the backoff of a refusing station.
      return { ...UNKNOWN_LIMIT, ...backoffOf(record), ...sentOf(record) };
  }
}

/**
 * Reads a stored record; anything else is `unknown` (no bound). A record of an
 * earlier build in a removed state, or with its list of unanswered cuts or
 * clears, is `unknown` too (fail closed).
 */
export function parseLimitRecord(value: unknown): LimitRecord {
  if (value == null || typeof value !== 'object') return UNKNOWN_LIMIT;
  const v = value as Record<string, unknown>;
  const isId = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0;
  const ids = Array.isArray(v['sentProfileIds'])
    ? [...new Set((v['sentProfileIds'] as unknown[]).filter(isId))]
    : [];
  const sentUntil =
    typeof v['sentUntil'] === 'string' && Number.isFinite(Date.parse(v['sentUntil']))
      ? v['sentUntil']
      : undefined;
  const kept: Pick<LimitRecord, 'sentProfileIds' | 'sentUntil'> = {
    ...(ids.length > 0 ? { sentProfileIds: ids } : {}),
    ...(sentUntil != null ? { sentUntil } : {}),
  };
  const state = v['state'];
  if (
    typeof state !== 'string' ||
    !(LIMIT_STATES as readonly string[]).includes(state) ||
    v['pendingCuts'] != null ||
    v['pendingClears'] != null
  ) {
    return { ...UNKNOWN_LIMIT, ...kept };
  }
  const num = (x: unknown): number | undefined =>
    typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined;
  const sentKw = num(v['sentKw']);
  const commandId =
    typeof v['commandId'] === 'string' && v['commandId'] !== '' ? v['commandId'] : undefined;
  // A record missing what its state needs is not trusted.
  if (state === 'awaiting' && commandId == null) return { ...UNKNOWN_LIMIT, ...kept };
  const record: LimitRecord = {
    state: state as LimitState,
    ...(commandId != null ? { commandId } : {}),
    ...(sentKw != null ? { sentKw } : {}),
    mightKw: num(v['mightKw']) ?? null,
    ...inW(v['sentInW'] === true, v['mightInW'] === true),
    ...kept,
  };
  const refusals = v['refusals'];
  if (typeof refusals === 'number' && Number.isInteger(refusals) && refusals >= 1) {
    record.refusals = refusals;
  }
  const retryAfterMs = num(v['retryAfterMs']);
  if (retryAfterMs != null) record.retryAfterMs = retryAfterMs;
  const sentAtMs = num(v['sentAtMs']);
  if (sentAtMs != null && (state === 'awaiting' || state === 'lost' || state === 'accepted')) {
    record.sentAtMs = sentAtMs;
  }
  const acceptedAtMs = num(v['acceptedAtMs']);
  if (acceptedAtMs != null && state === 'accepted') record.acceptedAtMs = acceptedAtMs;
  if ('priorLimitKw' in v && (state === 'accepted' || state === 'awaiting' || state === 'lost')) {
    // A previous value that does not read counts with no bound (fail closed).
    record.priorLimitKw = num(v['priorLimitKw']) ?? null;
  }
  if ('sessionStartKw' in v) record.sessionStartKw = num(v['sessionStartKw']) ?? null;
  const reading = v['reading'];
  if (reading != null && typeof reading === 'object') {
    const kw = num((reading as Record<string, unknown>)['kw']);
    const atMs = num((reading as Record<string, unknown>)['atMs']);
    if (kw != null && atMs != null) record.reading = { kw, atMs };
  }
  if ((state === 'awaiting' || state === 'lost') && v['cutUnanswered'] === true) {
    record.cutUnanswered = true;
  }
  const held = v['heldLimit'];
  if (held != null && typeof held === 'object' && state !== 'unknown' && state !== 'refused') {
    const kw = num((held as Record<string, unknown>)['kw']);
    const sinceMs = num((held as Record<string, unknown>)['sinceMs']);
    if (kw != null && sinceMs != null) record.heldLimit = { kw, sinceMs };
  }
  const clearIds = v['clearCommandIds'];
  if ((state === 'awaiting' || state === 'lost') && sentKw == null && Array.isArray(clearIds)) {
    const list = clearIds.filter((x): x is string => typeof x === 'string' && x !== '');
    if (list.length > 0) record.clearCommandIds = list;
  }
  return record;
}
