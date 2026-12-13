// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { currentLoadManagementFence } from '@evtivity/database/src/lib/load-management-fence.js';
import { type ModelProfile, type ModelStation, type ModelUnit } from './station-physics.js';
import {
  continuousRating,
  NEC_CONTINUOUS_LOAD_PERCENT,
} from '@evtivity/load-rules/load-allocation';
import { SITE_ID } from './site-model.js';
import type { FloorWindowState } from './floor-window.js';

// The property test harness: one model site runs through real load
// management cycles (`runSiteLoadManagement`, both claims, the send, the
// fence) against an in-memory `site_load_management` row with a fence token,
// an OCPP server that queues each station's calls and times them out, the
// reply writer of the database package and the API rule that refuses other
// TxProfile senders. The node and unit box checks read the station models only
// (what each station holds, the calls on their way to it, its cars); the
// counted check compares the CSMS records with the same models.

/** The OCPP server answers a CALL the station never answers after this long (MessageCorrelator). */
export const OCPP_CALL_TIMEOUT_MS = 30_000;

/** The continuous limit of a box, A per phase: its Continuous Load (%) of its fuse (R11). */
export function boxCapA(unit: ModelUnit): number {
  return continuousRating(unit.budgetA, unit.continuousLoadPercent ?? NEC_CONTINUOUS_LOAD_PERCENT);
}

/**
 * A station's clock may run this far behind the CSMS's, so a profile with a
 * validTo may still hold that long after it (the margin the CSMS keeps a
 * credit profile counted for).
 */
export const STATION_CLOCK_LAG_MS = 60_000;

/** How a station answers a CALL: `silentApplied` applies it and loses the reply, `duplicate` accepts and replies twice. */
export type Answer =
  | 'accept'
  | 'reject'
  | 'callError'
  | 'silentApplied'
  | 'silentDropped'
  | 'duplicate';

export interface StationScript {
  answers: Answer[];
  delaysMs: number[];
  /**
   * One CALL at a time on the connection (OCPP-J): each goes out once the one
   * before it is answered and is answered its delay after that (issue 76). Absent:
   * every CALL is answered its delay after its publish, the model the recorded
   * cases ran with.
   */
  serial?: boolean;
}

export interface Command {
  stationId: string;
  action: string;
  commandId?: string;
  payload: Record<string, unknown>;
  /** The caller asks for a sent marker when the CALL goes out (the cut waiter). */
  notifySent?: boolean;
}

/** The in-memory `site_load_management` row. */
export interface SiteRow {
  enabled: boolean;
  appliedAllocations: unknown;
  appliedAt: Date | null;
  /** `cycle_fence`: raised by every lock holder. */
  fence: number;
}

/** A stored copy of a profile the CSMS sent and the station accepted (`charging_profiles`, csms_set). */
export interface StoredProfileRow {
  stationId: string;
  profileData: Record<string, unknown>;
}

