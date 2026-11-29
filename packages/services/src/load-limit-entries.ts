// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  creditTransition,
  limitInBackoff,
  limitMayBeWatts,
  limitMightKw,
  limitTransition,
  parseLimitRecord,
  profiledLimit,
  UNKNOWN_LIMIT,
  type LimitEvent,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import {
  ENERGY_ASSET_FUTURE_SKEW_MS,
  ENERGY_ASSET_READING_TTL_RANGE,
} from '@evtivity/lib/energy-supply';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import {
  parseAppliedEvseDefaults,
  parseAppliedEvseLimits,
  type AppliedEvseDefault,
  type AppliedEvseLimit,
  type EvseDefaultValue,
} from './evse-limit-profiles.js';
import type { ChargingRateUnit, PhaseLoad, StationPowerInfo } from './load-management-model.js';
import {
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_STACK_LEVEL,
  loadManagementCreditProfileId,
} from './load-management-profiles.js';

// The load management state of each station as stored in
// `site_load_management.applied_allocations`, and the one rule that reads it
// (the safety spec of the v0.1.53 plan). Only this module, the transitions of
// `@evtivity/lib/load-limit-state` and the database reply writers read or
// write the limit records; everything else asks `mightEnforceKw`.

const EPSILON_KW = 1e-6;

/**
 * The credit profile (stack level 2) the station may hold until `until`, with
 * its own limit record: what it may enforce above the stack level 1 limit.
 */
export interface AppliedCredit {
  limit: LimitRecord;
  until: string;
}

/** The record of a station that holds no credit profile: it adds nothing. */
export const NO_CREDIT_LIMIT: LimitRecord = profiledLimit(0);

/**
 * A credit profile the station may hold that nothing records: unlimited until
 * one ClearChargingProfile by the credit profile id is answered (`creditClearDue`).
 */
export const UNKNOWN_CREDIT: AppliedCredit = {
  limit: UNKNOWN_LIMIT,
  until: '9999-12-31T23:59:59.000Z',
};

/**
 * How long a credit profile may still hold past its end at the station: a
 * station clock can run behind the CSMS clock (the limits start a minute back
 * for the same reason, K01.FR.40).
 */
export const CREDIT_CLOCK_MARGIN_MS = 60_000;

/**
 * The longest a credit profile can hold after it was sent: the longest reading
 * lifetime, the future skew a reading may carry and the station clock margin.
 * The allocation log of that window names every credit id a station may hold.
 */
export const CREDIT_PROFILE_MAX_HOLD_MS =
  ENERGY_ASSET_READING_TTL_RANGE.max * 1000 + ENERGY_ASSET_FUTURE_SKEW_MS + CREDIT_CLOCK_MARGIN_MS;

/** True while a credit profile ending at `until` may still hold at the station. */
export function creditMayHold(until: string, nowMs: number): boolean {
  return Date.parse(until) + CREDIT_CLOCK_MARGIN_MS > nowMs;
}

/** True when nothing bounds what a credit profile may hold (unknown, or a send in flight from unknown). */
export function creditBoundUnknown(credit: AppliedCredit): boolean {
  return limitMightKw(credit.limit) == null;
}

/**
 * True when the cycle sends one ClearChargingProfile by the credit profile id
 * for this credit: no bound is known (nothing records it, or a credit send got
 * no answer from unknown), no clear or credit send waits for its answer, and no
 * refusal backoff runs. The station stays counted at what it may hold until the
 * clear is answered Accepted or Unknown.
 */
export function creditClearDue(credit: AppliedCredit | undefined, nowMs: number): boolean {
  if (credit == null || !creditMayHold(credit.until, nowMs)) return false;
  if (!creditBoundUnknown(credit)) return refusedCreditClearDue(credit, nowMs);
  const state = credit.limit.state;
  return state !== 'clearing' && state !== 'awaiting' && !limitInBackoff(credit.limit, nowMs);
}

/**
 * True for a credit profile whose replacement the station refused (its refusal
 * backoff runs): the cycle clears it by its id instead of leaving it in force
 * until the backoff passes. A ClearChargingProfile is not the refused profile
 * sent again. The clear keeps the bound and the backoff; a refused clear backs
 * off on its own (30 s, doubling per refused clear in a row).
 */
function refusedCreditClearDue(credit: AppliedCredit, nowMs: number): boolean {
  const record = credit.limit;
  return (
    record.state === 'lost' &&
    !(record.clearRetryAfterMs != null && nowMs < record.clearRetryAfterMs) &&
    limitInBackoff(record, nowMs) &&
    (limitMightKw(record) ?? 0) > EPSILON_KW &&
    creditSentIdKnown(credit)
  );
}

/** The credit profile id of a station's default load management profile id. */
const DEFAULT_CREDIT_PROFILE_ID = loadManagementCreditProfileId(LOAD_MANAGEMENT_PROFILE_ID);

/** The most the credit profile a station may hold might enforce, kW; null: no bound. */
export function creditMightKw(credit: AppliedCredit): number | null {
  return limitMightKw(credit.limit);
}

/** True when the credit record names the profile ids it was sent with. */
export function creditSentIdKnown(credit: AppliedCredit): boolean {
  return (credit.limit.sentProfileIds ?? []).length > 0;
}

/**
 * The credit profile ids a clear of `credit` must name: the id it was sent
 * with, else every id a credit profile of load management may carry: the
 * default, the one of an OCPP 2.x station's current MaxExternalConstraintsId
 * report (the CSMS derives ids from that report only; OCPP 1.6 has none), and
 * every id the allocation log recorded for it at stack level 2 within
 * `CREDIT_PROFILE_MAX_HOLD_MS` (`loggedIds`).
 */
export function creditClearProfileIds(
  credit: AppliedCredit,
  station: Pick<StationPowerInfo, 'profileId' | 'ocpp2x' | 'profileIdReported'>,
  loggedIds: readonly number[] = [],
): number[] {
  const sent = credit.limit.sentProfileIds ?? [];
  if (sent.length > 0) return [...sent];
  const reported =
    station.ocpp2x === true && station.profileIdReported === true
      ? [loadManagementCreditProfileId(station.profileId)]
      : [];
  return [...new Set([DEFAULT_CREDIT_PROFILE_ID, ...reported, ...loggedIds])];
}

/**
 * A TxProfile another sender sent the station (ISO 15118, depot plan, an
 * operator) that it may still hold: kept per EVSE and exact profile id until
 * its transaction ends or a clear of that id answers Accepted or Unknown.
 */
export interface AppliedTxProfile {
  evseNumber: number;
  profileId: number;
  transactionId: string;
  /** The most it may hold, kW; null counts at the EVSE rating. */
  mightKw: number | null;
  /** The kW of the last send (null: its rating), what it holds once that send is accepted. */
  sentKw?: number | null;
  /** When the last send was recorded (epoch ms, the database clock). */
  sentAtMs?: number;
  limit: LimitRecord;
}

/**
 * How long a recorded TxProfile send may stay unanswered: the command reply
 * timeout plus one cycle. Recorded sends are never queued for an offline station,
 * so no later delivery exists; past it the record counts as lost and is cleared.
 */
export const OCPP_COMMAND_RESPONSE_TIMEOUT_MS = 35_000;
export const TX_PROFILE_REPLY_BOUND_MS = OCPP_COMMAND_RESPONSE_TIMEOUT_MS + 10_000;

/**
 * True while a TxProfile send is in flight and inside its reply bound. A record
 * stored without a send time (an earlier release) is in flight until a claim
 * stamps it (`withTxProfileSendTimes`), so its bound starts then, never at 0.
 */
function txProfileInFlight(t: AppliedTxProfile, nowMs: number): boolean {
  if (t.limit.state !== 'awaiting') return false;
  return t.sentAtMs == null || nowMs - t.sentAtMs < TX_PROFILE_REPLY_BOUND_MS;
}

/** The records with an awaiting send that has no send time stamped at `nowMs` (database time). */
export function withTxProfileSendTimes(
  records: readonly AppliedTxProfile[],
  nowMs: number,
): AppliedTxProfile[] {
  return records.map((t) =>
    t.limit.state === 'awaiting' && t.sentAtMs == null ? { ...t, sentAtMs: nowMs } : t,
  );
}

