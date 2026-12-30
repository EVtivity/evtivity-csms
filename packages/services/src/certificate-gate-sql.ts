// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The gate (certificate-gate.ts) in the database: who is changing to its certificate now, who did
// not come back, and the one place that lets a charger through.

import type postgres from 'postgres';
import { NOT_BACK_AFTER_MS } from './certificate-install-step.js';
import {
  MISSING_AFTER_MS,
  SHORTER_WAIT_DAYS,
  controllerGate,
  outageGate,
} from './certificate-gate.js';
import type { AllChanging, GateClosed, GateFacts } from './certificate-gate.js';

type Sql = postgres.Sql | postgres.TransactionSql;

const OPEN = `i.state NOT IN ('done', 'failed', 'cancelled')`;

/** The run `i` was told to change (`InstallProgress.changing`) and has not ended. */
export const CHANGING = `(i.progress ? 'changing' AND ${OPEN})`;

/** Offline for this long in the middle of its change is not back. */
const GONE_FOR = `interval '${String(NOT_BACK_AFTER_MS / 60_000)} minutes'`;

/**
 * When the station `cs` left. Without the time (a station that was offline before it was recorded)
 * the last thing known about its run counts.
 */
const GONE_SINCE = `COALESCE(cs.disconnected_at, (i.progress ->> 'awaySince')::timestamptz, i.updated_at)`;

/** Not Back Online, as its run says, or as the connection says while no worker looks at the run. */
export const NOT_BACK = `(NOT cs.is_online AND (
  i.state = 'not_back' OR (${CHANGING} AND ${GONE_SINCE} <= now() - ${GONE_FOR})
))`;

/** An excused one that went before the operator said so. */
const EXCUSED = `(i.excused_at IS NOT NULL AND ${GONE_SINCE} <= i.excused_at)`;

/**
 * Its run has given up, whatever the reason, and the station is gone because of the change: it left
 * before the end of the run or within a day, or it may still switch to security profile 3 by
 * itself. A certificate that somebody revoked is no accident.
 */
const GAVE_UP = `(i.state = 'failed' AND NOT cs.is_online
  AND i.reason IS DISTINCT FROM 'certificate_revoked'
  AND (${GONE_SINCE} <= i.finished_at + interval '1 day'
    OR (cs.security_profile < 3 AND cs.pending_security_profile = 3)))`;

/**
 * Somebody has looked at it, or a later change of the same station counts instead: a click on that
 * station, not a run that a batch or a renewal opened, or blocking it.
 */
const LOOKED_AT = `(cs.onboarding_status = 'blocked' OR EXISTS (
  SELECT 1 FROM certificate_installs later
  WHERE later.station_id = i.station_id AND later.created_at > i.created_at
    AND (later.started_by = 'operator' OR later.progress ? 'changing')))`;

/** It holds the others back until an operator goes on without it, also after its run has ended. */
export const LOST = `((${NOT_BACK} OR ${GAVE_UP}) AND NOT ${LOOKED_AT} AND NOT ${EXCUSED})`;

/**
 * It holds a place. Not an excused one that is still gone, and not one that waits online for a car
 * or the servers and gave its place back (`InstallProgress.released`).
 */
const TAKES_A_PLACE = `(${CHANGING}
  AND CASE WHEN cs.is_online THEN NOT i.progress ? 'released' ELSE NOT ${EXCUSED} END)`;

/**
 * The runs the gate looks at, of the partial index `idx_certificate_installs_changing`. What an
 * operator started by a click neither passes the gate nor holds the others back.
 */
const COUNTED = `(i.progress ? 'changing' AND i.state NOT IN ('done', 'cancelled')
  AND i.started_by <> 'operator')`;

/**
 * The stations that hold others back until an operator has looked, as (run id, station_id, batch_id):
 * what a batch or a renewal lost holds all of them, a lost Local Controller the other controllers,
 * also when a click started its run.
 */
export const LOST_RUNS_SQL = `SELECT i.id, i.station_id, i.batch_id, cs.site_id,
    i.started_by = 'operator' AS only_controllers
  FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
  WHERE i.progress ? 'changing' AND i.state NOT IN ('done', 'cancelled')
    AND (i.started_by <> 'operator' OR cs.kind = 'local_controller') AND ${LOST}`;

/** Two stations of the same vendor, model and firmware behave alike. */
const SAME_MODEL = (a: string, b: string): string =>
  `(${a}.vendor_id, ${a}.model, ${a}.firmware_version) IS NOT DISTINCT FROM
   (${b}.vendor_id, ${b}.model, ${b}.firmware_version)`;

