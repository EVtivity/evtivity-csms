// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { resolveStationSim, type StationSim } from './boot-sim.js';
import { stationSimOverride } from './lib/config.js';
import { logger } from './lib/logger.js';

/**
 * The SIM a simulated station reports, read right before it starts: the
 * CSS_STATION_SIMS entry, else the station's open SIM attachment and its stored
 * ICCID and IMSI. A failed read falls back to the stored values of the sync's
 * row, so the station still starts.
 */
export async function readStationSim(
  sql: postgres.Sql,
  stationId: string,
  cycleRow: { iccid: string | null; imsi: string | null },
): Promise<StationSim> {
  const override = stationSimOverride(stationId);
  if (override != null) return resolveStationSim({ override, stored: cycleRow });
  try {
    const [row] = await sql<
      Array<{
        iccid: string | null;
        imsi: string | null;
        attached_iccid: string | null;
        attached_imsi: string | null;
      }>
    >`
      SELECT cs.iccid, cs.imsi, sim.iccid AS attached_iccid, sim.imsi AS attached_imsi
      FROM charging_stations cs
      LEFT JOIN sim_attachments sa ON sa.station_id = cs.id AND sa.detached_at IS NULL
      LEFT JOIN sims sim ON sim.id = sa.sim_id
      WHERE cs.station_id = ${stationId}
    `;
    if (row == null) return resolveStationSim({ stored: cycleRow });
    return resolveStationSim({
      attached:
        row.attached_iccid != null ? { iccid: row.attached_iccid, imsi: row.attached_imsi } : null,
      stored: { iccid: row.iccid, imsi: row.imsi },
    });
  } catch (err: unknown) {
    logger.warn(
      { err, stationId },
      'Station SIM read failed, reporting the ICCID and IMSI read at the start of the sync',
    );
    return resolveStationSim({ stored: cycleRow });
  }
}
