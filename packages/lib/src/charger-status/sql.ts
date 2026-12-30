// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The rules of the charger status module as database conditions. Every function returns SQL text
// for the rows aliased by its arguments; aliases, columns and conditions are code constants, never
// user input. Each one names the rule in `rules.ts` it mirrors.

import { OPEN_RESERVATION_STATUSES, statusGroupSql } from '../record-status.js';
import { ENERGY_STATUSES, PLUGGED_IN_STATUSES, type ConnectorStatus } from './statuses.js';

/** A group of statuses for `status IN (...)`. */
export function statusListSql(group: readonly ConnectorStatus[]): string {
  return group.map((s) => `'${s}'`).join(', ');
}

// ---- The station as a whole ----

// A retired EVSE or connector is out of service: its reports never fault the
// station.
function connectorFaultedSql(stationAlias: string): string {
  return `EXISTS (
    SELECT 1 FROM connectors sc JOIN evses se ON se.id = sc.evse_id
    WHERE se.station_id = ${stationAlias}.id AND sc.status = 'faulted'
      AND se.retired_at IS NULL AND sc.retired_at IS NULL
  )`;
}

// SQL CASE that computes availability for the charging_stations row aliased
// `stationAlias`. Shared by this module and the API display status so the rule
// exists once. The alias is a code constant, never user input.
export function stationAvailabilitySql(stationAlias: string): string {
  const s = stationAlias;
  return `(CASE
    WHEN ${s}.disabled_reason IS NOT NULL THEN 'unavailable'
    WHEN ${s}.firmware_state = 'failed' OR ${s}.reported_status = 'faulted' OR ${connectorFaultedSql(s)} THEN 'faulted'
    WHEN ${s}.firmware_state = 'installing' OR ${s}.reported_status = 'unavailable' THEN 'unavailable'
    ELSE 'available'
  END)`;
}

// SQL CASE for why the station is not available, null when it is.
export function stationStatusReasonSql(stationAlias: string): string {
  const s = stationAlias;
  return `(CASE
    WHEN ${s}.disabled_reason = 'operator' THEN 'operator_disabled'
    WHEN ${s}.disabled_reason = 'security' THEN 'security_disabled'
    WHEN ${s}.firmware_state = 'failed' THEN 'firmware_failed'
    WHEN ${s}.reported_status = 'faulted' THEN 'station_faulted'
    WHEN ${connectorFaultedSql(s)} THEN 'connector_faulted'
    WHEN ${s}.firmware_state = 'installing' THEN 'firmware_installing'
    WHEN ${s}.reported_status = 'unavailable' THEN 'station_unavailable'
    ELSE NULL
  END)`;
}

// SQL form of isStationLevelUnavailable for the charging_stations row aliased
// `stationAlias`. Never NULL. The alias is a code constant, never user input.
export function stationLevelUnavailableSql(stationAlias: string): string {
  const s = stationAlias;
  return `(${s}.disabled_reason IS NOT NULL OR ${s}.firmware_state IS NOT NULL
    OR COALESCE(${s}.reported_status = 'unavailable' OR ${s}.reported_status = 'faulted', false))`;
}

// ---- What an operator sees ----

/**
 * The one station status every view shows, as a subquery: station-level states first, because they
 * apply to the whole station even while a connector is busy, then the rule of
 * `connectorSummaryStatus` over its connectors. Retired EVSEs and connectors are left out.
 *
 * `stationId` is the column to correlate with, qualified. `evseCondition` and `sessionCondition`
 * narrow it to one unit, over the aliases `e2` and `cs2`.
 */
