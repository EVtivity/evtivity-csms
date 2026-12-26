// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { PORT_OUTAGE_RETENTION_DAYS } from '@evtivity/lib/data-retention';

const DOWN = sql.raw(`('faulted', 'unavailable')`);

/**
 * Prunes port_status_log so that no outage is lost (services port-outages.ts reads the same
 * outages before and after). Per connector, of the rows older than:
 *
 * - `retentionDays`: a status that follows another working status goes, as it neither begins
 *   nor ends an outage. The status before is read from the row before it, never from
 *   `previous_status`: a transaction can change a connector's status without a row here, so
 *   the row that ends an outage does not always name the outage.
 * - PORT_OUTAGE_RETENTION_DAYS (or `retentionDays` when longer): every row goes.
 *
 * The newest row older than each limit always stays: it says how the connector was from
 * there on. One station and at most `batchSize` rows per statement, so no lock is long.
 * An error is logged and the rest waits for the next run. Returns the deleted rows.
 */
export async function prunePortStatusLog(args: {
  retentionDays: number;
  batchSize?: number;
  log: Logger;
}): Promise<number> {
  const { retentionDays, log } = args;
  const batchSize = args.batchSize ?? 5000;
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const outageDays = Math.max(retentionDays, PORT_OUTAGE_RETENTION_DAYS);
  const before = (days: number) => sql`now() - (${days} || ' days')::interval`;
  let total = 0;

  try {
    const stations = (await db.execute(sql`
      SELECT DISTINCT station_id FROM port_status_log WHERE created_at < ${before(retentionDays)}
    `)) as unknown as { station_id: string }[];
    for (const { station_id: stationId } of stations) {
      let deleted: number;
      do {
        // ARRAY: the rows to delete are read once, whatever the planner expects of the table.
        const res = await db.execute(sql`
          DELETE FROM port_status_log WHERE id = ANY (ARRAY(
            SELECT id FROM (
              SELECT id, new_status, LAG(new_status) OVER w AS status_before,
                LEAD(created_at) OVER w AS next_created_at
              FROM port_status_log
              WHERE station_id = ${stationId} AND created_at < ${before(retentionDays)}
              WINDOW w AS (
                PARTITION BY evse_id, COALESCE(connector_id, 0) ORDER BY timestamp, id
              )
            ) r
            WHERE next_created_at < ${before(outageDays)}
              OR (next_created_at IS NOT NULL
                AND new_status NOT IN ${DOWN} AND status_before NOT IN ${DOWN})
            LIMIT ${batchSize}
          ))
        `);
        deleted = res.count;
        total += deleted;
      } while (deleted >= batchSize);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn({ table: 'port_status_log', err: msg }, 'prunePortStatusLog: prune failed');
  }
  return total;
}
