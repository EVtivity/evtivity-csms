// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The outages of ports (EVSEs) read from port_status_log: the one definition the NEVI
// report, the uptime figures and the station health report share.
//
// - A port is down while at least one of its connectors is faulted or unavailable and none
//   can charge (23 CFR 680.116(b): a port charges one car through one connector at a time,
//   so a second connector that works keeps the port up).
// - A station that reports itself faulted or unavailable as a whole (EVSE 0, connector 0:
//   OCPP 1.6 connector 0, 2.x ChargingStation) takes all its ports down until it reports a
//   working status for itself, whatever its connectors say. The rows of a disconnect are
//   connector rows; time both cover counts once.
// - The log is thinned (worker lib/prune-port-status-log.ts): what this file reads from it
//   is the same before and after the prune.
// - Nothing is claimed for the time before the log knows the port (`recorded_from`), before
//   the port was put into service (`evses.in_service_since`) nor after it was retired
//   (`evses.retired_at`).

import { sql, type SQL } from 'drizzle-orm';
import { db, operatorStationSql } from '@evtivity/database';
import { PORT_OUTAGE_RETENTION_DAYS } from '@evtivity/lib/data-retention';

const DOWN = sql.raw(`('faulted', 'unavailable')`);
const OUTAGE_FLOOR = sql.raw(`now() - interval '${String(PORT_OUTAGE_RETENTION_DAYS)} days'`);

/**
 * CTEs (no leading WITH, no trailing comma) over a CTE `ports` (id = the id of the
 * EVSE, station_id = the station's id, evse_id = the OCPP EVSE number; each port once) that the
 * caller defines before them:
 *
 * - `port_since`: station_id, evse_id, `in_service_since`, `recorded_from` (from when the
 *   log knows the port, null while the log is empty), `retired_at`, and `counted_from` and
 *   `counted_to`, the part of the period that counts (`counted_from` null when nothing does);
 * - `port_outages`: station_id, evse_id, status (faulted when a connector is, else
 *   unavailable), started_at, ended_at, clipped to `counted_from` and `counted_to`;
 * - `port_uptime`: station_id, evse_id, `counted_minutes`, `down_minutes` and `uptime_pct`,
 *   one row per port with a counted part in the period.
 *
 * `from` and `to` are timestamptz expressions, `from` also one by station id (a station that
 * counts from a later time on); `to` must not lie in the future.
 */
