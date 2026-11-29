// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/**
 * Marks the station's latest applied Charging Limit Check out of date after a
 * firmware change, so the method it confirmed is checked again. Returns
 * whether a check was marked.
 */
export async function markStationLimitChecksOutOfDate(
  sql: postgres.Sql,
  stationId: string,
): Promise<boolean> {
  const rows = await sql`
    UPDATE station_limit_checks SET out_of_date_at = now(), updated_at = now()
    WHERE id = (
      SELECT id FROM station_limit_checks
      WHERE station_id = ${stationId} AND applied_method IS NOT NULL
      ORDER BY applied_at DESC, id DESC LIMIT 1
    ) AND out_of_date_at IS NULL
    RETURNING id`;
  return rows.length > 0;
}
