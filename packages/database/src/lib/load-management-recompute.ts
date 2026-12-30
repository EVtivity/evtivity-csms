// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { jobQueue } from '@evtivity/lib/job-queues';
import {
  LOAD_MANAGEMENT_QUEUE,
  LOAD_MANAGEMENT_RECOMPUTE_DEBOUNCE_MS,
  LOAD_MANAGEMENT_RECOMPUTE_JOB_NAME,
  LOAD_MANAGEMENT_RECOMPUTE_JOB_OPTIONS,
  loadManagementEventJobId,
} from '@evtivity/lib/worker-queues';

/** What an event names: a station (database id or OCPP identity) or a site. */
export type LoadManagementRecomputeTarget =
  | { stationUuid: string }
  | { stationOcppId: string }
  | { stationOcppIds: readonly string[] }
  | { siteId: string };

/**
 * Asks the worker to compute a site's allocation again soon, instead of at the
 * next periodic cycle: `storeLoadManagementRecompute`, then
 * `addLoadManagementRecomputeJobs`. Returns the sites asked. Throws; callers
 * are fail-open.
 */
export async function requestLoadManagementRecompute(
  sql: postgres.Sql,
  target: LoadManagementRecomputeTarget,
  trigger: string,
): Promise<string[]> {
  const siteIds = await storeLoadManagementRecompute(sql, target);
  await addLoadManagementRecomputeJobs(siteIds, trigger);
  return siteIds;
}

/**
 * Stores `recompute_requested_at`, so a cycle that is already running sees it
 * and runs once more. Only for a site with load management on, and for a
 * station only while it is on a circuit. One statement, which may wait for the
 * site row. Returns the sites asked.
 */
export async function storeLoadManagementRecompute(
  sql: postgres.Sql | postgres.TransactionSql,
  target: LoadManagementRecomputeTarget,
): Promise<string[]> {
  const rows =
    'siteId' in target
      ? await sql<{ site_id: string }[]>`
          UPDATE site_load_management
          SET recompute_requested_at = now()
          WHERE site_id = ${target.siteId} AND is_enabled = true
          RETURNING site_id
        `
      : await sql<{ site_id: string }[]>`
          UPDATE site_load_management slm
          SET recompute_requested_at = now()
          FROM charging_stations cs
          WHERE ${
            'stationUuid' in target
              ? sql`cs.id = ${target.stationUuid}`
              : sql`cs.station_id = ANY(${
                  'stationOcppId' in target ? [target.stationOcppId] : [...target.stationOcppIds]
                })`
          }
            AND cs.circuit_id IS NOT NULL
            AND slm.site_id = cs.site_id
            AND slm.is_enabled = true
          RETURNING slm.site_id
        `;
  return rows.map((r) => r.site_id);
}

/**
 * Adds the debounced event job of each site: one job id per site, so a burst of
 * events is one job.
 */
export async function addLoadManagementRecomputeJobs(
  siteIds: readonly string[],
  trigger: string,
): Promise<void> {
  if (siteIds.length === 0) return;
  const queue = jobQueue(LOAD_MANAGEMENT_QUEUE, LOAD_MANAGEMENT_RECOMPUTE_JOB_OPTIONS);
  await Promise.all(
    siteIds.map((siteId) =>
      queue.add(
        LOAD_MANAGEMENT_RECOMPUTE_JOB_NAME,
        { siteId, trigger },
        { jobId: loadManagementEventJobId(siteId), delay: LOAD_MANAGEMENT_RECOMPUTE_DEBOUNCE_MS },
      ),
    ),
  );
}

/**
 * Records that a run found the site's cycle running and computed nothing: the
 * running cycle sees it after it ends (`recomputeRequestedSince`) and queues
 * one follow-up, so a busy run neither waits for the lock nor queues a job.
 */
export async function markLoadManagementRecomputeRequested(
  sql: postgres.Sql,
  siteId: string,
): Promise<void> {
  await sql`
    UPDATE site_load_management SET recompute_requested_at = now()
    WHERE site_id = ${siteId} AND is_enabled = true
  `;
}

/** The database time a cycle starts at, as postgres text (compared in SQL only). */
export async function loadManagementCycleStart(sql: postgres.Sql): Promise<string> {
  const rows = await sql<{ at: string }[]>`SELECT now()::text AS at`;
  return rows[0]?.at ?? new Date().toISOString();
}

/**
 * Whether an event asked for a recompute of the site after `since` (from
 * `loadManagementCycleStart`, the database clock): the cycle then queues one
 * more run, so an event that landed while it ran is never lost.
 */
export async function recomputeRequestedSince(
  sql: postgres.Sql,
  siteId: string,
  since: string,
): Promise<boolean> {
  const rows = await sql<{ requested: boolean }[]>`
    SELECT recompute_requested_at >= ${since}::timestamptz AS requested
    FROM site_load_management
    WHERE site_id = ${siteId} AND is_enabled = true
  `;
  return rows[0]?.requested === true;
}
