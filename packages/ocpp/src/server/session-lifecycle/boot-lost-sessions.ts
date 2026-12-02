// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** The stopped reason of a session the station lost at a reboot. */
export const BOOT_LOST_END_REASON = 'PowerLoss';

/**
 * How long after the station reported the session's connector Available the
 * CSMS waits before it ends the session: a queued StopTransaction, Ended or
 * meter reading of the station arriving meanwhile always wins.
 */
export const BOOT_LOST_GRACE_SECONDS = 120;

/**
 * OCPP 1.6 connector statuses that say a transaction runs on the connector.
 * Preparing and Finishing mean there is none, and OCPP 2.x Occupied says
 * nothing about it (its TransactionEvents decide).
 */
export const BOOT_TRANSACTION_RUNNING_STATUSES: ReadonlySet<string> = new Set([
  'charging',
  'suspended_ev',
  'suspended_evse',
]);

/** A connector of a station, as a status report names it. */
export interface BootCheckConnector {
  stationUuid: string;
  evseUuid: string;
  /** The connector number the station reported. */
  connectorId: number;
}

/**
 * Seconds between the handler receiving the boot and now, both on this
 * process's clock, so subtracting them from the database clock gives the boot
 * in database time whatever the skew between the two clocks. Never negative.
 */
export function bootElapsedSeconds(receivedAt: Date | undefined, nowMs: number): number {
  if (receivedAt == null) return 0;
  const elapsed = (nowMs - receivedAt.getTime()) / 1000;
  return Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0;
}

/**
 * Marks every active session of a station that just booted (BootNotification
 * Accepted) with the boot time in database time, and drops any wait an earlier
 * boot started. Returns how many.
 */
export async function markSessionsForBootCheck(
  sql: postgres.Sql,
  stationUuid: string,
  receivedAt: Date | undefined,
  nowMs: number = Date.now(),
): Promise<number> {
  const elapsed = bootElapsedSeconds(receivedAt, nowMs);
  const rows = await sql`
    UPDATE charging_sessions
    SET boot_check_at = now() - make_interval(secs => ${elapsed}::double precision),
        boot_available_at = NULL
    WHERE station_id = ${stationUuid} AND status = 'active' AND transaction_id IS NOT NULL
      AND end_request_reason IS NULL
    RETURNING id
  `;
  return rows.length;
}

/**
 * The station reported the connector Available after a boot: each marked
 * session on that connector the station said nothing of since the boot starts
 * its wait (no transaction event and no meter value since the boot). A session
 * stored without a connector matches only when its EVSE has one connector. A
 * repeated report never moves the wait. Returns the session ids.
 */
export async function startBootLostWait(
  sql: postgres.Sql,
  target: BootCheckConnector,
): Promise<string[]> {
  const rows = await sql`
    UPDATE charging_sessions cs
    SET boot_available_at = now()
    WHERE cs.station_id = ${target.stationUuid} AND cs.evse_id = ${target.evseUuid}
      AND (
        cs.connector_id = (
          SELECT c.id FROM connectors c
          WHERE c.evse_id = ${target.evseUuid} AND c.connector_id = ${target.connectorId}
        )
        OR (cs.connector_id IS NULL
          AND (SELECT count(*) FROM connectors c WHERE c.evse_id = ${target.evseUuid}) = 1)
      )
      AND cs.status = 'active' AND cs.transaction_id IS NOT NULL
      AND cs.end_request_reason IS NULL
      AND cs.boot_check_at IS NOT NULL AND cs.boot_available_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM transaction_events te
        WHERE te.session_id = cs.id AND te.created_at >= cs.boot_check_at
      )
      AND NOT EXISTS (
        SELECT 1 FROM meter_values mv
        WHERE mv.session_id = cs.id AND mv.created_at >= cs.boot_check_at
      )
    RETURNING cs.id
  `;
  return rows.map((row) => row['id'] as string);
}

/** A 1.6 running status of the connector: its session's transaction goes on. */
export async function clearBootCheck(sql: postgres.Sql, target: BootCheckConnector): Promise<void> {
  await sql`
    UPDATE charging_sessions cs
    SET boot_check_at = NULL, boot_available_at = NULL
    WHERE cs.station_id = ${target.stationUuid} AND cs.evse_id = ${target.evseUuid}
      AND (
        cs.connector_id = (
          SELECT c.id FROM connectors c
          WHERE c.evse_id = ${target.evseUuid} AND c.connector_id = ${target.connectorId}
        )
        OR (cs.connector_id IS NULL
          AND (SELECT count(*) FROM connectors c WHERE c.evse_id = ${target.evseUuid}) = 1)
      )
      AND cs.status = 'active' AND cs.boot_check_at IS NOT NULL
  `;
}

/** What one claim run decided. */
export interface BootLostClaim {
  /** Sessions now holding the PowerLoss end request. */
  claimed: string[];
  /** Waiting sessions the station reported since the boot: both marks cleared. */
  kept: string[];
}

/**
 * The one decision, run by the session end sweep. A waiting session the
 * station reported since the boot keeps running. One past the wait with no
 * report gets the PowerLoss end request in the statement that clears its
 * marks, so two pods claim it once and the end request sweep ends it.
 */
export async function claimSessionsLostAtBoot(
  sql: postgres.Sql,
  graceSeconds: number = BOOT_LOST_GRACE_SECONDS,
): Promise<BootLostClaim> {
  const claimed = await sql`
    UPDATE charging_sessions cs
    SET boot_check_at = NULL, boot_available_at = NULL,
        end_request_reason = ${BOOT_LOST_END_REASON}
    WHERE cs.status = 'active' AND cs.transaction_id IS NOT NULL
      AND cs.end_request_reason IS NULL AND cs.boot_check_at IS NOT NULL
      AND cs.boot_available_at <= now() - make_interval(secs => ${graceSeconds})
      AND NOT EXISTS (
        SELECT 1 FROM transaction_events te
        WHERE te.session_id = cs.id AND te.created_at >= cs.boot_check_at
      )
      AND NOT EXISTS (
        SELECT 1 FROM meter_values mv
        WHERE mv.session_id = cs.id AND mv.created_at >= cs.boot_check_at
      )
    RETURNING cs.id
  `;
  const kept = await sql`
    UPDATE charging_sessions cs
    SET boot_check_at = NULL, boot_available_at = NULL
    WHERE cs.status = 'active' AND cs.boot_available_at IS NOT NULL
      AND (EXISTS (
        SELECT 1 FROM transaction_events te
        WHERE te.session_id = cs.id AND te.created_at >= cs.boot_check_at
      )
      OR EXISTS (
        SELECT 1 FROM meter_values mv
        WHERE mv.session_id = cs.id AND mv.created_at >= cs.boot_check_at
      ))
    RETURNING cs.id
  `;
  return {
    claimed: claimed.map((row) => row['id'] as string),
    kept: kept.map((row) => row['id'] as string),
  };
}
