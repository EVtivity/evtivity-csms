// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The device model report a station sends after GetBaseReport(FullInventory)
// fills the connector type and rated power of connectors the CSMS learned by
// auto-discovery. ConfigurationInventory is not enough: it holds only what the
// operator can set, and Connector.ConnectorType and EVSE.Power are read-only.
// This module decides when the report is still needed, asks for it, waits for
// the answer and retries with backoff, and is the only writer of
// station_inventory_reports.

import type postgres from 'postgres';
import type { ServiceLogger } from '@evtivity/lib';
import { isOcpp2x } from '@evtivity/lib';
import { toDateOrNull, type RawTimestamp } from '@evtivity/database';
import type { CommandResult } from '@evtivity/services/ocpp-command';

/** Waits before the retries of a request that failed or was refused for now; then the next boot. */
export const INVENTORY_REPORT_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000];

export interface InventoryReportState {
  stationOcppId: string;
  ocppProtocol: string | null;
  firmwareVersion: string | null;
  /** Newest creation time of a connector without a known type or rated power; null when none. */
  gapSince: Date | null;
  completedAt: Date | null;
  notSupportedAt: Date | null;
  notSupportedFirmware: string | null;
}

/**
 * The one decision whether to ask a station for its FullInventory report: an
 * OCPP 2.x station with a connector of unknown type or rated power, no report
 * completed since that connector appeared, and no NotSupported answer on the
 * firmware it runs now.
 */
export function isInventoryReportNeeded(state: InventoryReportState): boolean {
  if (!isOcpp2x(state.ocppProtocol)) return false;
  if (state.gapSince == null) return false;
  if (state.notSupportedAt != null && state.notSupportedFirmware === state.firmwareVersion) {
    return false;
  }
  if (state.completedAt != null && state.completedAt.getTime() >= state.gapSince.getTime()) {
    return false;
  }
  return true;
}