export function stationStatusSql(
  stationId: string,
  { evseCondition = '', sessionCondition = '' } = {},
): string {
  const count = (condition: string): string => `COUNT(c2.id) FILTER (WHERE ${condition})`;
  return `(
    SELECT CASE
      WHEN MAX(s2.disabled_reason::text) IS NOT NULL THEN 'unavailable'
      WHEN MAX(s2.firmware_state::text) = 'failed' OR MAX(s2.reported_status::text) = 'faulted' THEN 'faulted'
      WHEN MAX(s2.firmware_state::text) = 'installing' OR MAX(s2.reported_status::text) = 'unavailable' THEN 'unavailable'
      WHEN ${count(`c2.status::text IN (${statusListSql(ENERGY_STATUSES)})`)} > 0
        OR EXISTS (
          SELECT 1 FROM charging_sessions cs2
          JOIN evses e5 ON e5.station_id = cs2.station_id AND e5.retired_at IS NULL
            AND (cs2.evse_id IS NULL OR e5.id = cs2.evse_id)
          JOIN connectors c5 ON c5.evse_id = e5.id AND c5.retired_at IS NULL
            AND (cs2.connector_id IS NULL OR c5.id = cs2.connector_id)
          WHERE cs2.station_id = ${stationId} AND cs2.status = 'active' ${sessionCondition}
            AND c5.status::text IN (${statusListSql(PLUGGED_IN_STATUSES)})
        ) THEN 'charging'
      WHEN ${count(`c2.status::text IN (${statusListSql(PLUGGED_IN_STATUSES)})`)} > 0 THEN 'ev_connected'
      WHEN ${count("c2.status = 'reserved'")} > 0 THEN 'reserved'
      WHEN ${count("c2.status = 'faulted'")} > 0 THEN 'faulted'
      WHEN COUNT(c2.id) = 0 THEN 'unknown'
      WHEN ${count("c2.status = 'available'")} > 0 THEN 'available'
      ELSE 'unavailable'
    END
    FROM charging_stations s2
    LEFT JOIN evses e2 ON e2.station_id = s2.id AND e2.retired_at IS NULL ${evseCondition}
    LEFT JOIN connectors c2 ON c2.evse_id = e2.id AND c2.retired_at IS NULL
    WHERE s2.id = ${stationId}
  )`;
}

/**
 * Why the station is not available, null when it is (`StationStatusReason`), as a subquery beside
 * `stationStatusSql`. A faulted connector explains the status only when no other connector is in
 * use or reserved (the status shows that then), and it never hides a station-level install or
 * reported outage, which come before the connectors.
 */
export function stationDisplayReasonSql(stationId: string): string {
  return `(
    SELECT CASE
      WHEN r3.reason = 'connector_faulted' AND r3.firmware_state::text = 'installing'
        THEN 'firmware_installing'
      WHEN r3.reason = 'connector_faulted' AND r3.reported_status::text = 'unavailable'
        THEN 'station_unavailable'
      WHEN r3.reason = 'connector_faulted' AND EXISTS (
        SELECT 1 FROM connectors c3 JOIN evses e3 ON e3.id = c3.evse_id
        WHERE e3.station_id = r3.id AND e3.retired_at IS NULL AND c3.retired_at IS NULL
          AND c3.status::text IN (${statusListSql([...PLUGGED_IN_STATUSES, 'reserved'])})
      ) THEN NULL
      ELSE r3.reason
    END
    FROM (
      SELECT s3.id, s3.firmware_state, s3.reported_status,
        ${stationStatusReasonSql('s3')} AS reason
      FROM charging_stations s3
      WHERE s3.id = ${stationId}
    ) r3
  )`;
}

/**
 * The status a count of connectors puts a connector under: the one it last reported, and `offline`
 * while its station is offline, because a disconnect leaves the stored status as it was. Never for
 * one connector: its page shows the stored status beside the badge of the station.
 */
export function connectorCountStatusSql(connectorAlias: string, stationAlias: string): string {
  return `(CASE WHEN ${stationAlias}.is_online THEN ${connectorAlias}.status::text ELSE 'offline' END)`;
}

