// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SiteAllocation } from '@evtivity/services/load-management-site-allocation';
import type { StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { refusalBackoffMs } from '@evtivity/load-rules/load-limit-state';
import {
  parseAppliedAllocations,
  type AppliedAllocation,
} from '@evtivity/load-rules/load-limit-records';
import { actualDraws, cloneStation } from './station-physics.js';
import { type Harness } from './harness.js';

// R3 and R4 by the harness's own bookkeeping, never the service records: a pause
// lifts only after its 15-minute hold or once a session it shared the site with
// ended; a car that keeps drawing under its pause is ended within a few cycles;
// a stop goes out once, again only after a refused or unanswered one backed off.

/** Cycles a paused car may keep drawing before R4 must have ended its session. */
const R4_CYCLES = 3;
// R3's 15-minute hold, kept apart from the rules: the harness checks them, it does not share them.
const PAUSE_HOLD_MS = 15 * 60_000;

/** The pauses of a cycle's allocation, checked against the pauses of the cycle before. */
export function checkPauses(
  h: Harness,
  stations: readonly StationPowerInfo[],
  allocation: SiteAllocation,
  nowMs: number,
  previous: readonly AppliedAllocation[] | null = null,
): void {
  checkHeldOnInForce(h, allocation, nowMs, previous);
  const active = new Set(stations.flatMap((s) => (s.sessions ?? []).map((x) => x.transactionId)));
  const txOf = new Map(
    stations.flatMap((s) => (s.sessions ?? []).map((x) => [x.sessionId, x.transactionId] as const)),
  );
  const now = new Set(
    [...(allocation.pauses?.values() ?? [])].flat().flatMap((p) => {
      const tx = txOf.get(p.sessionId);
      return tx == null ? [] : [tx];
    }),
  );
  // A pause counts once the cycle recorded it (its claim wrote the entry): a cycle
  // whose claim wrote nothing sent nothing, so its pause never reached a station.
  const recordedAt = new Map(
    (parseAppliedAllocations(h.row.appliedAllocations) ?? [])
      .flatMap((e) => e.pauses ?? [])
      .flatMap((p) => {
        const tx = txOf.get(p.sessionId);
        return tx == null ? [] : [[tx, p.pausedAtMs] as const];
      }),
  );
  // I4: a pause decided while a limit of its station was not in force holds no 15 minutes.
  const unheld = new Set(
    (parseAppliedAllocations(h.row.appliedAllocations) ?? [])
      .flatMap((e) => e.pauses ?? [])
      .filter((p) => p.held === false)
      .flatMap((p) => {
        const tx = txOf.get(p.sessionId);
        return tx == null ? [] : [tx];
      }),
  );
  const recorded = new Set(recordedAt.keys());
  h.activeAtMs ??= new Map();
  h.activeAtMs.set(nowMs, active);
  const before = h.pausedTransactions ?? new Map<string, { cycle: number; others: Set<string> }>();
  const next = new Map<string, { cycle: number; others: Set<string> }>();
  for (const tx of now) {
    next.set(
      tx,
      before.get(tx) ?? {
        cycle: h.cyclesStarted,
        others: new Set([...active].filter((x) => x !== tx)),
      },
    );
  }
  for (const [tx, held] of before) {
    if (now.has(tx) || !active.has(tx) || !recorded.has(tx)) continue;
    // The recorded pause is the one the stations got: its root sessions are the
    // sessions active at the read of the cycle that decided it (seed 1, case 2357:
    // a pause decided by a worker whose claim lost the site, then decided again
    // beside a car that has since left).
    const pausedAtMs = recordedAt.get(tx);
    const others =
      pausedAtMs != null
        ? new Set([...(h.activeAtMs.get(pausedAtMs) ?? held.others)].filter((x) => x !== tx))
        : held.others;
    const freed = [...others].some((x) => !active.has(x));
    const startedAtMs = pausedAtMs ?? h.pauseStartedAtMs?.get(tx) ?? nowMs;
    if (!freed && !unheld.has(tx) && nowMs - startedAtMs < PAUSE_HOLD_MS) {
      h.violations.push(
        `R3 hold: ${tx} resumed in cycle ${String(h.cyclesStarted)} before 15 minutes with no session ended`,
      );
    }
  }
  h.pauseStartedAtMs ??= new Map();
  for (const tx of now) h.pauseStartedAtMs.set(tx, h.pauseStartedAtMs.get(tx) ?? nowMs);
  h.pausedTransactions = next;
  h.pausesChecked = (h.pausesChecked ?? 0) + now.size;
  checkIgnoredPauses(h, nowMs);
}

/**
 * Issue 76, I4: a pause decided this cycle holds 15 minutes (`held` true) only
 * when every limit record its station held before the cycle was in force:
 * accepted, or awaiting a reply with a known bound. Read from the stored
 * records the cycle started from, never from what the service derived.
 */
function checkHeldOnInForce(
  h: Harness,
  allocation: SiteAllocation,
  nowMs: number,
  previous: readonly AppliedAllocation[] | null,
): void {
  const byStation = new Map((previous ?? []).map((e) => [e.stationDbId, e]));
  const inForce = (r: { state: string; mightKw?: number | null } | undefined): boolean =>
    r == null || r.state === 'accepted' || (r.state === 'awaiting' && r.mightKw != null);
  for (const [stationDbId, list] of allocation.pauses ?? []) {
    for (const p of list) {
      if (p.pausedAtMs !== nowMs || p.held !== true) continue;
      const entry = byStation.get(stationDbId);
      const model = h.models.find((m) => m.id === stationDbId);
      const records =
        entry == null
          ? []
          : entry.method === 'evse_defaults'
            ? (entry.evseDefaults ?? []).map((d) => d.limit)
            : [entry.limit, ...(entry.evses ?? []).map((e) => e.limit)];
      if (entry == null || model?.online === false || !records.every((r) => inForce(r))) {
        h.violations.push(
          `I4: pause of ${p.sessionId} held in cycle ${String(h.cyclesStarted)} though a limit of ${stationDbId} was not in force`,
        );
      }
    }
  }
}

/**
 * R4 liveness: a paused car that keeps drawing more than 1 A under limits its
 * station accepted and would follow otherwise is ended within R4_CYCLES.
 */
function checkIgnoredPauses(h: Harness, nowMs: number): void {
  const since = (h.ignoringSince ??= new Map());
  const drawing = new Set<string>();
  for (const m of h.models) {
    if (!m.online) continue;
    const draws = actualDraws(m, nowMs);
    // What the cars would draw if the station followed the limits it holds: a car
    // over 1 A only because it ignores them ignores a pause the station accepted.
    const followed = actualDraws({ ...cloneStation(m), pauseIgnored: false }, nowMs);
    for (const [evse, car] of m.cars) {
      if (!(h.pausedTransactions?.has(car.transactionId) ?? false)) continue;
      if ((draws.get(evse)?.a ?? 0) <= 1 || (followed.get(evse)?.a ?? 0) > 1) continue;
      drawing.add(car.transactionId);
    }
  }
  for (const tx of [...since.keys()]) if (!drawing.has(tx)) since.delete(tx);
  for (const tx of drawing) {
    const first = since.get(tx) ?? h.cyclesStarted;
    since.set(tx, first);
    if (h.cyclesStarted - first > R4_CYCLES && !h.stoppedTransactions.has(tx)) {
      h.violations.push(
        `R4: paused ${tx} keeps drawing since cycle ${String(first)}, not ended by cycle ${String(h.cyclesStarted)}`,
      );
    }
  }
}

/**
 * R4 and R7 at every stop: only a paused session is ended; a stop is never sent
 * twice while one is in flight or accepted, and a refused or unanswered one only
 * after its backoff (30 s doubling to 5 minutes).
 */
export function checkStopSend(h: Harness, stationId: string, tx: string, nowMs: number): void {
  if (!(h.pausedTransactions?.has(tx) ?? false)) {
    h.violations.push(`R4 ${stationId}: a stop of ${tx}, a session that is not paused`);
  }
  const sends = (h.stopSends ??= new Map());
  const last = sends.get(tx);
  if (last == null) return;
  if (last.reply !== 'rejected' && last.reply !== 'not_sent') {
    h.violations.push(`R4 ${stationId}: a second stop of ${tx} after ${last.reply}`);
    return;
  }
  if (nowMs < last.atMs + refusalBackoffMs(last.refusals + 1)) {
    h.violations.push(`R7 ${stationId}: a stop of ${tx} resent before its backoff`);
  }
}

/** Records the reply of a stop for `checkStopSend`. */
export function recordStopReply(h: Harness, tx: string, reply: string, nowMs: number): void {
  const sends = (h.stopSends ??= new Map());
  const last = sends.get(tx);
  const failed = last != null && (last.reply === 'rejected' || last.reply === 'not_sent');
  sends.set(tx, { reply, atMs: nowMs, refusals: failed ? last.refusals + 1 : 0 });
}
