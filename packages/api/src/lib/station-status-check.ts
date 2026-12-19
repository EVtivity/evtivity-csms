// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import { db } from '@evtivity/database';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { getCachedConnectorStatus, setCachedConnectorStatus } from './rate-limiters.js';

const STATUS_CHECK_TIMEOUT_MS = 10_000;
const STATUS_POLL_INTERVAL_MS = 500;

export type StatusCheckErrorCode =
  | 'STATION_OFFLINE'
  | 'CONNECTOR_NOT_FOUND'
  | 'STATION_TIMEOUT'
  | 'STATUS_CHECK_REJECTED'
  | 'STATUS_CHECK_TIMEOUT';

export const STATUS_CHECK_ERRORS: Record<
  StatusCheckErrorCode,
  { httpStatus: 400 | 404 | 502 | 504; error: string }
> = {
  STATION_OFFLINE: { httpStatus: 400, error: 'Station is offline' },
  CONNECTOR_NOT_FOUND: { httpStatus: 404, error: 'Connector not found' },
  STATION_TIMEOUT: { httpStatus: 504, error: 'Station did not respond' },
  STATUS_CHECK_REJECTED: { httpStatus: 502, error: 'Station rejected the status check' },
  STATUS_CHECK_TIMEOUT: {
    httpStatus: 504,
    error: 'Status check timed out. Replug the connector and try again.',
  },
};

export async function sendStatusCheckError(
  reply: FastifyReply,
  code: StatusCheckErrorCode,
): Promise<void> {
  const { httpStatus, error } = STATUS_CHECK_ERRORS[code];
  await reply.status(httpStatus).send({ error, code });
}

export type StatusCheckResult =
  | { status: string; errorCode?: undefined }
  | { status: null; errorCode: StatusCheckErrorCode };

/**
 * A check result with the connector row's updated_at it reflects (null when no
 * row was read). A stored row written after that time is a newer station report.
 */
export type ObservedStatusCheckResult = StatusCheckResult & { observedAt: string | null };

/** True when the stored connector row was written after the check observed it. */
export function reportedSince(
  storedUpdatedAt: string,
  observedAt: string | null | undefined,
): boolean {
  if (observedAt == null) return true;
  return new Date(storedUpdatedAt).getTime() > new Date(observedAt).getTime();
}

/**
 * The cached check result of this EVSE, unless the station reported its
 * connector after that check: then the stored status, which also replaces the
 * cache entry. Null when nothing is cached. A cached error (timeout, rejection)
 * never hides a newer stored status either.
 */
export async function cachedStatusUnlessNewer(
  stationOcppId: string,
  evseId: number,
  stationDbId: string,
): Promise<StatusCheckResult | null> {
  const cached = getCachedConnectorStatus(stationOcppId, evseId);
  if (cached == null) return null;
  let row: { status: string; updated_at: string } | undefined;
  try {
    const rows = await db.execute<{ status: string; updated_at: string }>(
      sql`SELECT c.status, c.updated_at
          FROM connectors c
          JOIN evses e ON c.evse_id = e.id
          WHERE e.station_id = ${stationDbId} AND e.evse_id = ${evseId}
            AND e.retired_at IS NULL AND c.retired_at IS NULL
          ORDER BY c.connector_id ASC LIMIT 1`,
    );
    row = rows[0];
  } catch {
    // fail-open: a failed read never turns a cache hit into an error; the
    // cached result stands, as it did before stored reports were compared.
    row = undefined;
  }
  if (row != null && reportedSince(row.updated_at, cached.observedAt)) {
    setCachedConnectorStatus(stationOcppId, evseId, {
      status: row.status,
      observedAt: row.updated_at,
    });
    return { status: row.status };
  }
  return cached.errorCode != null
    ? { status: null, errorCode: cached.errorCode }
    : { status: cached.status };
}

