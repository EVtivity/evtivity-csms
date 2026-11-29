// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import {
  EVSE_LIMIT_REFUSALS_BEFORE_FALLBACK,
  EVSE_LIMITS_REFUSAL_RETRY_MS,
  evseDefaultsOnly,
  isEvseDefaultsMethod,
  isLoadLimitMethod,
  type LoadLimitMethod,
} from '@evtivity/lib/load-allocation';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import {
  creditClearResolves,
  creditTransition,
  limitMightKw,
  limitTransition,
  parseLimitRecord,
  UNKNOWN_LIMIT,
  type LimitEvent,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { currentLoadManagementFence } from './load-management-fence.js';

// Station events that change what the load management cycle sends next. The
// cycle (`runLoadManagementCycle`, @evtivity/services) reads the limit records
// from `site_load_management.applied_allocations`; these and the unit budget
// writer (a method change) are the only other writers of that column and of `applied_at`.

export type LoadManagementRateUnit = 'A' | 'W';

/** Per-EVSE limit refusals count toward the fallback only within this window, ms. */
export const EVSE_LIMIT_REFUSAL_WINDOW_MS = 24 * 60 * 60_000;

/**
 * The station's load management profile may be gone (an accepted
 * ClearChargingProfile, a reboot): null `applied_at` of its site so the next
 * cycle sends the limits again instead of waiting for the refresh interval.
 * Only for a station on a circuit of a site with load management on. Keyed by
 * the station's OCPP identity, one statement. Returns true when a site was
 * marked.
 */
export async function markLoadManagementStale(
  sql: postgres.Sql,
  stationOcppId: string,
): Promise<boolean> {
  const result = await sql`
    UPDATE site_load_management slm
    SET applied_at = NULL
    FROM charging_stations cs
    WHERE cs.station_id = ${stationOcppId}
      AND cs.circuit_id IS NOT NULL
      AND slm.site_id = cs.site_id
      AND slm.is_enabled = true
      AND slm.applied_at IS NOT NULL
  `;
  return result.count > 0;
}

/** A station event that moves a load management limit record. */
export type StationLimitEvent =
  /** The reply to the station limit (stack level 1) of `commandId`, in `unit`. */
  | { type: 'reply'; accepted: boolean; commandId: string | null; unit: LoadManagementRateUnit }
  /** The reply to the credit profile (stack level 2) of `commandId`. */
  | { type: 'creditReply'; accepted: boolean; commandId: string | null }
  /**
   * The answer to one ClearChargingProfile `commandId` load management sent for
   * a credit profile of no known bound: `resolved` for Accepted or Unknown (that
   * id holds none now), else an error or no answer; `notSent`: it
   * never reached the station (offline), so it goes out again with no backoff.
   */
  | { type: 'creditClearReply'; resolved: boolean; commandId: string; notSent?: boolean }
  /**
   * The reply to the TxProfile of `transactionId` load management sent;
   * `phaseRefused`: a refusal of a TxProfile that named a phase (phaseToUse),
   * which the next one leaves out, so it starts no backoff.
   */
  | {
      type: 'evseReply';
      accepted: boolean;
      commandId: string | null;
      transactionId: string;
      phaseRefused?: boolean;
    }
  /** The reply to the TxDefaultProfile load management sent on EVSE `evseNumber`. */
  | { type: 'defaultReply'; accepted: boolean; commandId: string | null; evseNumber: number }
  /** The station never decided on `commandId` (no answer, offline): its record is lost. */
  | {
      type: 'notSent';
      commandId: string;
      transactionId: string | null;
      credit?: boolean;
      /** The EVSE of a TxDefaultProfile. */
      evseDefault?: number;
    }
  /** An accepted clear that may have removed the defaults of these EVSEs (`all`: every one). */
  | { type: 'defaultsCleared'; evseNumbers: number[] | 'all' }
  /** The station no longer has the transaction (TxNotFound): its record goes. */
  | { type: 'evseGone'; transactionId: string }
  /** A TxProfile another sender sent for the transaction (ISO 15118): it may hold `kw`. */
  | { type: 'evseSend'; transactionId: string; commandId: string; kw: number }
  /**
   * The operator changed the station's limit method (the method route): nothing
   * is cleared at once. Its defaults are retired (cleared by the cycle, counted
   * until confirmed); moving to EVSE defaults, the station limit the
   * station may hold is retired too, cleared once every connector default is in
   * force (a credit profile ends by its validTo).
   */
  | { type: 'methodChanged'; toEvseDefaults: boolean }
  /**
   * A TxProfile another sender (ISO 15118, the depot plan, an operator) is about
   * to send: recorded before the publish, so the station counts at what it may
   * hold on that EVSE (`kw`, null for its rating) until the profile is cleared
   * by `profileId` or its transaction ends (safety spec I8d).
   */
  | {
      type: 'txProfileSent';
      evseNumber: number;
      profileId: number;
      transactionId: string;
      commandId: string;
      kw: number | null;
    }
  /** The answer to the TxProfile send of `commandId`: `lost` when the station never decided. */
  | { type: 'txProfileReply'; outcome: 'accepted' | 'rejected' | 'lost'; commandId: string }
  /** The station ended the transaction: its TxProfiles end with it (1.6 errata 3.8, K01.FR.32). */
  | { type: 'txProfileEnded'; transactionId: string }
  /** A boot, or an accepted clear that may have removed the station limit. */
  | { type: 'boot' }
  | { type: 'cleared' }
  /**
   * Load management is about to end `sessionId` (D6): recorded before the send,
   * once per session; a second stop of a session already recorded changes nothing.
   */
  | { type: 'sessionStopSent'; sessionId: string; transactionId: string; commandId: string }
  /** The station's answer to that stop. */
  | {
      type: 'sessionStopReply';
      sessionId: string;
      commandId: string;
      reply: 'accepted' | 'rejected' | 'not_sent';
    };

function recordEvent(event: StationLimitEvent, atMs: number): LimitEvent | null {
  switch (event.type) {
    case 'reply':
    case 'creditReply':
    case 'evseReply':
    case 'defaultReply':
      if (event.commandId == null) return null;
      if (event.accepted) return { type: 'accepted', commandId: event.commandId };
      return event.type === 'evseReply' && event.phaseRefused === true
        ? { type: 'rejected', commandId: event.commandId, atMs, backoff: false }
        : { type: 'rejected', commandId: event.commandId, atMs };
    case 'creditClearReply':
      if (event.resolved) return { type: 'accepted', commandId: event.commandId };
      return event.notSent === true
        ? { type: 'unpublished', commandId: event.commandId }
        : { type: 'rejected', commandId: event.commandId, atMs };
    case 'evseSend':
      return { type: 'send', commandId: event.commandId, kw: event.kw };
    case 'notSent':
      return { type: 'timeout', commandId: event.commandId };
    case 'boot':
      return { type: 'boot' };
    case 'cleared':
    case 'defaultsCleared':
      return { type: 'cleared', answered: true };
    case 'txProfileSent':
      return { type: 'send', commandId: event.commandId, kw: event.kw ?? 0 };
    case 'txProfileReply':
      if (event.outcome === 'accepted') return { type: 'accepted', commandId: event.commandId };
      return event.outcome === 'lost'
        ? { type: 'timeout', commandId: event.commandId }
        : { type: 'rejected', commandId: event.commandId, atMs };
    case 'txProfileEnded':
    case 'methodChanged':
    case 'sessionStopSent':
    case 'sessionStopReply':
      return null;
    case 'evseGone':
      return null;
  }
}

/**
 * The entry after the answer to a ClearChargingProfile of a retired default
 * (`retiredDefaults`): Accepted or Unknown for the last clear of its record
 * drops it, anything else moves it like a credit clear (an error or a refusal
 * starts a backoff, an unsent clear is sent again). Null when no retired
 * default waits for that command.
 */
function retiredAfterClearReply(
  entry: Record<string, unknown>,
  event: Extract<StationLimitEvent, { type: 'creditClearReply' }>,
  transition: LimitEvent | null,
): Record<string, unknown> | null {
  if (transition == null) return null;
  const retiredLimit = entry['retiredLimit'];
  if (retiredLimit != null && typeof retiredLimit === 'object') {
    const limit = parseLimitRecord(retiredLimit);
    if (limit.pendingClears?.includes(event.commandId) === true) {
      if (event.resolved && creditClearResolves(limit, event.commandId)) {
        // The station holds no station limit now: its record is unknown.
        const next: Record<string, unknown> = {
          ...entry,
          limit: limitTransition(parseLimitRecord(entry['limit']), { type: 'cleared' }),
        };
        delete next['retiredLimit'];
        return next;
      }
      return { ...entry, retiredLimit: creditTransition(limit, transition) };
    }
  }
  const tx = txProfileAfterClearReply(entry, event, transition);
  if (tx != null) return tx;
  const list = entry['retiredDefaults'];
  if (!Array.isArray(list)) return null;
  const at = list.findIndex((d) => {
    if (d == null || typeof d !== 'object') return false;
    const pending = parseLimitRecord((d as Record<string, unknown>)['limit']).pendingClears;
    return pending?.includes(event.commandId) === true;
  });
  if (at < 0) return null;
  const record = list[at] as Record<string, unknown>;
  const limit = parseLimitRecord(record['limit']);
  if (event.resolved && creditClearResolves(limit, event.commandId)) {
    const kept = list.filter((_, i) => i !== at);
    const next: Record<string, unknown> = { ...entry, retiredDefaults: kept };
    if (kept.length === 0) delete next['retiredDefaults'];
    return next;
  }
  return {
    ...entry,
    retiredDefaults: (list as unknown[]).map((d, i) =>
      i === at ? { ...record, limit: creditTransition(limit, transition) } : d,
    ),
  };
}

/** The entry after the answer to a clear of a TxProfile of another sender; null when none waits for it. */
function txProfileAfterClearReply(
  entry: Record<string, unknown>,
  event: Extract<StationLimitEvent, { type: 'creditClearReply' }>,
  transition: LimitEvent,
): Record<string, unknown> | null {
  const raw = entry['txProfiles'];
  if (!Array.isArray(raw)) return null;
  const list = raw as unknown[];
  const at = list.findIndex((t) => {
    if (t == null || typeof t !== 'object') return false;
    const pending = parseLimitRecord((t as Record<string, unknown>)['limit']).pendingClears;
    return pending?.includes(event.commandId) === true;
  });
  if (at < 0) return null;
  const record = list[at] as Record<string, unknown>;
  const limit = parseLimitRecord(record['limit']);
  if (event.resolved && creditClearResolves(limit, event.commandId)) {
    return withTxProfiles(
      entry,
      list.filter((_, i) => i !== at),
    );
  }
  return withTxProfiles(
    entry,
    list.map((t, i) => (i === at ? { ...record, limit: creditTransition(limit, transition) } : t)),
  );
}

function withTxProfiles(entry: Record<string, unknown>, list: unknown[]): Record<string, unknown> {
  const next: Record<string, unknown> = { ...entry, txProfiles: list };
  if (list.length === 0) delete next['txProfiles'];
  return next;
}

/** The entry's per-EVSE TxProfiles (`evses`) as TxProfile ledger records, by their exact id. */
function txProfileRecordsOfEvseLimits(
  entry: Record<string, unknown>,
  atMs: number,
): Record<string, unknown>[] {
  const stationOcppId = entry['stationId'];
  if (typeof stationOcppId !== 'string') return [];
  const result: Record<string, unknown>[] = [];
  for (const e of entry['evses'] as unknown[]) {
    if (e == null || typeof e !== 'object') continue;
    const evse = e as Record<string, unknown>;
    const transactionId = evse['transactionId'];
    const evseNumber = evse['evseNumber'];
    if (typeof transactionId !== 'string' || typeof evseNumber !== 'number') continue;
    const limit = evse['limit'] != null ? parseLimitRecord(evse['limit']) : UNKNOWN_LIMIT;
    result.push({
      evseNumber,
      profileId: chargingNeedsProfileId(stationOcppId, transactionId),
      transactionId,
      mightKw: limitMightKw(limit),
      sentKw: limit.sentKw ?? null,
      sentAtMs: atMs,
      limit,
    });
  }
  return result;
}

function txProfileRecords(entry: Record<string, unknown>): Record<string, unknown>[] {
  const list = entry['txProfiles'];
  return Array.isArray(list)
    ? (list as unknown[]).filter(
        (t): t is Record<string, unknown> => t != null && typeof t === 'object',
      )
    : [];
}

/** The entry after a TxProfile send, its reply or its transaction's end. */
function entryAfterTxProfileEvent(
  entry: Record<string, unknown>,
  event: Extract<
    StationLimitEvent,
    { type: 'txProfileSent' } | { type: 'txProfileReply' } | { type: 'txProfileEnded' }
  >,
  transition: LimitEvent | null,
  atMs: number,
): Record<string, unknown> {
  const list = txProfileRecords(entry);
  if (event.type === 'txProfileEnded') {
    const kept = list.filter((t) => t['transactionId'] !== event.transactionId);
    return kept.length === list.length ? entry : withTxProfiles(entry, kept);
  }
  if (transition == null) return entry;
  if (event.type === 'txProfileReply') {
    const moved = list.map((t) => {
      const limit = parseLimitRecord(t['limit']);
      if (limit.commandId !== event.commandId) return t;
      const next = limitTransition(limit, transition);
      if (next === limit) return t;
      // Accepted: the station now holds only the profile of that send.
      return event.outcome === 'accepted'
        ? { ...t, mightKw: typeof t['sentKw'] === 'number' ? t['sentKw'] : null, limit: next }
        : { ...t, limit: next };
    });
    return moved.some((t, i) => t !== list[i]) ? withTxProfiles(entry, moved) : entry;
  }
  const at = list.findIndex(
    (t) => t['profileId'] === event.profileId && t['evseNumber'] === event.evseNumber,
  );
  const prior = at >= 0 ? list[at] : undefined;
  const priorMight = prior?.['mightKw'];
  // The station may hold the earlier profile of that id until the new one is accepted.
  const mightKw =
    event.kw == null || (prior != null && typeof priorMight !== 'number')
      ? null
      : Math.max(event.kw, typeof priorMight === 'number' ? priorMight : 0);
  const record = {
    evseNumber: event.evseNumber,
    profileId: event.profileId,
    transactionId: event.transactionId,
    mightKw,
    sentKw: event.kw,
    sentAtMs: atMs,
    limit: limitTransition(
      prior != null ? parseLimitRecord(prior['limit']) : UNKNOWN_LIMIT,
      transition,
    ),
  };
  return withTxProfiles(
    entry,
    at >= 0 ? list.map((t, i) => (i === at ? record : t)) : [...list, record],
  );
}

/**
 * The entry after `event`, the transition of `@evtivity/lib/load-limit-state`
 * on its record. A refusal starts its backoff at `atMs`.
 */
export function stationEntryAfterEvent(
  entry: Record<string, unknown>,
  event: StationLimitEvent,
  atMs: number = Date.now(),
): Record<string, unknown> {
  if (event.type === 'sessionStopSent' || event.type === 'sessionStopReply') {
    return entryAfterSessionStopEvent(entry, event, atMs);
  }
  const transition = recordEvent(event, atMs);
  if (event.type === 'reply') {
    // A reply changes the entry only for the command its record waits on.
    const record = parseLimitRecord(entry['limit']);
    if (transition == null || limitTransition(record, transition) === record) return entry;
    const unitsOf = (key: string): unknown[] =>
      Array.isArray(entry[key])
        ? (entry[key] as unknown[]).filter((u) => u === 'A' || u === 'W')
        : [];
    const rejected = unitsOf('rejectedUnits');
    const units = event.accepted
      ? rejected.filter((u) => u !== event.unit)
      : [...new Set([...rejected, event.unit])];
    const next: Record<string, unknown> = { ...entry, rejectedUnits: units };
    if (units.length === 0) delete next['rejectedUnits'];
    // A station that accepted an A limit is kept on A limits on any circuit.
    if (event.accepted)
      next['acceptedUnits'] = [...new Set([...unitsOf('acceptedUnits'), event.unit])];
    next['limit'] = limitTransition(record, transition);
    return next;
  }
  if (
    event.type === 'txProfileSent' ||
    event.type === 'txProfileReply' ||
    event.type === 'txProfileEnded'
  ) {
    return entryAfterTxProfileEvent(entry, event, transition, atMs);
  }
  if (event.type === 'creditClearReply') {
    const retired = retiredAfterClearReply(entry, event, transition);
    if (retired != null) return retired;
    const credit = entry['credit'];
    if (transition == null || credit == null || typeof credit !== 'object') return entry;
    const c = credit as Record<string, unknown>;
    const record = parseLimitRecord(c['limit']);
    // The last clear answered: the station holds none of the credit profiles they named.
    // A cleared refused replacement keeps its record for the backoff of that refusal.
    const refusedReplacement = record.mightKw != null && record.retryAfterMs != null;
    if (event.resolved && creditClearResolves(record, event.commandId) && !refusedReplacement) {
      const next = { ...entry };
      delete next['credit'];
      return next;
    }
    return { ...entry, credit: { ...c, limit: creditTransition(record, transition) } };
  }
  if (event.type === 'creditReply' || (event.type === 'notSent' && event.credit === true)) {
    const credit = entry['credit'];
    if (transition == null || credit == null || typeof credit !== 'object') return entry;
    const c = credit as Record<string, unknown>;
    const limit = creditTransition(parseLimitRecord(c['limit']), transition);
    return { ...entry, credit: { ...c, limit } };
  }
  if (
    event.type === 'defaultReply' ||
    event.type === 'defaultsCleared' ||
    (event.type === 'notSent' && event.evseDefault != null)
  ) {
    if (
      transition == null ||
      (!Array.isArray(entry['evseDefaults']) && !Array.isArray(entry['retiredDefaults']))
    ) {
      return entry;
    }
    const matches = (n: unknown): boolean =>
      event.type === 'defaultReply'
        ? n === event.evseNumber
        : event.type === 'notSent'
          ? n === event.evseDefault
          : event.evseNumbers === 'all' || event.evseNumbers.includes(n as number);
    let replacedEvse: unknown = null;
    const next: Record<string, unknown> = { ...entry };
    if (Array.isArray(entry['evseDefaults'])) {
      next['evseDefaults'] = (entry['evseDefaults'] as unknown[]).map((d) => {
        if (d == null || typeof d !== 'object') return d;
        const record = d as Record<string, unknown>;
        if (!matches(record['evseNumber'])) return d;
        const current = record['limit'] != null ? parseLimitRecord(record['limit']) : UNKNOWN_LIMIT;
        const moved = limitTransition(current, transition);
        if (event.type === 'defaultReply' && event.accepted && moved.state === 'accepted') {
          replacedEvse = record['evseNumber'];
        }
        return { ...record, limit: moved };
      });
    }
    // A reply to a default sent before the method changed lands on its retired record.
    if (Array.isArray(entry['retiredDefaults'])) {
      next['retiredDefaults'] = (entry['retiredDefaults'] as unknown[]).map((d) => {
        if (d == null || typeof d !== 'object') return d;
        const record = d as Record<string, unknown>;
        if (!matches(record['evseNumber']) || record['limit'] == null) return d;
        const current = parseLimitRecord(record['limit']);
        if (current.state === 'clearing') return d;
        return { ...record, limit: limitTransition(current, transition) };
      });
    }
    // An accepted default replaced the retired one of its EVSE (the same profile id).
    if (replacedEvse != null && Array.isArray(next['retiredDefaults'])) {
      const kept = (next['retiredDefaults'] as unknown[]).filter(
        (d) =>
          d == null ||
          typeof d !== 'object' ||
          (d as Record<string, unknown>)['evseNumber'] !== replacedEvse,
      );
      if (kept.length > 0) next['retiredDefaults'] = kept;
      else delete next['retiredDefaults'];
    }
    return next;
  }
  if (event.type === 'notSent' && event.transactionId == null) {
    return transition != null
      ? { ...entry, limit: limitTransition(parseLimitRecord(entry['limit']), transition) }
      : entry;
  }
  if (event.type === 'methodChanged') {
    // The entry follows the new method at once; a retired station limit stays
    // until a clear of it is answered, whatever the method.
    const next: Record<string, unknown> = { ...entry };
    // The defaults of the old method count in its own terms: retired, cleared and
    // counted at their EVSE rating until confirmed, before a default of the new one goes out.
    const current = Array.isArray(entry['evseDefaults'])
      ? (entry['evseDefaults'] as unknown[])
      : [];
    const retired = Array.isArray(entry['retiredDefaults'])
      ? (entry['retiredDefaults'] as unknown[])
      : [];
    const evseOf = (d: unknown): unknown =>
      d != null && typeof d === 'object' ? (d as Record<string, unknown>)['evseNumber'] : null;
    const retiredEvses = new Set(retired.map(evseOf));
    const all = [...retired, ...current.filter((d) => !retiredEvses.has(evseOf(d)))];
    delete next['evseDefaults'];
    if (all.length > 0) next['retiredDefaults'] = all;
    // Load management's own TxProfiles stay counted as ledger records until a clear is answered.
    const ownTx = Array.isArray(entry['evses']) ? txProfileRecordsOfEvseLimits(entry, atMs) : [];
    delete next['evses'];
    if (ownTx.length > 0) {
      const same = (a: Record<string, unknown>, b: Record<string, unknown>) =>
        a['profileId'] === b['profileId'] && a['evseNumber'] === b['evseNumber'];
      const kept = txProfileRecords(entry).filter((t) => !ownTx.some((r) => same(r, t)));
      next['txProfiles'] = [...kept, ...ownTx];
    }
    if (event.toEvseDefaults) {
      next['method'] = 'evse_defaults';
      if (next['retiredLimit'] == null) next['retiredLimit'] = UNKNOWN_LIMIT;
    } else {
      delete next['method'];
      // The retired station limit has the station limit's id: its clear may remove
      // the limit, so the limit is unknown until a new one is accepted.
      if (next['retiredLimit'] != null) {
        delete next['retiredLimit'];
        next['limit'] = limitTransition(
          entry['limit'] != null ? parseLimitRecord(entry['limit']) : UNKNOWN_LIMIT,
          { type: 'cleared' },
        );
      }
    }
    return next;
  }
  if (event.type === 'boot' || event.type === 'cleared') {
    const moved = (record: unknown): LimitRecord =>
      limitTransition(
        record != null ? parseLimitRecord(record) : UNKNOWN_LIMIT,
        event.type === 'boot' ? { type: 'boot' } : { type: 'cleared', answered: true },
      );
    const next: Record<string, unknown> = { ...entry, limit: moved(entry['limit']) };
    // The EVSE TxProfiles end with a boot, and a boot may drop the defaults;
    // a clear of the station limit leaves both.
    if (event.type === 'boot') {
      for (const key of ['evses', 'evseDefaults', 'retiredDefaults', 'txProfiles'] as const) {
        if (!Array.isArray(entry[key])) continue;
        next[key] = (entry[key] as unknown[]).map((e) =>
          e != null && typeof e === 'object'
            ? { ...e, limit: moved((e as Record<string, unknown>)['limit']) }
            : e,
        );
      }
    }
    return next;
  }
  if (!Array.isArray(entry['evses'])) return entry;
  const evses = entry['evses'] as unknown[];
  const matches = (e: unknown): boolean =>
    e != null &&
    typeof e === 'object' &&
    (e as Record<string, unknown>)['transactionId'] === event.transactionId;
  if (event.type === 'evseGone') {
    const kept = evses.filter((e) => !matches(e));
    if (kept.length === evses.length) return entry;
    const next: Record<string, unknown> = { ...entry, evses: kept };
    if (kept.length === 0) delete next['evses'];
    return next;
  }
  if (transition == null) return entry;
  return {
    ...entry,
    evses: evses.map((e) => {
      if (!matches(e)) return e;
      const record = e as Record<string, unknown>;
      const current = record['limit'] != null ? parseLimitRecord(record['limit']) : UNKNOWN_LIMIT;
      return { ...record, limit: limitTransition(current, transition) };
    }),
  };
}

/** Deep equality of two JSON values, key order ignored (jsonb reorders keys). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  if (ka.length !== kb.length) return false;
  return ka.every((k) =>
    sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

async function hasStoredStationLimit(
  tx: postgres.TransactionSql,
  stationUuid: string,
): Promise<boolean> {
  const rows = await tx<{ found: number }[]>`
    SELECT 1 AS found FROM charging_profiles
    WHERE station_id = ${stationUuid}
      AND source = 'csms_set'
      AND profile_data ->> 'stackLevel' = '1'
      AND profile_data ->> 'chargingProfilePurpose' IN ('ChargingStationMaxProfile', 'ChargePointMaxProfile')
    LIMIT 1
  `;
  return rows.length > 0;
}

function hasStationEntry(current: unknown, stationUuid: string): boolean {
  return (
    Array.isArray(current) &&
    current.some(
      (e) =>
        e != null &&
        typeof e === 'object' &&
        (e as Record<string, unknown>)['stationDbId'] === stationUuid,
    )
  );
}

/**
 * The stop ledger (`sessionStops`) after a stop event: a send adds one record
 * per session, never a second; a reply lands only on the record of its command
 * that has none yet.
 */
function entryAfterSessionStopEvent(
  entry: Record<string, unknown>,
  event: Extract<StationLimitEvent, { type: 'sessionStopSent' | 'sessionStopReply' }>,
  atMs: number,
): Record<string, unknown> {
  const stops = Array.isArray(entry['sessionStops'])
    ? (entry['sessionStops'] as unknown[]).filter(
        (s): s is Record<string, unknown> => s != null && typeof s === 'object',
      )
    : [];
  if (event.type === 'sessionStopSent') {
    if (stops.some((s) => s['sessionId'] === event.sessionId)) return entry;
    return {
      ...entry,
      sessionStops: [
        ...stops,
        {
          sessionId: event.sessionId,
          transactionId: event.transactionId,
          commandId: event.commandId,
          sentAtMs: atMs,
        },
      ],
    };
  }
  const index = stops.findIndex(
    (s) =>
      s['sessionId'] === event.sessionId &&
      s['commandId'] === event.commandId &&
      s['reply'] == null,
  );
  if (index < 0) return entry;
  const next = [...stops];
  next[index] = { ...stops[index], reply: event.reply, repliedAtMs: atMs };
  return { ...entry, sessionStops: next };
}

/** A boot of a station without an entry: the entry it gets depends on a stored station limit. */
export function bootAddsEntry(
  current: unknown,
  stationUuid: string,
  event: StationLimitEvent,
): boolean {
  return event.type === 'boot' && !hasStationEntry(current, stationUuid);
}

/**
 * The `applied_allocations` after a station event (the pure part of
 * `applyStationLimitEvent`): the station's entry moved by the event; for a
 * boot of a station without an entry but with a stored station limit
 * (`hasStoredLimit`), an unknown entry added. `resend`: the next cycle sends
 * at once (a boot, a clear, a lost send, a refusal).
 */
export function allocationsAfterStationEvent(
  current: unknown,
  station: { stationUuid: string; stationId: string },
  event: StationLimitEvent,
  options: { hasStoredLimit: boolean; atMs?: number },
): { next: unknown[]; changed: boolean; resend: boolean } {
  const entries = Array.isArray(current) ? (current as unknown[]) : [];
  const seen = { found: false };
  const next = entries.map((entry) => {
    if (entry == null || typeof entry !== 'object') return entry;
    const e = entry as Record<string, unknown>;
    if (e['stationDbId'] !== station.stationUuid) return entry;
    seen.found = true;
    const merged = stationEntryAfterEvent(e, event, options.atMs ?? Date.now());
    return sameJson(merged, e) ? entry : merged;
  });
  // A station without an entry is counted at its stored load management
  // profile, which a boot may have removed: it becomes unknown. Without a
  // stored profile it is unlimited already and needs no entry.
  if (!seen.found && event.type === 'boot' && options.hasStoredLimit) {
    next.push({
      stationId: station.stationId,
      stationDbId: station.stationUuid,
      allocatedKw: 0,
      limit: UNKNOWN_LIMIT,
    });
  }
  const changed = next.length !== entries.length || next.some((e, i) => e !== entries[i]);
  // A refusal asks for nothing: its record waits for its backoff, and the
  // station stays reserved until it accepts a limit.
  const resend =
    event.type === 'boot' ||
    event.type === 'cleared' ||
    event.type === 'defaultsCleared' ||
    event.type === 'notSent';
  return { next, changed, resend };
}

/**
 * Applies a station event to the station's entry of `applied_allocations`
 * under the site row lock (the one place outside the cycle that moves a limit
 * record). A boot, a clear and a lost send null `applied_at`, so the next
 * cycle sends at once; a refusal starts the record's backoff and nulls nothing; a boot of a managed station
 * without an entry but with a stored station limit adds one in the unknown
 * state, so it is reserved at what it may draw. Only while load management is
 * on. Returns true when the entry changed.
 */
export async function applyStationLimitEvent(
  sql: postgres.Sql,
  stationUuid: string,
  event: StationLimitEvent,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const rows = await tx<
      {
        site_id: string;
        applied_allocations: unknown;
        station_id: string;
        on_circuit: boolean;
        now_ms: number | string;
      }[]
    >`
      SELECT slm.site_id, slm.applied_allocations, cs.station_id,
        cs.circuit_id IS NOT NULL AS on_circuit,
        (extract(epoch FROM now()) * 1000)::float8 AS now_ms
      FROM site_load_management slm
      JOIN charging_stations cs ON cs.site_id = slm.site_id
      WHERE cs.id = ${stationUuid} AND slm.is_enabled = true
      FOR UPDATE OF slm
    `;
    const row = rows[0];
    if (row == null) return false;
    // A station off its circuit is no longer managed: its entry waits for its clear.
    if (event.type === 'boot' && !row.on_circuit) return false;
    const current = row.applied_allocations;
    const station = { stationUuid, stationId: row.station_id };
    const hasStoredLimit =
      bootAddsEntry(current, stationUuid, event) && (await hasStoredStationLimit(tx, stationUuid));
    // A backoff runs on the database clock, which the cycle reads too.
    const { next, changed, resend } = allocationsAfterStationEvent(current, station, event, {
      hasStoredLimit,
      atMs: Number.isFinite(Number(row.now_ms)) ? Number(row.now_ms) : Date.now(),
    });
    if (!changed) return false;
    if (resend) {
      await tx`
        UPDATE site_load_management
        SET applied_allocations = ${tx.json(next)}, applied_at = NULL
        WHERE site_id = ${row.site_id}
      `;
    } else {
      await tx`
        UPDATE site_load_management SET applied_allocations = ${tx.json(next)}
        WHERE site_id = ${row.site_id}
      `;
    }
    return true;
  });
}