/**
 * Another one of the model of the run's station is changing in a batch that installs a root, and none
 * of them has come back from a restart with it: nobody follows until then (S11). One in service that
 * gave its place back, because a car plugged in, holds up nobody: it takes its turn again later.
 */
async function waitsForModel(sql: Sql, { batch_id, station_id }: GatedRun): Promise<boolean> {
  if (batch_id == null) return false;
  const [row] = await sql<{ waits: boolean }[]>`
    SELECT b.kind = 'server_root' AND bool_or(${sql.unsafe(CHANGING)}
               AND NOT (cs.is_online AND i.progress ? 'released')) IS TRUE
             AND bool_or(i.state = 'done' AND i.restart_sent_at IS NOT NULL) IS NOT TRUE AS waits
    FROM certificate_batches b
    JOIN certificate_installs i ON i.batch_id = b.id AND i.station_id <> ${station_id}
    JOIN charging_stations cs ON cs.id = i.station_id
    JOIN charging_stations own ON own.id = ${station_id} AND ${sql.unsafe(SAME_MODEL('own', 'cs'))}
    WHERE b.id = ${batch_id} GROUP BY b.id
  `;
  return row?.waits === true;
}

export interface GatedRun {
  kind: string;
  station_id: string;
  batch_id: string | null;
  started_by: string;
}

/** `AllChanging` of now, and the clock of the database. */
export async function readChanging(sql: Sql): Promise<{ all: AllChanging; now: Date }> {
  const [row] = await sql<
    {
      now: Date | string;
      changing: number;
      moving: number;
      missing: number;
      lost: number;
      lost_since: Date | string | null;
      returned: number;
      ending_soon: number;
      largest_group: number;
    }[]
  >`
    WITH counted AS (
      SELECT ${sql.unsafe(TAKES_A_PLACE)} AS changing, ${sql.unsafe(LOST)} AS lost,
             ${sql.unsafe(GONE_SINCE)} AS gone_since, cs.is_online AS online
      FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
      WHERE ${sql.unsafe(COUNTED)}
    ), total AS (
      SELECT count(*) FILTER (WHERE c.changing)::int AS changing,
             count(*) FILTER (WHERE c.changing AND NOT c.lost)::int AS moving,
             count(*) FILTER (WHERE c.changing AND NOT c.lost AND NOT c.online
               AND c.gone_since <= now() - make_interval(secs => ${MISSING_AFTER_MS / 1000}))::int
               AS missing,
             count(*) FILTER (WHERE c.lost)::int AS lost,
             max(c.gone_since) FILTER (WHERE c.lost) AS lost_since
      FROM counted c
    )
    SELECT now() AS now, t.*,
           -- Neither counts for anything while nobody is lost.
           CASE WHEN t.lost = 0 THEN 0 ELSE (
             SELECT count(*)::int FROM certificate_installs i
             WHERE i.state = 'done' AND i.started_by <> 'operator'
               AND i.finished_at > t.lost_since
               AND (i.progress ->> 'changing')::timestamptz > t.lost_since + ${sql.unsafe(GONE_FOR)}
           ) END AS returned,
           CASE WHEN t.lost = 0 THEN 0 ELSE (
             SELECT count(DISTINCT sc.station_id)::int FROM station_certificates sc
             JOIN charging_stations cs ON cs.id = sc.station_id
             WHERE sc.certificate_type = 'ChargingStationCertificate' AND sc.status = 'active'
               AND sc.authority_id IS NOT NULL AND sc.last_used_at IS NOT NULL
               AND sc.valid_to < now() + make_interval(days => ${SHORTER_WAIT_DAYS})
               AND cs.security_profile = 3 AND cs.onboarding_status <> 'blocked'
               AND NOT EXISTS (
                 SELECT 1 FROM station_certificates later
                 WHERE later.station_id = sc.station_id AND later.valid_to > sc.valid_to
                   AND later.certificate_type = sc.certificate_type AND later.last_used_at IS NOT NULL
               )
           ) END AS ending_soon,
           COALESCE((SELECT max(group_size) FROM certificate_batches WHERE status = 'running'), 0)
             AS largest_group
    FROM total t
  `;
  if (row == null) throw new Error('No row of an aggregate');
  return {
    now: new Date(row.now),
    all: {
      changing: row.changing,
      moving: row.moving,
      missing: row.missing,
      lost: row.lost,
      lostSince: row.lost_since == null ? null : new Date(row.lost_since),
      returned: row.returned,
      endingSoon: row.ending_soon,
      largestGroup: row.largest_group,
    },
  };
}

