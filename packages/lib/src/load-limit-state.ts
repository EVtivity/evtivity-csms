// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * What the CSMS knows about one load management limit at a station (the
 * station limit at stack level 1, or the TxProfile of one transaction): the
 * state machine of the load management safety spec. Pure: the cycle, the
 * station reply writers and the send outcome use the same transitions.
 *
 * - `unknown`: no limit of ours is known to hold (never sent, a boot, a
 *   cleared profile, a lost send with nothing known before): unlimited.
 * - `profiled`: no record, but the stored accepted profile holds `mightKw`.
 * - `awaiting`: `sentKw` went out as `commandId` and has no reply yet; the
 *   station may hold it or anything up to `mightKw` from before.
 * - `accepted`: the reply to `commandId` accepted `sentKw`.
 * - `lost`: the send got no reply or was never published; the station may
 *   hold up to `mightKw` (null: unlimited).
 * - `refused`: the station refused the send and may run without our limit.
 * - `clearing` (credit profiles only): a ClearChargingProfile by the credit
 *   profile id went out as `commandId` for a credit profile of no known
 *   bound; until it is answered the station may still hold it: unlimited.
 */
export type LimitState =
  | 'unknown'
  | 'profiled'
  | 'awaiting'
  | 'accepted'
  | 'lost'
  | 'refused'
  | 'clearing';

export const LIMIT_STATES: readonly LimitState[] = [
  'unknown',
  'profiled',
  'awaiting',
  'accepted',
  'lost',
  'refused',
  'clearing',
];