export async function loadInventoryReportState(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<InventoryReportState | null> {
  const rows = await sql`
    SELECT cs.station_id, cs.ocpp_protocol, cs.firmware_version,
      (
        SELECT max(c.created_at) FROM connectors c
        JOIN evses e ON e.id = c.evse_id
        WHERE e.station_id = cs.id AND e.retired_at IS NULL AND c.retired_at IS NULL
          AND (c.connector_type = 'Unknown' OR (c.auto_created AND c.max_power_kw IS NULL))
      ) AS gap_since,
      r.completed_at, r.not_supported_at, r.not_supported_firmware
    FROM charging_stations cs
    LEFT JOIN station_inventory_reports r ON r.station_id = cs.id
    WHERE cs.id = ${stationUuid}
  `;
  const row = rows[0];
  if (row == null) return null;
  return {
    stationOcppId: row['station_id'] as string,
    ocppProtocol: (row['ocpp_protocol'] as string | null) ?? null,
    firmwareVersion: (row['firmware_version'] as string | null) ?? null,
    gapSince: toDateOrNull(row['gap_since'] as RawTimestamp),
    completedAt: toDateOrNull(row['completed_at'] as RawTimestamp),
    notSupportedAt: toDateOrNull(row['not_supported_at'] as RawTimestamp),
    notSupportedFirmware: (row['not_supported_firmware'] as string | null) ?? null,
  };
}

/** Stored before the request is sent, so a report that arrives before the answer still counts. */
export async function recordInventoryReportRequested(
  sql: postgres.Sql,
  stationUuid: string,
  requestId: number,
): Promise<void> {
  await sql`
    INSERT INTO station_inventory_reports (station_id, request_id, requested_at, updated_at)
    VALUES (${stationUuid}, ${requestId}, now(), now())
    ON CONFLICT (station_id) DO UPDATE
      SET request_id = EXCLUDED.request_id, requested_at = EXCLUDED.requested_at, updated_at = now()
  `;
}

/**
 * The station's answer to any GetBaseReport(FullInventory), the CSMS's own or
 * an operator's: Accepted stores the request id (an operator's accepted request
 * also lifts a NotSupported block), EmptyResultSet completes the report,
 * NotSupported blocks requests until the firmware changes. Rejected (busy) and
 * other report bases change nothing.
 */
export async function recordInventoryReportAnswer(
  sql: postgres.Sql,
  stationUuid: string,
  request: Record<string, unknown> | undefined,
  response: Record<string, unknown> | undefined,
): Promise<void> {
  if (request?.['reportBase'] !== 'FullInventory') return;
  const requestId = typeof request['requestId'] === 'number' ? request['requestId'] : null;
  const status = response?.['status'];
  if (status === 'Accepted' && requestId != null) {
    await sql`
      INSERT INTO station_inventory_reports (station_id, request_id, requested_at, updated_at)
      VALUES (${stationUuid}, ${requestId}, now(), now())
      ON CONFLICT (station_id) DO UPDATE
        SET request_id = EXCLUDED.request_id,
            requested_at = CASE
              WHEN station_inventory_reports.request_id IS DISTINCT FROM EXCLUDED.request_id
              THEN EXCLUDED.requested_at ELSE station_inventory_reports.requested_at END,
            not_supported_at = NULL, not_supported_firmware = NULL, updated_at = now()
    `;
  } else if (status === 'EmptyResultSet') {
    await sql`
      INSERT INTO station_inventory_reports (station_id, request_id, completed_at, updated_at)
      VALUES (${stationUuid}, ${requestId}, now(), now())
      ON CONFLICT (station_id) DO UPDATE
        SET completed_at = now(), not_supported_at = NULL, not_supported_firmware = NULL,
            updated_at = now()
    `;
  } else if (status === 'NotSupported') {
    await sql`
      INSERT INTO station_inventory_reports (station_id, not_supported_at, not_supported_firmware, updated_at)
      SELECT id, now(), firmware_version, now() FROM charging_stations WHERE id = ${stationUuid}
      ON CONFLICT (station_id) DO UPDATE
        SET not_supported_at = EXCLUDED.not_supported_at,
            not_supported_firmware = EXCLUDED.not_supported_firmware, updated_at = now()
    `;
  }
}

/** A NotifyReport part: the last one (tbc false) of the stored request completes the report. */
export async function recordInventoryReportPart(
  sql: postgres.Sql,
  stationUuid: string,
  requestId: unknown,
  tbc: unknown,
): Promise<void> {
  if (tbc === true || typeof requestId !== 'number') return;
  await sql`
    UPDATE station_inventory_reports
    SET completed_at = now(), updated_at = now()
    WHERE station_id = ${stationUuid} AND request_id = ${requestId}
  `;
}

/**
 * What a GetBaseReport answer means for the requester: `done` (Accepted, the
 * report follows; EmptyResultSet; NotSupported, recorded), `retry` (Rejected,
 * a report already runs; no answer, a closed connection or a CallError) or
 * `stop` (the station is offline or cannot take the command: the next boot asks again).
 */
export function inventoryReportOutcome(result: CommandResult): 'done' | 'retry' | 'stop' {
  if (result.offline === true || result.code != null) return 'stop';
  if (result.error != null || result.timedOut === true || result.queued === true) return 'retry';
  const status = result.response?.['status'];
  if (status === 'Accepted' || status === 'EmptyResultSet' || status === 'NotSupported') {
    return 'done';
  }
  return 'retry';
}

export type InventoryReportSend = (
  stationOcppId: string,
  action: string,
  payload: Record<string, unknown>,
  version: string,
  options: { noQueue: true },
) => Promise<CommandResult>;

type Timer = ReturnType<typeof setTimeout>;

export interface InventoryReportDeps {
  sql: postgres.Sql;
  send: InventoryReportSend;
  logger: ServiceLogger;
  retryDelaysMs?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
  newRequestId?: () => number;
}

interface StationEntry {
  attempt: number;
  timer: Timer | null;
  running: boolean;
  again: boolean;
}

function unrefTimer(fn: () => void, ms: number): Timer {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return timer;
}

/**
 * Asks stations for their FullInventory report while it is needed, one request
 * at a time per station. A request that fails or is refused for now is retried
 * after each delay of `retryDelaysMs`, then waits for the next boot. A boot
 * starts the retries over. Timers live in this process: a restart loses them
 * and the next boot asks again.
 */
export class InventoryReportRequester {
  private readonly stations = new Map<string, StationEntry>();
  private readonly retryDelaysMs: readonly number[];
  private readonly setTimer: (fn: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private readonly newRequestId: () => number;
  private stopped = false;

  constructor(private readonly deps: InventoryReportDeps) {
    this.retryDelaysMs = deps.retryDelaysMs ?? INVENTORY_REPORT_RETRY_DELAYS_MS;
    this.setTimer = deps.setTimer ?? unrefTimer;
    this.clearTimer = deps.clearTimer ?? clearTimeout;
    this.newRequestId = deps.newRequestId ?? (() => Math.floor(Math.random() * 2_000_000_000));
  }

  /** Returns at once; the request runs in the background. */
  request(stationUuid: string, trigger: 'discovered' | 'boot'): void {
    if (this.stopped) return;
    let entry = this.stations.get(stationUuid);
    if (entry == null) {
      entry = { attempt: 0, timer: null, running: false, again: false };
      this.stations.set(stationUuid, entry);
    }
    if (trigger === 'boot') {
      entry.attempt = 0;
      if (entry.timer != null) {
        this.clearTimer(entry.timer);
        entry.timer = null;
      }
    }
    if (entry.running) {
      entry.again = true;
      return;
    }
    if (entry.timer != null) return;
    void this.run(stationUuid, entry);
  }

  /** Cancels every pending retry. */
  stop(): void {
    this.stopped = true;
    for (const entry of this.stations.values()) {
      if (entry.timer != null) this.clearTimer(entry.timer);
    }
    this.stations.clear();
  }

  private async run(stationUuid: string, entry: StationEntry): Promise<void> {
    entry.running = true;
    let outcome: 'done' | 'retry' | 'stop' = 'done';
    try {
      outcome = await this.attempt(stationUuid);
    } catch (err: unknown) {
      this.deps.logger.warn(
        { err, stationUuid },
        'Inventory report request failed, retrying after the backoff',
      );
      outcome = 'retry';
    }
    entry.running = false;
    if (this.stopped || this.stations.get(stationUuid) !== entry) return;

    if (entry.again) {
      entry.again = false;
      if (outcome !== 'done') {
        void this.run(stationUuid, entry);
        return;
      }
    }
    if (outcome !== 'retry') {
      this.stations.delete(stationUuid);
      return;
    }
    const delay = this.retryDelaysMs[entry.attempt];
    if (delay == null) {
      this.deps.logger.warn(
        { stationUuid, retries: entry.attempt },
        'Inventory report not received after its retries; waiting for the next boot',
      );
      this.stations.delete(stationUuid);
      return;
    }
    entry.attempt++;
    entry.timer = this.setTimer(() => {
      entry.timer = null;
      if (this.stopped || entry.running) return;
      void this.run(stationUuid, entry);
    }, delay);
  }

  private async attempt(stationUuid: string): Promise<'done' | 'retry' | 'stop'> {
    const { sql, send, logger } = this.deps;
    const state = await loadInventoryReportState(sql, stationUuid);
    if (state == null || !isInventoryReportNeeded(state) || state.ocppProtocol == null) {
      return 'done';
    }
    const requestId = this.newRequestId();
    await recordInventoryReportRequested(sql, stationUuid, requestId);
    const result = await send(
      state.stationOcppId,
      'GetBaseReport',
      { requestId, reportBase: 'FullInventory' },
      state.ocppProtocol,
      { noQueue: true },
    );
    const outcome = inventoryReportOutcome(result);
    logger.info(
      {
        stationId: state.stationOcppId,
        requestId,
        status: result.response?.['status'],
        error: result.error,
        outcome,
      },
      'Inventory report requested',
    );
    return outcome;
  }
}