// ---- What a driver sees ----
//
// Shared by every portal and mobile count (search, nearby, location, favorites, watches) and the
// station-watch alert. It matches the charger pages (ChargerLanding, ChargerStationLanding,
// ChargerDetail), which refuse a start on the same grounds.

// The station accepts drivers: online, no disable, firmware install or
// station-level fault (isStationLevelUnavailable), and no active maintenance
// window covering it (the same window as getActiveMaintenanceForStation).
export function stationOpenToDriversSql(stationAlias: string): string {
  const s = stationAlias;
  return `(${s}.is_online AND NOT ${stationLevelUnavailableSql(s)} AND NOT EXISTS (
    SELECT 1 FROM maintenance_events dav_m
    WHERE dav_m.site_id = ${s}.site_id
      AND dav_m.status = 'active'
      AND dav_m.planned_start_at <= now()
      AND dav_m.planned_end_at > now()
      AND (dav_m.affected_station_ids IS NULL
        OR dav_m.affected_station_ids = '{}'::text[]
        OR ${s}.id = ANY (dav_m.affected_station_ids))
  ))`;
}

// The EVSE holds a reservation in its current window, for the EVSE or for the
// whole station (evse_id NULL). The connector status flips from reserved once
// the holder plugs in, so the reservation row decides, not the status.
export function evseReservedSql(evseAlias: string): string {
  const e = evseAlias;
  return `EXISTS (
    SELECT 1 FROM reservations dav_r
    WHERE dav_r.station_id = ${e}.station_id
      AND (dav_r.evse_id = ${e}.id OR dav_r.evse_id IS NULL)
      AND dav_r.status IN (${statusGroupSql(OPEN_RESERVATION_STATUSES)})
      AND COALESCE(dav_r.starts_at, dav_r.created_at) <= now()
      AND dav_r.expires_at > now()
  )`;
}

// A driver can act on this EVSE: in service (not retired), its station is
// open, and it is not reserved.
export function evseOpenToDriversSql(evseAlias: string, stationAlias: string): string {
  return `(${evseAlias}.retired_at IS NULL AND ${stationOpenToDriversSql(stationAlias)} AND NOT ${evseReservedSql(evseAlias)})`;
}

// The EVSE is free for a driver: open, with a connector that reports Available.
export function evseAvailableSql(evseAlias: string, stationAlias: string): string {
  const e = evseAlias;
  return `(${evseOpenToDriversSql(e, stationAlias)} AND EXISTS (
    SELECT 1 FROM connectors dav_c
    WHERE dav_c.evse_id = ${e}.id AND dav_c.status = 'available' AND dav_c.retired_at IS NULL
  ))`;
}

// Only the EVSEs of the unit in `unitColumn` (a column holding a unit id, such
// as a favorite's or a watch's unit_id); a null unit means the whole station.
function unitFilterSql(evseAlias: string, unitColumn: string | undefined): string {
  if (unitColumn == null) return '';
  return ` AND (${unitColumn} IS NULL OR ${evseAlias}.unit_id = ${unitColumn})`;
}

// Number of free EVSEs at the station aliased `stationAlias`, as an int. With
// `unitColumn`, only the EVSEs of that unit when the column is not null.
export function availableEvseCountSql(stationAlias: string, unitColumn?: string): string {
  const s = stationAlias;
  return `(SELECT count(*)::int FROM evses dav_e
    WHERE dav_e.station_id = ${s}.id AND ${evseAvailableSql('dav_e', s)}${unitFilterSql('dav_e', unitColumn)})`;
}

// Number of in-service EVSEs at the station aliased `stationAlias`, as an int,
// with the same unit rule as availableEvseCountSql.
export function inServiceEvseCountSql(stationAlias: string, unitColumn?: string): string {
  const s = stationAlias;
  return `(SELECT count(*)::int FROM evses dav_e
    WHERE dav_e.station_id = ${s}.id AND dav_e.retired_at IS NULL${unitFilterSql('dav_e', unitColumn)})`;
}
