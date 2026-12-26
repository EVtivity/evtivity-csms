// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import {
  db,
  operatorStationSql,
  overallReadingsSql,
  toDate,
  type RawTimestamp,
} from '@evtivity/database';

/** The longest time between two readings of a session that the first one stands for. */
const MAX_READING_INTERVAL = '15 minutes';

/**
 * One measurand per minute, of a site's stations (conformance test stations left
 * out) or of one station, with `where` a condition on `mv`, as the power charts
 * draw it: one overall value per EVSE and minute (`overallReadingsSql`), then the
 * EVSEs and stations added. A value stands until the next reading of the same
 * session, at most 15 minutes, so a station that reports every 5 minutes does not
 * drop out of the total in between. A reading without an EVSE is the station total,
 * counted only in a minute without EVSE readings.
 */
export async function meterMinuteSeries(
  measurand: string,
  of: ({ siteId: string } | { stationId: string }) & { where?: SQL | undefined },
  since: Date,
): Promise<{
  measurand: string;
  unit: string | null;
  values: { timestamp: Date; value: string }[];
}> {
  const scope =
    'siteId' in of
      ? sql`mv.station_id IN (SELECT cs.id FROM charging_stations cs
          WHERE cs.site_id = ${of.siteId} AND ${sql.raw(operatorStationSql('cs'))}) AND ${of.where ?? sql`true`}`
      : sql`mv.station_id = ${of.stationId} AND ${of.where ?? sql`true`}`;
  const perMinute = overallReadingsSql({
    measurand,
    where: sql`${scope} AND mv.timestamp >= ${since.toISOString()}::timestamptz`,
    perMinute: true,
  });
  const rows = (await db.execute(sql`
    SELECT minute, sum(value)::text AS value, max(unit) AS unit
    FROM (
      SELECT station_id, evse_id, minute, avg(value) AS value, max(unit) AS unit,
        bool_or(evse_id IS NOT NULL) OVER (PARTITION BY station_id, minute) AS has_evse
      FROM (
        SELECT o.*, lead(at) OVER (
          PARTITION BY station_id, evse_id, session_id ORDER BY at
        ) AS next_at
        FROM (${perMinute}) o
      ) readings
      CROSS JOIN LATERAL generate_series(
        at,
        CASE WHEN next_at <= at + ${MAX_READING_INTERVAL}::interval
          THEN next_at - interval '1 minute' ELSE at END,
        interval '1 minute'
      ) AS minute
      GROUP BY station_id, evse_id, minute
    ) per_evse
    WHERE evse_id IS NOT NULL OR NOT has_evse
    GROUP BY minute
    ORDER BY minute
  `)) as unknown as { minute: RawTimestamp; value: string; unit: string | null }[];
  return {
    measurand,
    unit: rows[0]?.unit ?? null,
    values: rows.flatMap((r) =>
      r.minute == null ? [] : [{ timestamp: toDate(r.minute), value: r.value }],
    ),
  };
}