export interface LimitRecord {
  state: LimitState;
  /** The command of the last send; a reply changes the record only for it. */
  commandId?: string;
  /** The limit of the last send, in kW; kept through every later state. */
  sentKw?: number;
  /** The highest limit the station might hold apart from `sentKw`; null: unlimited. */
  mightKw: number | null;
  /** `sentKw` went out as a W limit. */
  sentInW?: true;
  /** `mightKw` may be a W limit. */
  mightInW?: true;
  /** The station refused this many sends in a row (reset by an accepted reply or a boot). */
  refusals?: number;
  /** After a refusal: the limit is not sent again before this time (epoch ms). */
  retryAfterMs?: number;
  /**
   * Every profile id the station may still hold from a send of this record (a
   * credit profile: the ids to clear). A send adds its id; only an Accepted or
   * Unknown clear of an id removes it.
   */
  sentProfileIds?: number[];
  /** The validTo the last send went out with (a credit profile: the latest end it may hold). */
  sentUntil?: string;
  /** `clearing`: the clears still unanswered; every one must answer Accepted or Unknown. */
  pendingClears?: string[];
  /** `clearing`: the profile id each pending clear names, by position. */
  pendingClearIds?: number[];
  /**
   * A credit: the clears of a refused replacement the station refused in a row
   * (reset by an accepted credit, a resolved clear or a boot).
   */
  clearRefusals?: number;
  /** After a refused clear: the credit is not cleared again before this time (epoch ms). */
  clearRetryAfterMs?: number;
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

function refusalsOf(record: LimitRecord): Pick<LimitRecord, 'refusals'> {
  return record.refusals != null ? { refusals: record.refusals } : {};
}

/** What the record knows about the profile it last sent: kept by every transition. */
/** The last value sent, kept through unknown: a lost default goes out again at it (I8). */
function lastSentOf(record: LimitRecord): Pick<LimitRecord, 'sentKw' | 'sentInW'> {
  return {
    ...(record.sentKw != null ? { sentKw: record.sentKw } : {}),
    ...(record.sentInW === true ? { sentInW: true as const } : {}),
  };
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

function clearBackoffOf(
  record: LimitRecord,
): Pick<LimitRecord, 'clearRefusals' | 'clearRetryAfterMs'> {
  return {
    ...(record.clearRefusals != null ? { clearRefusals: record.clearRefusals } : {}),
    ...(record.clearRetryAfterMs != null ? { clearRetryAfterMs: record.clearRetryAfterMs } : {}),
  };
}

export type LimitEvent =
  /**
   * `watts`: the limit goes out in W (a W limit may land in full on one phase).
   * `profileId` and `until`: the profile id and validTo it goes out with.
   */
  | {
      type: 'send';
      commandId: string;
      kw: number;
      watts?: boolean;
      profileId?: number;
      until?: string;
    }
  | { type: 'accepted'; commandId: string }
  /**
   * `atMs`: when the refusal arrived; the backoff runs from it. `backoff: false`:
   * the refusal is of something the next send leaves out (a phase choice), so the
   * corrected limit goes out at once and counts no refusal.
   */
  | { type: 'rejected'; commandId: string; atMs: number; backoff?: false }
  /** The confirmation wait ended without a reply, or the OCPP server reports no answer. */
  | { type: 'timeout'; commandId: string }
  /** The publish failed: the station never saw the command. */
  | { type: 'unpublished'; commandId: string }
  /** ClearChargingProfiles by credit profile ids went out, one command each (credit records only). */
  | { type: 'clear'; commandIds: string[]; profileIds: number[] }
  /** The station booted: profiles it held may be gone. */
  | { type: 'boot' }
  /**
   * A clear of the load management profile was accepted. `answered`: the station
   * answered that ClearChargingProfile; a station answers its calls one at a time and
   * in order, so a send still waiting then went out after the clear and decides.
   */
  | { type: 'cleared'; answered?: true };

export const UNKNOWN_LIMIT: LimitRecord = { state: 'unknown', mightKw: null };

/** The record of a station without one that holds a stored accepted profile of `kw` (in W: `watts`). */
export function profiledLimit(kw: number, watts = false): LimitRecord {
  return { state: 'profiled', mightKw: kw, ...(watts ? { mightInW: true as const } : {}) };
}

/**
 * True while the limit the station might enforce may be a W limit: the last
 * accepted limit was in W, or a W limit is sent and unanswered or lost, or
 * the limit held before it was one. A W limit bounds the total only, so its
 * kW count in full on every phase the station may use.
 */
export function limitMayBeWatts(record: LimitRecord): boolean {
  switch (record.state) {
    case 'unknown':
    case 'refused':
      return false;
    case 'clearing':
      // A credit of a known bound being cleared keeps the unit it may hold.
      return record.mightInW === true;
    case 'accepted':
      return record.sentInW === true;
    case 'profiled':
      return record.mightInW === true;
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

/** The highest limit the station might enforce, in kW; null when it may be unlimited. */
export function limitMightKw(record: LimitRecord): number | null {
  switch (record.state) {
    case 'unknown':
    case 'refused':
    case 'clearing':
      return null;
    case 'profiled':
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
        sentKw: event.kw,
        mightKw: limitMightKw(record),
        ...inW(event.watts === true, limitMayBeWatts(record)),
        ...refusalsOf(record),
        ...clearBackoffOf(record),
        ...sentOf({
          ...record,
          sentProfileIds: withSentId(record.sentProfileIds, event.profileId),
          ...(event.until != null ? { sentUntil: event.until } : {}),
        }),
      };
    case 'accepted':
      if (!answers(record, event.commandId) || record.sentKw == null) return record;
      return {
        state: 'accepted',
        commandId: event.commandId,
        sentKw: record.sentKw,
        mightKw: record.sentKw,
        ...inW(record.sentInW === true, record.sentInW === true),
        ...sentOf(record),
      };
    case 'rejected': {
      if (!answers(record, event.commandId)) return record;
      if (event.backoff === false) return { ...record, state: 'refused', mightKw: null };
      const refusals = (record.refusals ?? 0) + 1;
      return {
        ...record,
        state: 'refused',
        mightKw: null,
        refusals,
        retryAfterMs: event.atMs + refusalBackoffMs(refusals),
      };
    }
    case 'timeout':
      if (record.state !== 'awaiting' || record.commandId !== event.commandId) return record;
      return {
        ...record,
        state: 'lost',
        mightKw: limitMightKw(record),
        ...inW(record.sentInW === true, limitMayBeWatts(record)),
      };
    case 'unpublished':
      if (record.state !== 'awaiting' || record.commandId !== event.commandId) return record;
      return { ...record, state: 'lost' };
    case 'clear':
      return record;
    case 'boot':
      return { ...UNKNOWN_LIMIT, ...sentOf(record), ...lastSentOf(record) };
    case 'cleared':
      if (event.answered === true && record.state === 'awaiting') {
        const rest: LimitRecord = { ...record, mightKw: null };
        delete rest.mightInW;
        return rest;
      }
      // Only an accepted reply or a boot ends the backoff of a refusing station.
      return {
        ...UNKNOWN_LIMIT,
        ...backoffOf(record),
        ...clearBackoffOf(record),
        ...sentOf(record),
        ...lastSentOf(record),
      };
  }
}

/** Reads a stored record; anything else is `unknown` (the safe state). */
export function parseLimitRecord(value: unknown): LimitRecord {
  if (value == null || typeof value !== 'object') return UNKNOWN_LIMIT;
  const v = value as Record<string, unknown>;
  const state = v['state'];
  if (typeof state !== 'string' || !(LIMIT_STATES as readonly string[]).includes(state)) {
    return UNKNOWN_LIMIT;
  }
  const num = (x: unknown): number | undefined =>
    typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined;
  const sentKw = num(v['sentKw']);
  const mightKw = num(v['mightKw']) ?? null;
  const commandId =
    typeof v['commandId'] === 'string' && v['commandId'] !== '' ? v['commandId'] : undefined;
  const record: LimitRecord = {
    state: state as LimitState,
    ...(commandId != null ? { commandId } : {}),
    ...(sentKw != null ? { sentKw } : {}),
    mightKw,
    ...inW(v['sentInW'] === true, v['mightInW'] === true),
  };
  const refusals = v['refusals'];
  if (typeof refusals === 'number' && Number.isInteger(refusals) && refusals >= 1) {
    record.refusals = refusals;
  }
  const retryAfterMs = num(v['retryAfterMs']);
  if (retryAfterMs != null) record.retryAfterMs = retryAfterMs;
  const isId = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0;
  // A record of an earlier build named one id (`sentProfileId`).
  const ids = [
    ...(Array.isArray(v['sentProfileIds']) ? (v['sentProfileIds'] as unknown[]).filter(isId) : []),
    ...(isId(v['sentProfileId']) ? [v['sentProfileId']] : []),
  ];
  if (ids.length > 0) record.sentProfileIds = [...new Set(ids)];
  const clearRefusals = v['clearRefusals'];
  if (typeof clearRefusals === 'number' && Number.isInteger(clearRefusals) && clearRefusals >= 1) {
    record.clearRefusals = clearRefusals;
  }
  const clearRetryAfterMs = num(v['clearRetryAfterMs']);
  if (clearRetryAfterMs != null) record.clearRetryAfterMs = clearRetryAfterMs;
  const sentUntil = v['sentUntil'];
  if (typeof sentUntil === 'string' && Number.isFinite(Date.parse(sentUntil))) {
    record.sentUntil = sentUntil;
  }
  const pending = Array.isArray(v['pendingClears'])
    ? (v['pendingClears'] as unknown[]).filter(
        (x): x is string => typeof x === 'string' && x !== '',
      )
    : [];
  const pendingIds = Array.isArray(v['pendingClearIds'])
    ? (v['pendingClearIds'] as unknown[]).filter(isId)
    : [];
  if (state === 'clearing') {
    // A clearing record without its clears (and the id of each) is not trusted:
    // unknown, cleared again.
    if (pending.length === 0 || pendingIds.length !== pending.length) {
      return { ...UNKNOWN_LIMIT, ...sentOf(record) };
    }
    record.pendingClears = pending;
    record.pendingClearIds = pendingIds;
  }
  // A record missing what its state needs is not trusted.
  if ((state === 'awaiting' || state === 'accepted') && (sentKw == null || commandId == null)) {
    return UNKNOWN_LIMIT;
  }
  if (state === 'profiled' && mightKw == null) return UNKNOWN_LIMIT;
  return record;
}

/**
 * True when the Accepted or Unknown answer (2.1 K10, 1.6
 * ClearChargingProfileStatus) to the clear `commandId` resolves the credit
 * record: it is the last of the record's clears still unanswered, so the
 * station holds none of the credit profiles they named.
 */
export function creditClearResolves(record: LimitRecord, commandId: string): boolean {
  return (
    record.state === 'clearing' &&
    record.pendingClears?.length === 1 &&
    record.pendingClears[0] === commandId
  );
}

function clearingTransition(record: LimitRecord, event: LimitEvent): LimitRecord | null {
  if (event.type === 'boot' || event.type === 'send' || event.type === 'cleared') return null;
  if (event.type === 'clear') return null;
  const pending = record.pendingClears ?? [];
  const at = pending.indexOf(event.commandId);
  if (at < 0) return record;
  const unknown: LimitRecord = { state: 'unknown', mightKw: null, ...sentOf(record) };
  // A clear sent during the backoff of a refused credit replacement (it keeps that
  // backoff) leaves the credit lost at its known bound when it does not resolve; any
  // other clear leaves it unknown.
  const refusedReplacement = record.mightKw != null && record.retryAfterMs != null;
  const held: LimitRecord = refusedReplacement
    ? {
        state: 'lost',
        mightKw: record.mightKw,
        ...inW(false, record.mightInW === true),
        ...clearBackoffOf(record),
        ...sentOf(record),
      }
    : unknown;
  switch (event.type) {
    case 'accepted': {
      // Accepted or Unknown: that id holds nothing now; the others still may.
      const clearedId = record.pendingClearIds?.[at];
      const left = (record.sentProfileIds ?? []).filter((id) => id !== clearedId);
      const kept: LimitRecord = { ...record };
      delete kept.sentProfileIds;
      if (left.length > 0) kept.sentProfileIds = left;
      const rest = pending.filter((_, i) => i !== at);
      const restIds = (record.pendingClearIds ?? []).filter((_, i) => i !== at);
      // A cleared refused replacement keeps its backoff: no credit profile goes out before it.
      return rest.length === 0
        ? { ...profiledLimit(0), ...sentOf(kept), ...(refusedReplacement ? backoffOf(record) : {}) }
        : { ...kept, pendingClears: rest, pendingClearIds: restIds };
    }
    case 'rejected': {
      // An error, a refusal or no answer: the profile may still hold. A refused
      // replacement keeps its bound and the backoff of that refusal (the clear is not
      // the refused profile) and its clear backs off on its own; any other is asked
      // again after a backoff.
      if (refusedReplacement) {
        const clearRefusals = (record.clearRefusals ?? 0) + 1;
        return {
          ...held,
          ...backoffOf(record),
          clearRefusals,
          clearRetryAfterMs: event.atMs + refusalBackoffMs(clearRefusals),
        };
      }
      const refusals = (record.refusals ?? 0) + 1;
      return { ...unknown, refusals, retryAfterMs: event.atMs + refusalBackoffMs(refusals) };
    }
    case 'timeout':
    case 'unpublished':
      // Never decided on: asked again at once; a refused replacement keeps its backoff.
      return refusedReplacement
        ? { ...held, ...backoffOf(record) }
        : { ...unknown, ...refusalsOf(record) };
  }
}

/**
 * A credit profile record's transition: a refused credit profile changes
 * nothing at the station, so the record keeps what the station held before.
 * A credit of no known bound is resolved by one ClearChargingProfile (`clear`):
 * a refusal or no answer keeps it unknown and starts a refusal backoff.
 */
export function creditTransition(record: LimitRecord, event: LimitEvent): LimitRecord {
  if (event.type === 'clear') {
    if (event.commandIds.length === 0 || event.profileIds.length !== event.commandIds.length) {
      return record;
    }
    return {
      state: 'clearing',
      mightKw: limitMightKw(record),
      // A W credit stays counted as one while it clears.
      ...inW(false, limitMayBeWatts(record)),
      pendingClears: [...event.commandIds],
      pendingClearIds: [...event.profileIds],
      // A refused replacement of a known credit keeps its backoff through the clear.
      ...(record.state === 'lost' && record.retryAfterMs != null && record.mightKw != null
        ? backoffOf(record)
        : refusalsOf(record)),
      ...clearBackoffOf(record),
      ...sentOf(record),
    };
  }
  if (record.state === 'clearing') {
    const cleared = clearingTransition(record, event);
    if (cleared != null) return cleared;
  }
  const next = limitTransition(record, event);
  return next.state === 'refused'
    ? {
        state: 'lost',
        mightKw: limitMightKw(record),
        ...inW(false, limitMayBeWatts(record)),
        ...backoffOf(next),
        ...clearBackoffOf(next),
        ...sentOf(next),
      }
    : next;
}
