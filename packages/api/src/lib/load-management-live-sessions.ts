// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { EvseSessionInfo } from '@evtivity/load-rules/load-management-model';

export interface LiveSessionNames {
  tariffs: ReadonlyMap<string, string>;
  drivers: ReadonlyMap<string, { id: string; name: string | null }>;
}

const EMPTY_NAMES: LiveSessionNames = { tariffs: new Map(), drivers: new Map() };

/**
 * The tariff names and the drivers of the charging sessions, one read each,
 * only for what the caller may see.
 */
export async function loadLiveSessionNames(
  sql: postgres.Sql,
  sessions: readonly EvseSessionInfo[],
  show: { pricing: boolean; drivers: boolean },
): Promise<LiveSessionNames> {
  if (sessions.length === 0) return EMPTY_NAMES;
  const tariffIds = [...new Set(sessions.flatMap((s) => (s.tariffId != null ? [s.tariffId] : [])))];
  const sessionIds = [...new Set(sessions.map((s) => s.sessionId))];
  const [tariffRows, driverRows] = await Promise.all([
    show.pricing && tariffIds.length > 0
      ? sql<Array<{ id: string; name: string }>>`
          SELECT id, name FROM tariffs WHERE id = ANY(${tariffIds})`
      : Promise.resolve([]),
    show.drivers
      ? sql<
          Array<{
            session_id: string;
            id: string;
            first_name: string | null;
            last_name: string | null;
          }>
        >`
          SELECT cs.id AS session_id, d.id, d.first_name, d.last_name
          FROM charging_sessions cs
          JOIN drivers d ON d.id = cs.driver_id
          WHERE cs.id = ANY(${sessionIds})`
      : Promise.resolve([]),
  ]);
  return {
    tariffs: new Map(tariffRows.map((r) => [r.id, r.name])),
    drivers: new Map(
      driverRows.map((r) => {
        const name = [r.first_name, r.last_name].filter((p) => p != null && p !== '').join(' ');
        return [r.session_id, { id: r.id, name: name === '' ? null : name }];
      }),
    ),
  };
}

/**
 * The Station Live View sessions of one station, in EVSE order. `pauses`: each paused
 * session with the time until which its pause holds (epoch ms), null once it may lift.
 * `waiting`: the sessions at 0 A until limits already sent are confirmed.
 */
export function liveSessions(
  sessions: readonly EvseSessionInfo[],
  pauses: ReadonlyMap<string, number | null>,
  waiting: ReadonlySet<string>,
  names: LiveSessionNames,
  show: { pricing: boolean; drivers: boolean },
): Array<Record<string, unknown>> {
  return [...sessions]
    .sort((a, b) => a.evseNumber - b.evseNumber)
    .map((s) => {
      const heldUntilMs = pauses.get(s.sessionId);
      const tariffName = s.tariffId != null ? names.tariffs.get(s.tariffId) : undefined;
      return {
        sessionId: s.sessionId,
        evseNumber: s.evseNumber,
        startedAt: s.startedAt.toISOString(),
        drawKw: s.drawKw ?? null,
        paused: pauses.has(s.sessionId),
        waiting: waiting.has(s.sessionId) && !pauses.has(s.sessionId),
        pauseHeldUntil: heldUntilMs == null ? null : new Date(heldUntilMs).toISOString(),
        ...(show.pricing
          ? {
              tariff:
                s.tariffId != null && tariffName != null
                  ? {
                      id: s.tariffId,
                      name: tariffName,
                      loadPriority: s.tariffLoadPriority,
                      maxCurrentA: s.tariffMaxCurrentA,
                    }
                  : null,
            }
          : {}),
        ...(show.drivers ? { driver: names.drivers.get(s.sessionId) ?? null } : {}),
      };
    });
}