/**
 * Writes the station records of a load management send under the site row
 * lock: `build` turns the locked entries into the ones to store (the raises
 * recorded as sends before they go out, or the send's failures). Only while
 * load management is on and, inside a fenced cycle, while the cycle still
 * holds the site's fence: a newer holder's state is never overwritten.
 * `nullAppliedAt` makes the next cycle send again; `appliedAt` records the
 * send as complete (the raise claim). Returns true when it wrote.
 */
export async function writeLoadManagementRecords(
  sql: postgres.Sql,
  siteId: string,
  build: (locked: unknown) => unknown[],
  options: { nullAppliedAt?: boolean; appliedAt?: Date } = {},
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const rows = await tx<
      { applied_allocations: unknown; cycle_fence: string | number | null; is_enabled: boolean }[]
    >`
      SELECT applied_allocations, cycle_fence, is_enabled
      FROM site_load_management
      WHERE site_id = ${siteId}
      FOR UPDATE
    `;
    const row = rows[0];
    if (row?.is_enabled !== true) return false;
    const fence = currentLoadManagementFence(siteId);
    if (fence != null && Number(row.cycle_fence) !== fence.fence) return false;
    if (fence?.signal?.aborted === true) return false;
    const next = build(row.applied_allocations);
    if (options.nullAppliedAt === true) {
      await tx`
        UPDATE site_load_management
        SET applied_allocations = ${tx.json(next)}, applied_at = NULL
        WHERE site_id = ${siteId}
      `;
    } else if (options.appliedAt != null) {
      await tx`
        UPDATE site_load_management
        SET applied_allocations = ${tx.json(next)}, applied_at = ${options.appliedAt}
        WHERE site_id = ${siteId}
      `;
    } else {
      await tx`
        UPDATE site_load_management SET applied_allocations = ${tx.json(next)}
        WHERE site_id = ${siteId}
      `;
    }
    return true;
  });
}

