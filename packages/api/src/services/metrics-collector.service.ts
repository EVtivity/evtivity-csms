// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import {
  client,
  countedStationSql,
  db,
  getCompanyCurrency,
  getOcppFleetHealth,
  operatorStationIdSql,
  pgErrorCode,
} from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { connectorCountStatusSql } from '@evtivity/lib/charger-status/sql';
import {
  driversTotal,
  driversActive,
  stationsTotal,
  connectorsTotal,
  sessionsActive,
  sessionsByStatus,
  sessionsByHour,
  energyDeliveredWhTotal,
  revenueCentsTotal,
  reservationsByStatus,
  supportCasesOpen,
  sitesTotal,
  fleetsTotal,
  tariffsActive,
  avgSessionKwh,
  avgSessionDurationSeconds,
  idleSessionsActive,
  firmwareUpdatesPending,
  ocppTransactionsByTrigger,
  paymentsByStatus,
  ocppConnectedStations,
  ocppPingLatencyAvgMs,
  ocppPingLatencyMaxMs,
  ocppPingSuccessRate,
  ocppInstances,
  ocppInstanceConnectedStations,
  ocppHeartbeatsTotal,
} from '../plugins/metrics.js';
import { queryRevenueTotal } from '@evtivity/services/session-revenue';
import { paymentRecordsOfOperatorStations } from '../lib/payment-site-scope.js';
import { collectFeatureMetrics } from './feature-metrics-collector.js';

const logger = createLogger('metrics-collector');

let intervalHandle: ReturnType<typeof setInterval> | null = null;

/**
 * Statement timeout of the queries that read a time window of a large log
 * table (`ocpp_message_logs`, `transaction_events`). Below the 60 s interval,
 * so a slow run ends before the next tick instead of piling up.
 */
export const METRICS_QUERY_TIMEOUT_MS = 20_000;

/** SQLSTATE query_canceled, raised when statement_timeout ends a statement. */
const PG_QUERY_CANCELED = '57014';

/** The run in progress, so a tick never starts a second one beside it. */
let collecting: Promise<void> | null = null;

/**
 * Runs one query under METRICS_QUERY_TIMEOUT_MS (`set_config(..., true)` is
 * SET LOCAL: it ends with the transaction). Returns null when the timeout
 * cancelled it, so the caller keeps the gauge's previous value (fail-open).
 */