/** One station's entry in `site_load_management.applied_allocations`. */
export interface AppliedAllocation {
  stationId: string;
  stationDbId: string;
  /** The allocation of the last cycle, for change detection and the views only. */
  allocatedKw: number;
  /** The stack level 1 part of a credit allocation (no safety input). */
  allocatedBaseKw?: number;
  /** The allocation counted the station at a reservation (a fixed load). */
  reserved?: boolean;
  /** Units the station refused for its load management profile. */
  rejectedUnits?: ChargingRateUnit[];
  /** Units the station accepted a load management profile in; A keeps it on A limits. */
  acceptedUnits?: ChargingRateUnit[];
  /** The station limit at stack level 1. */
  limit: LimitRecord;
  credit?: AppliedCredit;
  /** The per-EVSE limits (TxProfiles), each with its own record. */
  evses?: AppliedEvseLimit[];
  /** On EVSE defaults: its TxDefaultProfiles, one per EVSE number, each with its own record. */
  evseDefaults?: AppliedEvseDefault[];
  /**
   * Defaults the station no longer gets (a method change, a unit box no longer
   * needed) that it may still hold: each stays until the clear of its profile
   * id answers Accepted or Unknown, in the credit clearing pattern.
   */
  retiredDefaults?: AppliedEvseDefault[];
  /**
   * On EVSE defaults: the station limit the station may still hold from
   * its earlier method, cleared once every connector default is in force and
   * kept until that clear answers Accepted or Unknown.
   */
  retiredLimit?: LimitRecord;
  /** TxProfiles of other senders the station may hold (safety spec I8d). */
  txProfiles?: AppliedTxProfile[];
  /**
   * Sessions load management ended because the station cannot pause them and
   * their floors do not fit (D6): one stop per session, recorded before the send.
   */
  sessionStops?: AppliedSessionStop[];
  /** The station's share of the limit per phase when split per phase. */
  phaseWeights?: PhaseLoad;
  /**
   * The station is held to its allocation by its EVSE defaults
   * (`evseDefaults`, one per EVSE), not by its station limit (safety spec I8).
   */
  method?: 'evse_defaults';
}

/** One RequestStopTransaction load management sent (D6), with its reply. */
export interface AppliedSessionStop {
  sessionId: string;
  transactionId: string;
  commandId: string;
  sentAtMs: number;
  reply?: SessionStopReply;
  repliedAtMs?: number;
}

export type SessionStopReply = 'accepted' | 'rejected' | 'not_sent';

const SESSION_STOP_REPLIES: readonly SessionStopReply[] = ['accepted', 'rejected', 'not_sent'];

