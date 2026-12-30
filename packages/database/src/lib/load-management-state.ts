// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import {
  evseDefaultsOnly,
  isEvseDefaultsMethod,
  isLoadLimitMethod,
  type LoadLimitMethod,
} from '@evtivity/load-rules/load-allocation';
import {
  limitTransition,
  parseLimitRecord,
  refusalBackoffMs,
  UNKNOWN_LIMIT,
  type LimitEvent,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';
import { entriesAfterNothingSent } from '@evtivity/load-rules/load-limit-failures';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { evseChargingKind } from '@evtivity/lib';
import {
  RATE_UNIT_VARIABLES,
  supportedRateUnits,
} from '@evtivity/load-rules/load-management-rate-units';
import { currentLoadManagementFence } from './load-management-fence.js';
import { isPgLockTimeout, isPgUnreachable } from './pg-errors.js';
import { withLockTimeout } from './pg-lock-timeout.js';

// Station events that change what the load management cycle sends next. The
// cycle (`runLoadManagementCycle`, @evtivity/services) reads the limit records
// from `site_load_management.applied_allocations`; these and the unit budget
// writer (a method change) are the only other writers of that column and of `applied_at`.

export type LoadManagementRateUnit = 'A' | 'W';

/**
 * The load management profiles of these stations may be gone (a reboot, a
 * reconnect): null `applied_at` of their sites so the next cycle sends the
 * limits again instead of waiting for the refresh interval. Only for stations
 * on a circuit of a site with load management on. Keyed by the OCPP
 * identities, one statement. Returns true when a site was marked.
 */
export async function markLoadManagementStale(
  sql: postgres.Sql | postgres.TransactionSql,
  stationOcppIds: readonly string[],
): Promise<boolean> {
  const result = await sql`
    UPDATE site_load_management slm
    SET applied_at = NULL
    FROM charging_stations cs
    WHERE cs.station_id = ANY(${[...stationOcppIds]})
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
   * The answer to one ClearChargingProfile `commandId` load management sent (a
   * credit profile, the station limit of an earlier method, a retired default,
   * a TxProfile): `resolved` for Accepted or Unknown (that id holds none now),
   * else an error; `notSent`: no answer, so it goes out again with no backoff.
   */
  | { type: 'creditClearReply'; resolved: boolean; commandId: string; notSent?: boolean }
  /** The reply to the TxProfile of `transactionId` load management sent. */
  | {
      type: 'evseReply';
      accepted: boolean;
      commandId: string | null;
      transactionId: string;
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
      /**
       * The command timed out at the OCPP server (no reply in time, or it gave up
       * behind an unanswered call): the record backs off as after a refusal (I9).
       */
      timedOut?: boolean;
    }
  /** An accepted clear that may have removed the defaults of these EVSEs (`all`: every one). */
  | { type: 'defaultsCleared'; evseNumbers: number[] | 'all' }
  /** The station no longer has the transaction (TxNotFound): its record goes. */
  | { type: 'evseGone'; transactionId: string }
  /**
   * The operator changed the station's limit method (the method route): nothing
   * is cleared at once. Its defaults are retired (cleared by the cycle, counted
   * until confirmed); moving to EVSE defaults, the station limit record stays
   * and bounds the station until the cycle's clear of it is accepted, once every
   * connector default is in force (a credit profile ends by its validTo).
   */
  | { type: 'methodChanged'; toEvseDefaults: boolean }
  /** The station ended the transaction: its TxProfiles end with it (1.6 errata 3.8, K01.FR.32). */
  | { type: 'txProfileEnded'; transactionId: string }
  /** A boot, or an accepted clear that may have removed the station limit. */
  | {
      type: 'boot';
      /**
       * A DC-only station that reports W: a W it refused is tried once more after
       * the boot (it may have been busy, or runs another firmware now).
       */
      retryWatts?: boolean;
    }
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
      // An EVSE counts at its earlier limit until a reading taken after this reply.
      if (event.accepted) return { type: 'accepted', commandId: event.commandId, atMs };
      return { type: 'rejected', commandId: event.commandId, atMs };
    case 'creditClearReply':
      if (event.resolved) return { type: 'accepted', commandId: event.commandId };
      return event.notSent === true
        ? { type: 'timeout', commandId: event.commandId }
        : { type: 'rejected', commandId: event.commandId, atMs };
    case 'notSent':
      return event.timedOut === true
        ? { type: 'timeout', commandId: event.commandId, atMs, backoff: true }
        : { type: 'timeout', commandId: event.commandId };
    case 'boot':
      return { type: 'boot' };
    case 'cleared':
    case 'defaultsCleared':
      return { type: 'cleared', answered: true };
    case 'txProfileEnded':
    case 'methodChanged':
    case 'sessionStopSent':
    case 'sessionStopReply':
      return null;
    case 'evseGone':
      return null;
  }
}

/** The units a station entry refused, the latest refusal last. */
function refusedUnits(entry: Record<string, unknown>): unknown[] {
  return Array.isArray(entry['rejectedUnits']) ? (entry['rejectedUnits'] as unknown[]) : [];
}

/** True for a station that reports W and whose EVSEs are all typed DC (`hasOnlyDcEvses`). */
async function prefersReportedWatts(
  tx: postgres.TransactionSql,
  stationUuid: string,
): Promise<boolean> {
  const rows = await tx<{ value: string | null }[]>`
    SELECT value FROM station_configurations
    WHERE station_id = ${stationUuid} AND variable IN ${tx([...RATE_UNIT_VARIABLES])}
  `;
  if (!supportedRateUnits(rows.flatMap((r) => r.value ?? [])).includes('W')) return false;
  const connectors = await tx<
    { evse: string; bare: boolean; type: string | null; max_power_kw: string | null }[]
  >`
    SELECT e.id AS evse, c.id IS NULL AS bare, c.connector_type AS type, c.max_power_kw
    FROM evses e LEFT JOIN connectors c ON c.evse_id = e.id
    WHERE e.station_id = ${stationUuid} AND (c.id IS NOT NULL OR e.retired_at IS NULL)
  `;
  const byEvse = new Map<string, { connectorType: string | null; maxPowerKw: string | null }[]>();
  for (const c of connectors) {
    const list = byEvse.get(c.evse) ?? [];
    if (!c.bare) list.push({ connectorType: c.type, maxPowerKw: c.max_power_kw });
    byEvse.set(c.evse, list);
  }
  return byEvse.size > 0 && [...byEvse.values()].every((e) => evseChargingKind(e) === 'dc');
}

/** True while a stored record waits for the answer to its clear (a send of no limit). */
function awaitsClear(record: LimitRecord): boolean {
  return record.state === 'awaiting' && record.sentKw == null;
}

/**
 * True while the answer to a stored record's clear may still land on it: it
 * waits for it, or lost it (no answer in time). A late Accepted or Rejected of
 * that command still settles a lost record (R6: a refusal or a timeout backs off).
 */
function clearUnsettled(record: LimitRecord): boolean {
  return (record.state === 'awaiting' || record.state === 'lost') && record.sentKw == null;
}

/**
 * The transition of a clear record when one command of the send it waits on
 * failed: the station answers in order, so a refusal or no answer of any of them
 * refuses the record or leaves it lost (R6). Only a command of that send moves it:
 * a late answer to an earlier send awaits nothing. Null otherwise.
 */
function clearSendFailure(
  record: LimitRecord,
  event: Extract<StationLimitEvent, { type: 'creditClearReply' }>,
  atMs: number,
): LimitEvent | null {
  if (event.resolved || record.commandId == null || !clearUnsettled(record)) return null;
  const ofSend =
    record.commandId === event.commandId ||
    (record.clearCommandIds ?? []).includes(event.commandId);
  if (!ofSend) return null;
  return event.notSent === true
    ? { type: 'timeout', commandId: record.commandId }
    : { type: 'rejected', commandId: record.commandId, atMs };
}

/**
 * The credit after its clear was accepted, while it carries refusals: no credit
 * profile holds, so it counts at 0 kW, and its refusal count and backoff stay
 * (R6), so a station that keeps refusing its credit profile is sent
 * it again only after a doubling wait. Its end moves to the backoff's end at
 * least, so the backoff gates the next send. Null without refusals: the credit
 * record ends.
 */
function creditAfterAcceptedClear(
  credit: Record<string, unknown>,
  record: LimitRecord,
): Record<string, unknown> | null {
  if (record.refusals == null || record.refusals <= 0 || record.commandId == null) return null;
  const until = typeof credit['until'] === 'string' ? Date.parse(credit['until']) : Number.NaN;
  const end = Math.max(Number.isFinite(until) ? until : 0, record.retryAfterMs ?? 0);
  return {
    ...credit,
    until: new Date(end).toISOString(),
    limit: {
      state: 'accepted',
      commandId: record.commandId,
      sentKw: 0,
      mightKw: 0,
      refusals: record.refusals,
      ...(record.retryAfterMs != null ? { retryAfterMs: record.retryAfterMs } : {}),
    } satisfies LimitRecord,
  };
}

/**
 * A retired TxProfile after its clear was accepted while its refusal backoff
 * runs: the station holds none (0 kW), and the refusal count and backoff stay
 * (R7), so no TxProfile of the transaction goes out before the backoff ends.
 * Null without a running backoff: the record ends.
 */
function clearedEvseRecord(value: unknown, atMs: number): Record<string, unknown> | null {
  const record = recordOf(value);
  if (record.commandId == null) return null;
  const backoffMs =
    record.refusals != null && record.refusals > 0 && record.retryAfterMs != null
      ? record.retryAfterMs
      : 0;
  // A TxProfile send released while unanswered may still time out or be refused
  // (R7): the record stays until then, and no TxProfile of it goes out meanwhile.
  const due = (value as Record<string, unknown>)['answerDueUntilMs'];
  const answerDueMs = typeof due === 'number' && Number.isFinite(due) ? due : 0;
  const holdUntilMs = Math.max(backoffMs, answerDueMs);
  if (holdUntilMs <= atMs) return null;
  return {
    ...(value as Record<string, unknown>),
    cleared: true,
    limit: {
      state: 'accepted',
      commandId: record.commandId,
      sentKw: 0,
      mightKw: 0,
      ...(record.refusals != null ? { refusals: record.refusals } : {}),
      retryAfterMs: holdUntilMs,
    } satisfies LimitRecord,
  };
}

/**
 * A refusal or timeout of a TxProfile whose transaction has only a retired
 * record (released, its clear sent or accepted): the record backs off (R7),
 * so no TxProfile of the transaction goes out before the backoff ends.
 */
function retiredEvseBackedOff(
  entry: Record<string, unknown>,
  transactionId: string,
  commandId: string | null,
  atMs: number,
): Record<string, unknown> {
  const raw = entry['retiredEvses'];
  if (!Array.isArray(raw) || commandId == null) return entry;
  const list = raw as unknown[];
  // Only the answer of the send the release left unanswered, once: a duplicate or
  // an older command moves nothing.
  const matches = (e: unknown): e is Record<string, unknown> =>
    e != null &&
    typeof e === 'object' &&
    (e as Record<string, unknown>)['transactionId'] === transactionId &&
    (e as Record<string, unknown>)['answerCommandId'] === commandId;
  if (!list.some(matches)) return entry;
  const retiredEvses = list.map((e): unknown => {
    if (!matches(e)) return e;
    const item: Record<string, unknown> = { ...e };
    delete item['answerCommandId'];
    delete item['answerDueUntilMs'];
    const record = recordOf(e);
    const refusals = (record.refusals ?? 0) + 1;
    return {
      ...item,
      limit: {
        ...record,
        refusals,
        retryAfterMs: Math.max(record.retryAfterMs ?? 0, atMs + refusalBackoffMs(refusals)),
      } satisfies LimitRecord,
    };
  });
  return { ...entry, retiredEvses };
}

function recordOf(value: unknown): LimitRecord {
  return value != null && typeof value === 'object'
    ? parseLimitRecord((value as Record<string, unknown>)['limit'])
    : UNKNOWN_LIMIT;
}

/**
 * The entry after the answer to a ClearChargingProfile load management sent:
 * the record waiting on `commandId` (the station limit, the credit, a retired
 * default, a retired EVSE TxProfile) moves by `transition`. Accepted or Unknown drops the
 * credit, the retired default and the retired EVSE record; the station limit stays
 * as an accepted clear. A credit clear goes out as one command per id and its
 * record waits on the last, so a failure of any of them lands on it. Null when
 * no record waits for that command.
 */
function entryAfterClearReply(
  entry: Record<string, unknown>,
  event: Extract<StationLimitEvent, { type: 'creditClearReply' }>,
  transition: LimitEvent | null,
  atMs: number,
): Record<string, unknown> | null {
  if (transition == null) return null;
  const limit = parseLimitRecord(entry['limit']);
  const limitFailed = clearSendFailure(limit, event, atMs);
  if (limitFailed != null) return { ...entry, limit: limitTransition(limit, limitFailed) };
  if (limit.commandId === event.commandId && clearUnsettled(limit) && event.resolved) {
    return { ...entry, limit: limitTransition(limit, transition) };
  }
  const credit = entry['credit'];
  if (credit != null && typeof credit === 'object') {
    const c = credit as Record<string, unknown>;
    const record = parseLimitRecord(c['limit']);
    const failed = clearSendFailure(record, event, atMs);
    if (failed != null)
      return { ...entry, credit: { ...c, limit: limitTransition(record, failed) } };
    if (event.resolved && record.commandId === event.commandId && clearUnsettled(record)) {
      const kept = creditAfterAcceptedClear(c, record);
      if (kept != null) return { ...entry, credit: kept };
      const next = { ...entry };
      delete next['credit'];
      return next;
    }
  }
  for (const key of ['retiredDefaults', 'retiredEvses'] as const) {
    const raw = entry[key];
    if (!Array.isArray(raw)) continue;
    const list = raw as unknown[];
    const at = list.findIndex((d) => {
      const record = recordOf(d);
      return clearUnsettled(record) && record.commandId === event.commandId;
    });
    if (at < 0) continue;
    const cleared =
      key === 'retiredEvses' && event.resolved ? clearedEvseRecord(list[at], atMs) : null;
    const kept =
      cleared != null
        ? list.map((d, i) => (i === at ? cleared : d))
        : event.resolved
          ? list.filter((_, i) => i !== at)
          : list.map((d, i) =>
              i === at
                ? {
                    ...(d as Record<string, unknown>),
                    limit: limitTransition(recordOf(d), transition),
                  }
                : d,
            );
    if (kept.length > 0) return { ...entry, [key]: kept };
    return Object.fromEntries(Object.entries(entry).filter(([k]) => k !== key));
  }
  return null;
}

/** The entry without the retired EVSE records of `transactionId`: its TxProfile ended with it. */
function withoutRetiredEvsesOf(
  entry: Record<string, unknown>,
  transactionId: string,
): Record<string, unknown> {
  const raw = entry['retiredEvses'];
  if (!Array.isArray(raw)) return entry;
  const list = raw as unknown[];
  const kept = list.filter(
    (e) =>
      e == null ||
      typeof e !== 'object' ||
      (e as Record<string, unknown>)['transactionId'] !== transactionId,
  );
  if (kept.length === list.length) return entry;
  const next: Record<string, unknown> = { ...entry, retiredEvses: kept };
  if (kept.length === 0) delete next['retiredEvses'];
  return next;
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
    // The unit refused last stands last: the next try of a DC-only station takes the other.
    const others = rejected.filter((u) => u !== event.unit);
    const units = event.accepted ? others : [...others, event.unit];
    const next: Record<string, unknown> = { ...entry, rejectedUnits: units };
    if (units.length === 0) delete next['rejectedUnits'];
    // A station that accepted an A limit is kept on A limits on any circuit.
    if (event.accepted)
      next['acceptedUnits'] = [...new Set([...unitsOf('acceptedUnits'), event.unit])];
    next['limit'] = limitTransition(record, transition);
    return next;
  }
  if (event.type === 'txProfileEnded') return withoutRetiredEvsesOf(entry, event.transactionId);
  if (event.type === 'creditClearReply') {
    return entryAfterClearReply(entry, event, transition, atMs) ?? entry;
  }
  if (event.type === 'creditReply' || (event.type === 'notSent' && event.credit === true)) {
    const credit = entry['credit'];
    if (transition == null || credit == null || typeof credit !== 'object') return entry;
    const c = credit as Record<string, unknown>;
    const limit = limitTransition(parseLimitRecord(c['limit']), transition);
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
        if (awaitsClear(current)) return d;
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
    // The entry follows the new method at once; the station limit record stays
    // and keeps counting until a clear of it is accepted, whatever the method.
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
    delete next['retiredLimit'];
    if (all.length > 0) next['retiredDefaults'] = all;
    // Load management's own TxProfiles stay counted as retired EVSE records until a clear is answered.
    if (Array.isArray(entry['evses'])) {
      const evses = entry['evses'] as unknown[];
      const txOf = (e: unknown): unknown =>
        e != null && typeof e === 'object' ? (e as Record<string, unknown>)['transactionId'] : null;
      const moving = new Set(evses.map(txOf));
      const earlier = Array.isArray(entry['retiredEvses'])
        ? (entry['retiredEvses'] as unknown[]).filter((e) => !moving.has(txOf(e)))
        : [];
      next['retiredEvses'] = [...earlier, ...evses];
    }
    delete next['evses'];
    if (event.toEvseDefaults) next['method'] = 'evse_defaults';
    else delete next['method'];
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
      if (event.retryWatts === true) {
        const others = refusedUnits(entry).filter((u) => u !== 'W');
        if (others.length > 0) next['rejectedUnits'] = others;
        else delete next['rejectedUnits'];
      }
      for (const key of ['evses', 'evseDefaults', 'retiredDefaults', 'retiredEvses'] as const) {
        if (!Array.isArray(entry[key])) continue;
        next[key] = (entry[key] as unknown[]).map((e) =>
          e != null && typeof e === 'object'
            ? { ...e, limit: moved((e as Record<string, unknown>)['limit']) }
            : e,
        );
      }
      // A boot clears the pauses of the station's sessions: load management decides
      // again once its limits are in force. A pause judged ignored stays (R4).
      if (Array.isArray(entry['pauses'])) {
        const ignored = (entry['pauses'] as unknown[]).filter(
          (p) =>
            p != null &&
            typeof p === 'object' &&
            (p as Record<string, unknown>)['verdict'] === 'ignored',
        );
        if (ignored.length > 0) next['pauses'] = ignored;
        else delete next['pauses'];
      }
    }
    return next;
  }
  // A TxProfile refused or timed out after its release: the retired record backs off.
  const liveTxProfile =
    Array.isArray(entry['evses']) &&
    (entry['evses'] as unknown[]).some(
      (e) =>
        e != null &&
        typeof e === 'object' &&
        (e as Record<string, unknown>)['transactionId'] ===
          (event as { transactionId?: unknown }).transactionId,
    );
  if (
    !liveTxProfile &&
    ((event.type === 'evseReply' && !event.accepted) ||
      (event.type === 'notSent' && event.transactionId != null && event.timedOut === true))
  ) {
    return retiredEvseBackedOff(entry, event.transactionId as string, event.commandId, atMs);
  }
  // The station no longer has the transaction: no TxProfile of it holds, retired or not.
  const current =
    event.type === 'evseGone' ? withoutRetiredEvsesOf(entry, event.transactionId) : entry;
  if (!Array.isArray(current['evses'])) return current;
  const evses = current['evses'] as unknown[];
  const matches = (e: unknown): boolean =>
    e != null &&
    typeof e === 'object' &&
    (e as Record<string, unknown>)['transactionId'] === event.transactionId;
  if (event.type === 'evseGone') {
    const kept = evses.filter((e) => !matches(e));
    if (kept.length === evses.length) return current;
    const next: Record<string, unknown> = { ...current, evses: kept };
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
 * per session and replaces it only after a refusal or no answer; a reply lands
 * only on the record of its command that has none yet.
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
    const held = stops.find((s) => s['sessionId'] === event.sessionId);
    // A stop in flight or accepted is never sent twice; a refused or unanswered one is resent.
    if (held != null && held['reply'] !== 'rejected' && held['reply'] !== 'not_sent') return entry;
    const refusals =
      held == null ? 0 : (typeof held['refusals'] === 'number' ? held['refusals'] : 0) + 1;
    return {
      ...entry,
      sessionStops: [
        ...stops.filter((s) => s !== held),
        {
          sessionId: event.sessionId,
          transactionId: event.transactionId,
          commandId: event.commandId,
          sentAtMs: atMs,
          ...(refusals > 0 ? { refusals } : {}),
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
  // A timed-out send waits for its backoff like a refusal (I9): it asks for no resend.
  const resend =
    event.type === 'boot' ||
    event.type === 'cleared' ||
    event.type === 'defaultsCleared' ||
    (event.type === 'notSent' && event.timedOut !== true);
  return { next, changed, resend };
}

/** One station event for `applyStationLimitEvents`. */
export interface StationLimitEventItem {
  stationUuid: string;
  event: StationLimitEvent;
  /**
   * How long the event waited in this process before the call: its time on the
   * record is when it arrived, not when its turn came.
   */
  waitedMs?: number;
}

/** What an event did: `changed` is true when it moved its record; `error` when it was not applied. */
export type StationLimitEventResult = { changed: boolean } | { error: unknown };

/**
 * Applies station events to the stations' entries of `applied_allocations`, in
 * the order given, in one transaction under the site row lock (the one place
 * outside the cycle that moves a limit record). A boot, a clear and a lost send
 * null `applied_at`, so the next cycle sends at once; a refusal starts the
 * record's backoff and nulls nothing; a boot of a managed station without an
 * entry but with a stored station limit adds one in the unknown state, so it is
 * reserved at what it may draw. Only while load management is on. The results
 * are in the order of the events.
 *
 * When the transaction of several events fails before its commit, nothing of it
 * is stored and each event is applied again on its own, in order, so one event
 * never costs another its record. A failed commit may have stored them: only the
 * events of `appliesTwice` are applied once more, every other one gets the
 * error. Throws when the only event failed.
 *
 * `lockTimeoutMs` bounds the wait for a held site row. When it ends, nothing
 * was applied from that event on: the call throws, or each of those events gets
 * the error (`isPgLockTimeout`), so the caller may give them again in order.
 */
export async function applyStationLimitEvents(
  sql: postgres.Sql,
  items: readonly StationLimitEventItem[],
  options: { lockTimeoutMs?: number } = {},
): Promise<StationLimitEventResult[]> {
  if (items.length === 0) return [];
  const first = await applyInOneTransaction(sql, items, options);
  if ('results' in first) return first.results;
  if (first.unknownCommit != null) {
    return repeatAfterUnknownCommit(sql, items, options, first.error, first.unknownCommit);
  }
  if (items.length === 1 || isPgLockTimeout(first.error)) throw first.error;
  const single: StationLimitEventResult[] = [];
  // The database is gone or the row still held: the rest fails at once instead
  // of one wait each, and no event passes an earlier one of its station.
  let stopped: { error: unknown } | null = null;
  for (const item of items) {
    if (stopped != null) {
      single.push(stopped);
      continue;
    }
    try {
      single.push(...(await applyStationLimitEvents(sql, [item], options)));
    } catch (error: unknown) {
      single.push({ error });
      if (isPgUnreachable(error) || isPgLockTimeout(error)) stopped = { error };
    }
  }
  return single;
}

/**
 * Events that give the same record when applied twice, and that count a station
 * too low when they are lost: a boot, a clear, a clear of the connector defaults.
 */
function appliesTwice(event: StationLimitEvent): boolean {
  return event.type === 'boot' || event.type === 'cleared' || event.type === 'defaultsCleared';
}

type TransactionOutcome =
  | { results: StationLimitEventResult[] }
  /** `unknownCommit`: every event was applied (these results) and the commit failed. */
  | { error: unknown; unknownCommit: StationLimitEventResult[] | null };

async function applyInOneTransaction(
  sql: postgres.Sql,
  items: readonly StationLimitEventItem[],
  options: { lockTimeoutMs?: number },
): Promise<TransactionOutcome> {
  // Set once every event was applied: from then on only the commit can fail.
  const applied: { results?: StationLimitEventResult[] } = {};
  const work = async (tx: postgres.TransactionSql): Promise<void> => {
    applied.results = await applyEventsUnderLock(tx, items);
  };
  try {
    if (options.lockTimeoutMs == null) await sql.begin(work);
    else await withLockTimeout(sql, options.lockTimeoutMs, work);
    return { results: applied.results ?? [] };
  } catch (error: unknown) {
    return { error, unknownCommit: applied.results ?? null };
  }
}

/** Applies the events of `appliesTwice` once more, in their order; every other one gets `error`. */
async function repeatAfterUnknownCommit(
  sql: postgres.Sql,
  items: readonly StationLimitEventItem[],
  options: { lockTimeoutMs?: number },
  error: unknown,
  before: readonly StationLimitEventResult[],
): Promise<StationLimitEventResult[]> {
  const again = items.filter((i) => appliesTwice(i.event));
  if (again.length === 0) throw error;
  const second = await applyInOneTransaction(sql, again, options);
  const repeated =
    'results' in second ? second.results : again.map(() => ({ error: second.error }));
  if (items.length === 1 && !('results' in second)) throw second.error;
  let next = 0;
  return items.map((item, i) => {
    if (!appliesTwice(item.event)) return { error };
    const result = repeated[next++] ?? { error };
    const was = before[i];
    // The first try may have stored it: the second one then finds nothing to change.
    return 'changed' in result && was != null && 'changed' in was
      ? { changed: result.changed || was.changed }
      : result;
  });
}

async function applyEventsUnderLock(
  tx: postgres.TransactionSql,
  items: readonly StationLimitEventItem[],
): Promise<StationLimitEventResult[]> {
  // Read before the lock, so the lock is held only for what needs it.
  const stationRows = await tx<
    { id: string; station_id: string; site_id: string | null; on_circuit: boolean }[]
  >`
    SELECT id, station_id, site_id, circuit_id IS NOT NULL AS on_circuit
    FROM charging_stations
    WHERE id = ANY(${[...new Set(items.map((i) => i.stationUuid))]})
  `;
  const stations = new Map(stationRows.map((r) => [r.id, r]));
  const siteIds = [
    ...new Set(stationRows.map((r) => r.site_id).filter((id): id is string => id != null)),
  ];
  if (siteIds.length === 0) return items.map(() => ({ changed: false }));
  // One lock order for several sites (a station that moved): no deadlock.
  const siteRows = await tx<
    { site_id: string; applied_allocations: unknown; now_ms: number | string }[]
  >`
    SELECT slm.site_id, slm.applied_allocations,
      (extract(epoch FROM now()) * 1000)::float8 AS now_ms
    FROM site_load_management slm
    WHERE slm.site_id = ANY(${siteIds}) AND slm.is_enabled = true
    ORDER BY slm.site_id
    FOR UPDATE OF slm
  `;
  const sites = new Map(
    siteRows.map((r) => [
      r.site_id,
      {
        siteId: r.site_id,
        allocations: r.applied_allocations,
        // A backoff runs on the database clock, which the cycle reads too.
        nowMs: Number.isFinite(Number(r.now_ms)) ? Number(r.now_ms) : Date.now(),
        changed: false,
        resend: false,
      },
    ]),
  );
  const results: StationLimitEventResult[] = [];
  for (const { stationUuid, event, waitedMs } of items) {
    const row = stations.get(stationUuid);
    const site = row?.site_id == null ? undefined : sites.get(row.site_id);
    // A station off its circuit is no longer managed: its entry waits for its clear.
    if (row == null || site == null || (event.type === 'boot' && !row.on_circuit)) {
      results.push({ changed: false });
      continue;
    }
    const current = site.allocations;
    const hasStoredLimit =
      bootAddsEntry(current, stationUuid, event) && (await hasStoredStationLimit(tx, stationUuid));
    const retriesWatts =
      event.type === 'boot' &&
      Array.isArray(current) &&
      (current as unknown[]).some(
        (e) =>
          e != null &&
          typeof e === 'object' &&
          (e as Record<string, unknown>)['stationDbId'] === stationUuid &&
          refusedUnits(e as Record<string, unknown>).includes('W'),
      ) &&
      (await prefersReportedWatts(tx, stationUuid));
    const { next, changed, resend } = allocationsAfterStationEvent(
      current,
      { stationUuid, stationId: row.station_id },
      retriesWatts ? { type: 'boot', retryWatts: true } : event,
      { hasStoredLimit, atMs: site.nowMs - Math.max(0, waitedMs ?? 0) },
    );
    results.push({ changed });
    if (!changed) continue;
    site.allocations = next;
    site.changed = true;
    site.resend ||= resend;
  }
  for (const site of sites.values()) {
    if (!site.changed) continue;
    const next = tx.json(site.allocations as postgres.JSONValue);
    if (site.resend) {
      await tx`
        UPDATE site_load_management
        SET applied_allocations = ${next}, applied_at = NULL
        WHERE site_id = ${site.siteId}
      `;
    } else {
      await tx`
        UPDATE site_load_management SET applied_allocations = ${next}
        WHERE site_id = ${site.siteId}
      `;
    }
  }
  return results;
}

/** Applies one station event (`applyStationLimitEvents`). Returns true when the entry changed. */
export async function applyStationLimitEvent(
  sql: postgres.Sql,
  stationUuid: string,
  event: StationLimitEvent,
): Promise<boolean> {
  const [result] = await applyStationLimitEvents(sql, [{ stationUuid, event }]);
  if (result == null) return false;
  if ('error' in result) throw result.error;
  return result.changed;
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
 * Moves the records that still wait for one of `commandIds` to lost: the
 * commands of a send that did not go out (`entriesAfterNothingSent`).
 *
 * The one write without the fence: a cycle that lost its site lock corrects its
 * own claim, which nobody else can tell from limits on their way. Command ids
 * are unique and compared under the row lock, so a record of a newer holder's
 * send never matches, and lost counts as an unanswered send does. A newer
 * holder's `applied_at` stays: a lost record is due by itself. While the cycle
 * holds the site `applied_at` is nulled, so the next cycle sends at once.
 *
 * Returns false when load management is off: nothing is written then.
 */
export async function loseUnsentCommands(
  sql: postgres.Sql,
  siteId: string,
  commandIds: ReadonlySet<string>,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [row] = await tx<
      { applied_allocations: unknown; cycle_fence: string | number | null; is_enabled: boolean }[]
    >`
      SELECT applied_allocations, cycle_fence, is_enabled
      FROM site_load_management
      WHERE site_id = ${siteId}
      FOR UPDATE
    `;
    if (row?.is_enabled !== true) return false;
    const next = entriesAfterNothingSent(row.applied_allocations, commandIds);
    if (!sameJson(next, parseAppliedAllocations(row.applied_allocations) ?? [])) {
      await tx`
        UPDATE site_load_management SET applied_allocations = ${tx.json(next)}
        WHERE site_id = ${siteId}
      `;
    }
    const fence = currentLoadManagementFence(siteId);
    const holds =
      fence == null || (fence.signal?.aborted !== true && Number(row.cycle_fence) === fence.fence);
    if (holds) {
      await tx`UPDATE site_load_management SET applied_at = NULL WHERE site_id = ${siteId}`;
    }
    return true;
  });
}

/**
 * The station refused a per-EVSE limit that named a phase for the car
 * (phaseToUse): its entry in the station's stored EVSE limits keeps
 * `phaseToUseRefused`, so the session is sent no phase again and keeps the
 * phase it charges on, and the next cycle sends the limit again without it.
 * Returns true when an entry changed.
 */
export async function recordPhaseToUseRefused(
  sql: postgres.Sql | postgres.TransactionSql,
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

/**
 * Forgets the units a Local Controller proved for its zone budget: the budget
 * always goes out in A, so a W stored from an earlier refusal is wrong. Run on
 * an accepted controller boot and on a delegation change.
 */
export async function clearControllerRateUnits(
  sql: postgres.Sql,
  controllerDbId: string,
): Promise<void> {
  await sql`
    UPDATE charging_stations SET load_limit_rate_units = NULL
    WHERE id = ${controllerDbId} AND kind = 'local_controller'
      AND load_limit_rate_units IS NOT NULL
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
      load_balancing_mode AS mode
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

/**
 * Records an operator's pick of a limit method on the station's newest finished Charging
 * Limit Check, in the transaction that stores the method: the check shows the switch-over and
 * its history from it. Only a pick that changes how the station is limited counts, no pick being
 * the Whole-Station Limit. It sends nothing and touches no limit record. The time is the one
 * under the locks: a transaction that waited for them started earlier than the pick it follows.
 */
async function recordMethodUse(
  tx: postgres.TransactionSql,
  input: { stationId: string; userId?: string | null },
  before: string | null,
  after: string | null,
): Promise<void> {
  const method = after ?? 'station_max';
  if ((before ?? 'station_max') === method) return;
  await tx`
    UPDATE station_limit_checks
    SET applied_method = ${method}, applied_by = ${input.userId ?? null},
      applied_at = clock_timestamp(),
      updated_at = now()
    WHERE id = (
      SELECT id FROM station_limit_checks
      WHERE station_id = ${input.stationId} AND status <> 'running'
      ORDER BY started_at DESC, id DESC LIMIT 1
    )`;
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
 * locks.
 * Under the site and station row locks it refuses the Whole-Station Limit on a
 * station with unit box budgets balanced per EVSE (`needsStationMode`) and a
 * change while the station has an active session (`activeSession`). Nulls
 * `applied_at` of the site so the next cycle sends the station's limits in the
 * new method, and records the pick on the newest Charging Limit Check
 * (`recordMethodUse`). Returns the method before, or undefined when the station is not
 * of that site.
 */
export async function setStationLoadLimitMethod(
  sql: postgres.Sql,
  input: {
    siteId: string;
    stationId: string;
    method: string | null;
    /** Who picked it. */
    userId?: string | null;
  },
): Promise<LimitMethodWrite | undefined> {
  return sql.begin(async (tx) => {
    const { site, station } = await lockSiteAndStation(tx, input.siteId, input.stationId);
    if (station == null) return undefined;
    const written = await writeLimitMethodLocked(tx, input, site, station);
    if (written.activeSession !== true && written.needsStationMode !== true) {
      await recordMethodUse(tx, input, written.before, input.method);
    }
    return written;
  });
}

type LimitMethodWrite = {
  before: string | null;
  stationOcppId: string;
  activeSession?: true;
  needsStationMode?: true;
};

// The method writer's rules, under the site and station row locks the caller holds.
async function writeLimitMethodLocked(
  tx: postgres.TransactionSql,
  input: { siteId: string; stationId: string; method: string | null },
  site: SiteRow | undefined,
  station: StationRow,
): Promise<LimitMethodWrite> {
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
}

export interface BalancingModeWrite {
  stationOcppId: string;
  modeBefore: string;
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
    return writeBalancingModeLocked(tx, input, site, station);
  });
}

// The balancing mode writer's rules, under the site and station row locks the caller holds.
async function writeBalancingModeLocked(
  tx: postgres.TransactionSql,
  input: { siteId: string; stationId: string; mode: 'station' | 'evse' },
  site: SiteRow | undefined,
  station: StationRow,
): Promise<BalancingModeWrite & { activeSession?: true }> {
  const result: BalancingModeWrite & { activeSession?: true } = {
    stationOcppId: station.stationOcppId,
    modeBefore: station.mode,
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
}

/** What `setStationLoadSettings` did: nothing (a refusal) or both picks written. */
export type StationLoadSettingsWrite =
  | { kind: 'active_session' }
  | { kind: 'needs_station_mode' }
  | {
      kind: 'ok';
      stationOcppId: string;
      /** The mode step; undefined when the save named no mode. */
      mode?: BalancingModeWrite;
      /** The method after the mode step, before the method step. */
      methodBefore: string | null;
      /** What the station holds now. */
      stored: { mode: string; method: string | null };
    };

class LoadSettingsRefused extends Error {
  constructor(readonly kind: 'active_session' | 'needs_station_mode') {
    super(`Load settings refused: ${kind}`);
  }
}

/**
 * Sets the balancing mode, then the limit method, of a station of `siteId` in
 * one transaction under the site and station row locks, through the same rules
 * as the two writers. A pick left out keeps what is stored now, apart from the
 * method the mode step moves; a save without a pick sends the limits again.
 * A refusal of either step writes nothing. Undefined when the station is not
 * of that site.
 */
export async function setStationLoadSettings(
  sql: postgres.Sql,
  input: {
    siteId: string;
    stationId: string;
    mode?: 'station' | 'evse' | undefined;
    method?: string | null | undefined;
    /** Who picked them. */
    userId?: string | null;
  },
): Promise<StationLoadSettingsWrite | undefined> {
  try {
    return await sql.begin(async (tx) => {
      const { site, station } = await lockSiteAndStation(tx, input.siteId, input.stationId);
      if (station == null) return undefined;
      const { siteId, stationId } = input;
      const mode =
        input.mode === undefined
          ? undefined
          : await writeBalancingModeLocked(
              tx,
              { siteId, stationId, mode: input.mode },
              site,
              station,
            );
      if (mode?.activeSession === true) return { kind: 'active_session' as const };
      const methodBefore = mode?.methodAfter !== undefined ? mode.methodAfter : station.method;
      const stored = {
        mode: input.mode ?? station.mode,
        method: input.method === undefined ? methodBefore : input.method,
      };
      // The site row as locked: the station's entry moves once, from its stored method to the final one.
      const method = await writeLimitMethodLocked(
        tx,
        { siteId, stationId, method: stored.method },
        site,
        { ...station, mode: stored.mode, method: methodBefore },
      );
      if (method.needsStationMode === true) throw new LoadSettingsRefused('needs_station_mode');
      if (method.activeSession === true) throw new LoadSettingsRefused('active_session');
      await recordMethodUse(tx, input, station.method, stored.method);
      return {
        kind: 'ok' as const,
        stationOcppId: station.stationOcppId,
        ...(mode != null ? { mode } : {}),
        methodBefore,
        stored,
      };
    });
  } catch (err: unknown) {
    // Thrown inside the transaction so the mode write rolls back with it.
    if (err instanceof LoadSettingsRefused) return { kind: err.kind };
    throw err;
  }
}
