// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';

/** How far back the station page looks for a fault. */
const LOOKBACK_DAYS = 30;
/** A cause belongs to a fault when both arrived within this time of each other. */
const CAUSE_WINDOW_MINUTES = 10;

/** The last fault of one EVSE, or of the station itself (EVSE 0). */
export interface StationFault {
  /** 0: the station itself. */
  evseId: number;
  /** The fault code as the station sent it (`HighTemperature`), null when it named none. */
  code: string | null;
  /** The station's own words, and for a measured value the value (`95.0`). */
  detail: string | null;
  /** What measured it (`TemperatureSensor`, OCPP 2.0.1 and 2.1), null when not named. */
  component: string | null;
  /** When the EVSE went to Faulted. */
  faultedAt: string;
}

interface FaultRow {
  evse_id: number;
  faulted_at: string;
  code: string | null;
  value: string | null;
  info: string | null;
  component: string | null;
}

/**
 * The last fault of the station and of each of its EVSEs in the last 30 days,
 * newest first, with the cause the station gave.
 *
 * OCPP 1.6 names the cause in the StatusNotification itself (`errorCode`,
 * `vendorErrorCode`, `info`). OCPP 2.0.1 and 2.1 have no error code there: the
 * station reports the cause in a NotifyEvent (an alert, or an item with a
 * `techCode`) around the time it goes to Faulted. Only what arrived close to
 * the fault counts, so an older or later alert is never named as its cause.
 * `since` hides what a site-restricted user may not see of a moved station.
 */
export async function readStationFaults(
  stationDbId: string,
  since: Date | null,
): Promise<StationFault[]> {
  const from = since ?? new Date(0);
  const rows = await client<FaultRow[]>`
    WITH faults AS (
      SELECT DISTINCT ON (evse_id) evse_id, timestamp, created_at
      FROM port_status_log
      WHERE station_id = ${stationDbId} AND new_status = 'faulted'
        AND created_at > now() - make_interval(days => ${LOOKBACK_DAYS})
        AND created_at >= ${from.toISOString()}::timestamptz
      ORDER BY evse_id, timestamp DESC, id DESC
    )
    SELECT f.evse_id, f.timestamp::text AS faulted_at,
      c.code, c.value, c.info, c.component
    FROM faults f
    LEFT JOIN LATERAL (
      SELECT * FROM (
        SELECT COALESCE(NULLIF(l.payload->>'vendorErrorCode', ''), l.payload->>'errorCode') AS code,
          NULL::text AS value, l.payload->>'info' AS info, NULL::text AS component, l.created_at
        FROM ocpp_message_logs l
        WHERE l.station_id = ${stationDbId} AND l.action = 'StatusNotification'
          AND l.direction = 'inbound' AND l.message_type = 2
          AND l.created_at BETWEEN f.created_at - make_interval(mins => ${CAUSE_WINDOW_MINUTES})
            AND f.created_at + make_interval(mins => ${CAUSE_WINDOW_MINUTES})
          AND l.payload->>'connectorId' = f.evse_id::text
          AND COALESCE(l.payload->>'errorCode', 'NoError') <> 'NoError'
        UNION ALL
        SELECT COALESCE(NULLIF(item->>'techCode', ''), item->'variable'->>'name'),
          item->>'actualValue', item->>'techInfo', item->'component'->>'name', e.created_at
        FROM station_events e
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(e.event_data) = 'array' THEN e.event_data ELSE '[]'::jsonb END
        ) item
        WHERE e.station_id = ${stationDbId}
          AND e.created_at BETWEEN f.created_at - make_interval(mins => ${CAUSE_WINDOW_MINUTES})
            AND f.created_at + make_interval(mins => ${CAUSE_WINDOW_MINUTES})
          AND COALESCE(item->'component'->'evse'->>'id', '0') = f.evse_id::text
          AND COALESCE(item->>'cleared', 'false') <> 'true'
          AND (item->>'trigger' = 'Alerting' OR NULLIF(item->>'techCode', '') IS NOT NULL)
      ) causes
      ORDER BY abs(extract(epoch FROM causes.created_at - f.created_at)) LIMIT 1
    ) c ON true
    ORDER BY f.timestamp DESC, f.evse_id`;
  return rows.map((row) => ({
    evseId: row.evse_id,
    code: row.code,
    detail: [row.value, row.info].filter((part) => part != null && part !== '').join(', ') || null,
    component: row.component,
    faultedAt: new Date(row.faulted_at).toISOString(),
  }));
}
