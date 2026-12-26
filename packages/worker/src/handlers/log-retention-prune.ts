// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { db, pruneEndedDepartures, settings } from '@evtivity/database';
import { inArray, sql, type SQL } from 'drizzle-orm';
import type { Logger } from '@evtivity/lib';
import { effectiveRetentionDays, type DataRetentionSettingKey } from '@evtivity/lib/data-retention';
import { pruneOldRows } from '../lib/prune-old-rows.js';
import { prunePortStatusLog } from '../lib/prune-port-status-log.js';

// Daily cron: deletes observability log rows older than each table's
// configured retention. Distinct from `audit-retention-prune` so the
// per-entity audit log (compliance-relevant, default 1095 days) stays
// independent from high-volume operational logs that need much shorter
// retention to keep disk and query performance under control.
//
// Each setting key is read fresh on every run; operator changes take effect
// on the next firing. A setting value of 0 (or any non-positive number)
// disables pruning for that specific table. The days come from
// `effectiveRetentionDays`, the one reader of these settings: the default for a
// missing or invalid value, and the 30-day floor of the security history.

export interface LogTable {
  // Postgres table name
  table: string;
  // Setting key in the `settings` table (jsonb integer days)
  settingKey: DataRetentionSettingKey;
  // Timestamp column to compare against the cutoff. Most log tables use
  // `created_at`; worker_job_logs uses `completed_at` so in-flight jobs
  // are never deleted.
  cutoffColumn: string;
  // Rows the retention applies to, when not the whole table.
  filter?: SQL;
  // The table's own prune, when some of its rows stay longer.
  prune?: (args: { retentionDays: number; log: Logger }) => Promise<number>;
}

// The login rows of the user and driver audit logs keep their own, shorter
// retention (`logs.loginAudit.retentionDays`); the other rows of those tables
// follow `audit.retentionDays` (audit-retention-prune). Compared as text so the
// filter never fails on an enum value.
const LOGIN_AUDIT_FILTER = sql`action::text IN ('login_succeeded', 'login_failed')`;

export const LOG_TABLES: readonly LogTable[] = [
  {
    table: 'access_logs',
    settingKey: 'logs.access.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    table: 'ocpp_message_logs',
    settingKey: 'logs.ocppMessage.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    table: 'connection_logs',
    settingKey: 'logs.connection.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    table: 'notifications',
    settingKey: 'logs.notifications.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    table: 'security_events',
    settingKey: 'logs.securityEvents.retentionDays',
    // The receipt time (`idx_security_events_created_at`), never the
    // station-reported `timestamp`: a station dating its event in 2000 would
    // have it pruned at the next run, one dated 2100 would never be pruned
    // (the case 284 rule for security history).
    cutoffColumn: 'created_at',
  },
  {
    table: 'port_status_log',
    settingKey: 'logs.portStatus.retentionDays',
    // The receipt time (`idx_port_status_log_created_at`), never the
    // station-reported `timestamp`, the security events rule above.
    cutoffColumn: 'created_at',
    // Statuses that begin or end an outage stay for PORT_OUTAGE_RETENTION_DAYS.
    prune: prunePortStatusLog,
  },
  {
    table: 'worker_job_logs',
    settingKey: 'logs.workerJob.retentionDays',
    cutoffColumn: 'completed_at',
  },
  {
    table: 'domain_events',
    settingKey: 'logs.domainEvents.retentionDays',
    // `occurred_at` is indexed (idx_domain_events_occurred_at) and immutable.
    cutoffColumn: 'occurred_at',
  },
  {
    table: 'meter_values',
    settingKey: 'logs.meterValues.retentionDays',
    // `timestamp` is indexed (idx_meter_values_timestamp) and is the meter
    // reading time, set on insert. Sessions read only recent rows; energy
    // totals live on charging_sessions, so old samples are safe to drop.
    cutoffColumn: 'timestamp',
  },
  {
    // Monitored values a 2.1 station streams (NotifyPeriodicEventStream), as
    // meter readings; the receipt time, never the station's.
    table: 'periodic_event_streams',
    settingKey: 'logs.meterValues.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    // Before its header table, so the header prune cascades few rows.
    table: 'load_allocation_entries',
    settingKey: 'logs.loadAllocation.retentionDays',
    cutoffColumn: 'created_at',
  },
  {
    table: 'load_allocation_log',
    settingKey: 'logs.loadAllocation.retentionDays',
    // One row per changed allocation of each load-managed site. `created_at`
    // is indexed (idx_load_alloc_log_created).
    cutoffColumn: 'created_at',
  },
  {
    table: 'user_audit_log',
    settingKey: 'logs.loginAudit.retentionDays',
    cutoffColumn: 'created_at',
    filter: LOGIN_AUDIT_FILTER,
  },
  {
    table: 'driver_audit_log',
    settingKey: 'logs.loginAudit.retentionDays',
    cutoffColumn: 'created_at',
    filter: LOGIN_AUDIT_FILTER,
  },
  // SIM sessions, alerts and the fetched ranges, stored only when someone
  // clicks Refresh on a station's Connectivity tab.
  {
    table: 'sim_sessions',
    settingKey: 'sim.sessions.retentionDays',
    cutoffColumn: 'started_at',
  },
  {
    table: 'sim_alerts',
    settingKey: 'sim.sessions.retentionDays',
    cutoffColumn: 'received_at',
  },
  {
    table: 'sim_fetch_coverage',
    settingKey: 'sim.sessions.retentionDays',
    cutoffColumn: 'covered_to',
  },
];

