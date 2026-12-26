// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, getTableName, type SQL, type Column } from 'drizzle-orm';
import {
  chargingSessions,
  chargingStations,
  evses,
  connectors,
  stationStatusReasonSql,
} from '@evtivity/database';

// Always table-qualify the correlated column. In a no-join outer query drizzle
// renders columns unqualified, and an unqualified "id" inside these subqueries
// is ambiguous (s2.id, e2.id, and c2.id exist), which Postgres rejects at
// runtime.
function qualified(stationIdColumn: Column): SQL {
  return sql`${sql.identifier(getTableName(stationIdColumn.table))}.${sql.identifier(stationIdColumn.name)}`;
}

// A connector that moves energy, and every status of a connector with a vehicle on it.
const CHARGING_STATUSES_SQL = `'charging', 'discharging'`;
const IN_USE_STATUSES_SQL = `'occupied', 'charging', 'preparing', 'ev_connected', 'suspended_ev', 'suspended_evse', 'idle', 'discharging', 'finishing'`;

/**
 * Correlated subquery for the one station status every surface shows.
 * Station-level states come first, because they apply to the whole station
 * even while a plug is busy: a disable (operator or security), a failed
 * firmware install or a station that reports itself faulted, an install in
 * progress or a station that reports itself unavailable. Otherwise it is the
 * plug summary: charging > ev_connected > reserved > faulted > unknown (no
 * connectors) > available > unavailable. Charging needs a connector that
 * charges (or discharges), or an active session at a connector with a vehicle
 * on it: a session whose end never came says nothing about a free or faulted
 * connector. A vehicle that is only plugged in shows ev_connected. Retired EVSEs and connectors are left out. The same
 * rule over connector statuses alone: `connectorSummaryStatus` in
 * `@evtivity/lib/evse-status`.
 *
 * Pass the station-id column to correlate against (e.g. `chargingStations.id`).
 * The frontend status badge mapping depends on these exact values.
 */
function derivedStatusCase(
  stationIdColumn: Column,
  evseCondition: SQL,
  sessionCondition: SQL,
): SQL<string> {
  const outerColumn = qualified(stationIdColumn);
  return sql<string>`(
    SELECT CASE
      WHEN MAX(s2.disabled_reason::text) IS NOT NULL THEN 'unavailable'
      WHEN MAX(s2.firmware_state::text) = 'failed' OR MAX(s2.reported_status::text) = 'faulted' THEN 'faulted'
      WHEN MAX(s2.firmware_state::text) = 'installing' OR MAX(s2.reported_status::text) = 'unavailable' THEN 'unavailable'
      WHEN COUNT(c2.id) FILTER (WHERE c2.status::text IN (${sql.raw(CHARGING_STATUSES_SQL)})) > 0
        OR EXISTS (
          SELECT 1 FROM ${chargingSessions} cs2
          JOIN ${evses} e5 ON e5.station_id = cs2.station_id AND e5.retired_at IS NULL
            AND (cs2.evse_id IS NULL OR e5.id = cs2.evse_id)
          JOIN ${connectors} c5 ON c5.evse_id = e5.id AND c5.retired_at IS NULL
            AND (cs2.connector_id IS NULL OR c5.id = cs2.connector_id)
          WHERE cs2.station_id = ${outerColumn} AND cs2.status = 'active' ${sessionCondition}
            AND c5.status::text IN (${sql.raw(IN_USE_STATUSES_SQL)})
        ) THEN 'charging'
      WHEN COUNT(c2.id) FILTER (WHERE c2.status::text IN (${sql.raw(IN_USE_STATUSES_SQL)})) > 0 THEN 'ev_connected'
      WHEN COUNT(c2.id) FILTER (WHERE c2.status = 'reserved') > 0 THEN 'reserved'
      WHEN COUNT(c2.id) FILTER (WHERE c2.status = 'faulted') > 0 THEN 'faulted'
      WHEN COUNT(c2.id) = 0 THEN 'unknown'
      WHEN COUNT(c2.id) FILTER (WHERE c2.status = 'available') = COUNT(c2.id) THEN 'available'
      ELSE 'unavailable'
    END
    FROM ${chargingStations} s2
    LEFT JOIN ${evses} e2 ON e2.station_id = s2.id AND e2.retired_at IS NULL ${evseCondition}
    LEFT JOIN ${connectors} c2 ON c2.evse_id = e2.id AND c2.retired_at IS NULL
    WHERE s2.id = ${outerColumn}
  )`;
}

export function buildDerivedStatusSubquery(stationIdColumn: Column): SQL<string> {
  return derivedStatusCase(stationIdColumn, sql``, sql``);
}

/** The same status rule for the EVSEs of one Station Unit. */
export function buildUnitStatusSubquery(
  stationIdColumn: Column,
  unitIdColumn: Column,
): SQL<string> {
  const unitId = qualified(unitIdColumn);
  return derivedStatusCase(
    stationIdColumn,
    sql`AND e2.unit_id = ${unitId}`,
    sql`AND cs2.evse_id IN (SELECT e4.id FROM ${evses} e4 WHERE e4.unit_id = ${unitId})`,
  );
}

/**
 * Correlated subquery for why the station is not available (null when it is):
 * operator_disabled, security_disabled, firmware_failed, station_faulted,
 * connector_faulted, firmware_installing, station_unavailable. The rule lives
 * in `@evtivity/database` next to the availability rule it explains.
 *
 * A faulted connector only explains the display status when no other plug is
 * in use or reserved: the derived status shows that use or reservation then, so
 * the reason is null, matching buildDerivedStatusSubquery. And it never hides
 * a station-level install or reported outage, which the derived status puts
 * before the plug summary.
 */
export function buildStatusReasonSubquery(stationIdColumn: Column): SQL<string | null> {
  const outerColumn = qualified(stationIdColumn);
  return sql<string | null>`(
    SELECT CASE
      WHEN r3.reason = 'connector_faulted' AND r3.firmware_state::text = 'installing'
        THEN 'firmware_installing'
      WHEN r3.reason = 'connector_faulted' AND r3.reported_status::text = 'unavailable'
        THEN 'station_unavailable'
      WHEN r3.reason = 'connector_faulted' AND EXISTS (
        SELECT 1 FROM ${connectors} c3 JOIN ${evses} e3 ON e3.id = c3.evse_id
        WHERE e3.station_id = r3.id AND e3.retired_at IS NULL AND c3.retired_at IS NULL
          AND c3.status::text IN (${sql.raw(IN_USE_STATUSES_SQL)}, 'reserved')
      ) THEN NULL
      ELSE r3.reason
    END
    FROM (
      SELECT s3.id, s3.firmware_state, s3.reported_status,
        ${sql.raw(stationStatusReasonSql('s3'))} AS reason
      FROM ${chargingStations} s3
      WHERE s3.id = ${outerColumn}
    ) r3
  )`;
}
