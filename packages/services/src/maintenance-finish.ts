// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a maintenance window still has to finish at a station: a change a running session held
// back, a station that was offline or did not answer, one that came back into
// service by itself, a lost release. The runners are in maintenance.service.ts.

import { client, operatorStationSql } from '@evtivity/database';

/** A station with its newest maintenance command over all windows. */
export interface FinishCandidate {
  stationDbId: string;
  /** The window of the newest command, and the running window that covers the station now. */
  eventId: string;
  coveredBy: string | null;
  phase: string;
  /** The phase that first took the station out in this window: `enter` or `add`. */
  offlinePhase: string;
  inoperative: boolean;
  commandStatus: string;
  /** How often this window sent the command to the station, by a reconnect too. */
  attempts: number;
  /** A session ended there after a command it had held back. */
  sessionEnded: boolean;
  disabled: boolean;
  /** A connector is Available. A report that comes late is covered by the wait before a repeat. */
  available: boolean;
  /** Minutes since the newest command, and since the window or the station's site last changed. */
  commandAgeMin: number;
  changeAgeMin: number;
}

/** A release that is still queued runs within this time; later it is lost. */
const LOST_RELEASE_MIN = 10;
const MAX_WAIT_MIN = 30;
/**
 * Repeats of giving a station back: the window is over, nobody watches it any more.
 * There is no age limit: a station keeps the state over a reboot (OCPP 2.1
 * G04.FR.09, 1.6 section 5.2), so one that returns after weeks still needs it.
 */
const MAX_RELEASE_ATTEMPTS = 10;

const UNFINISHED = new Set(['scheduled', 'offline', 'failed']);

function isWaitOver(c: FinishCandidate): boolean {
  // The answer said why: a session, or no connection. Both are over now.
  if (c.sessionEnded) return true;
  if (c.attempts <= 1 && (c.commandStatus === 'scheduled' || c.commandStatus === 'offline')) {
    return true;
  }
  return c.commandAgeMin >= Math.min(2 ** c.attempts, MAX_WAIT_MIN);
}

/**
 * The one decision what an online station without an active session still gets:
 * `out` or `in`, null when nothing. A covered station must be out of service,
 * any other in service unless it is disabled.
 */
export function finishAction(c: FinishCandidate): 'out' | 'in' | null {
  if (c.coveredBy != null) {
    // Without a command of this window its own rollout is still to come.
    if (c.eventId !== c.coveredBy || !c.inoperative) return null;
    const open = UNFINISHED.has(c.commandStatus) || (c.commandStatus === 'accepted' && c.available);
    return open && isWaitOver(c) ? 'out' : null;
  }
  if (c.disabled) return null;
  if (c.inoperative) {
    return Math.min(c.commandAgeMin, c.changeAgeMin) >= LOST_RELEASE_MIN ? 'in' : null;
  }
  return UNFINISHED.has(c.commandStatus) && c.attempts <= MAX_RELEASE_ATTEMPTS && isWaitOver(c)
    ? 'in'
    : null;
}

/** SQL: the running window that covers the charging_stations row `cs`. */
const COVERED_BY = `(
  SELECT cov.id FROM maintenance_events cov
  WHERE cov.site_id = cs.site_id AND cov.status = 'active'
    AND (cov.affected_station_ids IS NULL OR cov.affected_station_ids = '{}'::text[]
      OR cs.id = ANY (cov.affected_station_ids))
  LIMIT 1)`;