export function parseAppliedSessionStops(value: unknown): AppliedSessionStop[] {
  if (!Array.isArray(value)) return [];
  const out: AppliedSessionStop[] = [];
  for (const item of value as unknown[]) {
    if (item == null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (
      typeof r['sessionId'] !== 'string' ||
      typeof r['transactionId'] !== 'string' ||
      typeof r['commandId'] !== 'string' ||
      typeof r['sentAtMs'] !== 'number'
    ) {
      continue;
    }
    const reply = SESSION_STOP_REPLIES.find((x) => x === r['reply']);
    out.push({
      sessionId: r['sessionId'],
      transactionId: r['transactionId'],
      commandId: r['commandId'],
      sentAtMs: r['sentAtMs'],
      ...(reply != null ? { reply } : {}),
      ...(typeof r['repliedAtMs'] === 'number' ? { repliedAtMs: r['repliedAtMs'] } : {}),
    });
  }
  return out;
}

/** The stops a cycle's entry carries over: those of sessions still active on the station. */
export function carriedSessionStops(
  prev: AppliedAllocation | undefined,
  activeSessionIds: ReadonlySet<string>,
): { sessionStops?: AppliedSessionStop[] } {
  const kept = (prev?.sessionStops ?? []).filter((s) => activeSessionIds.has(s.sessionId));
  return kept.length > 0 ? { sessionStops: kept } : {};
}

export function parseAppliedAllocations(value: unknown): AppliedAllocation[] | null {
  if (!Array.isArray(value)) return null;
  const result: AppliedAllocation[] = [];
  for (const item of value as unknown[]) {
    if (item == null || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (
      typeof row['stationId'] !== 'string' ||
      typeof row['stationDbId'] !== 'string' ||
      typeof row['allocatedKw'] !== 'number' ||
      !Number.isFinite(row['allocatedKw'])
    ) {
      continue;
    }
    const unitsOf = (raw: unknown): ChargingRateUnit[] =>
      Array.isArray(raw) ? (['A', 'W'] as const).filter((u) => (raw as unknown[]).includes(u)) : [];
    const rejectedUnits = unitsOf(row['rejectedUnits']);
    const acceptedUnits = unitsOf(row['acceptedUnits']);
    const evses = parseAppliedEvseLimits(row['evses']);
    const onDefaults = row['method'] === 'evse_defaults';
    const listed = parseAppliedEvseDefaults(row['evseDefaults']);
    const evseDefaults = onDefaults ? listed : [];
    // A unit box default of an entry on a station limit is a retired EVSE default:
    // it counts at its EVSE rating until its clear is answered (fail closed).
    const retiredDefaults = retiredWith(
      parseAppliedEvseDefaults(row['retiredDefaults']),
      onDefaults ? [] : listed,
    );
    const credit = parseCredit(row['credit']);
    const txProfiles = parseAppliedTxProfiles(row['txProfiles']);
    const sessionStops = parseAppliedSessionStops(row['sessionStops']);
    result.push({
      stationId: row['stationId'],
      stationDbId: row['stationDbId'],
      allocatedKw: row['allocatedKw'],
      ...(typeof row['allocatedBaseKw'] === 'number' && Number.isFinite(row['allocatedBaseKw'])
        ? { allocatedBaseKw: row['allocatedBaseKw'] }
        : {}),
      ...(row['reserved'] === true ? { reserved: true } : {}),
      ...(rejectedUnits.length > 0 ? { rejectedUnits } : {}),
      ...(acceptedUnits.length > 0 ? { acceptedUnits } : {}),
      // An entry without a record (written by an earlier release) is unknown.
      limit: parseLimitRecord(row['limit']),
      ...(credit != null ? { credit } : {}),
      ...(evses.length > 0 ? { evses } : {}),
      ...(evseDefaults.length > 0 ? { evseDefaults } : {}),
      ...(retiredDefaults.length > 0 ? { retiredDefaults } : {}),
      ...(row['retiredLimit'] != null
        ? { retiredLimit: parseLimitRecord(row['retiredLimit']) }
        : {}),
      ...(txProfiles.length > 0 ? { txProfiles } : {}),
      ...(sessionStops.length > 0 ? { sessionStops } : {}),
      ...parsePhaseWeights(row['phaseWeights']),
      ...(onDefaults ? { method: 'evse_defaults' as const } : {}),
    });
  }
  return result;
}

/** The retired defaults with `retiring` added, a retired one of the same EVSE kept. */
function retiredWith(
  retired: AppliedEvseDefault[],
  retiring: readonly AppliedEvseDefault[],
): AppliedEvseDefault[] {
  const evses = new Set(retired.map((d) => d.evseNumber));
  return [...retired, ...retiring.filter((d) => !evses.has(d.evseNumber))];
}

export function parseAppliedTxProfiles(value: unknown): AppliedTxProfile[] {
  if (!Array.isArray(value)) return [];
  const result: AppliedTxProfile[] = [];
  for (const item of value as unknown[]) {
    if (item == null || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const evseNumber = t['evseNumber'];
    const profileId = t['profileId'];
    const transactionId = t['transactionId'];
    if (
      typeof evseNumber !== 'number' ||
      !Number.isInteger(evseNumber) ||
      typeof profileId !== 'number' ||
      !Number.isInteger(profileId) ||
      typeof transactionId !== 'string'
    ) {
      continue;
    }
    const might = t['mightKw'];
    result.push({
      evseNumber,
      profileId,
      transactionId,
      // A might that does not parse counts at the EVSE rating.
      mightKw: typeof might === 'number' && Number.isFinite(might) && might >= 0 ? might : null,
      ...(typeof t['sentKw'] === 'number' || t['sentKw'] === null ? { sentKw: t['sentKw'] } : {}),
      ...(typeof t['sentAtMs'] === 'number' && Number.isFinite(t['sentAtMs'])
        ? { sentAtMs: t['sentAtMs'] }
        : {}),
      limit: parseLimitRecord(t['limit']),
    });
  }
  return result;
}

function parseCredit(value: unknown): AppliedCredit | null {
  if (value == null || typeof value !== 'object') return null;
  const c = value as Record<string, unknown>;
  const until = c['until'];
  if (typeof until !== 'string' || !Number.isFinite(Date.parse(until))) return null;
  // A record that does not parse is unknown: the station may be unlimited.
  return { limit: parseLimitRecord(c['limit']), until };
}

function parsePhaseWeights(value: unknown): { phaseWeights?: PhaseLoad } {
  if (value == null || typeof value !== 'object') return {};
  const w = value as Record<string, unknown>;
  const read = (key: string): number | null => {
    const n = w[key];
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  };
  const L1 = read('L1');
  const L2 = read('L2');
  const L3 = read('L3');
  return L1 != null && L2 != null && L3 != null ? { phaseWeights: { L1, L2, L3 } } : {};
}

/**
 * What a station without an entry holds by its stored accepted profiles: the
 * stack level 1 limit (profiled) and a credit profile that may still hold, as
 * the records a first entry starts from, so the normal credit path replaces
 * or ends that credit profile.
 */
export interface StoredLimit {
  limit: LimitRecord;
  credit?: AppliedCredit;
}

export interface MightOptions {
  nowMs: number;
  /** The stored accepted profiles, used only for a station without an entry. */
  storedLimit?: StoredLimit | null;
}

/** The record of a station: its entry's, else its stored profile's, else unknown. */
export function stationLimitRecord(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): LimitRecord {
  if (entry != null) return entry.limit;
  return storedLimit?.limit ?? UNKNOWN_LIMIT;
}

/**
 * The credit profile record of a station: its entry's, else its stored credit
 * profile's, else unknown. An entry without a credit records that none may
 * hold (a cycle drops a credit only once it can no longer hold or a clear of
 * it was answered), also after a boot. A station without an entry may still
 * hold a credit profile nothing stored (its accepted reply was lost, or the
 * entries were lost with a config save), so it counts as unknown.
 */
export function stationCredit(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): AppliedCredit | undefined {
  if (entry != null) return entry.credit;
  return storedLimit?.credit ?? UNKNOWN_CREDIT;
}

/**
 * What a station on EVSE defaults might draw (safety spec I8): the sum
 * over its EVSEs of what each default might hold, a default unknown, refused or
 * never sent at the EVSE rating; null (unlimited) when an EVSE is unrated or
 * the entry lists none.
 */
export function evseDefaultsMightKw(entry: AppliedAllocation): number | null {
  const defaults = entry.evseDefaults ?? [];
  if (defaults.length === 0) return null;
  let sum = 0;
  for (const d of defaults) {
    const defaultKw =
      inLostDefaultWindow(d) || retiredDefaultPending(entry, d.evseNumber)
        ? (d.ratingKw ?? null)
        : (evseDefaultMightKw(d) ?? d.ratingKw ?? null);
    const txKw = txProfileMightKw(entry, d.evseNumber, d.ratingKw ?? null);
    if (defaultKw == null || txKw === null) return null;
    sum += Math.max(defaultKw, txKw ?? 0);
  }
  // A TxProfile on an EVSE with no default of its own counts on top.
  const covered = new Set(defaults.map((d) => d.evseNumber));
  for (const t of entry.txProfiles ?? []) {
    if (covered.has(t.evseNumber)) continue;
    if (t.mightKw == null) return null;
    sum += t.mightKw;
  }
  return sum;
}

/**
 * The most the TxProfiles the station may still hold on EVSE `evseNumber` might
 * enforce, kW: undefined when none is pending, null when one has no known bound
 * and the EVSE has no rating.
 */
function txProfileMightKw(
  entry: AppliedAllocation,
  evseNumber: number,
  ratingKw: number | null,
): number | null | undefined {
  let kw: number | null | undefined;
  for (const t of entry.txProfiles ?? []) {
    if (t.evseNumber !== evseNumber) continue;
    const might = t.mightKw ?? ratingKw;
    if (might == null) return null;
    kw = Math.max(kw ?? 0, might);
  }
  return kw;
}

/** The TxProfile records a cycle's entry carries over from the station's previous one. */
export function carriedTxProfiles(prev: AppliedAllocation | undefined): {
  txProfiles?: AppliedTxProfile[];
} {
  return prev?.txProfiles != null ? { txProfiles: prev.txProfiles } : {};
}

/** True while a TxProfile of another sender may still hold on EVSE `evseNumber`. */
export function txProfilePending(
  entry: AppliedAllocation | undefined,
  evseNumber: number,
): boolean {
  return (entry?.txProfiles ?? []).some((t) => t.evseNumber === evseNumber);
}

/**
 * Load management's own TxProfile of a session as a ledger record: what the
 * station may hold for it, by its exact profile id, counted until a clear of it
 * is answered. `clearCommandId`: the clear already going out for it.
 */
export function evseLimitLedgerRecord(
  stationOcppId: string,
  limit: AppliedEvseLimit,
  nowMs: number,
  clearCommandId?: string,
): AppliedTxProfile {
  const record = limit.limit ?? UNKNOWN_LIMIT;
  const profileId = chargingNeedsProfileId(stationOcppId, limit.transactionId);
  return {
    evseNumber: limit.evseNumber,
    profileId,
    transactionId: limit.transactionId,
    mightKw: limitMightKw(record),
    sentKw: record.sentKw ?? null,
    sentAtMs: nowMs,
    limit:
      clearCommandId != null
        ? creditTransition(record, {
            type: 'clear',
            commandIds: [clearCommandId],
            profileIds: [profileId],
          })
        : record,
  };
}

/** The entry with `records` added to its TxProfile ledger, replacing any of the same EVSE and id. */
export function withLedgerRecords(
  entry: AppliedAllocation,
  records: readonly AppliedTxProfile[],
): AppliedAllocation {
  if (records.length === 0) return entry;
  const same = (a: AppliedTxProfile, b: AppliedTxProfile) =>
    a.profileId === b.profileId && a.evseNumber === b.evseNumber;
  const kept = (entry.txProfiles ?? []).filter((t) => !records.some((r) => same(r, t)));
  return { ...entry, txProfiles: [...kept, ...records] };
}

/** True while a TxProfile record may be cleared now: settled, not clearing, not in a backoff. */
function txProfileClearable(t: AppliedTxProfile, nowMs: number): boolean {
  return (
    t.limit.state !== 'clearing' && !txProfileInFlight(t, nowMs) && !limitInBackoff(t.limit, nowMs)
  );
}

/**
 * The TxProfiles due a ClearChargingProfile by their exact id now: none in
 * flight inside its reply bound (its send may still reach the station after the
 * clear; an awaiting one past it is lost), none clearing, none in a refusal
 * backoff. On EVSE defaults every such record; on the station limit only
 * the records of transactions not in `activeTransactions` (a session the station
 * or the CSMS ended), so the ledger of a station-limit station stays bounded,
 * and none when the caller does not know the active transactions. A record stays counted until its clear is
 * answered.
 */
export function txProfileClearsDue(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  activeTransactions?: ReadonlySet<string>,
): AppliedTxProfile[] {
  const records = entry?.txProfiles ?? [];
  if (onEvseDefaults(entry)) return records.filter((t) => txProfileClearable(t, nowMs));
  if (activeTransactions == null) return [];
  return records.filter(
    (t) => txProfileClearable(t, nowMs) && !activeTransactions.has(t.transactionId),
  );
}

/**
 * True while a connector default's reply is lost or unknown (safety spec I8,
 * lost default window): it counts at its EVSE rating and is sent again at the
 * value it was last sent with only, never a raise.
 */
export function inLostDefaultWindow(evseDefault: AppliedEvseDefault): boolean {
  const state = evseDefault.limit?.state;
  return state === 'lost' || state === 'unknown';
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
    return record.state !== 'clearing' && !limitInBackoff(record, nowMs);
  });
}

/**
 * Per EVSE number, what each connector default the station keeps this cycle
 * (its refusal backoff runs, so it is not sent again) may hold, kW: its might,
 * else its EVSE rating, else unbounded.
 */
export function keptEvseDefaultsKw(
  entry: AppliedAllocation | undefined,
  nowMs: number,
): Map<number, number> {
  const kept = new Map<number, number>();
  if (!onEvseDefaults(entry)) return kept;
  for (const d of entry?.evseDefaults ?? []) {
    if (d.limit == null || !limitInBackoff(d.limit, nowMs)) continue;
    kept.set(d.evseNumber, evseDefaultMightKw(d) ?? d.ratingKw ?? Number.POSITIVE_INFINITY);
  }
  return kept;
}

/**
 * True when the station limit retired by a move to EVSE defaults is
 * cleared now: every connector default is in force (it keeps bounding the
 * station until then), no clear of it waits for an answer and no refusal
 * backoff runs.
 */
export function retiredLimitClearDue(entry: AppliedAllocation | undefined, nowMs: number): boolean {
  const record = entry?.retiredLimit;
  if (record == null || !onEvseDefaults(entry)) return false;
  if (record.state === 'clearing' || limitInBackoff(record, nowMs)) return false;
  return !isLimitReserved({ isOnline: true }, entry, nowMs);
}

/** The lost default window of a station on EVSE defaults (safety spec I8). */
export interface LostDefaultWindow {
  /**
   * Per EVSE number: a default not known in force that goes out again at its last
   * sent value (`sentKw`, kept by its record), and what it counts at (its rating).
   */
  resend: Map<number, { value: EvseDefaultValue; resendKw: number; countKw: number }>;
  /** Per EVSE number: the most a sibling default in a box with a lost one may be sent, kW (never a raise). */
  capKw: Map<number, number>;
}

/**
 * The defaults of a station on EVSE defaults whose reply is lost or
 * unknown: each is sent again at its last value only and counts at its EVSE
 * rating. No other default of a box with a default not known in force (lost,
 * unknown or refused, a retired one included) is raised until it is Accepted.
 * A default in its refusal backoff is kept as it is (`keptEvseDefaultsKw`).
 */
export function lostDefaultWindow(
  entry: AppliedAllocation | undefined,
  nowMs: number,
): LostDefaultWindow {
  const window: LostDefaultWindow = { resend: new Map(), capKw: new Map() };
  if (!onEvseDefaults(entry)) return window;
  const defaults = entry?.evseDefaults ?? [];
  const retired = entry?.retiredDefaults ?? [];
  // A send from a record of no known value (awaiting with no might) is not known in force either.
  const notInForce = (d: AppliedEvseDefault): boolean =>
    inLostDefaultWindow(d) ||
    d.limit?.state === 'refused' ||
    (d.limit?.state === 'awaiting' && d.limit.mightKw == null);
  const boxes = new Set<string>();
  for (const d of [...defaults, ...retired]) {
    if (d.unitId == null) continue;
    if (notInForce(d) || txProfilePending(entry, d.evseNumber)) boxes.add(d.unitId);
  }
  for (const d of defaults) {
    // A refused default of a unit box retries its last value too: a new one could raise the box.
    const retried = inLostDefaultWindow(d) || (d.limit?.state === 'refused' && d.unitId != null);
    const sentKw = d.limit?.sentKw;
    if (!retried || sentKw == null || (d.limit != null && limitInBackoff(d.limit, nowMs))) continue;
    const value: EvseDefaultValue = { ...d };
    delete (value as AppliedEvseDefault).limit;
    window.resend.set(d.evseNumber, {
      value,
      resendKw: sentKw,
      countKw: d.ratingKw ?? Number.POSITIVE_INFINITY,
    });
  }
  // A sibling keeps what it is known to hold: its default, else its retired one.
  const siblings = new Set(
    [...defaults, ...retired]
      .filter((d) => d.unitId != null && boxes.has(d.unitId))
      .map((d) => d.evseNumber),
  );
  for (const evseNumber of siblings) {
    if (window.resend.has(evseNumber)) continue;
    const current = defaults.find((d) => d.evseNumber === evseNumber);
    const own = current ?? retired.find((d) => d.evseNumber === evseNumber);
    if (own == null) continue;
    if (notInForce(own)) {
      // A new default replaces a retired one by its id, and one in flight its own send:
      // never above what that one was sent.
      if (current == null || own.limit?.state === 'awaiting') {
        window.capKw.set(evseNumber, own.limit?.sentKw ?? 0);
      }
      continue;
    }
    window.capKw.set(evseNumber, evseDefaultMightKw(own) ?? 0);
  }
  return window;
}

/** True for an entry of a station held by its EVSE defaults. */
export function onEvseDefaults(entry: AppliedAllocation | undefined): boolean {
  return entry?.method === 'evse_defaults';
}

/** What a view shows of one limit record. */
export type LimitRecordStatus = 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';

export interface StationLimitRecordView {
  kind: 'evse_defaults' | 'station_limit';
  /** The records of the station's method: the station limit (EVSE 0), else one per connector default. */
  records: Array<{ evseNumber: number; status: LimitRecordStatus }>;
  /** Retired records of the earlier method still to clear: the station limit (EVSE 0) or EVSE defaults. */
  retired: Array<{ evseNumber: number }>;
}

/** A record's status for the views; a stored accepted profile (`profiled`) is accepted, a clear unknown. */
export function limitRecordStatus(record: LimitRecord | undefined): LimitRecordStatus {
  switch (record?.state) {
    case 'accepted':
    case 'profiled':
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
      retired: entry.retiredLimit != null ? [{ evseNumber: 0 }] : [],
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
  }));
}

