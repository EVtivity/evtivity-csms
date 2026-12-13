// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SiteAllocation } from '@evtivity/services/load-management-site-allocation';
import type { StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { type Harness } from './harness.js';

// R5 and R10: nothing idle holds current and a paused session takes no share. On
// EVSE Default Limits every idle EVSE (no car) holds 0 A; an online station with no
// session is sent 0 as its station limit or retry; a paused session gets 0 for its
// TxProfile and its connector default, and a station whose every session is paused
// 0 as its station limit.

// Floating point slack, kept apart from the rules: the harness checks them, it does not share them.
const EPSILON_KW = 1e-6;

export function checkIdleEvses(
  h: Harness,
  stations: readonly StationPowerInfo[],
  allocation: SiteAllocation,
  moment: string,
): void {
  const stationLimitKw = (id: string): number[] =>
    [...allocation.allocations, ...allocation.retries]
      .filter((a) => a.stationDbId === id)
      .map((a) => a.allocatedKw);
  const pausedSessions = new Set(
    [...(allocation.pauses?.values() ?? [])].flat().map((p) => p.sessionId),
  );
  const ending = new Set(
    stations.flatMap((s) =>
      (s.sessions ?? []).filter((x) => pausedSessions.has(x.sessionId)).map((x) => x.transactionId),
    ),
  );
  const flag = (what: string, kw: number): void => {
    if (kw > EPSILON_KW)
      h.violations.push(`R5/R10 at ${moment}: ${what} holds ${String(kw)} kW, not 0`);
  };
  for (const station of stations) {
    const sessions = station.sessions ?? [];
    const charging = new Set(sessions.map((s) => s.evseNumber));
    const endingEvses = new Set(
      sessions.filter((s) => ending.has(s.transactionId)).map((s) => s.evseNumber),
    );
    if (allocation.connectorStations.has(station.id)) {
      for (const d of allocation.evseDefaults.get(station.id) ?? []) {
        if (endingEvses.has(d.evseNumber)) {
          flag(`${station.stationId} EVSE ${String(d.evseNumber)} of a paused session`, d.limitKw);
          continue;
        }
        if (charging.has(d.evseNumber)) continue;
        h.idleChecked += 1;
        flag(`${station.stationId} idle EVSE ${String(d.evseNumber)}`, d.limitKw);
      }
      continue;
    }
    if (!station.isOnline) continue;
    for (const l of allocation.evseLimits.get(station.id) ?? []) {
      if (ending.has(l.transactionId)) {
        flag(`${station.stationId} TxProfile of paused ${l.transactionId}`, l.limitKw);
      }
    }
    if (!station.hasActiveSession) {
      h.idleChecked += 1;
      for (const kw of stationLimitKw(station.id)) flag(`${station.stationId} with no session`, kw);
    } else if (sessions.length > 0 && endingEvses.size === sessions.length) {
      for (const kw of stationLimitKw(station.id)) {
        flag(`${station.stationId} whose every session is paused`, kw);
      }
    }
  }
}