/**
 * The station refused (or answered with an error) the per-EVSE limit load
 * management sent for `transactionId`. Counts only while that transaction is
 * active and in the EVSE limits stored for the station (a refused depot plan
 * or ISO 15118 TxProfile, or one whose transaction ended, counts nothing),
 * and never for reason code TxNotFound (K01.FR.09: the transaction is gone).
 * After `EVSE_LIMIT_REFUSALS_BEFORE_FALLBACK` such refusals with no accepted
 * one between, the last within `EVSE_LIMIT_REFUSAL_WINDOW_MS` of the one
 * before (an older count starts again at this refusal,
 * `evse_limit_refusal_at`), it gets one station limit only (`evse_limits_refused_at`, read
 * for `EVSE_LIMITS_REFUSAL_RETRY_MS`) and its site sends again on the next
 * cycle. Returns true when it was marked.
 */
export async function markEvseLimitsRefused(
  sql: postgres.Sql,
  stationUuid: string,
  transactionId: string,
  reasonCode: string | null = null,
): Promise<boolean> {
  if (reasonCode === 'TxNotFound') return false;
  const retrySeconds = EVSE_LIMITS_REFUSAL_RETRY_MS / 1000;
  const windowSeconds = EVSE_LIMIT_REFUSAL_WINDOW_MS / 1000;
  const rows = await sql<{ marked: number }[]>`
    WITH counted AS (
      UPDATE charging_stations cs
      SET evse_limit_refusals = CASE
            WHEN (CASE
              WHEN cs.evse_limit_refusal_at IS NULL
                OR cs.evse_limit_refusal_at < now() - make_interval(secs => ${windowSeconds})
                THEN 0
              ELSE cs.evse_limit_refusals
            END) + 1 >= ${EVSE_LIMIT_REFUSALS_BEFORE_FALLBACK} THEN 0
            ELSE (CASE
              WHEN cs.evse_limit_refusal_at IS NULL
                OR cs.evse_limit_refusal_at < now() - make_interval(secs => ${windowSeconds})
                THEN 0
              ELSE cs.evse_limit_refusals
            END) + 1
          END,
          evse_limits_refused_at = CASE
            WHEN (CASE
              WHEN cs.evse_limit_refusal_at IS NULL
                OR cs.evse_limit_refusal_at < now() - make_interval(secs => ${windowSeconds})
                THEN 0
              ELSE cs.evse_limit_refusals
            END) + 1 >= ${EVSE_LIMIT_REFUSALS_BEFORE_FALLBACK} THEN now()
            ELSE cs.evse_limits_refused_at
          END,
          evse_limit_refusal_at = now()
      WHERE cs.id = ${stationUuid}
        AND (
          cs.evse_limits_refused_at IS NULL
          OR cs.evse_limits_refused_at < now() - make_interval(secs => ${retrySeconds})
        )
        AND EXISTS (
          SELECT 1 FROM charging_sessions s
          WHERE s.station_id = cs.id
            AND s.transaction_id = ${transactionId}
            AND s.status = 'active'
        )
        AND EXISTS (
          SELECT 1
          FROM site_load_management slm,
            jsonb_array_elements(
              CASE WHEN jsonb_typeof(slm.applied_allocations) = 'array'
                THEN slm.applied_allocations ELSE '[]'::jsonb END
            ) AS a(e),
            jsonb_array_elements(
              CASE WHEN jsonb_typeof(a.e -> 'evses') = 'array'
                THEN a.e -> 'evses' ELSE '[]'::jsonb END
            ) AS v(x)
          WHERE slm.site_id = cs.site_id
            AND slm.is_enabled = true
            AND a.e ->> 'stationDbId' = cs.id
            AND v.x ->> 'transactionId' = ${transactionId}
        )
      RETURNING cs.site_id, cs.evse_limits_refused_at = now() AS marked
    ),
    marked AS (
      SELECT site_id FROM counted WHERE marked
    ),
    -- Only the fallback sends again at once (the station then gets one station
    -- limit); a counted refusal waits for the backoff of its record.
    stale AS (
      UPDATE site_load_management slm
      SET applied_at = NULL
      FROM marked
      WHERE slm.site_id = marked.site_id AND slm.is_enabled = true
      RETURNING slm.site_id
    )
    SELECT count(*)::int AS marked FROM marked
  `;
  return (rows[0]?.marked ?? 0) > 0;
}

