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
// - Nothing is claimed for the time before the log knows the port (`recorded_from`) nor
//   before the port was put into service (`evses.in_service_since`).

import { sql, type SQL } from 'drizzle-orm';
import { db, operatorStationSql } from '@evtivity/database';
import { PORT_OUTAGE_RETENTION_DAYS } from '@evtivity/lib/data-retention';

const DOWN = sql.raw(`('faulted', 'unavailable')`);
const OUTAGE_FLOOR = sql.raw(`now() - interval '${String(PORT_OUTAGE_RETENTION_DAYS)} days'`);

/**
 * CTEs (no leading WITH, no trailing comma) over a CTE `ports` (station_id = the station's
 * id, evse_id = the OCPP EVSE number) that the caller defines before them:
 *
 * - `port_since`: station_id, evse_id, `in_service_since`, `recorded_from` (from when the
 *   log knows the port, null while the log is empty) and `counted_from`, the start of what
 *   counts in the period (null when nothing does);
 * - `port_outages`: station_id, evse_id, status (faulted when a connector is, else
 *   unavailable), started_at, ended_at, clipped to `counted_from` and `to`;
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
  const state = sql.raw(
    `CASE WHEN psl.new_status IN ('faulted', 'unavailable') THEN psl.new_status ELSE 'working' END`,
  );
  return sql`
    log_start AS (SELECT min(timestamp) AS began_at FROM port_status_log),
    -- The rows at which a connector stops or starts working: few of the log, so what follows
    -- is small.
    log_changes AS (
      SELECT * FROM (
        SELECT psl.id, psl.station_id, psl.evse_id, COALESCE(psl.connector_id, 0) AS connector_id,
          psl.previous_status, psl.timestamp AS at, ${state} AS state,
          LAG(${state}) OVER w AS state_before
        FROM port_status_log psl
        INNER JOIN ports p ON p.station_id = psl.station_id AND p.evse_id = psl.evse_id
        WINDOW w AS (
          PARTITION BY psl.station_id, psl.evse_id, COALESCE(psl.connector_id, 0)
          ORDER BY psl.timestamp, psl.id
        )
      ) l
      WHERE state IS DISTINCT FROM state_before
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
      FROM station_log WHERE state <> 'working'
      UNION ALL
      SELECT station_id, previous_status, '-infinity'::timestamptz, at
      FROM station_log WHERE state_before IS NULL AND previous_status IN ${DOWN}
      UNION ALL
      SELECT cs.id, cs.reported_status::text, '-infinity'::timestamptz, NULL
      FROM charging_stations cs
      WHERE cs.id IN (SELECT station_id FROM ports) AND cs.reported_status::text IN ${DOWN}
        AND NOT EXISTS (
          SELECT 1 FROM port_status_log psl WHERE psl.station_id = cs.id AND psl.evse_id = 0
        )
    ),
    port_log AS (
      SELECT l.*, LEAD(l.at) OVER (
          PARTITION BY l.station_id, l.evse_id, l.connector_id ORDER BY l.at, l.id
        ) AS next_at,
        GREATEST(
          MAX(l.at) FILTER (WHERE l.state_before IS NULL)
            OVER (PARTITION BY l.station_id, l.evse_id),
          s.at
        ) AS last_first_at,
        e.in_service_since, c.id IS NULL AS connector_deleted, c.retired_at
      FROM log_changes l
      INNER JOIN evses e ON e.station_id = l.station_id AND e.evse_id = l.evse_id
      LEFT JOIN connectors c ON c.evse_id = e.id AND c.connector_id = l.connector_id
      LEFT JOIN station_log s ON s.station_id = l.station_id AND s.state_before IS NULL
        AND s.at < ${OUTAGE_FLOOR}
    ),
    port_since AS (
      SELECT s.*,
        CASE WHEN s.in_service_since IS NOT NULL AND s.recorded_from IS NOT NULL
          THEN GREATEST(${from(sql`s.station_id`)}, s.in_service_since, s.recorded_from) END AS counted_from
      FROM (
        SELECT e.station_id, e.evse_id, e.id AS evse_uuid, e.in_service_since,
          ${recordedFrom(sql`f.last_first_at`)} AS recorded_from
        FROM ports p
        INNER JOIN evses e ON e.station_id = p.station_id AND e.evse_id = p.evse_id
        LEFT JOIN (SELECT DISTINCT station_id, evse_id, last_first_at FROM port_log) f
          ON f.station_id = e.station_id AND f.evse_id = e.evse_id
      ) s
    ),
    connector_states AS (
      -- A retired connector offers nothing from then on, a deleted one that worked nothing
      -- after its last row.
      SELECT l.station_id, l.evse_id, l.state, l.at AS started_at,
        CASE
          WHEN l.next_at IS NULL AND l.connector_deleted AND l.state = 'working' THEN (
              SELECT max(psl.timestamp) FROM port_status_log psl
              WHERE psl.station_id = l.station_id AND psl.evse_id = l.evse_id
                AND COALESCE(psl.connector_id, 0) = l.connector_id
            )
          ELSE LEAST(l.next_at, l.retired_at)
        END AS ended_at,
        GREATEST(${from(sql`l.station_id`)}, l.in_service_since, ${recordedFrom(sql`l.last_first_at`)}) AS counted_from
      FROM port_log l
      UNION ALL
      -- Before its first row a connector had that row's previous status (none: not there yet).
      SELECT l.station_id, l.evse_id,
        CASE WHEN l.previous_status IN ${DOWN} THEN l.previous_status ELSE 'working' END,
        '-infinity'::timestamptz, l.at,
        GREATEST(${from(sql`l.station_id`)}, l.in_service_since, ${recordedFrom(sql`l.last_first_at`)})
      FROM port_log l WHERE l.state_before IS NULL AND l.previous_status IS NOT NULL
      UNION ALL
      -- A connector without a row has not changed since the log began.
      SELECT ps.station_id, ps.evse_id,
        CASE WHEN NOT cs.is_online THEN 'unavailable'
          WHEN c.status::text IN ${DOWN} THEN c.status::text ELSE 'working' END,
        '-infinity'::timestamptz, c.retired_at, ps.counted_from
      FROM port_since ps
      INNER JOIN connectors c ON c.evse_id = ps.evse_uuid
      INNER JOIN charging_stations cs ON cs.id = ps.station_id
        AND ${sql.raw(operatorStationSql('cs'))}
      WHERE ps.counted_from IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM port_status_log psl
        WHERE psl.station_id = ps.station_id AND psl.evse_id = ps.evse_id
          AND COALESCE(psl.connector_id, 0) = c.connector_id
      )
    ),
    all_states AS (
      SELECT cs.*, false AS whole_station FROM connector_states cs
      UNION ALL
      SELECT ps.station_id, ps.evse_id, so.state, so.started_at, so.ended_at, ps.counted_from, true
      FROM port_since ps
      INNER JOIN station_outages so ON so.station_id = ps.station_id
      WHERE ps.counted_from IS NOT NULL
    ),
    state_changes AS (
      SELECT s.station_id, s.evse_id, v.at,
        SUM(v.step) FILTER (WHERE s.state = 'working') AS up_step,
        SUM(v.step) FILTER (WHERE s.state <> 'working' AND NOT s.whole_station) AS down_step,
        SUM(v.step) FILTER (WHERE s.whole_station) AS station_step,
        SUM(v.step) FILTER (WHERE s.state = 'faulted') AS faulted_step
      FROM (
        SELECT station_id, evse_id, state, whole_station, GREATEST(started_at, counted_from) AS started_at,
          LEAST(ended_at, ${to}) AS ended_at
        FROM all_states
      ) s
      CROSS JOIN LATERAL (VALUES (s.started_at, 1), (s.ended_at, -1)) v(at, step)
      WHERE s.started_at < s.ended_at
      GROUP BY s.station_id, s.evse_id, v.at
    ),
    port_states AS (
      SELECT station_id, evse_id, at AS started_at, LEAD(at) OVER w AS ended_at,
        COALESCE(SUM(up_step) OVER w, 0) AS up,
        COALESCE(SUM(down_step) OVER w, 0) AS down,
        COALESCE(SUM(station_step) OVER w, 0) AS station_down,
        CASE WHEN COALESCE(SUM(faulted_step) OVER w, 0) > 0 THEN 'faulted' ELSE 'unavailable' END
          AS status
      FROM state_changes
      WINDOW w AS (PARTITION BY station_id, evse_id ORDER BY at)
    ),
    -- Materialized: computed once, whatever the planner expects of the readers' joins.
    port_outages AS MATERIALIZED (
      SELECT station_id, evse_id, status, min(started_at) AS started_at, max(ended_at) AS ended_at
      FROM (
        SELECT d.*, SUM(CASE WHEN d.continues THEN 0 ELSE 1 END)
          OVER (PARTITION BY station_id, evse_id ORDER BY started_at) AS outage_no
        FROM (
          SELECT station_id, evse_id, status, started_at, ended_at,
            COALESCE(LAG(ended_at) OVER w = started_at AND LAG(status) OVER w = status, false)
              AS continues
          FROM port_states
          WHERE (station_down > 0 OR (down > 0 AND up = 0)) AND ended_at IS NOT NULL
          WINDOW w AS (PARTITION BY station_id, evse_id ORDER BY started_at)
        ) d
      ) o
      GROUP BY station_id, evse_id, outage_no, status
    ),
    port_uptime AS (
      SELECT u.station_id, u.evse_id, u.counted_minutes, u.down_minutes,
        GREATEST(0, (u.counted_minutes - u.down_minutes) / u.counted_minutes * 100) AS uptime_pct
      FROM (
        SELECT ps.station_id, ps.evse_id,
          EXTRACT(EPOCH FROM (${to} - ps.counted_from)) / 60 AS counted_minutes,
          COALESCE(o.down_minutes, 0) AS down_minutes
        FROM port_since ps
        LEFT JOIN (
          SELECT station_id, evse_id,
            SUM(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60) AS down_minutes
          FROM port_outages GROUP BY station_id, evse_id
        ) o ON o.station_id = ps.station_id AND o.evse_id = ps.evse_id
        WHERE ps.counted_from < ${to}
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