async function readBatch(sql: Sql, batchId: string): Promise<GateFacts['batch']> {
  const [row] = await sql<NonNullable<GateFacts['batch']>[]>`
    SELECT b.status = 'running' AS running,
           -- With a new root one at a time, until one has come back with it (S11).
           CASE WHEN b.kind = 'server_root' AND NOT EXISTS (
             SELECT 1 FROM certificate_installs d WHERE d.batch_id = b.id AND d.state = 'done'
           ) THEN 1 ELSE b.group_size END AS "groupSize",
           count(i.id) FILTER (WHERE ${sql.unsafe(TAKES_A_PLACE)})::int AS changing,
           count(i.id) FILTER (WHERE ${sql.unsafe(LOST)})::int AS lost
    FROM certificate_batches b
    LEFT JOIN certificate_installs i ON i.batch_id = b.id AND ${sql.unsafe(COUNTED)}
    LEFT JOIN charging_stations cs ON cs.id = i.station_id
    WHERE b.id = ${batchId} GROUP BY b.id
  `;
  // A batch that is gone starts nobody.
  return row ?? { running: false, groupSize: 0, changing: 0, lost: 0 };
}

/** The end of the certificate a station signs in with; null when it has none that is valid. */
async function certificateEnd(sql: Sql, stationId: string): Promise<Date | null> {
  const [row] = await sql<{ valid_to: Date | string | null }[]>`
    SELECT max(valid_to) AS valid_to FROM station_certificates
    WHERE station_id = ${stationId} AND certificate_type = 'ChargingStationCertificate'
      AND status = 'active' AND last_used_at IS NOT NULL
  `;
  return row?.valid_to == null ? null : new Date(row.valid_to);
}

/**
 * S17 (`controllerGate`), over every batch, renewal and click. A charger holds its controller only
 * while it is connected: one that is gone needs nothing of the controller, or may need it changed.
 */
async function controllerClosed(sql: Sql, run: GatedRun): Promise<GateClosed | null> {
  const [row] = await sql<{ now: Date | string; moving: boolean; lost: boolean }[]>`
    SELECT now() AS now,
           COALESCE(bool_or(${sql.unsafe(TAKES_A_PLACE)} AND NOT ${sql.unsafe(LOST)}
             AND (cs.kind = 'local_controller' OR cs.is_online)), false) AS moving,
           COALESCE(bool_or(cs.kind = 'local_controller' AND own.kind = 'local_controller'
             AND ${sql.unsafe(LOST)}), false) AS lost
    FROM charging_stations own
    JOIN certificate_installs i ON i.station_id <> own.id AND i.progress ? 'changing'
      AND i.state NOT IN ('done', 'cancelled')
    JOIN charging_stations cs ON cs.id = i.station_id
    WHERE own.id = ${run.station_id}
      AND CASE WHEN own.kind = 'local_controller'
        THEN cs.kind = 'local_controller' OR cs.local_controller_id = own.id
        ELSE cs.id = own.local_controller_id END
  `;
  if (row == null || (!row.moving && !row.lost)) return null;
  const certificateEnds =
    run.kind === 'renewal' ? await certificateEnd(sql, run.station_id) : undefined;
  const { moving, lost } = row;
  return controllerGate(
    { moving, lost, certificateEnds, startedBy: run.started_by },
    new Date(row.now),
  );
}

/** Why this run may not be told to change now; one a click started waits for a controller only. */
export async function closedGate(sql: Sql, run: GatedRun): Promise<GateClosed | null> {
  const byController = await controllerClosed(sql, run);
  if (byController != null) return byController;
  if (run.started_by === 'operator') return null;
  const { all, now } = await readChanging(sql);
  const batch = run.batch_id == null ? null : await readBatch(sql, run.batch_id);
  const certificateEnds = batch == null ? await certificateEnd(sql, run.station_id) : null;
  const closed = outageGate({ batch, certificateEnds, all }, now);
  return closed ?? ((await waitsForModel(sql, run)) ? 'too_many_changing' : null);
}

/**
 * Lets a run through the gate, or not. The caller stores `changing` in the same transaction: the
 * lock makes two workers that ask at the same moment count each other.
 */
export async function passGate(tx: postgres.TransactionSql, run: GatedRun): Promise<boolean> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('certificate-gate'))`;
  return (await closedGate(tx, run)) == null;
}