// Completed and cancelled vehicle departures, by their departure time; their
// sent notices go with them. Scheduled departures are never pruned. Deleted
// through the departure writer, not the generic table prune.
const DEPARTURES_SETTING_KEY: DataRetentionSettingKey = 'logs.departures.retentionDays';

export async function logRetentionPruneHandler(log: Logger): Promise<void> {
  // Load all settings in one round trip rather than N queries.
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...LOG_TABLES.map((t) => t.settingKey), DEPARTURES_SETTING_KEY]));
  const settingMap = new Map(rows.map((r) => [r.key, r.value]));

  let grandTotal = 0;
  for (const t of LOG_TABLES) {
    const days = effectiveRetentionDays(t.settingKey, settingMap.get(t.settingKey));
    if (days <= 0) {
      log.info({ table: t.table, days }, 'log-retention-prune: disabled, skipping');
      continue;
    }

    const tableDeleted =
      t.prune != null
        ? await t.prune({ retentionDays: days, log })
        : await pruneOldRows({
            table: t.table,
            cutoffColumn: t.cutoffColumn,
            retentionDays: days,
            ...(t.filter != null ? { filter: t.filter } : {}),
            log,
          });
    grandTotal += tableDeleted;
    if (tableDeleted > 0) {
      log.info({ table: t.table, days, deleted: tableDeleted }, 'log-retention-prune: pruned rows');
    }
  }

  const departureDays = effectiveRetentionDays(
    DEPARTURES_SETTING_KEY,
    settingMap.get(DEPARTURES_SETTING_KEY),
  );
  if (departureDays <= 0) {
    log.info(
      { table: 'vehicle_departures', days: departureDays },
      'log-retention-prune: disabled, skipping',
    );
  } else {
    try {
      const deleted = await pruneEndedDepartures(departureDays);
      grandTotal += deleted;
      if (deleted > 0) {
        log.info(
          { table: 'vehicle_departures', days: departureDays, deleted },
          'log-retention-prune: pruned rows',
        );
      }
    } catch (err: unknown) {
      log.warn(
        { err, table: 'vehicle_departures', days: departureDays },
        'log-retention-prune: departures not pruned, retried next run',
      );
    }
  }

  log.info({ totalDeleted: grandTotal }, 'log-retention-prune complete');
}