export interface Harness extends FloorWindowState {
  row: SiteRow;
  models: ModelStation[];
  violations: string[];
  /** The stored accepted profiles the cycle reads for stations without a record. */
  storedRows: StoredProfileRow[];
  /** The calls on their way to each station (published, not yet run by it). */
  pending: Map<string, Command[]>;
  /** The commands and answers of the case, for a violation message. */
  trace: string[];
  /** R4: the transactions load management sent a stop for. */
  stoppedTransactions: Set<string>;
  /** R4: the last stop sent per transaction, its reply, time and refusals before it. */
  stopSends?: Map<string, { reply: string; atMs: number; refusals: number }>;
  /** R3: the transactions the last cycle paused, with the transactions of the site when each paused. */
  pausedTransactions?: Map<string, { cycle: number; others: Set<string> }>;
  /** R4: per paused transaction whose car keeps drawing: the first cycle it was seen so. */
  ignoringSince?: Map<string, number>;
  /** R3: when each paused transaction was first seen paused (the 15-minute hold). */
  pauseStartedAtMs?: Map<string, number>;
  /** The transactions active at each cycle read, by its time: a recorded pause's root sessions. */
  activeAtMs?: Map<number, Set<string>>;
  /** Pauses the R3 hold check saw. */
  pausesChecked?: number;
  /** Cycles started so far (the harness loop's own count). */
  cyclesStarted: number;
  /** Per published command id: `cyclesStarted` when it went out. */
  commandCycles: Map<string, number>;
  /**
   * Per limit record command the CSMS wrote as failed (refused, lost on no
   * answer, unknown after an error): `cyclesStarted` when it was first written
   * so (R2 pause window, `limitsOnTheirWay`).
   */
  failedLimitCalls?: Map<string, number>;
  /** Per transaction: `cyclesStarted` when its car plugged in (send floors, R3). */
  carArrivals: Map<string, number>;
  /** R1 breaches made entirely of stations counted with no bound (the unavoidable breach). */
  unavoidable: number;
  /** Refused 0 A records the refusal check saw (R6). */
  refusedPausesChecked: number;
  /** While a cycle reads: the nodes and unit boxes the harness finds in an unavoidable breach (the cycle must record them). */
  breachesAtRead: Set<string> | null;
  /** The nodes the running cycle recorded as an unavoidable breach (`recordBreach`). */
  recordedBreaches: Set<string>;
  /** Health snapshots the cycles built and tried to store (the store always fails). */
  healthStores?: number;
  /** Every cycle that recorded a breach, with its nodes (fixed cases read it). */
  breachCycles?: Array<{ cycle: number; nodes: string[] }>;
  /** Unavoidable breaches at a cycle's read checked against what the cycle recorded. */
  breachRecordsChecked: number;
  /** No breach is allowed (the start check of a case). */
  strictNodes?: boolean;
  /**
   * The start check only: the stations on the connector method, which start with no
   * record and no default sent (I8: each EVSE counts at its rating). The CSMS counts
   * them with no bound until its first cycle writes their record, so a unit box they
   * overfill is an unavoidable breach that cycle must record (`checkUnits`).
   */
  startUnbound?: ReadonlySet<string>;
  /** Claims and record writes a stale worker tried (refused by the row, as the database does). */
  staleAttempts: number;
  /** Credit profiles (stack level 2) the stations were sent. */
  creditSends: number;
  /** EVSE defaults a station on the connector method accepted. */
  evseDefaultsApplied: number;
  /** R6: per load management profile, the last send and the refusals or timeouts in a row of it. */
  refusals: Map<string, { count: number; atMs: number }>;
  latestSend: Map<string, string>;
  /** Refusals and timeouts of load management sends, and retries sent to a charging station. */
  refusalsSeen: number;
  timeoutsSeen: number;
  chargingRetries: number;
  /** Replies after the confirmation wait, and replies a station sent twice. */
  lateReplies: number;
  duplicateReplies: number;
  /** Limits sent to a station or EVSE with an AC car checked against its floors (R3). */
  sendFloorsChecked: number;
  /** Commands in flight when the station booted: their answers start no backoff. */
  forgottenIds: Set<string>;
  /**
   * The allocation log of credit profiles: every station max profile at stack
   * level 2 sent, by station id, with the send time (what the CSMS reads back).
   */
  loggedCreditIds: Map<string, Array<{ id: number; atMs: number }>>;
  /** Clears of a credit profile load management sent. */
  creditClears: number;
  /** Idle EVSE defaults checked at 0 A (R3 item 5, `checkIdleEvses`). */
  idleChecked: number;
  publish: (command: Command) => void;
  resultHandlers: Set<(raw: string) => void>;
}

/** The bus and database the test's module mocks route to: set per case. */
export const shared: { harness: Harness | null } = { harness: null };

/** True while the running worker may write and send: its fence is the row's and its lease holds. */
function fenceOk(h: Harness): boolean {
  const fence = currentLoadManagementFence(SITE_ID);
  if (fence == null) return true;
  return fence.signal?.aborted !== true && fence.fence === h.row.fence;
}

/** Fake `loadManagementFenceHolds`. */
export function fakeFenceHolds(): Promise<boolean> {
  const h = shared.harness;
  return Promise.resolve(h == null ? true : fenceOk(h));
}

/** Notes each limit record the CSMS now holds as failed (`Harness.failedLimitCalls`). */
function noteFailedLimits(h: Harness): void {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const v of value) visit(v);
      return;
    }
    if (value == null || typeof value !== 'object') return;
    const v = value as Record<string, unknown>;
    const state = v['state'];
    const commandId = v['commandId'];
    if (
      typeof commandId === 'string' &&
      (state === 'lost' || state === 'refused' || state === 'unknown')
    ) {
      h.failedLimitCalls ??= new Map();
      if (!h.failedLimitCalls.has(commandId)) h.failedLimitCalls.set(commandId, h.cyclesStarted);
    }
    for (const x of Object.values(v)) visit(x);
  };
  visit(h.row.appliedAllocations);
}

