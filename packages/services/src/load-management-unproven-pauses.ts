// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { AllocationResult, StationPowerInfo } from './load-management-model.js';
import { EPSILON_KW } from './load-management-model.js';
import { sessionFloorsKw } from './load-management-allocation.js';
import { OCPP_COMMAND_RESPONSE_TIMEOUT_MS, type AppliedSessionStop } from './load-limit-records.js';
import { LOAD_MANAGEMENT_CYCLE_MS } from './load-management-send.js';

/**
 * The session floors of a station allocated below them (D6): no station is
 * sent less, so it is sent and counted at them. Null for a station that holds
 * its floors or has no AC session.
 */
export function unprovenPauseFloorKw(station: StationPowerInfo, sentKw: number): number | null {
  const floors = sessionFloorsKw(station);
  if (!(floors > EPSILON_KW)) return null;
  return sentKw < floors - EPSILON_KW ? floors : null;
}

/**
 * What a station may draw under a limit it holds or was sent (`kw`): the
 * limit, raised to its session floors, a limit accepted below them before its
 * sessions started included (a station never pauses a car below 6 A).
 */
export function countedLimitKw(station: StationPowerInfo, kw: number): number {
  return Math.max(kw, unprovenPauseFloorKw(station, kw) ?? 0);
}

/**
 * The session floors of a station whose sessions in `stopping` D6 is ending
 * (I11 bounded D6 window): each ending session keeps only its own floor, and
 * the others keep theirs as if it had ended, so a DC session's share of 6 A,
 * owed only beside an AC session, is not owed for one being ended.
 */
export function floorsWhileStoppingKw(
  station: StationPowerInfo,
  stopping: ReadonlySet<string>,
): number {
  const sessions = station.sessions ?? [];
  const ending = sessions.filter((s) => stopping.has(s.sessionId));
  if (ending.length === 0) return sessionFloorsKw(station);
  const kept = sessions.filter((s) => !stopping.has(s.sessionId));
  return ending.reduce(
    (sum, s) => sum + sessionFloorsKw({ ...station, sessions: [s] }),
    sessionFloorsKw({ ...station, sessions: kept }),
  );
}

/** A limit sent to `station` raised to its floors with the sessions in `stopping` being ended. */
export function sentAtFloorsKw(
  station: StationPowerInfo,
  kw: number,
  stopping: ReadonlySet<string>,
): number {
  return Math.max(kw, floorsWhileStoppingKw(station, stopping));
}

/** One session load management ends because its station cannot pause it and the floors do not fit. */
export interface SessionStopChoice {
  stationDbId: string;
  stationId: string;
  sessionId: string;
  transactionId: string;
}

/** How long a D6 stop may leave its session drawing its floor: the reply timeout and one cycle. */
export const SESSION_STOP_WINDOW_MS = OCPP_COMMAND_RESPONSE_TIMEOUT_MS + LOAD_MANAGEMENT_CYCLE_MS;

/** True while a recorded D6 stop may still end its session (I11 bounded D6 window). */
export function sessionStopInFlight(stop: AppliedSessionStop, nowMs: number): boolean {
  if (stop.reply === 'rejected' || stop.reply === 'not_sent') return false;
  return nowMs - stop.sentAtMs <= SESSION_STOP_WINDOW_MS;
}

/**
 * The sessions D6 ends this cycle: while `short` names stations whose floors do
 * not fit with the in-flight and chosen stops ended, the next is the lowest
 * station priority, then the latest session, on a circuit of a short station.
 * Only AC sessions, and `short` counts only session floors (a DC minimum that
 * does not fit pauses the DC part at 0 W instead, review M2), so each end
 * removes a floor from the shortfall. Never a session of a held station
 * (`held`) nor one already stopped (`stopped`, by session id). A station in `selfOnly` (counted at a reservation its sessions
 * do not lower) has its sessions chosen only while it is short itself.
 */
export function chooseSessionStops(
  pinned: readonly StationPowerInfo[],
  held: ReadonlySet<string>,
  stopped: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
  short: (ended: ReadonlySet<string>) => ReadonlySet<string>,
  selfOnly: ReadonlySet<string> = new Set(),
): SessionStopChoice[] {
  const circuitOf = (station: StationPowerInfo): string => station.circuitId ?? station.id;
  const ended = new Set(inFlight);
  const choices: SessionStopChoice[] = [];
  for (let left = short(ended); left.size > 0; left = short(ended)) {
    const circuits = new Set(pinned.filter((s) => left.has(s.id)).map(circuitOf));
    const options = pinned
      .filter(
        (station) =>
          !held.has(station.id) &&
          circuits.has(circuitOf(station)) &&
          (!selfOnly.has(station.id) || left.has(station.id)),
      )
      .flatMap((station) =>
        (station.sessions ?? [])
          .filter((s) => s.kind === 'ac' && !stopped.has(s.sessionId) && !ended.has(s.sessionId))
          .map((session) => ({ station, session })),
      );
    const [pick] = options.sort(
      (a, b) =>
        a.station.loadPriority - b.station.loadPriority ||
        b.session.startedAt.getTime() - a.session.startedAt.getTime() ||
        b.session.sessionId.localeCompare(a.session.sessionId),
    );
    if (pick == null) break;
    ended.add(pick.session.sessionId);
    choices.push({
      stationDbId: pick.station.id,
      stationId: pick.station.stationId,
      sessionId: pick.session.sessionId,
      transactionId: pick.session.transactionId,
    });
  }
  return choices;
}

/** The allocations below their station's session floors, with those floors. */
export function unprovenPauses(
  allocations: readonly AllocationResult[],
  stations: ReadonlyMap<string, StationPowerInfo>,
  sentKwOf: (a: AllocationResult, station: StationPowerInfo) => number,
): Map<string, { allocation: AllocationResult; floorKw: number }> {
  const out = new Map<string, { allocation: AllocationResult; floorKw: number }>();
  for (const a of allocations) {
    const station = stations.get(a.stationDbId);
    if (station == null) continue;
    const floorKw = unprovenPauseFloorKw(station, sentKwOf(a, station));
    if (floorKw != null) out.set(a.stationDbId, { allocation: a, floorKw });
  }
  return out;
}