async function queryWithTimeout(metric: string, query: SQL): Promise<unknown> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('statement_timeout', ${String(METRICS_QUERY_TIMEOUT_MS)}, true)`,
      );
      return tx.execute(query);
    });
  } catch (err) {
    if (pgErrorCode(err) === PG_QUERY_CANCELED) {
      logger.warn(
        { metric, timeoutMs: METRICS_QUERY_TIMEOUT_MS },
        'Metrics query timed out, keeping the previous value',
      );
      return null;
    }
    throw err;
  }
}

/**
 * Collects every business gauge once. A call while the previous run is still
 * going returns at once (logged at debug), so slow queries never overlap.
 */
export async function collectBusinessMetrics(): Promise<void> {
  if (collecting != null) {
    logger.debug('Metrics collection skipped, the previous run is still running');
    return;
  }
  collecting = runCollection();
  try {
    await collecting;
  } finally {
    collecting = null;
  }
}

async function runCollection(): Promise<void> {
  try {
    const companyCurrency = await getCompanyCurrency();
    // Conformance (OCTT) stations and their rows are left out of every
    // station, connector, session, reservation, payment and heartbeat metric.
    const sessionAtOperatorStation = sql.raw(operatorStationIdSql('charging_sessions.station_id'));
    const [
      driverRows,
      activeDriverRows,
      stationRows,
      connectorRows,
      activeSessionRows,
      sessionStatusRows,
      sessionHourRows,
      energyRows,
      revenueRows,
      reservationRows,
      supportRows,
      siteRows,
      fleetRows,
      tariffRows,
      avgRows,
      idleRows,
      firmwareRows,
      txEventRows,
      paymentRows,
      ocppHealth,
      heartbeatRows,
    ] = await Promise.all([
      // Total drivers
      db.execute(sql`SELECT count(*)::int AS count FROM drivers`),

      // Active drivers (session in last 30 days)
      db.execute(sql`
        SELECT count(DISTINCT driver_id)::int AS count
        FROM charging_sessions
        WHERE started_at >= NOW() - INTERVAL '30 days'
          AND driver_id IS NOT NULL
          AND ${sessionAtOperatorStation}
      `),

      // Stations by online status: the stations that count on the Dashboard
      db.execute(sql`
        SELECT is_online::text AS is_online, count(*)::int AS count
        FROM charging_stations
        WHERE ${sql.raw(countedStationSql('charging_stations'))}
        GROUP BY is_online
      `),

      // Connectors in service by status, counted like the Station Status chart
      db.execute(sql`
        SELECT ${sql.raw(connectorCountStatusSql('c', 'st'))} AS status, count(*)::int AS count
        FROM connectors c
        INNER JOIN evses e ON e.id = c.evse_id
        INNER JOIN charging_stations st ON st.id = e.station_id
        WHERE ${sql.raw(countedStationSql('st'))}
          AND e.retired_at IS NULL
          AND c.retired_at IS NULL
        GROUP BY 1
      `),

      // Active sessions
      db.execute(sql`
        SELECT count(*)::int AS count
        FROM charging_sessions
        WHERE status = 'active'
          AND ${sessionAtOperatorStation}
      `),

      // Sessions by status
      db.execute(sql`
        SELECT status, count(*)::int AS count
        FROM charging_sessions
        WHERE ${sessionAtOperatorStation}
        GROUP BY status
      `),

      // Average sessions by hour of day (last 30 days)
      db.execute(sql`
        SELECT
          EXTRACT(HOUR FROM started_at)::int AS hour,
          (count(*)::float / 30)::float AS avg_count
        FROM charging_sessions
        WHERE started_at >= NOW() - INTERVAL '30 days'
          AND ${sessionAtOperatorStation}
        GROUP BY EXTRACT(HOUR FROM started_at)
      `),

      // Total energy delivered (completed sessions)
      db.execute(sql`
        SELECT COALESCE(SUM(energy_delivered_wh), 0)::bigint AS total
        FROM charging_sessions
        WHERE status = 'completed'
          AND ${sessionAtOperatorStation}
      `),

      // Revenue (session-revenue.ts): ended sessions and reservation fees
      // billed in the company currency, minus refunds, tax included.
      queryRevenueTotal({ companyCurrency }),

      // Reservations by status
      db.execute(sql`
        SELECT status, count(*)::int AS count
        FROM reservations
        WHERE ${sql.raw(operatorStationIdSql('reservations.station_id'))}
        GROUP BY status
      `),

      // Open support cases
      db.execute(sql`
        SELECT count(*)::int AS count
        FROM support_cases
        WHERE status IN ('open', 'in_progress', 'waiting_on_driver')
      `),

      // Total sites
      db.execute(sql`SELECT count(*)::int AS count FROM sites`),

      // Total fleets
      db.execute(sql`SELECT count(*)::int AS count FROM fleets`),

      // Active tariffs
      db.execute(sql`
        SELECT count(*)::int AS count
        FROM tariffs
        WHERE is_active = true
      `),

      // Average session kWh and duration (last 30 days, completed)
      db.execute(sql`
        SELECT
          COALESCE(AVG(energy_delivered_wh) / 1000.0, 0)::float AS avg_kwh,
          COALESCE(AVG(EXTRACT(EPOCH FROM (ended_at - started_at))), 0)::float AS avg_duration_seconds
        FROM charging_sessions
        WHERE status = 'completed'
          AND started_at >= NOW() - INTERVAL '30 days'
          AND ended_at IS NOT NULL
          AND ${sessionAtOperatorStation}
      `),

      // Idle sessions
      db.execute(sql`
        SELECT count(*)::int AS count
        FROM charging_sessions
        WHERE status = 'active'
          AND idle_started_at IS NOT NULL
          AND ${sessionAtOperatorStation}
      `),

      // Firmware updates pending
      db.execute(sql`
        SELECT count(DISTINCT fcs.station_id)::int AS count
        FROM firmware_campaign_stations fcs
        INNER JOIN firmware_campaigns fc ON fc.id = fcs.campaign_id
        WHERE fc.status = 'active'
          AND fcs.status IN ('pending', 'downloading')
          AND ${sql.raw(operatorStationIdSql('fcs.station_id'))}
      `),

      // Transaction events by trigger reason (last 24h).
      // idx_transaction_events_created_at serves the window.
      queryWithTimeout(
        'ocpp_transactions_by_trigger',
        sql`
        SELECT trigger_reason, count(*)::int AS count
        FROM transaction_events te
        WHERE te.created_at >= NOW() - INTERVAL '24 hours'
          AND te.trigger_reason IS NOT NULL
          AND ${sql.raw(operatorStationIdSql('(SELECT tcs.station_id FROM charging_sessions tcs WHERE tcs.id = te.session_id)'))}
        GROUP BY trigger_reason
      `,
      ),

      // Payments by status
      db.execute(sql`
        SELECT status, count(*)::int AS count
        FROM payment_records
        WHERE ${paymentRecordsOfOperatorStations()}
        GROUP BY status
      `),

      // OCPP server health: the fresh rows of every OCPP process, aggregated
      getOcppFleetHealth(client),

      // Total heartbeats received (last 24h)
      // ocpp.Heartbeat events are no longer archived in domain_events
      // (persistence denylist); the message log carries the same frames.
      // idx_ocpp_message_logs_action_direction_created_at serves the window.
      queryWithTimeout(
        'ocpp_heartbeats_total',
        sql`
        SELECT count(*)::int AS count
        FROM ocpp_message_logs
        WHERE action = 'Heartbeat'
          AND direction = 'inbound'
          AND created_at >= NOW() - INTERVAL '24 hours'
          AND ${sql.raw(operatorStationIdSql('ocpp_message_logs.station_id'))}
      `,
      ),
    ]);

    // Set gauges
    driversTotal.set(asInt(driverRows, 'count'));
    driversActive.set(asInt(activeDriverRows, 'count'));

    stationsTotal.reset();
    for (const row of asRows(stationRows)) {
      stationsTotal.set({ is_online: String(row['is_online']) }, asNum(row, 'count'));
    }

    connectorsTotal.reset();
    for (const row of asRows(connectorRows)) {
      connectorsTotal.set({ status: String(row['status']) }, asNum(row, 'count'));
    }

    sessionsActive.set(asInt(activeSessionRows, 'count'));

    sessionsByStatus.reset();
    for (const row of asRows(sessionStatusRows)) {
      sessionsByStatus.set({ status: String(row['status']) }, asNum(row, 'count'));
    }

    sessionsByHour.reset();
    for (const row of asRows(sessionHourRows)) {
      sessionsByHour.set({ hour: String(row['hour']) }, asFloat(row, 'avg_count'));
    }

    energyDeliveredWhTotal.set(asBigInt(energyRows, 'total'));
    // Reset drops the series of a previous company currency.
    revenueCentsTotal.reset();
    revenueCentsTotal.set({ currency: companyCurrency }, revenueRows.grossCents);

    reservationsByStatus.reset();
    for (const row of asRows(reservationRows)) {
      reservationsByStatus.set({ status: String(row['status']) }, asNum(row, 'count'));
    }

    supportCasesOpen.set(asInt(supportRows, 'count'));
    sitesTotal.set(asInt(siteRows, 'count'));
    fleetsTotal.set(asInt(fleetRows, 'count'));
    tariffsActive.set(asInt(tariffRows, 'count'));

    const avgRow = asRows(avgRows)[0];
    if (avgRow != null) {
      avgSessionKwh.set(asFloat(avgRow, 'avg_kwh'));
      avgSessionDurationSeconds.set(asFloat(avgRow, 'avg_duration_seconds'));
    }

    idleSessionsActive.set(asInt(idleRows, 'count'));
    firmwareUpdatesPending.set(asInt(firmwareRows, 'count'));

    if (txEventRows != null) {
      ocppTransactionsByTrigger.reset();
      for (const row of asRows(txEventRows)) {
        ocppTransactionsByTrigger.set(
          { trigger_reason: String(row['trigger_reason']) },
          asNum(row, 'count'),
        );
      }
    }

    paymentsByStatus.reset();
    for (const row of asRows(paymentRows)) {
      paymentsByStatus.set({ status: String(row['status']) }, asNum(row, 'count'));
    }

    // OCPP server health
    ocppConnectedStations.set(ocppHealth.connectedStations);
    ocppPingLatencyAvgMs.set(ocppHealth.avgPingLatencyMs);
    ocppPingLatencyMaxMs.set(ocppHealth.maxPingLatencyMs);
    ocppPingSuccessRate.set(ocppHealth.pingSuccessRate);
    ocppInstances.set(ocppHealth.instanceCount);
    // Reset first so a stopped process's series disappears.
    ocppInstanceConnectedStations.reset();
    for (const instance of ocppHealth.instances) {
      ocppInstanceConnectedStations.set(
        { ocpp_instance: instance.instanceId },
        instance.connectedStations,
      );
    }

    if (heartbeatRows != null) ocppHeartbeatsTotal.set(asInt(heartbeatRows, 'count'));
  } catch (err) {
    logger.error(err, 'Failed to collect business metrics');
  }
}

// Helpers for safe value extraction from raw SQL results
function asRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  return [];
}

function asInt(result: unknown, key: string): number {
  const rows = asRows(result);
  const val = rows[0]?.[key];
  return typeof val === 'number' ? val : Number(val) || 0;
}

function asFloat(row: Record<string, unknown>, key: string): number {
  const val = row[key];
  return typeof val === 'number' ? val : Number(val) || 0;
}

function asBigInt(result: unknown, key: string): number {
  const rows = asRows(result);
  const val = rows[0]?.[key];
  return Number(val) || 0;
}

function asNum(row: Record<string, unknown>, key: string): number {
  const val = row[key];
  return typeof val === 'number' ? val : Number(val) || 0;
}

export function startMetricsCollector(intervalMs = 60_000): void {
  const tick = (): void => {
    collectBusinessMetrics().catch(() => {});
    // Its own guard and error log, so one set of queries never holds the other.
    collectFeatureMetrics().catch(() => {});
  };
  tick();
  intervalHandle = setInterval(tick, intervalMs);
}

export function stopMetricsCollector(): void {
  if (intervalHandle != null) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}
