// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorStationSql } from './conformance-stations.js';

/** How far back a power reading still counts as the live draw. */
export const SITE_LIVE_DRAW_WINDOW_SECONDS = 60;

/**
 * SQL text: the live power draw in kW of the site whose id `siteIdSql` names
 * (a column reference such as `sites.id`), never null.
 *
 * It sums, over the site's operator stations, the newest overall
 * `Power.Active.Import` reading (no phase) of each EVSE within the last
 * {@link SITE_LIVE_DRAW_WINDOW_SECONDS} seconds. A reading without an EVSE is
 * the station total and counts only for a station that sent no EVSE reading
 * in the window: a station with several EVSEs charging reports each one, so
 * its newest row alone is one EVSE's power (GitHub issue 76: a 16-EVSE master
 * showed the power of whichever EVSE reported last). This is the reading rule
 * of the load management site status. A reading in kW counts as is, any other
 * unit (W or none) is divided by 1000.
 */
export function siteLiveDrawKwSql(siteIdSql: string): string {
  return liveDrawKwSql(`cs.site_id = ${siteIdSql}`);
}

/**
 * SQL text: the live power draw in kW of the members of the Local Controller
 * whose station row id `controllerIdSql` names (a column reference), never
 * null. The same reading rule as {@link siteLiveDrawKwSql}, over the stations
 * whose `local_controller_id` is that controller.
 */
export function controllerMembersLiveDrawKwSql(controllerIdSql: string): string {
  return liveDrawKwSql(`cs.local_controller_id = ${controllerIdSql}`);
}

function liveDrawKwSql(stationCondition: string): string {
  return `coalesce((
    SELECT sum(latest.kw)
    FROM (
      SELECT DISTINCT ON (mv.station_id, mv.evse_id)
        mv.evse_id,
        bool_or(mv.evse_id IS NOT NULL) OVER (PARTITION BY mv.station_id) AS station_has_evse_reading,
        CASE WHEN mv.unit = 'kW' THEN mv.value::numeric ELSE mv.value::numeric / 1000 END AS kw
      FROM meter_values mv
      INNER JOIN charging_stations cs ON cs.id = mv.station_id
      WHERE ${stationCondition}
        AND ${operatorStationSql('cs')}
        AND mv.measurand = 'Power.Active.Import'
        AND mv.phase IS NULL
        AND mv.timestamp >= now() - interval '${String(SITE_LIVE_DRAW_WINDOW_SECONDS)} seconds'
      ORDER BY mv.station_id, mv.evse_id, mv.timestamp DESC
    ) latest
    WHERE latest.evse_id IS NOT NULL OR NOT latest.station_has_evse_reading
  ), 0)`;
}