export function portOutageCtes(period: { from: SQL | ((stationId: SQL) => SQL); to: SQL }): SQL {
  const { to } = period;
  const from = (stationId: SQL): SQL =>
    typeof period.from === 'function' ? period.from(stationId) : period.from;
  // The first row of a connector is older than the outage retention only when it was never
  // pruned or is the last one the prune kept: the log knows the connector from there.
  // Otherwise it knows it since the whole log began.
  const recordedFrom = (lastFirstAt: SQL) => sql`CASE
      WHEN ${lastFirstAt} < ${OUTAGE_FLOOR} THEN ${lastFirstAt}
      WHEN (SELECT began_at FROM log_start) IS NOT NULL
        THEN GREATEST((SELECT began_at FROM log_start), ${OUTAGE_FLOOR})
    END`;
  // 0 works, 1 unavailable, 2 faulted: numbers, so the rows stay narrow and sort fast.
  const stateOf = (status: string): SQL =>
    sql.raw(`(CASE ${status} WHEN 'faulted' THEN 2 WHEN 'unavailable' THEN 1 ELSE 0 END)`);
  const state = stateOf('psl.new_status');
  return sql`
    log_start AS (SELECT min(timestamp) AS began_at FROM port_status_log),
    -- The ports under a number: every step below sorts and joins by it, never by the text id
    -- of the station. port_outages and port_uptime name the station again.
    port_keys AS MATERIALIZED (
      SELECT ROW_NUMBER() OVER () AS port_no, e.station_id, e.evse_id, e.id AS evse_uuid,
        e.in_service_since, e.retired_at
      FROM ports p
      INNER JOIN evses e ON e.id = p.id
    ),
    -- The rows at which a connector stops or starts working, each with the next one. Read
    -- port by port: many small sorts in memory instead of one of the whole log on disk, and no
    -- join whose size the planner has to guess.
    port_log AS MATERIALIZED (
      SELECT k.port_no, l.*
      FROM port_keys k
      CROSS JOIN LATERAL (
        SELECT connector_id, previous_status, at, state, state_before, last_at,
          LEAD(at) OVER (PARTITION BY connector_id ORDER BY at, id) AS next_at
        FROM (
          SELECT COALESCE(psl.connector_id, 0) AS connector_id, psl.id,
            psl.previous_status, psl.timestamp AS at, ${state} AS state,
            LAG(${state}) OVER (
              PARTITION BY COALESCE(psl.connector_id, 0) ORDER BY psl.timestamp, psl.id
            ) AS state_before,
            MAX(psl.timestamp) OVER (PARTITION BY COALESCE(psl.connector_id, 0)) AS last_at
          FROM port_status_log psl
          WHERE psl.station_id = k.station_id AND psl.evse_id = k.evse_id
        ) r
        WHERE state IS DISTINCT FROM state_before
      ) l
    ),
    -- Each connector the log knows, with its first row.
    log_connectors AS MATERIALIZED (
      SELECT l.port_no, l.connector_id, l.at AS first_at, l.previous_status,
        c.id IS NULL AS connector_deleted, c.retired_at
      FROM port_log l
      INNER JOIN port_keys k ON k.port_no = l.port_no
      LEFT JOIN connectors c ON c.evse_id = k.evse_uuid AND c.connector_id = l.connector_id
      WHERE l.state_before IS NULL
    ),
    log_ports AS (
      SELECT port_no, max(first_at) AS last_first_at, array_agg(connector_id) AS connector_ids
      FROM log_connectors GROUP BY port_no
    ),
    -- The same for the station as a whole.
    station_log AS (
      SELECT c.*, LEAD(c.at) OVER (PARTITION BY c.station_id ORDER BY c.at, c.id) AS next_at
      FROM (
        SELECT * FROM (
          SELECT psl.id, psl.station_id, psl.previous_status, psl.timestamp AS at,
            ${state} AS state, LAG(${state}) OVER w AS state_before
          FROM port_status_log psl
          WHERE psl.evse_id = 0 AND psl.station_id IN (SELECT station_id FROM ports)
          WINDOW w AS (PARTITION BY psl.station_id ORDER BY psl.timestamp, psl.id)
        ) l
        WHERE state IS DISTINCT FROM state_before
      ) c
    ),
    station_outages AS (
      SELECT station_id, state, at AS started_at, next_at AS ended_at
      FROM station_log WHERE state <> 0
      UNION ALL
      SELECT station_id, ${stateOf('previous_status')}, '-infinity'::timestamptz, at
      FROM station_log WHERE state_before IS NULL AND previous_status IN ${DOWN}
      UNION ALL
      SELECT cs.id, ${stateOf('cs.reported_status::text')}, '-infinity'::timestamptz, NULL
      FROM charging_stations cs
      WHERE cs.id IN (SELECT station_id FROM ports) AND cs.reported_status::text IN ${DOWN}
        AND NOT EXISTS (
          SELECT 1 FROM port_status_log psl WHERE psl.station_id = cs.id AND psl.evse_id = 0
        )
    ),
    port_since AS MATERIALIZED (
      SELECT s.*,
        CASE WHEN s.in_service_since IS NOT NULL AND s.recorded_from IS NOT NULL
          THEN s.states_from END AS counted_from
      FROM (
        SELECT r.*, LEAST(${to}, r.retired_at) AS counted_to,
          GREATEST(${from(sql`r.station_id`)}, r.in_service_since, r.recorded_from) AS states_from
        FROM (
          SELECT f.*, ${recordedFrom(sql`f.last_first_at`)} AS recorded_from
          FROM (
            SELECT k.*, lp.connector_ids,
              CASE WHEN lp.port_no IS NOT NULL
                THEN GREATEST(lp.last_first_at, sl.at) END AS last_first_at
            FROM port_keys k
            LEFT JOIN log_ports lp ON lp.port_no = k.port_no
            LEFT JOIN station_log sl ON sl.station_id = k.station_id AND sl.state_before IS NULL
              AND sl.at < ${OUTAGE_FLOOR}
          ) f
        ) r
      ) s
    ),
    all_states AS (
      -- A retired connector offers nothing from then on, a deleted one that worked nothing
      -- after its last row.
      SELECT l.port_no, l.state, false AS whole_station, l.at AS started_at,
        CASE
          WHEN l.next_at IS NULL AND lc.connector_deleted AND l.state = 0 THEN l.last_at
          ELSE LEAST(l.next_at, lc.retired_at)
        END AS ended_at
      FROM port_log l
      INNER JOIN log_connectors lc
        ON lc.port_no = l.port_no AND lc.connector_id = l.connector_id
      UNION ALL
      -- Before its first row a connector had that row's previous status (none: not there yet).
      SELECT lc.port_no, ${stateOf('lc.previous_status')}, false, '-infinity'::timestamptz,
        lc.first_at
      FROM log_connectors lc WHERE lc.previous_status IS NOT NULL
      UNION ALL
      -- A connector without a row has not changed since the log began.
      SELECT ps.port_no,
        CASE WHEN NOT cs.is_online THEN 1 ELSE ${stateOf('c.status::text')} END,
        false, '-infinity'::timestamptz, c.retired_at
      FROM port_since ps
      INNER JOIN connectors c ON c.evse_id = ps.evse_uuid
      INNER JOIN charging_stations cs ON cs.id = ps.station_id
        AND ${sql.raw(operatorStationSql('cs'))}
      WHERE ps.counted_from IS NOT NULL
        AND (ps.connector_ids IS NULL OR c.connector_id <> ALL (ps.connector_ids))
      UNION ALL
      SELECT ps.port_no, so.state, true, so.started_at, so.ended_at
      FROM port_since ps
      INNER JOIN station_outages so ON so.station_id = ps.station_id
      WHERE ps.counted_from IS NOT NULL
    ),
    state_changes AS (
      SELECT s.port_no, v.at,
        (SUM(v.step) FILTER (WHERE s.state = 0))::int AS up_step,
        (SUM(v.step) FILTER (WHERE s.state <> 0 AND NOT s.whole_station))::int AS down_step,
        (SUM(v.step) FILTER (WHERE s.whole_station))::int AS station_step,
        (SUM(v.step) FILTER (WHERE s.state = 2))::int AS faulted_step
      FROM (
        SELECT a.port_no, a.state, a.whole_station,
          GREATEST(a.started_at, ps.states_from) AS started_at,
          LEAST(a.ended_at, ps.counted_to) AS ended_at
        FROM all_states a
        INNER JOIN port_since ps ON ps.port_no = a.port_no
      ) s
      CROSS JOIN LATERAL (VALUES (s.started_at, 1), (s.ended_at, -1)) v(at, step)
      WHERE s.started_at < s.ended_at
      GROUP BY s.port_no, v.at
    ),
    port_states AS (
      SELECT port_no, at AS started_at, LEAD(at) OVER w AS ended_at,
        COALESCE(SUM(up_step) OVER w, 0) AS up,
        COALESCE(SUM(down_step) OVER w, 0) AS down,
        COALESCE(SUM(station_step) OVER w, 0) AS station_down,
        COALESCE(SUM(faulted_step) OVER w, 0) > 0 AS faulted
      FROM state_changes
      WINDOW w AS (PARTITION BY port_no ORDER BY at)
    ),
    -- Materialized: computed once, whatever the planner expects of the readers' joins.
    port_outages AS MATERIALIZED (
      SELECT k.station_id, k.evse_id,
        CASE WHEN o.faulted THEN 'faulted' ELSE 'unavailable' END AS status,
        o.started_at, o.ended_at
      FROM (
        SELECT port_no, faulted, min(started_at) AS started_at, max(ended_at) AS ended_at
        FROM (
          SELECT d.*, SUM(CASE WHEN d.continues THEN 0 ELSE 1 END)
            OVER (PARTITION BY port_no ORDER BY started_at) AS outage_no
          FROM (
            SELECT port_no, faulted, started_at, ended_at,
              COALESCE(LAG(ended_at) OVER w = started_at AND LAG(faulted) OVER w = faulted, false)
                AS continues
            FROM port_states
            WHERE (station_down > 0 OR (down > 0 AND up = 0)) AND ended_at IS NOT NULL
            WINDOW w AS (PARTITION BY port_no ORDER BY started_at)
          ) d
        ) n
        GROUP BY port_no, outage_no, faulted
      ) o
      INNER JOIN port_keys k ON k.port_no = o.port_no
    ),
    port_uptime AS (
      SELECT u.station_id, u.evse_id, u.counted_minutes, u.down_minutes,
        GREATEST(0, (u.counted_minutes - u.down_minutes) / u.counted_minutes * 100) AS uptime_pct
      FROM (
        SELECT ps.station_id, ps.evse_id,
          EXTRACT(EPOCH FROM (ps.counted_to - ps.counted_from)) / 60 AS counted_minutes,
          COALESCE(o.down_minutes, 0) AS down_minutes
        FROM port_since ps
        LEFT JOIN (
          SELECT station_id, evse_id,
            SUM(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60) AS down_minutes
          FROM port_outages GROUP BY station_id, evse_id
        ) o ON o.station_id = ps.station_id AND o.evse_id = ps.evse_id
        WHERE ps.counted_from < ps.counted_to
      ) u
    )`;
}

/** An average of `uptime_pct` to two decimals; null (shown as not available) without any port. */
export function roundedUptime(value: string | number | null | undefined): number | null {
  return value == null ? null : Math.round(Number(value) * 100) / 100;
}

/** From when the outages of the whole network are known, or null while nothing is logged. */
export async function outagesRecordedFrom(): Promise<string | null> {
  const [row] = (await db.execute(sql`
    SELECT GREATEST(began_at, ${OUTAGE_FLOOR}) AS recorded_from
    FROM (SELECT min(timestamp) AS began_at FROM port_status_log) log
    WHERE began_at IS NOT NULL
  `)) as unknown as { recorded_from: Date | string }[];
  return row == null ? null : new Date(row.recorded_from).toISOString();
}
