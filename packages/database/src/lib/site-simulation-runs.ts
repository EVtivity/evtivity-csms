// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The only writer of `site_simulation_runs` (owner decisions 2026-12-02). The
// simulator only reads the rows; a run is live while it is running and its end
// time is ahead (database clock).

import type postgres from 'postgres';
import { generateId } from '@evtivity/lib';
import { pgErrorCode, PG_UNIQUE_VIOLATION } from './pg-errors.js';
import { toIsoOrNull, type RawTimestamp } from './raw-timestamp.js';

export const SITE_SIMULATION_MAX_CARS = 500;
export const SITE_SIMULATION_MIN_MINUTES = 15;
export const SITE_SIMULATION_MAX_MINUTES = 24 * 60;

export type SiteSimulationStatus = 'running' | 'stopped' | 'finished';

export interface SiteSimulationRun {
  id: string;
  siteId: string;
  status: SiteSimulationStatus;
  cars: number;
  /** The driver whose RFID cards the run's cars charge with; null once that driver is deleted. */
  driverId: string | null;
  startsAt: string;
  endsAt: string;
  startedByUserId: string | null;
  stoppedAt: string | null;
  stoppedByUserId: string | null;
}

interface RunRow {
  id: string;
  site_id: string;
  status: SiteSimulationStatus;
  cars: number;
  driver_id: string | null;
  starts_at: RawTimestamp;
  ends_at: RawTimestamp;
  started_by_user_id: string | null;
  stopped_at: RawTimestamp | null;
  stopped_by_user_id: string | null;
}

function runOf(row: RunRow): SiteSimulationRun {
  return {
    id: row.id,
    siteId: row.site_id,
    status: row.status,
    cars: row.cars,
    driverId: row.driver_id,
    startsAt: toIsoOrNull(row.starts_at) ?? '',
    endsAt: toIsoOrNull(row.ends_at) ?? '',
    startedByUserId: row.started_by_user_id,
    stoppedAt: toIsoOrNull(row.stopped_at),
    stoppedByUserId: row.stopped_by_user_id,
  };
}

/** Marks every running run whose end time has passed finished; returns how many. */
export async function finishExpiredSiteSimulationRuns(
  sql: postgres.Sql,
  siteId?: string,
): Promise<number> {
  const rows = await sql`
    UPDATE site_simulation_runs SET status = 'finished', updated_at = now()
    WHERE status = 'running' AND ends_at <= now()
      ${siteId != null ? sql`AND site_id = ${siteId}` : sql``}
    RETURNING id`;
  return rows.length;
}

/** The site's running run (an expired one is finished first), or null. */
export async function currentSiteSimulationRun(
  sql: postgres.Sql,
  siteId: string,
): Promise<SiteSimulationRun | null> {
  await finishExpiredSiteSimulationRuns(sql, siteId);
  const [row] = await sql<RunRow[]>`
    SELECT id, site_id, status, cars, starts_at, ends_at, driver_id, started_by_user_id, stopped_at,
      stopped_by_user_id
    FROM site_simulation_runs
    WHERE site_id = ${siteId} AND status = 'running'`;
  return row != null ? runOf(row) : null;
}

export type StartSiteSimulationResult =
  | { started: true; run: SiteSimulationRun }
  | { started: false; reason: 'running'; run: SiteSimulationRun | null };

/**
 * Starts a run of `cars` cars for `minutes` minutes, charging with the cards of `driverId`. A site with a running run
 * is refused (the partial unique index decides, so two starts at once never
 * both win).
 */
export async function startSiteSimulationRun(
  sql: postgres.Sql,
  input: {
    siteId: string;
    cars: number;
    minutes: number;
    driverId: string;
    userId: string | null;
  },
): Promise<StartSiteSimulationResult> {
  if (!Number.isInteger(input.cars) || input.cars < 1 || input.cars > SITE_SIMULATION_MAX_CARS) {
    throw new RangeError(`cars must be 1 to ${String(SITE_SIMULATION_MAX_CARS)}`);
  }
  if (
    !Number.isInteger(input.minutes) ||
    input.minutes < SITE_SIMULATION_MIN_MINUTES ||
    input.minutes > SITE_SIMULATION_MAX_MINUTES
  ) {
    throw new RangeError('minutes out of range');
  }
  await finishExpiredSiteSimulationRuns(sql, input.siteId);
  try {
    const [row] = await sql<RunRow[]>`
      INSERT INTO site_simulation_runs
        (id, site_id, cars, driver_id, starts_at, ends_at, started_by_user_id)
      VALUES (${generateId('siteSimulationRun')}, ${input.siteId}, ${input.cars}, ${input.driverId},
        now(), now() + make_interval(mins => ${input.minutes}), ${input.userId})
      RETURNING id, site_id, status, cars, starts_at, ends_at, driver_id, started_by_user_id, stopped_at,
        stopped_by_user_id`;
    if (row == null) throw new Error('site simulation run insert returned no row');
    return { started: true, run: runOf(row) };
  } catch (err: unknown) {
    if (pgErrorCode(err) !== PG_UNIQUE_VIOLATION) throw err;
    return {
      started: false,
      reason: 'running',
      run: await currentSiteSimulationRun(sql, input.siteId),
    };
  }
}

/** Stops the site's running run; null when none runs (a stop is idempotent). */
export async function stopSiteSimulationRun(
  sql: postgres.Sql,
  input: { siteId: string; userId: string | null },
): Promise<SiteSimulationRun | null> {
  const [row] = await sql<RunRow[]>`
    UPDATE site_simulation_runs
    SET status = 'stopped', stopped_at = now(), stopped_by_user_id = ${input.userId},
      updated_at = now()
    WHERE site_id = ${input.siteId} AND status = 'running'
    RETURNING id, site_id, status, cars, starts_at, ends_at, driver_id, started_by_user_id, stopped_at,
      stopped_by_user_id`;
  return row != null ? runOf(row) : null;
}

/**
 * Stops every running run (a payment setting that can move real money was
 * saved); returns the runs it stopped.
 */
export async function stopAllRunningSiteSimulationRuns(
  sql: postgres.Sql,
): Promise<SiteSimulationRun[]> {
  const rows = await sql<RunRow[]>`
    UPDATE site_simulation_runs
    SET status = 'stopped', stopped_at = now(), stopped_by_user_id = NULL, updated_at = now()
    WHERE status = 'running'
    RETURNING id, site_id, status, cars, starts_at, ends_at, driver_id, started_by_user_id, stopped_at,
      stopped_by_user_id`;
  return rows.map(runOf);
}
