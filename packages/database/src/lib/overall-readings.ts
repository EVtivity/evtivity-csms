// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { db } from '../config.js';
import { toDate } from './raw-timestamp.js';

/** Readings that count: the overall one or a single line, at the outlet for power, energy and current. */
const usable = (alias: string): SQL =>
  sql.raw(`(${alias}.phase IS NULL OR ${alias}.phase IN ('L1', 'L2', 'L3', 'L1-N', 'L2-N', 'L3-N'))
    AND (${alias}.location IS NULL OR ${alias}.location = 'Outlet'
      OR ${alias}.measurand !~ '^(Power|Energy|Current)\\.')`);

/**
 * The overall value of a measurand for readers of stored meter values, the SQL
 * form of `overallValue` (`ocpp/src/server/meter-units.ts`): the reading
 * without a phase when the EVSE has one at that time, else the sum of its
 * lines (L1 or L1-N, and so on; never line-to-line or neutral). One place:
 * a reader that filters `phase IS NULL` itself shows nothing for a station
 * that reports per phase only.
 *
 * Rows: station_id, evse_id, session_id, at, value, unit. `perMinute` averages
 * the readings of a minute first. kW and kWh come out as W and Wh. `where` is
 * a condition on `mv` (meter_values); it names the session or the stations.
 */
export function overallReadingsSql(options: {
  measurand: string;
  where: SQL;
  perMinute?: boolean;
}): SQL {
  const { measurand, where, perMinute = false } = options;
  const at = perMinute ? sql`date_trunc('minute', mv.timestamp)` : sql`mv.timestamp`;
  return sql`
    SELECT station_id, evse_id, session_id, at,
      coalesce(max(value) FILTER (WHERE line = 'all'), sum(value) FILTER (WHERE line <> 'all')) AS value,
      max(unit) AS unit
    FROM (
      SELECT mv.station_id, mv.evse_id, mv.session_id, ${at} AS at,
        CASE WHEN mv.phase IS NULL THEN 'all' ELSE left(mv.phase, 2) END AS line,
        avg(CASE WHEN mv.unit IN ('kW', 'kWh') THEN mv.value * 1000 ELSE mv.value END) AS value,
        max(CASE mv.unit WHEN 'kW' THEN 'W' WHEN 'kWh' THEN 'Wh' ELSE mv.unit END) AS unit
      FROM meter_values mv
      WHERE mv.measurand = ${measurand}
        AND ${usable('mv')}
        AND ${where}
      GROUP BY 1, 2, 3, 4, 5
    ) lines
    GROUP BY 1, 2, 3, 4`;
}

const POWER = 'Power.Active.Import';

/** The active power a session draws, W, at each of its readings. */
export async function sessionPowerReadings(
  sessionId: string,
): Promise<{ timestamp: Date; powerW: number }[]> {
  const rows = (await db.execute(sql`
    SELECT at, value::float8 AS value
    FROM (${overallReadingsSql({ measurand: POWER, where: sql`mv.session_id = ${sessionId}` })}) o
    ORDER BY at
  `)) as unknown as { at: Date | string; value: number }[];
  return rows.map((row) => ({ timestamp: toDate(row.at), powerW: row.value }));
}

/** The latest active power of a session in W, null without a reading. */
export async function latestSessionPowerW(sessionId: string): Promise<number | null> {
  const where = sql`mv.session_id = ${sessionId} AND mv.timestamp = (
    SELECT max(l.timestamp) FROM meter_values l
    WHERE l.session_id = ${sessionId} AND l.measurand = ${POWER} AND ${usable('l')})`;
  const rows = (await db.execute(sql`
    SELECT value::float8 AS value FROM (${overallReadingsSql({ measurand: POWER, where })}) o
    LIMIT 1
  `)) as unknown as { value: number }[];
  return rows[0]?.value ?? null;
}