export async function triggerAndWaitForStatus(
  stationOcppId: string,
  evseId: number,
  connectorId: number,
  stationDbId: string,
  version?: string,
): Promise<ObservedStatusCheckResult> {
  // Read current status + updated_at before triggering, and the database time,
  // which later station messages are logged after.
  const before = await db.execute<{ status: string; updated_at: string; checked_at: string }>(
    sql`SELECT c.status, c.updated_at, now() AS checked_at
        FROM connectors c
        JOIN evses e ON c.evse_id = e.id
        WHERE e.station_id = ${stationDbId} AND e.evse_id = ${evseId} AND c.connector_id = ${connectorId}`,
  );
  const beforeRow = before[0];
  if (beforeRow == null) {
    return { status: null, errorCode: 'CONNECTOR_NOT_FOUND', observedAt: null };
  }
  const observedBefore = beforeRow.updated_at;
  const beforeUpdatedAt = new Date(beforeRow.updated_at).getTime();

  // Pick the right TriggerMessage payload:
  //   - OCPP 1.6: StatusNotification (its statuses are already fine-grained:
  //     Charging / Preparing / Finishing / SuspendedEV / SuspendedEVSE).
  //   - OCPP 2.1 with active session: TransactionEvent — its `chargingState`
  //     carries the actual charging activity (StatusNotification on 2.1 only
  //     reports coarse Occupied which is less specific than chargingState).
  //   - OCPP 2.1 without active session: StatusNotification — there's no
  //     transaction to refresh; connector-level state is all the station has.
  let triggerPayload: Record<string, unknown>;
  let triggersTransactionEvent = false;
  if (version === 'ocpp1.6') {
    triggerPayload = { requestedMessage: 'StatusNotification', connectorId };
  } else {
    const activeSessionRows = await db.execute<{ id: string }>(
      sql`SELECT cs.id
          FROM charging_sessions cs
          JOIN evses e ON cs.evse_id = e.id
          WHERE e.station_id = ${stationDbId} AND e.evse_id = ${evseId}
            AND cs.status = 'active'
          LIMIT 1`,
    );
    if (activeSessionRows.length > 0) {
      triggersTransactionEvent = true;
      triggerPayload = {
        requestedMessage: 'TransactionEvent',
        evse: { id: evseId, connectorId },
      };
    } else {
      triggerPayload = {
        requestedMessage: 'StatusNotification',
        evse: { id: evseId, connectorId },
      };
    }
  }

  const cmdResult = await sendOcppCommandAndWait(
    stationOcppId,
    'TriggerMessage',
    triggerPayload,
    version,
  );

  if (cmdResult.error != null) {
    return { status: null, errorCode: 'STATION_TIMEOUT', observedAt: observedBefore };
  }

  const response = cmdResult.response as { status?: string } | undefined;
  if (response?.status !== 'Accepted' && response?.status !== 'NotImplemented') {
    return { status: null, errorCode: 'STATUS_CHECK_REJECTED', observedAt: observedBefore };
  }

  // NotImplemented means the station won't send a StatusNotification, so return the current DB status
  if (response.status === 'NotImplemented') {
    return { status: beforeRow.status, observedAt: observedBefore };
  }

  // Poll DB for updated connector status (station sends StatusNotification async)
  const deadline = Date.now() + STATUS_CHECK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_INTERVAL_MS));
    const current = await db.execute<{ status: string; updated_at: string }>(
      sql`SELECT c.status, c.updated_at
          FROM connectors c
          JOIN evses e ON c.evse_id = e.id
          WHERE e.station_id = ${stationDbId} AND e.evse_id = ${evseId} AND c.connector_id = ${connectorId}`,
    );
    const currentRow = current[0];
    if (currentRow != null) {
      const currentUpdatedAt = new Date(currentRow.updated_at).getTime();
      if (currentUpdatedAt > beforeUpdatedAt) {
        return { status: currentRow.status, observedAt: currentRow.updated_at };
      }
      // A TransactionEvent carries chargingState only when it changed (OCPP
      // 2.1 E02.FR.13). One without it, sent after the trigger, says the
      // stored status still holds.
      if (
        triggersTransactionEvent &&
        (await reportedUnchangedChargingState(stationDbId, beforeRow.checked_at))
      ) {
        return { status: currentRow.status, observedAt: currentRow.updated_at };
      }
    }
  }

  // Timeout: status was not updated within 10s
  return { status: null, errorCode: 'STATUS_CHECK_TIMEOUT', observedAt: observedBefore };
}

// True when the station sent a TransactionEvent without chargingState after
// `since` (the database time read before the trigger). A TransactionEvent with
// chargingState updates the connector itself, so the caller waits for that.
async function reportedUnchangedChargingState(
  stationDbId: string,
  since: string,
): Promise<boolean> {
  const rows = await db.execute<{ found: number }>(
    sql`SELECT 1 AS found FROM ocpp_message_logs
        WHERE station_id = ${stationDbId} AND direction = 'inbound' AND message_type = 2
          AND action = 'TransactionEvent' AND created_at > ${since}::timestamptz
          AND payload -> 'transactionInfo' ->> 'chargingState' IS NULL
        LIMIT 1`,
  );
  return rows.length > 0;
}
