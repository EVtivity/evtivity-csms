// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { jobQueue } from '@evtivity/lib/job-queues';
import { STATION_WATCH_JOB_OPTIONS, STATION_WATCH_QUEUE } from '@evtivity/lib/worker-queues';
import { availableEvseCountSql } from '@evtivity/lib/charger-status/sql';

// Station watch alerts ("notify me when free"). A station becomes free for a
// driver through many inputs (a connector status, an operator enable, a
// reconnect, a finished firmware install, an ended maintenance window or
// reservation), so the alert is level-triggered: every path that can free a
// station calls alertStationWatchersIfAvailable, which checks the shared driver
// availability rule, and the worker claims the watches only while the rule still
// holds. Claiming deletes the watches, so any number of signals sends one alert.

/** The BullMQ job name of one dispatch on the worker's station-watch queue. */
export const STATION_WATCH_JOB_NAME = 'station-watch-dispatch';

// The OCPP station id when the station has an active watch with a free EVSE by
// the shared driver availability rule, otherwise null. A watch of a unit counts
// only the EVSEs of that unit (a free EVSE of another unit does not fire it).
// The watch EXISTS comes first, so a station nobody watches costs one index
// lookup.
export async function findDueStationWatch(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<string | null> {
  const rows = await sql`
    SELECT cs.station_id FROM charging_stations cs
    WHERE cs.id = ${stationUuid}
      AND EXISTS (
        SELECT 1 FROM station_watches w
        WHERE w.station_id = cs.id AND w.expires_at > now()
          AND ${sql.unsafe(availableEvseCountSql('cs', 'w.unit_id'))} > 0
      )
  `;
  const row = rows[0] as { station_id: string } | undefined;
  return row?.station_id ?? null;
}

// Queues the station-watch dispatch when an alert is due: the API, OCPP server
// and worker add the job themselves, so the signal waits in Redis while no
// worker runs. No job id: several paths may signal one change, and the claim
// makes a duplicate job a no-op, while a fixed id would drop a later
// legitimate signal for the station. Returns whether it queued. Throws on a
// database or queue error; callers are fail-open.
export async function alertStationWatchersIfAvailable(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<boolean> {
  const stationId = await findDueStationWatch(sql, stationUuid);
  if (stationId == null) return false;
  await jobQueue(STATION_WATCH_QUEUE, STATION_WATCH_JOB_OPTIONS).add(STATION_WATCH_JOB_NAME, {
    stationId,
  });
  return true;
}

/** A claimed watch: the driver to alert and the unit it watched (null: the whole station). */
export interface ClaimedStationWatch {
  driverId: string;
  unitName: string | null;
}

// Claims (deletes and returns) the station's active watches that have a free
// EVSE by the shared rule: a station watch any EVSE of the station, a unit
// watch an EVSE of its unit. One statement, so two workers or two signals never
// alert a driver twice, and a stale signal for a station that is no longer free
// alerts nobody and keeps the watches.
export async function claimStationWatches(
  sql: postgres.Sql,
  stationOcppId: string,
): Promise<ClaimedStationWatch[]> {
  const rows = await sql`
    WITH claimed AS (
      DELETE FROM station_watches w
      USING charging_stations cs
      WHERE w.station_id = cs.id
        AND cs.station_id = ${stationOcppId}
        AND w.expires_at > now()
        AND ${sql.unsafe(availableEvseCountSql('cs', 'w.unit_id'))} > 0
      RETURNING w.driver_id, w.unit_id
    )
    -- A driver watching the station and one of its units gets one alert,
    -- naming the unit.
    SELECT DISTINCT ON (c.driver_id) c.driver_id, u.name AS unit_name
    FROM claimed c LEFT JOIN station_units u ON u.id = c.unit_id
    ORDER BY c.driver_id, u.name NULLS LAST
  `;
  return (rows as unknown as Array<{ driver_id: string; unit_name: string | null }>).map((r) => ({
    driverId: r.driver_id,
    unitName: r.unit_name,
  }));
}
