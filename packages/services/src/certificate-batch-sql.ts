// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What SQL reads from the runs of a certificate batch: the one place that says where a charger of a
// batch stands. The page, its counts and filter, the step to the next group and the claim of due
// runs all use it.

import type postgres from 'postgres';
import { CHANGING, LOST, NOT_BACK } from './certificate-gate-sql.js';

/** An offline charger leaves its group after this long: a short disconnect says nothing. */
const LEAVES_GROUP_AFTER = `interval '5 minutes'`;

/** The `BatchRunResult` of the run `i` of the station `cs` in the batch `b`. */
export const BATCH_RUN_RESULT_SQL = `CASE
  WHEN i.state IN ('done', 'failed', 'cancelled') THEN i.state::text
  WHEN ${NOT_BACK} THEN 'not_back'
  WHEN cs.is_online AND i.reason = 'waiting_for_car' THEN 'waiting_for_car'
  -- In the middle of its change it is no "starts when it is back".
  WHEN NOT cs.is_online AND NOT ${CHANGING} AND i.group_number <= b.current_group THEN 'offline'
  WHEN i.state = 'queued' THEN 'not_started'
  ELSE 'installing'
END`;

/** `BatchRunFacts.offline` of the same rows. */
export const BATCH_RUN_OFFLINE_SQL = `CASE
  WHEN cs.is_online OR ${CHANGING} OR i.state IN ('done', 'failed', 'cancelled') THEN NULL
  WHEN cs.disconnected_at > now() - ${LEAVES_GROUP_AFTER} THEN 'recent'
  WHEN cs.disconnected_at >= b.created_at THEN 'dropped'
  ELSE 'before'
END`;

/**
 * The batches whose next chargers may be prepared, as (id, current_group): running, and none of its
 * chargers is gone. The batch job stops a batch with one a moment later; this closes the gap.
 */
export const openBatches = (sql: postgres.Sql | postgres.TransactionSql) => sql`
  SELECT b.id, b.current_group FROM certificate_batches b
  WHERE b.status = 'running' AND NOT EXISTS (
    SELECT 1 FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
    WHERE i.batch_id = b.id AND i.progress ? 'changing' AND ${sql.unsafe(LOST)}
  )
`;
