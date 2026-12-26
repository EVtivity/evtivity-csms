// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The status history of the demo stations before the seed ran. The demo fault
// rows lie hours back, and the uptime counts a port from where the status log
// begins (`port-outages.ts`), so without a history every other demo port was
// down from the first fault until the simulator connected: 6 percent uptime
// beside 97 percent online on a fresh demo.

import type postgres from 'postgres';
import type { DemoFeatureContext } from './seed-demo-features.js';
import { isDemoCssStationId } from './seed-demo-css-supply.js';

/** One day more than the 30 days the Dashboard uptime reads. */
const HISTORY_DAYS = 31;

/**
 * One row per connector of a demo station the simulator runs: available since
 * `HISTORY_DAYS` ago. A demo station without a running simulator gets none, it
 * is offline. Rerun-safe: a connector with a row that old keeps its history.
 * Returns the rows written.
 */
export async function seedDemoStatusHistory(
  sql: postgres.Sql,
  ctx: Pick<DemoFeatureContext, 'now'>,
): Promise<number> {
  const since = new Date(ctx.now.getTime() - HISTORY_DAYS * 86_400_000);
  const stations = await sql<Array<{ id: string; station_id: string }>>`
    SELECT st.id, st.station_id
    FROM charging_stations st JOIN css_stations cs ON cs.station_id = st.station_id
    WHERE cs.enabled AND NOT st.is_conformance
  `;
  const ids = stations.filter((s) => isDemoCssStationId(s.station_id)).map((s) => s.id);
  if (ids.length === 0) return 0;
  const written = await sql`
    INSERT INTO port_status_log
      (station_id, evse_id, connector_id, previous_status, new_status, timestamp, created_at)
    SELECT e.station_id, e.evse_id, c.connector_id, 'available', 'available', ${since}, ${since}
    FROM evses e JOIN connectors c ON c.evse_id = e.id
    WHERE e.station_id = ANY(${ids})
      AND NOT EXISTS (
        SELECT 1 FROM port_status_log l
        WHERE l.station_id = e.station_id AND l.evse_id = e.evse_id
          AND l.connector_id = c.connector_id AND l.timestamp <= ${new Date(since.getTime() + 86_400_000)}
      )
  `;
  return written.count;
}