/**
 * The highest stack level 1 limit the station might enforce; null: unlimited.
 * A station on EVSE defaults: what its defaults might hold.
 */
export function baseMightKw(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): number | null {
  if (entry != null && onEvseDefaults(entry)) return evseDefaultsMightKw(entry);
  return limitMightKw(stationLimitRecord(entry, storedLimit));
}

/**
 * The highest limit the station might enforce, in kW; null when it may be
 * unlimited. The one input of every safety decision about the station:
 * ordering, reservations, start allowances, the claim, the views and the depot
 * interface. A credit profile that may still hold counts above the base.
 */
export function mightEnforceKw(
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): number | null {
  const base = baseMightKw(entry, options.storedLimit);
  // A station on EVSE defaults is sent no credit: its defaults bound it.
  if (onEvseDefaults(entry)) return base;
  const credit = stationCredit(entry, options.storedLimit);
  if (base == null || credit == null || !creditMayHold(credit.until, options.nowMs)) return base;
  // A clear of a credit of a known bound (a refused replacement) keeps that bound until answered.
  const creditKw =
    credit.limit.state === 'clearing' ? credit.limit.mightKw : limitMightKw(credit.limit);
  return creditKw == null ? null : Math.max(base, creditKw);
}

/**
 * True while what `mightEnforceKw` counts may be a W limit (`limitMayBeWatts`
 * of the base record or of a credit profile that may still hold): a W limit
 * bounds the total only, so it counts in full on every phase the station may
 * use, whatever unit the next limit goes out in.
 */
export function mightEnforceInWatts(
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): boolean {
  if (entry != null && onEvseDefaults(entry)) {
    // A recorded TxProfile with a known bound is a W limit (`txProfileSendEvent` reads W schedules only).
    return (
      (entry.evseDefaults ?? []).some((d) => d.limit != null && limitMayBeWatts(d.limit)) ||
      (entry.txProfiles ?? []).some((t) => t.mightKw != null)
    );
  }
  if (limitMayBeWatts(stationLimitRecord(entry, options.storedLimit))) return true;
  const credit = stationCredit(entry, options.storedLimit);
  return (
    credit != null && creditMayHold(credit.until, options.nowMs) && limitMayBeWatts(credit.limit)
  );
}

/** The highest limit an EVSE's TxProfile might hold; null: none known (the station limit holds). */
export function evseMightKw(evse: AppliedEvseLimit): number | null {
  return evse.limit == null ? null : limitMightKw(evse.limit);
}

/** The highest limit an EVSE's TxDefaultProfile might hold; null: none known (never sent, unknown, refused). */
export function evseDefaultMightKw(evseDefault: AppliedEvseDefault): number | null {
  return evseDefault.limit == null ? null : limitMightKw(evseDefault.limit);
}

/**
 * The most the station can draw: its rated maximum, else (no rating, common
 * on 1.6) the capacity of its circuit, the most its path lets it draw.
 */
export function stationMaximumKw(
  station: Pick<StationPowerInfo, 'maxPowerKw' | 'circuitCapacityKw'>,
): number {
  if (station.maxPowerKw > 0) return station.maxPowerKw;
  return Math.max(station.circuitCapacityKw ?? 0, 0);
}

/** What the station may draw: the limit it might enforce, else its maximum. */
export function drawBoundKw(
  station: Pick<StationPowerInfo, 'maxPowerKw' | 'currentDrawKw' | 'circuitCapacityKw'>,
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): number {
  const might = mightEnforceKw(entry, options);
  return Math.max(might ?? stationMaximumKw(station), station.currentDrawKw, 0);
}

/** True when the record is not in force as sent: lost, refused, unknown, clearing, or in flight with no known bound. */
function recordNotInForce(record: LimitRecord): boolean {
  if (record.state === 'awaiting') return limitMightKw(record) == null;
  return (
    record.state === 'lost' ||
    record.state === 'refused' ||
    record.state === 'unknown' ||
    record.state === 'clearing'
  );
}

/**
 * True when the station is a fixed load at its draw bound: offline (it keeps
 * what it holds and may start a session), or its base limit or a credit
 * profile that may still hold is not in force as sent (lost, refused,
 * unknown: a boot, a cleared profile, a station with no entry and no stored
 * profile; a send in flight to a station that held no limit).
 */
/**
 * True while the station's Charging Limit Check holds it: a run is open, or a
 * test profile of a run still awaits its confirmed clear. Load management
 * sends it nothing (`SiteAllocation.heldStations`) and keeps it reserved.
 */
export function heldForLimitCheck(station: Pick<StationPowerInfo, 'limitCheck'>): boolean {
  const check = station.limitCheck;
  return check != null && (check.open || check.pendingTestProfiles > 0);
}

export function isLimitReserved(
  station: Pick<StationPowerInfo, 'isOnline'> & Partial<Pick<StationPowerInfo, 'limitCheck'>>,
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (!station.isOnline) return true;
  if (heldForLimitCheck(station)) return true;
  if (entry != null && onEvseDefaults(entry)) {
    // Every default must be in force as sent, and no retired default or other
    // sender's TxProfile may still hold (safety spec I8, I8d).
    const defaults = entry.evseDefaults ?? [];
    return (
      defaults.length === 0 ||
      (entry.retiredDefaults ?? []).length > 0 ||
      (entry.txProfiles ?? []).length > 0 ||
      defaults.some((d) => recordNotInForce(d.limit ?? UNKNOWN_LIMIT))
    );
  }
  if (entry == null && (storedLimit == null || limitMightKw(storedLimit.limit) == null)) {
    return true;
  }
  if (recordNotInForce(stationLimitRecord(entry, storedLimit))) return true;
  const credit = stationCredit(entry, storedLimit);
  return credit != null && creditMayHold(credit.until, nowMs) && recordNotInForce(credit.limit);
}