/** Fake `claimAndLogAllocations`: the locked, fenced claim of the cycle. */
export function fakeClaim(input: {
  applied: unknown;
  mergeLocked?: (locked: unknown) => unknown;
  appliedAt?: Date;
}): Promise<boolean> {
  const h = shared.harness;
  if (h == null || !h.row.enabled) return Promise.resolve(false);
  if (!fenceOk(h)) {
    h.staleAttempts += 1;
    return Promise.resolve(false);
  }
  h.row.appliedAllocations =
    input.mergeLocked != null ? input.mergeLocked(h.row.appliedAllocations) : input.applied;
  noteFailedLimits(h);
  if (input.appliedAt != null) h.row.appliedAt = input.appliedAt;
  return Promise.resolve(true);
}

/** Fake `writeLoadManagementRecords`: the records written under the row lock, fenced. */
export function fakeWrite(
  _sql: unknown,
  _siteId: string,
  build: (locked: unknown) => unknown[],
  options: { nullAppliedAt?: boolean } = {},
): Promise<boolean> {
  const h = shared.harness;
  if (h == null || !h.row.enabled) return Promise.resolve(false);
  if (!fenceOk(h)) {
    h.staleAttempts += 1;
    return Promise.resolve(false);
  }
  h.row.appliedAllocations = build(h.row.appliedAllocations);
  noteFailedLimits(h);
  if (options.nullAppliedAt === true) h.row.appliedAt = null;
  return Promise.resolve(true);
}

/** The stored profile rows `storedLimitsOf` reads (the fake database's select). */
export function storedRowsOf(): StoredProfileRow[] {
  return shared.harness?.storedRows ?? [];
}

/** A station model's view of a SetChargingProfile payload. */
export function profileOf(payload: Record<string, unknown>): ModelProfile | null {
  const raw = payload['chargingProfile'];
  if (raw == null || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const schedule = (p['chargingSchedule'] as Array<Record<string, unknown>> | undefined)?.[0];
  const period = (
    schedule?.['chargingSchedulePeriod'] as Array<{ limit: number }> | undefined
  )?.[0];
  if (period == null || typeof p['id'] !== 'number') return null;
  const validTo = typeof p['validTo'] === 'string' ? Date.parse(p['validTo']) : undefined;
  return {
    id: p['id'],
    purpose: String(p['chargingProfilePurpose']),
    stackLevel: Number(p['stackLevel']),
    evseId: Number(payload['evseId'] ?? 0),
    ...(typeof p['transactionId'] === 'string' ? { transactionId: p['transactionId'] } : {}),
    unit: schedule?.['chargingRateUnit'] === 'A' ? 'A' : 'W',
    limit: period.limit,
    ...(validTo != null && Number.isFinite(validTo) ? { validToMs: validTo } : {}),
  };
}

/** A station model in one line: its profiles and cars, for a violation message. */
export function describeStation(m: ModelStation): string {
  const profiles = m.profiles
    .map(
      (p) =>
        `${p.purpose}@${String(p.stackLevel)}#${String(p.id)} e${String(p.evseId)} ${p.transactionId ?? ''} ${String(p.limit)}${p.unit}${p.validToMs != null ? ` to ${String(p.validToMs)}` : ''}`,
    )
    .join(', ');
  const cars = [...m.cars.entries()]
    .map(
      ([n, c]) =>
        `e${String(n)}:${c.transactionId} ${String(c.phases)}ph p${String(c.evsePhase)} ${String(c.maxA)}A`,
    )
    .join(', ');
  return `{${m.ocppId} ${m.protocol} ${m.circuit} ${m.balancing} prio${String(m.loadPriority)} min${String(m.minPowerKw)} ${m.online ? 'on' : 'off'} units[${m.units.map((u) => `${u.id} ${String(u.budgetA)}A ${String(u.phases)}ph${u.continuousLoadPercent != null ? ` ${String(u.continuousLoadPercent)}%` : ''}`).join(',')}] evses[${m.evses.map((e) => `${String(e.number)}:${e.kind} ${String(e.ratingA)}A ${e.unitId ?? '-'} ${e.wiring.join('')}`).join(',')}] profiles[${profiles}] cars[${cars}]}`;
}

export function describePending(h: Harness): string {
  return [...h.pending]
    .filter(([, list]) => list.length > 0)
    .map(
      ([id, list]) =>
        `${id}:[${list
          .map((c) => {
            const p = profileOf(c.payload);
            return `${c.action}${p == null ? '' : ` ${p.purpose}@${String(p.stackLevel)} ${String(p.limit)}${p.unit}`}`;
          })
          .join(',')}]`,
    )
    .join(' ');
}