/** The station accepted a per-EVSE limit: its refusals start again from zero. */
export async function recordEvseLimitAccepted(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<boolean> {
  const result = await sql`
    UPDATE charging_stations
    SET evse_limit_refusals = 0
    WHERE id = ${stationUuid} AND evse_limit_refusals > 0
  `;
  return result.count > 0;
}

/**
 * Lets the station take per-EVSE limits again (the operator chose its
 * balancing mode, or the station booted). Returns true when a refusal was
 * cleared.
 */
export async function clearEvseLimitsRefused(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<boolean> {
  const result = await sql`
    UPDATE charging_stations
    SET evse_limits_refused_at = NULL, evse_limit_refusals = 0
    WHERE id = ${stationUuid}
      AND (evse_limits_refused_at IS NOT NULL OR evse_limit_refusals > 0)
  `;
  return result.count > 0;
}

/**
 * The station refused a per-EVSE limit that named a phase for the car
 * (phaseToUse): its entry in the station's stored EVSE limits keeps
 * `phaseToUseRefused`, so the session is sent no phase again and keeps the
 * phase it charges on, and the next cycle sends the limit again without it.
 * Returns true when an entry changed.
 */
export async function recordPhaseToUseRefused(
  sql: postgres.Sql,
  stationUuid: string,
  transactionId: string,
): Promise<boolean> {
  const result = await sql`
    UPDATE site_load_management slm
    SET applied_allocations = (
      SELECT jsonb_agg(
        CASE WHEN t.e ->> 'stationDbId' = ${stationUuid}
            AND jsonb_typeof(t.e -> 'evses') = 'array'
          THEN jsonb_set(t.e, '{evses}', (
            SELECT jsonb_agg(
              CASE WHEN v.x ->> 'transactionId' = ${transactionId}
                THEN (v.x - 'phaseToUse' - 'phaseToUseSinceMs')
                  || jsonb_build_object('phaseToUseRefused', true)
                ELSE v.x
              END
              ORDER BY v.ord
            )
            FROM jsonb_array_elements(t.e -> 'evses') WITH ORDINALITY AS v(x, ord)
          ))
          ELSE t.e
        END
        ORDER BY t.ord
      )
      FROM jsonb_array_elements(slm.applied_allocations) WITH ORDINALITY AS t(e, ord)
    ),
    applied_at = NULL
    WHERE slm.site_id = (SELECT site_id FROM charging_stations WHERE id = ${stationUuid})
      AND jsonb_typeof(slm.applied_allocations) = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements(slm.applied_allocations) AS a(e),
          jsonb_array_elements(
            CASE WHEN jsonb_typeof(a.e -> 'evses') = 'array' THEN a.e -> 'evses' ELSE '[]'::jsonb END
          ) AS w(x)
        WHERE a.e ->> 'stationDbId' = ${stationUuid}
          AND w.x ->> 'transactionId' = ${transactionId}
          AND w.x -> 'phaseToUseRefused' IS DISTINCT FROM 'true'::jsonb
      )
  `;
  return result.count > 0;
}

/**
 * Records that the station accepted a load management limit (station limit,
 * connector default or EVSE limit) in `unit`: the units it proved stay on the
 * station (`charging_stations.load_limit_rate_units`), so its limits keep going
 * out in a unit it takes. Adds the unit to the stored ones, never removes one.
 */
export async function recordStationRateUnit(
  sql: postgres.Sql,
  stationUuid: string,
  unit: LoadManagementRateUnit,
): Promise<void> {
  await sql`
    UPDATE charging_stations
    SET load_limit_rate_units = CASE
        WHEN load_limit_rate_units IS NULL THEN ${unit}
        WHEN load_limit_rate_units = ${unit} OR load_limit_rate_units = 'A,W' THEN load_limit_rate_units
        ELSE 'A,W'
      END
    WHERE id = ${stationUuid}
      AND (load_limit_rate_units IS NULL OR (load_limit_rate_units <> ${unit} AND load_limit_rate_units <> 'A,W'))
  `;
}

/** The applied allocations after a station's limit method changes, under the site row lock. */
export function allocationsAfterMethodChange(
  applied: unknown,
  station: { stationUuid: string; stationId: string },
  method: string | null,
  atMs: number,
): { next: unknown[]; changed: boolean } {
  return allocationsAfterStationEvent(
    applied,
    station,
    {
      type: 'methodChanged',
      toEvseDefaults: isEvseDefaultsMethod(isLoadLimitMethod(method) ? method : null),
    },
    // Record times run on the database clock, which the cycle reads too.
    { hasStoredLimit: false, atMs },
  );
}

type SiteRow = { applied_allocations: unknown; now_ms: number | string };
type StationRow = {
  stationOcppId: string;
  method: string | null;
  mode: string;
  evseLimitsRefusedAt: Date | string | null;
  unitBoxBudgets: boolean;
};

// The site row first, the lock order of every station event, then the station row.
async function lockSiteAndStation(
  tx: postgres.TransactionSql,
  siteId: string,
  stationId: string,
): Promise<{ site: SiteRow | undefined; station: StationRow | undefined }> {
  const [site] = await tx<SiteRow[]>`
    SELECT applied_allocations, (extract(epoch FROM now()) * 1000)::float8 AS now_ms
    FROM site_load_management
    WHERE site_id = ${siteId}
    FOR UPDATE`;
  const [locked] = await tx<Omit<StationRow, 'unitBoxBudgets'>[]>`
    SELECT station_id AS "stationOcppId", load_limit_method AS method,
      load_balancing_mode AS mode, evse_limits_refused_at AS "evseLimitsRefusedAt"
    FROM charging_stations
    WHERE id = ${stationId} AND site_id = ${siteId}
    FOR UPDATE`;
  if (locked == null) return { site, station: undefined };
  // A statement of its own after the lock: a statement that waited for the lock
  // reads other tables at its start, before the budget writer that held it committed.
  const [budget] = await tx<{ found: number }[]>`
    SELECT 1 AS found FROM station_unit_load_budgets WHERE station_id = ${stationId} LIMIT 1`;
  return { site, station: { ...locked, unitBoxBudgets: budget != null } };
}

async function hasActiveSession(tx: postgres.TransactionSql, stationId: string): Promise<boolean> {
  const [active] = await tx<{ found: number }[]>`
    SELECT 1 AS found FROM charging_sessions
    WHERE station_id = ${stationId} AND status = 'active'
    LIMIT 1`;
  return active != null;
}

// Writes the method and moves the station's entry with it in one commit, also while load management is off.
async function writeLoadLimitMethod(
  tx: postgres.TransactionSql,
  input: { siteId: string; stationId: string; stationOcppId: string; method: string | null },
  site: SiteRow | undefined,
): Promise<void> {
  await tx`
    UPDATE charging_stations
    SET load_limit_method = ${input.method}, updated_at = now()
    WHERE id = ${input.stationId}`;
  if (site == null) return;
  const { next, changed } = allocationsAfterMethodChange(
    site.applied_allocations,
    { stationUuid: input.stationId, stationId: input.stationOcppId },
    input.method,
    Number(site.now_ms),
  );
  if (changed) {
    await tx`
      UPDATE site_load_management SET applied_allocations = ${tx.json(next)}
      WHERE site_id = ${input.siteId}`;
  }
}

/** The method a station with unit box budgets balanced per EVSE takes instead of the Whole-Station Limit. */
export const EVSE_MODE_UNIT_BOX_METHOD: LoadLimitMethod = 'evse_defaults_l1';

/** True for the Whole-Station Limit: `station_max`, or no pick. */
export function isWholeStationMethod(method: string | null): boolean {
  return !isEvseDefaultsMethod(isLoadLimitMethod(method) ? method : null);
}

/**
 * Sets the limit method of a station of `siteId` (null: not confirmed). The one
 * writer of `charging_stations.load_limit_method` besides the balancing mode and
 * unit budget writers, which set EVSE Default Limits level 1 under the same
 * locks: the operator route and the Charging Limit Check apply step call it.
 * Under the site and station row locks it refuses the Whole-Station Limit on a
 * station with unit box budgets balanced per EVSE (`needsStationMode`) and a
 * change while the station has an active session (`activeSession`). Nulls
 * `applied_at` of the site so the next cycle sends the station's limits in the
 * new method. Returns the method before, or undefined when the station is not
 * of that site.
 */
export async function setStationLoadLimitMethod(
  sql: postgres.Sql,
  input: { siteId: string; stationId: string; method: string | null },
): Promise<
  | {
      before: string | null;
      stationOcppId: string;
      activeSession?: true;
      needsStationMode?: true;
    }
  | undefined
> {
  return sql.begin(async (tx) => {
    const { site, station } = await lockSiteAndStation(tx, input.siteId, input.stationId);
    if (station == null) return undefined;
    const row = { before: station.method, stationOcppId: station.stationOcppId };
    if (
      isWholeStationMethod(input.method) &&
      evseDefaultsOnly({ unitBoxBudgets: station.unitBoxBudgets, balancingMode: station.mode })
    ) {
      return { ...row, needsStationMode: true as const };
    }
    if (row.before !== input.method) {
      // A change sends clears to the station: never to one that is charging (I10).
      if (await hasActiveSession(tx, input.stationId)) return { ...row, activeSession: true };
      await writeLoadLimitMethod(tx, { ...input, stationOcppId: station.stationOcppId }, site);
    }
    await tx`
      UPDATE site_load_management SET applied_at = NULL WHERE site_id = ${input.siteId}`;
    return row;
  });
}

export interface BalancingModeWrite {
  stationOcppId: string;
  modeBefore: string;
  evseLimitsRefusedAt: Date | string | null;
  methodBefore: string | null;
  /** Set when the switch also moved the method to the Whole-Station Limit or EVSE Default Limits level 1. */
  methodAfter?: LoadLimitMethod | null;
}

/**
 * Sets the balancing mode of a station of `siteId`, the one writer of
 * `charging_stations.load_balancing_mode`. Under the site and station row
 * locks: a switch to `evse` of a station with unit box budgets on the
 * Whole-Station Limit sets the method to EVSE Default Limits level 1 in the
 * same commit, refused while the station charges (`activeSession`, nothing
 * written). Nulls `applied_at` of the site. Undefined when the station is not
 * of that site.
 */
export async function setStationLoadBalancingMode(
  sql: postgres.Sql,
  input: { siteId: string; stationId: string; mode: 'station' | 'evse' },
): Promise<(BalancingModeWrite & { activeSession?: true }) | undefined> {
  return sql.begin(async (tx) => {
    const { site, station } = await lockSiteAndStation(tx, input.siteId, input.stationId);
    if (station == null) return undefined;
    const result: BalancingModeWrite & { activeSession?: true } = {
      stationOcppId: station.stationOcppId,
      modeBefore: station.mode,
      evseLimitsRefusedAt: station.evseLimitsRefusedAt,
      methodBefore: station.method,
    };
    if (input.mode === 'evse' && station.unitBoxBudgets && isWholeStationMethod(station.method)) {
      if (await hasActiveSession(tx, input.stationId)) return { ...result, activeSession: true };
      await writeLoadLimitMethod(
        tx,
        {
          siteId: input.siteId,
          stationId: input.stationId,
          stationOcppId: station.stationOcppId,
          method: EVSE_MODE_UNIT_BOX_METHOD,
        },
        site,
      );
      result.methodAfter = EVSE_MODE_UNIT_BOX_METHOD;
    }
    // Station balancing sends one station limit: the Whole-Station Limit
    // (no pick) replaces an EVSE default method in the same write.
    if (
      input.mode === 'station' &&
      isEvseDefaultsMethod(isLoadLimitMethod(station.method) ? station.method : null)
    ) {
      if (await hasActiveSession(tx, input.stationId)) return { ...result, activeSession: true };
      await writeLoadLimitMethod(
        tx,
        {
          siteId: input.siteId,
          stationId: input.stationId,
          stationOcppId: station.stationOcppId,
          method: null,
        },
        site,
      );
      result.methodAfter = null;
    }
    await tx`
      UPDATE charging_stations SET load_balancing_mode = ${input.mode}, updated_at = now()
      WHERE id = ${input.stationId}`;
    await tx`
      UPDATE site_load_management SET applied_at = NULL WHERE site_id = ${input.siteId}`;
    return result;
  });
}
