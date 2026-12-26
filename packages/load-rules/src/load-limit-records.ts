// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseLimitRecord, UNKNOWN_LIMIT, type LimitRecord } from './load-limit-state.js';
import {
  parseAppliedEvseDefaults,
  parseAppliedEvseLimits,
  type AppliedEvseDefault,
  type AppliedEvseLimit,
} from './evse-limit-profiles.js';
import type { ChargingRateUnit, PhaseLoad } from './load-management-model.js';
import type { AppliedCredit } from './load-limit-credit.js';

// The load management state of each station as stored in
// `site_load_management.applied_allocations`: the entry types and their
// parsing (the safety spec of the v0.1.53 plan). Only the load-limit modules,
// the transitions of `@evtivity/lib/load-limit-state` and the database reply
// writers read or write the limit records; everything else asks
// `mightEnforceKw`.

export const EPSILON_KW = 1e-6;

/** How long the CSMS waits for a station's answer to a command it sent. */
export const OCPP_COMMAND_RESPONSE_TIMEOUT_MS = 35_000;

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
  /**
   * The station limit at stack level 1. On EVSE defaults: the limit the
   * station may still hold from its earlier method, until its clear is accepted.
   */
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
   * Load management's own TxProfiles the station no longer gets (its sessions
   * moved to the station limit or to EVSE defaults) that it may still hold:
   * each stays until the clear of its profile id answers Accepted or Unknown,
   * or its transaction ends (R7: one TxProfile per session, load management's own).
   */
  retiredEvses?: AppliedEvseLimit[];
  /**
   * Sessions load management paused at 0 A (0 W) because their floors did not
   * fit, each with its time, recorded before the limit that carries the pause.
   */
  pauses?: AppliedPause[];
  /**
   * The sessions of the station without a share since they started, by session id: they wait for
   * a budget that knows them. No pause: the rules decided nothing about them.
   */
  waiting?: string[];
  /**
   * Sessions load management ended because the station kept drawing after it
   * accepted their pause: one stop per session, recorded before the send.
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

/** One session load management paused (0 A, 0 W for DC). */
export interface AppliedPause {
  sessionId: string;
  /** When the pause was first recorded (epoch ms, CSMS time). */
  pausedAtMs: number;
  /** The other sessions under the same root node when it paused: one that ends frees room. */
  rootSessionIds: string[];
  /** What the first reading after the station accepted the pause showed. */
  verdict?: 'followed' | 'ignored';
  /**
   * The pause was decided while every limit of its station was in force, so it
   * holds 15 minutes. False: it lifts as soon as the floors fit. Absent (a pause
   * stored before this field) reads as held.
   */
  held?: boolean;
  /**
   * Review LM-L1: the depot plan holds the session at 0 kW (D12b), not a
   * shortage. No R3 hold; only the R4 follow check, which ends a car that
   * ignores its 0.
   */
  plan?: true;
}

/** One RequestStopTransaction load management sent, with its reply. */
export interface AppliedSessionStop {
  sessionId: string;
  transactionId: string;
  commandId: string;
  sentAtMs: number;
  /** Earlier sends of this stop that were refused or not answered. */
  refusals?: number;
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
      ...(typeof r['refusals'] === 'number' && r['refusals'] > 0
        ? { refusals: r['refusals'] }
        : {}),
      ...(reply != null ? { reply } : {}),
      ...(typeof r['repliedAtMs'] === 'number' ? { repliedAtMs: r['repliedAtMs'] } : {}),
    });
  }
  return out;
}

export function parseAppliedPauses(value: unknown): AppliedPause[] {
  if (!Array.isArray(value)) return [];
  const out: AppliedPause[] = [];
  for (const item of value as unknown[]) {
    if (item == null || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r['sessionId'] !== 'string' || typeof r['pausedAtMs'] !== 'number') continue;
    const roots = Array.isArray(r['rootSessionIds'])
      ? (r['rootSessionIds'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];
    const verdict = r['verdict'] === 'followed' || r['verdict'] === 'ignored' ? r['verdict'] : null;
    out.push({
      sessionId: r['sessionId'],
      pausedAtMs: r['pausedAtMs'],
      rootSessionIds: roots,
      ...(verdict != null ? { verdict } : {}),
      ...(typeof r['held'] === 'boolean' ? { held: r['held'] } : {}),
      ...(r['plan'] === true ? { plan: true as const } : {}),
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
    // In the order of their last refusal, the latest last (`sendRateUnit`).
    const rejectedUnits = Array.isArray(row['rejectedUnits'])
      ? [...new Set(row['rejectedUnits'] as unknown[])].filter(
          (u): u is ChargingRateUnit => u === 'A' || u === 'W',
        )
      : [];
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
    const retiredEvses = retiredEvsesWith(
      parseAppliedEvseLimits(row['retiredEvses']),
      earlierTxProfiles(row['txProfiles']),
    );
    const sessionStops = parseAppliedSessionStops(row['sessionStops']);
    const pauses = parseAppliedPauses(row['pauses']);
    const waiting = Array.isArray(row['waiting'])
      ? (row['waiting'] as unknown[]).filter((id): id is string => typeof id === 'string')
      : [];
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
      ...(retiredEvses.length > 0 ? { retiredEvses } : {}),
      ...(pauses.length > 0 ? { pauses } : {}),
      ...(waiting.length > 0 ? { waiting } : {}),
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

/** The retired EVSE records with `earlier` added, a record of the same transaction kept. */
function retiredEvsesWith(
  retired: AppliedEvseLimit[],
  earlier: readonly AppliedEvseLimit[],
): AppliedEvseLimit[] {
  const ids = new Set(retired.map((e) => e.transactionId));
  return [...retired, ...earlier.filter((e) => !ids.has(e.transactionId))];
}

/**
 * The TxProfile records an earlier build kept in `txProfiles`, read as retired
 * EVSE records of no known bound (unknown: counted at the EVSE rating until a
 * clear of the transaction's TxProfile id is accepted or the transaction ends).
 */
function earlierTxProfiles(value: unknown): AppliedEvseLimit[] {
  if (!Array.isArray(value)) return [];
  const result: AppliedEvseLimit[] = [];
  for (const item of value as unknown[]) {
    if (item == null || typeof item !== 'object') continue;
    const t = item as Record<string, unknown>;
    const evseNumber = t['evseNumber'];
    const transactionId = t['transactionId'];
    if (typeof evseNumber !== 'number' || !Number.isInteger(evseNumber)) continue;
    if (typeof transactionId !== 'string') continue;
    result.push({
      sessionId: '',
      transactionId,
      evseNumber,
      kind: 'ac',
      limitKw: 0,
      limitA: null,
      phases: null,
      rateUnit: 'W',
      limit: UNKNOWN_LIMIT,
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