/**
 * True when no limit of the CSMS bounds the station (safety spec I10): its
 * station limit, or on EVSE defaults any of its defaults, is not in
 * force as sent (never limited, a boot, refused, lost, timed out, unknown).
 */
export function limitUnbounded(
  entry: AppliedAllocation | undefined,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (entry != null && onEvseDefaults(entry)) {
    const defaults = entry.evseDefaults ?? [];
    return (
      defaults.length === 0 ||
      (entry.retiredDefaults ?? []).length > 0 ||
      defaults.some((d) => recordNotInForce(d.limit ?? UNKNOWN_LIMIT))
    );
  }
  if (entry == null && (storedLimit == null || limitMightKw(storedLimit.limit) == null)) {
    return true;
  }
  return recordNotInForce(stationLimitRecord(entry, storedLimit));
}

/**
 * True for an online station with a charging session that no limit bounds
 * (I10): it is sent nothing of any kind, stays reserved, and is sent its
 * limit in the first cycle after its last session ends or every EVSE reports
 * Available (a lost Ended leaves the session open).
 */
export function heldUntilSessionsEnd(
  station: Pick<StationPowerInfo, 'isOnline' | 'hasActiveSession' | 'evsesAllAvailable'>,
  entry: AppliedAllocation | undefined,
  storedLimit: StoredLimit | null = null,
): boolean {
  return station.isOnline && mayBeCharging(station) && limitUnbounded(entry, storedLimit);
}

/**
 * True while the station refused the cut of its credit profile and the clear of
 * it, and both the credit resend and the clear are in their backoff: the CSMS has
 * no lever left on what the credit holds (I1 unavoidable breach).
 */
export function creditCutAndClearRefused(
  entry: AppliedAllocation | undefined,
  nowMs: number,
): boolean {
  const record = entry?.credit?.limit;
  return (
    record != null &&
    record.state === 'lost' &&
    limitInBackoff(record, nowMs) &&
    record.clearRetryAfterMs != null &&
    nowMs < record.clearRetryAfterMs &&
    (limitMightKw(record) ?? 0) > EPSILON_KW
  );
}

/**
 * True while the station limit awaits its reply or lost it (no reply in time):
 * the station may hold the limit sent or the one before, and ending a session
 * is safe whichever (D6 may stop its sessions).
 */