/** Online stations without an active session that a window ever commanded, with the newest command. */
export async function loadFinishCandidates(): Promise<FinishCandidate[]> {
  const rows = await client`
    SELECT cs.id AS station_id, n.event_id, n.phase, n.command, n.command_status,
      cs.disabled_reason IS NOT NULL AS disabled,
      ${client.unsafe(COVERED_BY)} AS covered_by,
      COALESCE((SELECT o.phase FROM maintenance_event_stations o
        WHERE o.event_id = n.event_id AND o.station_id = cs.id AND o.phase IN ('enter', 'add')
        ORDER BY o.id DESC LIMIT 1), 'enter') AS offline_phase,
      (SELECT count(*)::int FROM maintenance_event_stations a
        WHERE a.event_id = n.event_id AND a.station_id = cs.id
          AND a.command = n.command) AS attempts,
      CASE WHEN n.command_status = 'scheduled' THEN
        EXISTS (SELECT 1 FROM charging_sessions h
          WHERE h.station_id = cs.id AND h.status <> 'active' AND h.updated_at > n.created_at)
      ELSE false END AS session_ended,
      EXISTS (SELECT 1 FROM connectors c JOIN evses e ON e.id = c.evse_id
        WHERE e.station_id = cs.id AND e.retired_at IS NULL AND c.retired_at IS NULL
          AND c.status = 'available') AS available,
      extract(epoch FROM now() - n.created_at)::float8 / 60 AS command_age,
      extract(epoch FROM now() - GREATEST(w.updated_at, cs.site_since))::float8 / 60 AS change_age
    FROM charging_stations cs
    CROSS JOIN LATERAL (
      SELECT * FROM maintenance_event_stations r
      WHERE r.station_id = cs.id ORDER BY r.id DESC LIMIT 1
    ) n
    JOIN maintenance_events w ON w.id = n.event_id
    WHERE cs.is_online AND ${client.unsafe(operatorStationSql('cs'))}
      AND NOT EXISTS (SELECT 1 FROM charging_sessions s
        WHERE s.station_id = cs.id AND s.status = 'active')
  `;
  return rows.map((r) => ({
    stationDbId: r['station_id'] as string,
    eventId: r['event_id'] as string,
    coveredBy: (r['covered_by'] as string | null) ?? null,
    phase: r['phase'] as string,
    offlinePhase: r['offline_phase'] as string,
    inoperative: (r['command'] as string).includes('Inoperative'),
    commandStatus: r['command_status'] as string,
    attempts: r['attempts'] as number,
    sessionEnded: r['session_ended'] as boolean,
    disabled: r['disabled'] as boolean,
    available: r['available'] as boolean,
    commandAgeMin: r['command_age'] as number,
    changeAgeMin: r['change_age'] as number,
  }));
}

/** The stations of these that a running window covers: no other window may give them back. */
export async function loadCoveredStations(stationDbIds: string[]): Promise<Set<string>> {
  if (stationDbIds.length === 0) return new Set();
  const rows = await client`
    SELECT cs.id FROM charging_stations cs
    WHERE cs.id = ANY(${stationDbIds}) AND ${client.unsafe(COVERED_BY)} IS NOT NULL
  `;
  return new Set(rows.map((r) => r['id'] as string));
}

/** The numbers of the EVSEs that still report an Available connector, by station. */
export async function loadAvailableEvses(stationDbIds: string[]): Promise<Map<string, number[]>> {
  if (stationDbIds.length === 0) return new Map();
  const rows = await client`
    SELECT e.station_id, array_agg(DISTINCT e.evse_id ORDER BY e.evse_id) AS evses
    FROM evses e JOIN connectors c ON c.evse_id = e.id
    WHERE e.station_id = ANY(${stationDbIds}) AND e.retired_at IS NULL AND c.retired_at IS NULL
      AND c.status = 'available'
    GROUP BY e.station_id
  `;
  return new Map(rows.map((r) => [r['station_id'] as string, r['evses'] as number[]]));
}

/**
 * Whether the start of a window ran to its end: stations commanded, reservations
 * cancelled, sessions stopped. Station results do not say it: a repeated command
 * writes the same ones, and a start can stop after them.
 */
export async function isStartDone(eventId: string): Promise<boolean> {
  const rows = await client`
    SELECT 1 FROM maintenance_events WHERE id = ${eventId} AND start_done_at IS NOT NULL
  `;
  return rows.length > 0;
}

/**
 * Running windows whose start did not run to its end: its job was not added,
 * failed or stopped with its worker. A start that still works holds the lock of
 * the site, so a repeated job waits for it and then finds it done (`isStartDone`).
 */
export async function loadLostStarts(): Promise<{ id: string; siteId: string }[]> {
  const rows = await client`
    SELECT w.id, w.site_id FROM maintenance_events w
    WHERE w.status = 'active' AND w.planned_end_at > now()
      AND w.started_at < now() - interval '10 minutes'
      AND w.start_done_at IS NULL
      AND EXISTS (SELECT 1 FROM charging_stations cs
        WHERE cs.site_id = w.site_id AND ${client.unsafe(operatorStationSql('cs'))}
          AND (w.affected_station_ids IS NULL OR w.affected_station_ids = '{}'::text[]
            OR cs.id = ANY (w.affected_station_ids)))
  `;
  return rows.map((r) => ({ id: r['id'] as string, siteId: r['site_id'] as string }));
}
