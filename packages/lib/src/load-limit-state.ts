// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
   * An EVSE limit: the bound in force when the EVSE's session started, kW (null:
   * no bound), set by the first read that finds the session. A car kept at its
   * start default (OCPP 1.6 before errata 3.8) never draws above it.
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
}

/** One meter reading of an EVSE, converted to the terms its limit counts in. */
export interface EvseReading {
  kw: number;
  /** When the station took it (epoch ms, station clock). */
  atMs: number;
}

/**
 * How long the answer to an EVSE limit send may still come: the OCPP server
 * drops a CALL queued behind an unanswered one after 30 s and gives up on a
 * sent CALL after 30 s, and reports either. Until then the record keeps
 * awaiting its answer, and the same limit is not sent again behind it.
 */
export const EVSE_LIMIT_REPLY_BOUND_MS = 65_000;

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
 * sent and what the station might hold before it (owner decisions 2026-12-07,
 * issue 76): the station holds one of the two, and only a boot, a refusal or a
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
  const clearIds = v['clearCommandIds'];
  if ((state === 'awaiting' || state === 'lost') && sentKw == null && Array.isArray(clearIds)) {
    const list = clearIds.filter((x): x is string => typeof x === 'string' && x !== '');
    if (list.length > 0) record.clearCommandIds = list;
  }
  return record;
}