export function limitReplyPending(
  entry: AppliedAllocation | undefined,
  storedLimit: StoredLimit | null = null,
): boolean {
  const record = stationLimitRecord(entry, storedLimit);
  return record.state === 'awaiting' || record.state === 'lost';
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
      entry?.limit.state === 'refused' && !onEvseDefaults(entry)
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
 * The entries with every record that still awaits a reply moved to lost, once
 * the confirmation wait of the last send has passed ("Confirmation wait (5 s)
 * expires: Awaiting to Lost"), so the station is reserved and retried. A
 * credit clear with no answer counts as refused at `nowMs`: the credit stays
 * unknown and its clear waits for a backoff.
 */
export function withExpiredConfirmationWaits(
  entries: readonly AppliedAllocation[],
  waitPassed: boolean,
  nowMs: number = Date.now(),
): AppliedAllocation[] {
  if (!waitPassed) return [...entries];
  const expire = (record: LimitRecord, credit = false): LimitRecord => {
    const pending = record.pendingClears?.[0];
    if (credit && record.state === 'clearing' && pending != null) {
      return creditTransition(record, { type: 'rejected', commandId: pending, atMs: nowMs });
    }
    if (record.state !== 'awaiting' || record.commandId == null) return record;
    const event: LimitEvent = { type: 'timeout', commandId: record.commandId };
    return credit ? creditTransition(record, event) : limitTransition(record, event);
  };
  return entries.map((entry) => ({
    ...entry,
    limit: expire(entry.limit),
    ...(entry.credit != null
      ? { credit: { ...entry.credit, limit: expire(entry.credit.limit, true) } }
      : {}),
    ...(entry.evses != null
      ? { evses: entry.evses.map((e) => (e.limit != null ? { ...e, limit: expire(e.limit) } : e)) }
      : {}),
    ...(entry.evseDefaults != null
      ? {
          evseDefaults: entry.evseDefaults.map((d) =>
            d.limit != null ? { ...d, limit: expire(d.limit) } : d,
          ),
        }
      : {}),
    ...(entry.retiredDefaults != null
      ? {
          retiredDefaults: entry.retiredDefaults.map((d) =>
            d.limit != null ? { ...d, limit: expire(d.limit, true) } : d,
          ),
        }
      : {}),
    ...(entry.retiredLimit != null ? { retiredLimit: expire(entry.retiredLimit, true) } : {}),
    // Only the cycle's own clears expire here: another sender's send settles by its reply.
    ...(entry.txProfiles != null
      ? {
          txProfiles: entry.txProfiles.map((t) =>
            t.limit.state === 'clearing' ? { ...t, limit: expire(t.limit, true) } : t,
          ),
        }
      : {}),
  }));
}

/**
 * The locked entries of a claim with every limit record that still awaits a
 * reply moved to lost, when the cycle decided on the records after the last
 * send's confirmation wait: a station the cycle sends nothing keeps them lost,
 * not in flight. A credit clear keeps its record: its reply or timeout settles it.
 */
export function lockedWithExpiredLimitWaits(locked: unknown, nowMs: number): AppliedAllocation[] {
  const entries = parseAppliedAllocations(locked) ?? [];
  return withExpiredConfirmationWaits(entries, true, nowMs).map((entry, i) => {
    const credit = entries[i]?.credit;
    const retiredDefaults = entries[i]?.retiredDefaults;
    const retiredLimit = entries[i]?.retiredLimit;
    const stored = entries[i]?.txProfiles;
    const txProfiles = stored != null ? withTxProfileSendTimes(stored, nowMs) : undefined;
    return {
      ...entry,
      ...(credit != null ? { credit } : {}),
      ...(retiredDefaults != null ? { retiredDefaults } : {}),
      ...(retiredLimit != null ? { retiredLimit } : {}),
      ...(txProfiles != null ? { txProfiles } : {}),
    };
  });
}

/**
 * The entries without the unknown credit of each station in `stationIds`: a
 * station that takes no stack level 2 profile refuses a credit profile (K01),
 * so it holds none, also after a config save marked every credit unknown.
 */
export function withoutUnknownCredits(
  entries: readonly AppliedAllocation[],
  stationIds: ReadonlySet<string>,
): AppliedAllocation[] {
  return entries.map((entry) => {
    if (entry.credit == null || !stationIds.has(entry.stationDbId)) return entry;
    if (!creditBoundUnknown(entry.credit)) return entry;
    const rest = { ...entry };
    delete rest.credit;
    return rest;
  });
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
    retiredLimitClearDue(entry, nowMs) ||
    txProfileClearsDue(entry, nowMs).length > 0
  ) {
    return true;
  }
  // A refused record whose backoff passed is due its retry now, not at the refresh.
  return records.some(
    (r) =>
      (r?.state === 'awaiting' ||
        r?.state === 'lost' ||
        r?.state === 'clearing' ||
        r?.state === 'refused') &&
      !limitInBackoff(r, nowMs),
  );
}

/**
 * True while the station's limit is settled only by its next replies: no
 * entry yet (unknown), or the limit sent and awaiting its answer. A refused or
 * lost limit lasts until the next cycle resends it.
 */
export function limitSettlesOnReplies(entry: AppliedAllocation | undefined): boolean {
  if (entry == null) return true;
  return entry.limit.state === 'unknown' || entry.limit.state === 'awaiting';
}

/** True while a credit profile that may still hold was refused and its backoff runs. */
export function creditRetryInBackoff(credit: AppliedCredit | undefined, nowMs: number): boolean {
  return (
    credit != null && creditMayHold(credit.until, nowMs) && limitInBackoff(credit.limit, nowMs)
  );
}

/**
 * True while the station waits and has nothing else to be sent: its station
 * limit was refused and its backoff runs, or its station limit is in force
 * while its credit profile waits for a backoff or for the answer to its
 * clear. It stays reserved meanwhile. A station whose credit waits but whose
 * station limit is lost or unknown is retried without the credit profile.
 * With `retryKw`, a retry below the station limit it may enforce is a cut,
 * which never waits for the credit profile.
 */
export function stationRetryInBackoff(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
  retryKw: number | null = null,
): boolean {
  // A station on EVSE defaults is retried at once: each default that waits
  // for its backoff is left out of the send on its own (`evseDefaultInBackoff`).
  if (onEvseDefaults(entry)) return false;
  const base = stationLimitRecord(entry, storedLimit);
  if (limitInBackoff(base, nowMs)) return true;
  if (recordNotInForce(base)) return false;
  if (!creditWaitHoldsRetry(stationCredit(entry, storedLimit), nowMs)) return false;
  if (retryKw == null) return true;
  const might = limitMightKw(base);
  return might != null && retryKw >= might - EPSILON_KW;
}

/** True while a credit profile that may still hold waits for its backoff or its clear's answer. */
function creditWaitHoldsRetry(credit: AppliedCredit | undefined, nowMs: number): boolean {
  return (
    creditRetryInBackoff(credit, nowMs) ||
    (credit != null && creditMayHold(credit.until, nowMs) && credit.limit.state === 'clearing')
  );
}

/**
 * True while only a credit profile's wait holds the station's retry: its
 * station limit is in force. The retry still goes out when it is a cut.
 */
export function retryHeldForCredit(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (onEvseDefaults(entry)) return false;
  const base = stationLimitRecord(entry, storedLimit);
  if (limitInBackoff(base, nowMs) || recordNotInForce(base)) return false;
  return creditWaitHoldsRetry(stationCredit(entry, storedLimit), nowMs);
}

/** True while the EVSE's TxProfile was refused and its backoff runs. */
export function evseLimitInBackoff(evse: AppliedEvseLimit | undefined, nowMs: number): boolean {
  return evse?.limit != null && limitInBackoff(evse.limit, nowMs);
}

/** True while the EVSE's TxDefaultProfile was refused and its backoff runs. */
export function evseDefaultInBackoff(
  evseDefault: AppliedEvseDefault | undefined,
  nowMs: number,
): boolean {
  return evseDefault?.limit != null && limitInBackoff(evseDefault.limit, nowMs);
}

/**
 * The online stations that are reserved and due a retry (a station whose
 * refusal backoff runs waits, still reserved, and so does one held until its
 * sessions end): each is sent a retry limit fitted with the others.
 */
export function retryStationIds(
  stations: readonly StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
  nowMs: number,
  storedLimits: ReadonlyMap<string, StoredLimit> = new Map(),
  options: { includeCreditHeld?: boolean } = {},
): string[] {
  const byId = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  return stations
    .filter((s) => {
      const entry = byId.get(s.id);
      const stored = storedLimits.get(s.id) ?? null;
      const held =
        stationRetryInBackoff(entry, nowMs, stored) &&
        !(options.includeCreditHeld === true && retryHeldForCredit(entry, nowMs, stored));
      return (
        s.isOnline &&
        isLimitReserved(s, entry, nowMs, stored) &&
        !held &&
        !heldUntilSessionsEnd(s, entry, stored) &&
        !heldForLimitCheck(s)
      );
    })
    .map((s) => s.id);
}

/**
 * Splits the commands of a send into cuts and raises: one whose limit (`kw`)
 * is above the limit it replaces (`previousKw`) is a raise and goes after
 * every cut; one that replaces no known limit is a cut.
 */
export function cutsBeforeRaises<T extends { previousKw?: number }>(
  commands: readonly T[],
  kw: (command: T) => number,
): { cuts: T[]; raises: T[] } {
  const cuts: T[] = [];
  const raises: T[] = [];
  for (const command of commands) {
    if (command.previousKw != null && kw(command) > command.previousKw + 1e-9) {
      raises.push(command);
    } else {
      cuts.push(command);
    }
  }
  return { cuts, raises };
}

/** One limit of a send, as the state model sees it. */
export interface LimitSendCommand {
  stationDbId: string;
  commandId: string;
  /** What the station enforces once it applies the command (the record's `sentKw`). */
  kw: number;
  /** `station` the stack level 1 limit, `credit` the stack level 2 profile, `evse` a TxProfile, `evseDefault` a TxDefaultProfile. */
  target: 'station' | 'credit' | 'evse' | 'evseDefault';
  transactionId?: string;
  /** The EVSE of an `evseDefault`. */
  evseNumber?: number;
  /** The credit profile's end. */
  validTo?: string;
  /** The profile id the command sends (stored on the record: a credit clear needs it). */
  profileId?: number;
  /** The limit goes out in W. */
  watts?: boolean;
  /** A reserved station's retry: fitted jointly, so the claim does not check it as a cut. */
  retry?: true;
}

/** The claim found a cut that the stored state now makes a raise: nothing was written. */
export class SendClassificationChanged extends Error {
  constructor(readonly stationDbId: string) {
    super(`Load management send of ${stationDbId} is no longer a cut`);
  }
}

/** What the allocation counted a station at: the limit it might enforce, and whether it was reserved. */
export interface CountedLimit {
  countedKw: number | null;
  reserved: boolean;
}

/** The second claim found a station counted lower than it might now enforce: no raise goes out. */
export class RaiseBasisChanged extends Error {
  constructor(
    readonly stationDbId: string,
    readonly reason: 'missing' | 'might_rose' | 'reserved',
  ) {
    super(`Load management raises held: station ${stationDbId} ${reason}`);
  }
}

function applyToEvse(
  evses: AppliedEvseLimit[] | undefined,
  transactionId: string | undefined,
  apply: (record: LimitRecord) => LimitRecord,
): AppliedEvseLimit[] | undefined {
  if (evses == null || transactionId == null) return evses;
  return evses.map((e) =>
    e.transactionId === transactionId ? { ...e, limit: apply(e.limit ?? UNKNOWN_LIMIT) } : e,
  );
}

function sendOne(
  entry: AppliedAllocation,
  command: LimitSendCommand,
  options: { nowMs: number; checkCut: boolean },
): AppliedAllocation {
  const event: LimitEvent = {
    type: 'send',
    commandId: command.commandId,
    kw: command.kw,
    ...(command.watts === true ? { watts: true } : {}),
    ...(command.profileId != null ? { profileId: command.profileId } : {}),
    ...(command.validTo != null ? { until: command.validTo } : {}),
  };
  if (command.target === 'station') {
    if (options.checkCut && command.retry !== true) {
      // The same bound the send classified the cut against: a credit that may
      // still hold counts above the base.
      const might = mightEnforceKw(entry, { nowMs: options.nowMs });
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    return { ...entry, limit: limitTransition(entry.limit, event) };
  }
  if (command.target === 'credit') {
    if (options.checkCut && command.retry !== true) {
      const might = mightEnforceKw(entry, { nowMs: options.nowMs });
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    const until = command.validTo ?? entry.credit?.until;
    if (until == null) return entry;
    // The profile the station may hold now: an ended one adds nothing.
    const held =
      entry.credit != null && creditMayHold(entry.credit.until, options.nowMs)
        ? entry.credit
        : null;
    // Until the reply the station may hold either, so the later end counts:
    // the end is never shortened below one the station may still hold.
    const keepUntil =
      held != null && Date.parse(held.until) > Date.parse(until) ? held.until : until;
    return {
      ...entry,
      credit: { limit: creditTransition(held?.limit ?? NO_CREDIT_LIMIT, event), until: keepUntil },
    };
  }
  if (command.target === 'evseDefault') {
    const evseDefaults = entry.evseDefaults?.map((d) => {
      if (d.evseNumber !== command.evseNumber) return d;
      const record = d.limit ?? UNKNOWN_LIMIT;
      if (options.checkCut) {
        const might = limitMightKw(record);
        if (might != null && command.kw > might + EPSILON_KW) {
          throw new SendClassificationChanged(entry.stationDbId);
        }
      }
      return { ...d, limit: limitTransition(record, event) };
    });
    return evseDefaults != null ? { ...entry, evseDefaults } : entry;
  }
  const evses = entry.evses?.map((e) => {
    if (e.transactionId !== command.transactionId) return e;
    const record = e.limit ?? UNKNOWN_LIMIT;
    if (options.checkCut) {
      const might = limitMightKw(record);
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    return { ...e, limit: limitTransition(record, event) };
  });
  return evses != null ? { ...entry, evses } : entry;
}

/**
 * The entries a send's first claim stores: the cycle's entries with the
 * station state of the locked row (replies stored since the read win), and
 * the cuts of the send recorded as sends. A cut that the locked state makes a
 * raise throws `SendClassificationChanged`, so nothing is written and the
 * next cycle orders again. EVSE records of transactions and defaults the send
 * releases are kept until their clear goes out.
 */
export function entriesForCuts(
  applied: readonly AppliedAllocation[],
  locked: unknown,
  cuts: readonly LimitSendCommand[],
  releasing: ReadonlySet<string>,
  nowMs: number,
): AppliedAllocation[] {
  const lockedById = new Map(
    (parseAppliedAllocations(locked) ?? []).map((a) => [a.stationDbId, a]),
  );
  const byStation = new Map<string, LimitSendCommand[]>();
  for (const c of cuts) byStation.set(c.stationDbId, [...(byStation.get(c.stationDbId) ?? []), c]);
  return applied.map((entry) => {
    const current = lockedById.get(entry.stationDbId);
    let next: AppliedAllocation = entry;
    if (current != null) {
      const heldEvses = new Map((current.evses ?? []).map((e) => [e.transactionId, e]));
      const evses = (entry.evses ?? []).map((e) => {
        const held = heldEvses.get(e.transactionId);
        return held?.limit != null ? { ...e, limit: held.limit } : e;
      });
      const inNew = new Set(evses.map((e) => e.transactionId));
      const pendingRelease = (current.evses ?? []).filter(
        (e) =>
          releasing.has(`${entry.stationDbId}:${e.transactionId}`) && !inNew.has(e.transactionId),
      );
      const allEvses = [...evses, ...pendingRelease];
      const heldDefaults = new Map((current.evseDefaults ?? []).map((d) => [d.evseNumber, d]));
      const defaults = (entry.evseDefaults ?? []).map((d) => {
        const held = heldDefaults.get(d.evseNumber);
        return held?.limit != null ? { ...d, limit: held.limit } : d;
      });
      const inNewDefaults = new Set(defaults.map((d) => d.evseNumber));
      const allDefaults = [
        ...defaults,
        ...(current.evseDefaults ?? []).filter(
          (d) =>
            releasing.has(defaultReleaseKey(entry.stationDbId, d.evseNumber)) &&
            !inNewDefaults.has(d.evseNumber),
        ),
      ];
      next = {
        ...entry,
        limit: current.limit,
        ...(current.rejectedUnits != null ? { rejectedUnits: current.rejectedUnits } : {}),
        ...(current.acceptedUnits != null ? { acceptedUnits: current.acceptedUnits } : {}),
        ...(allEvses.length > 0 ? { evses: allEvses } : {}),
        ...(allDefaults.length > 0 ? { evseDefaults: allDefaults } : {}),
      };
      if (current.credit != null) next = { ...next, credit: current.credit };
      else delete next.credit;
      // The retired defaults of the locked row win: their clear answers land there.
      if (current.retiredDefaults != null) {
        next = { ...next, retiredDefaults: current.retiredDefaults };
      } else delete next.retiredDefaults;
      if (current.retiredLimit != null) next = { ...next, retiredLimit: current.retiredLimit };
      else delete next.retiredLimit;
      if (current.txProfiles != null) {
        next = { ...next, txProfiles: withTxProfileSendTimes(current.txProfiles, nowMs) };
      } else delete next.txProfiles;
      // The stop ledger of the locked row wins: its stops and replies land there.
      if (current.sessionStops != null) next = { ...next, sessionStops: current.sessionStops };
      else delete next.sessionStops;
      if (allEvses.length === 0) delete next.evses;
      if (allDefaults.length === 0) delete next.evseDefaults;
    }
    const commands = byStation.get(entry.stationDbId) ?? [];
    // A credit send to a station that may hold a credit profile nothing records
    // replaces that unknown profile: the record starts from it, not from none.
    if (next.credit == null && commands.some((c) => c.target === 'credit')) {
      const credit = stationCredit(next);
      if (credit != null) next = { ...next, credit };
    }
    for (const command of commands) {
      next = sendOne(next, command, { nowMs, checkCut: true });
    }
    return next;
  });
}

/** A ClearChargingProfile of a default the send releases, by `defaultReleaseKey`. */
export interface DefaultClearCommand {
  commandId: string;
  chargingProfileId: number;
}

/**
 * The entry with a released default moved to `retiredDefaults`, its record in
 * clearing by `clear`; a default already retired gets the clear again. It
 * stays counted until the clear answers Accepted or Unknown.
 */
function retireDefault(
  entry: AppliedAllocation,
  evseNumber: number,
  clear: DefaultClearCommand,
): AppliedAllocation {
  const event: LimitEvent = {
    type: 'clear',
    commandIds: [clear.commandId],
    profileIds: [clear.chargingProfileId],
  };
  const current = entry.evseDefaults?.find((d) => d.evseNumber === evseNumber);
  const retired = entry.retiredDefaults?.find((d) => d.evseNumber === evseNumber);
  const base = retired ?? current;
  if (base == null) return entry;
  const moved: AppliedEvseDefault = {
    ...base,
    limit: creditTransition(base.limit ?? UNKNOWN_LIMIT, event),
  };
  return {
    ...entry,
    retiredDefaults: [
      ...(entry.retiredDefaults ?? []).filter((d) => d.evseNumber !== evseNumber),
      moved,
    ],
  };
}

/** The locked entries with the raises of the send recorded as sends and the released EVSE records dropped. */
export function entriesForRaises(
  locked: unknown,
  raises: readonly LimitSendCommand[],
  released: ReadonlySet<string>,
  nowMs: number,
  counted: ReadonlyMap<string, CountedLimit> = new Map(),
  defaultClears: ReadonlyMap<string, DefaultClearCommand> = new Map(),
  evseReleaseClears: ReadonlyMap<string, string> = new Map(),
): AppliedAllocation[] {
  const entries = parseAppliedAllocations(locked) ?? [];
  const byId = new Map(entries.map((e) => [e.stationDbId, e]));
  // Every raise is recorded before it goes out: one without its station's entry
  // (the row was rewritten since the first claim) is held.
  for (const command of raises) {
    if (!byId.has(command.stationDbId)) {
      throw new RaiseBasisChanged(command.stationDbId, 'missing');
    }
  }
  // The raises fit what the allocation counted every other station at: a
  // station that might enforce more now (a reboot, a refusal, a clear, a reply
  // between the claims) or that became a reservation holds them back (review 9).
  for (const entry of entries) {
    const basis = counted.get(entry.stationDbId);
    if (basis == null) continue;
    const might = mightEnforceKw(entry, { nowMs });
    if (basis.countedKw != null && (might == null || might > basis.countedKw + EPSILON_KW)) {
      throw new RaiseBasisChanged(entry.stationDbId, 'might_rose');
    }
    if (!basis.reserved && isLimitReserved({ isOnline: true }, entry, nowMs)) {
      throw new RaiseBasisChanged(entry.stationDbId, 'reserved');
    }
  }
  return entries.map((entry) => {
    let next: AppliedAllocation = entry;
    if (next.evses != null && released.size > 0) {
      const key = (e: AppliedEvseLimit) => `${entry.stationDbId}:${e.transactionId}`;
      const kept = next.evses.filter((e) => !released.has(key(e)));
      // A released TxProfile stays counted as a ledger record until its clear is answered.
      const ledger = next.evses
        .filter((e) => released.has(key(e)))
        .map((e) =>
          evseLimitLedgerRecord(entry.stationId, e, nowMs, evseReleaseClears.get(key(e))),
        );
      next = kept.length > 0 ? { ...next, evses: kept } : withoutEvses(next);
      next = withLedgerRecords(next, ledger);
    }
    for (const d of [...(next.evseDefaults ?? []), ...(next.retiredDefaults ?? [])]) {
      const clear = defaultClears.get(defaultReleaseKey(entry.stationDbId, d.evseNumber));
      if (clear != null) next = retireDefault(next, d.evseNumber, clear);
    }
    if (next.evseDefaults != null && released.size > 0) {
      const kept = next.evseDefaults.filter(
        (d) => !released.has(defaultReleaseKey(entry.stationDbId, d.evseNumber)),
      );
      if (kept.length > 0) next = { ...next, evseDefaults: kept };
      else {
        next = { ...next };
        delete next.evseDefaults;
      }
    }
    for (const command of raises) {
      if (command.stationDbId === entry.stationDbId) {
        next = sendOne(next, command, { nowMs, checkCut: false });
      }
    }
    return next;
  });
}

/** The release key of an EVSE's default (`entriesForCuts`, `entriesForRaises`). */
export function defaultReleaseKey(stationDbId: string, evseNumber: number): string {
  return `${stationDbId}:default:${String(evseNumber)}`;
}

function withoutEvses(entry: AppliedAllocation): AppliedAllocation {
  const copy = { ...entry };
  delete copy.evses;
  return copy;
}

/** A command of a send the station never decided on: its reply wait ended, or it was not published. */
export interface LimitSendFailure {
  stationDbId: string;
  commandId: string;
  target:
    | 'station'
    | 'credit'
    | 'evse'
    | 'evseDefault'
    | 'retiredDefault'
    | 'retiredLimit'
    | 'txProfile';
  transactionId?: string;
  evseNumber?: number;
  /** The exact profile id of a `txProfile` clear. */
  profileId?: number;
  kind: 'timeout' | 'unpublished';
}

/** The ClearChargingProfiles of a send for one credit of no known bound (`creditClearDue`). */
export interface CreditClearCommand {
  stationDbId: string;
  /** One command per credit profile id (`creditClearProfileIds`). */
  commandIds: string[];
  /** The profile id each command clears, by position. */
  profileIds: number[];
}

/**
 * The entries with the credit of each clear moved to clearing, recorded in the
 * claim before the clears go out, for every credit still due one. Returns the
 * command ids recorded: only those are published.
 */
export function entriesWithCreditClears(
  entries: readonly AppliedAllocation[],
  clears: readonly CreditClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const byStation = new Map(clears.map((c) => [c.stationDbId, c]));
  const next = entries.map((entry) => {
    const clear = byStation.get(entry.stationDbId);
    if (clear == null || !creditClearDue(entry.credit, nowMs) || entry.credit == null) return entry;
    for (const commandId of clear.commandIds) recorded.add(commandId);
    return {
      ...entry,
      credit: {
        ...entry.credit,
        limit: creditTransition(entry.credit.limit, {
          type: 'clear',
          commandIds: clear.commandIds,
          profileIds: clear.profileIds,
        }),
      },
    };
  });
  return { entries: next, recorded };
}

/**
 * The entries with the retired station limit of each clear moved to clearing,
 * recorded in the claim before the clears go out, for every one still due.
 * Returns the command ids recorded: only those are published.
 */
export function entriesWithLimitClears(
  entries: readonly AppliedAllocation[],
  clears: readonly CreditClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const byStation = new Map(clears.map((c) => [c.stationDbId, c]));
  const next = entries.map((entry) => {
    const clear = byStation.get(entry.stationDbId);
    if (clear == null || entry.retiredLimit == null || !retiredLimitClearDue(entry, nowMs)) {
      return entry;
    }
    for (const commandId of clear.commandIds) recorded.add(commandId);
    return {
      ...entry,
      retiredLimit: creditTransition(entry.retiredLimit, {
        type: 'clear',
        commandIds: clear.commandIds,
        profileIds: clear.profileIds,
      }),
    };
  });
  return { entries: next, recorded };
}

/** The ClearChargingProfiles of a send for the TxProfiles a station may still hold, by exact id. */
export interface TxProfileClearCommand {
  stationDbId: string;
  commandId: string;
  chargingProfileId: number;
}

/**
 * The entries with each TxProfile of a clear moved to clearing, recorded in
 * the claim before the clears go out, for every one still due. Returns the
 * command ids recorded: only those are published.
 */
export function entriesWithTxProfileClears(
  entries: readonly AppliedAllocation[],
  clears: readonly TxProfileClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const next = entries.map((entry) => {
    const own = clears.filter((c) => c.stationDbId === entry.stationDbId);
    if (own.length === 0 || entry.txProfiles == null) return entry;
    // The cycle chose the clears (by method and active transactions); the claim checks they settled.
    const due = new Set(
      (entry.txProfiles ?? []).filter((t) => txProfileClearable(t, nowMs)).map((t) => t.profileId),
    );
    return {
      ...entry,
      txProfiles: entry.txProfiles.map((t) => {
        const clear = own.find((c) => c.chargingProfileId === t.profileId);
        if (clear == null || !due.has(t.profileId)) return t;
        recorded.add(clear.commandId);
        return {
          ...t,
          limit: creditTransition(t.limit, {
            type: 'clear',
            commandIds: [clear.commandId],
            profileIds: [t.profileId],
          }),
        };
      }),
    };
  });
  return { entries: next, recorded };
}

/**
 * The locked entries after a send's failures: each command's record moves to
 * lost. A station whose raise was held keeps as its allocation what it may
 * still enforce, so the next cycle sees the raise as a change and sends it.
 */
export function entriesAfterFailures(
  locked: unknown,
  failures: readonly LimitSendFailure[],
  heldRaises: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
): AppliedAllocation[] {
  const entries = parseAppliedAllocations(locked) ?? [];
  return entries.map((entry) => {
    let next = entry;
    if (heldRaises.has(entry.stationDbId)) {
      next = { ...next, allocatedKw: mightEnforceKw(entry, { nowMs }) ?? 0 };
      delete next.allocatedBaseKw;
    }
    for (const failure of failures) {
      if (failure.stationDbId !== entry.stationDbId) continue;
      const event: LimitEvent = { type: failure.kind, commandId: failure.commandId };
      if (failure.target === 'station') {
        next = { ...next, limit: limitTransition(next.limit, event) };
      } else if (failure.target === 'credit') {
        if (next.credit != null) {
          next = {
            ...next,
            credit: { ...next.credit, limit: creditTransition(next.credit.limit, event) },
          };
        }
      } else if (failure.target === 'retiredLimit') {
        if (next.retiredLimit != null) {
          next = { ...next, retiredLimit: creditTransition(next.retiredLimit, event) };
        }
      } else if (failure.target === 'txProfile') {
        if (next.txProfiles != null) {
          next = {
            ...next,
            txProfiles: next.txProfiles.map((t) =>
              t.profileId === failure.profileId &&
              t.limit.pendingClears?.includes(failure.commandId)
                ? { ...t, limit: creditTransition(t.limit, event) }
                : t,
            ),
          };
        }
      } else if (failure.target === 'retiredDefault') {
        if (next.retiredDefaults != null) {
          next = {
            ...next,
            retiredDefaults: next.retiredDefaults.map((d) =>
              d.evseNumber === failure.evseNumber
                ? { ...d, limit: creditTransition(d.limit ?? UNKNOWN_LIMIT, event) }
                : d,
            ),
          };
        }
      } else if (failure.target === 'evseDefault') {
        if (next.evseDefaults != null) {
          next = {
            ...next,
            evseDefaults: next.evseDefaults.map((d) =>
              d.evseNumber === failure.evseNumber
                ? { ...d, limit: limitTransition(d.limit ?? UNKNOWN_LIMIT, event) }
                : d,
            ),
          };
        }
      } else {
        const evses = applyToEvse(next.evses, failure.transactionId, (r) =>
          limitTransition(r, event),
        );
        if (evses != null) next = { ...next, evses };
      }
    }
    return next;
  });
}

/**
 * An unknown record that keeps the refusal count and backoff of `record` (and
 * the profile it last sent): only an accepted reply or a boot ends a backoff.
 */
function unknownKeepingBackoff(record: LimitRecord): LimitRecord {
  return limitTransition(record, { type: 'cleared' });
}

/**
 * The records after an operator saves the site's load management config
 * (safety spec, "Operator saves load management config"): each station keeps
 * its limit, credit and EVSE records (what it may hold does not change with a
 * save) and loses only its allocation, so the next cycle allocates and sends
 * again. A save that turns load management off sends clears that remove the
 * limits and defaults: every record becomes unknown (the credit profile too), so a
 * site turned on again counts each station unlimited until it accepts a limit.
 */
export function entriesAfterConfigSave(
  locked: unknown,
  options: { turnsOff: boolean },
): AppliedAllocation[] | null {
  const entries = parseAppliedAllocations(locked);
  if (entries == null) return null;
  return entries.map((entry) => {
    const kept: AppliedAllocation = {
      stationId: entry.stationId,
      stationDbId: entry.stationDbId,
      allocatedKw: 0,
      limit: options.turnsOff ? unknownKeepingBackoff(entry.limit) : entry.limit,
      ...(entry.rejectedUnits != null ? { rejectedUnits: entry.rejectedUnits } : {}),
      ...(entry.acceptedUnits != null ? { acceptedUnits: entry.acceptedUnits } : {}),
      ...(entry.method != null ? { method: entry.method } : {}),
      ...(entry.sessionStops != null ? { sessionStops: entry.sessionStops } : {}),
      // The clears of a turn off are not confirmed: a credit profile may stay,
      // so it is unknown until a cycle's clear of it is answered (B3).
      ...(options.turnsOff
        ? {
            credit: {
              ...UNKNOWN_CREDIT,
              ...(entry.credit != null ? { limit: unknownKeepingBackoff(entry.credit.limit) } : {}),
            },
          }
        : entry.credit != null
          ? { credit: entry.credit }
          : {}),
    };
    const evses = entry.evses?.map((e) =>
      options.turnsOff ? { ...e, limit: unknownKeepingBackoff(e.limit ?? UNKNOWN_LIMIT) } : e,
    );
    const evseDefaults = entry.evseDefaults?.map((d) =>
      options.turnsOff ? { ...d, limit: unknownKeepingBackoff(d.limit ?? UNKNOWN_LIMIT) } : d,
    );
    // A retired default may still hold whatever the save: its clear is still owed.
    const retiredDefaults = entry.retiredDefaults?.map((d) =>
      options.turnsOff ? { ...d, limit: unknownKeepingBackoff(d.limit ?? UNKNOWN_LIMIT) } : d,
    );
    // A TxProfile of another sender may still hold whatever the save.
    const txProfiles = entry.txProfiles?.map((t) =>
      options.turnsOff ? { ...t, limit: unknownKeepingBackoff(t.limit) } : t,
    );
    return {
      ...kept,
      ...(txProfiles != null && txProfiles.length > 0 ? { txProfiles } : {}),
      ...(evses != null && evses.length > 0 ? { evses } : {}),
      ...(evseDefaults != null && evseDefaults.length > 0 ? { evseDefaults } : {}),
      ...(retiredDefaults != null && retiredDefaults.length > 0 ? { retiredDefaults } : {}),
      ...(entry.retiredLimit != null
        ? {
            retiredLimit: options.turnsOff
              ? unknownKeepingBackoff(entry.retiredLimit)
              : entry.retiredLimit,
          }
        : {}),
    };
  });
}
