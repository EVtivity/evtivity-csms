// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import {
  INVOICE_ISSUE_ALERT_KINDS,
  db,
  isVdv463Enabled,
  operatorStationSql,
  toDateOrNull,
  type RawTimestamp,
} from '@evtivity/database';
import {
  STATION_LIMIT_STATES,
  parseSiteLimitHealth,
} from '@evtivity/load-rules/station-limit-status';
import { createLogger } from '@evtivity/lib';
import { EINVOICE_MODEL_PROBLEMS } from '@evtivity/services/einvoice-model-problems';
import {
  workerJobsLastHour,
  workerJobDurationAvgMs,
  workerJobDurationMaxMs,
  cronJobLastFailed,
  workerJobsUnfinished,
  cronJobOverdue,
  loadManagementSitesEnabled,
  loadManagementSitesOverCapacity,
  loadManagementAppliedAgeMaxSeconds,
  loadManagementSitesSendFailed,
  loadManagementSupplyCreditKw,
  loadManagementEvseSessionsPaused,
  loadManagementStationsByLimitStatus,
  loadManagementStationsWaitingForReadingLong,
  loadAllocationEntriesLastHour,
  departuresScheduled,
  departureNoticesLastHour,
  departuresCompletedLast24h,
  chargingPlansStale,
  chargingPlanStalenessMaxSeconds,
  chargingPlanRuntimeMaxMs,
  energyAssetsTotal,
  energyAssetsReadingStale,
  depotInterfaceEnabled,
  depotSystemsEnabled,
  depotSystemsAuthLocked,
  depotSystemRefusedRequests,
  securityEventsCriticalLastHour,
  einvoicesFailing,
  invoiceIssueProblemsLastHour,
} from '../plugins/metrics.js';
import { isCronOverdueRecently, unfinishedGaugeWindow } from '../lib/worker-health.js';

const logger = createLogger('feature-metrics-collector');

/** The run in progress, so a tick never starts a second one beside it. */
let collecting: Promise<void> | null = null;

type Row = Record<string, unknown>;

function rows(result: unknown): Row[] {
  return Array.isArray(result) ? (result as Row[]) : [];
}

function num(row: Row | undefined, key: string): number {
  const value = row?.[key];
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The gauges of the worker jobs and crons, load management, route-aware
 * charging, batteries and solar, the bus depot interface and critical station
 * security events. Every value
 * comes from the database (the worker's endpoint serves only queue depth), so each
 * API task exports the same value and dashboards aggregate with max(). Labels
 * are bounded: queue and cron names, readiness, outcome, notice kind, asset
 * type and refusal reason; never a site, station or system id.
 */
export async function collectFeatureMetrics(): Promise<void> {
  if (collecting != null) {
    logger.debug('Feature metrics collection skipped, the previous run is still running');
    return;
  }
  collecting = runFeatureCollection();
  try {
    await collecting;
  } finally {
    collecting = null;
  }
}

async function runFeatureCollection(): Promise<void> {
  const now = new Date();
  const unfinished = unfinishedGaugeWindow(now);
  try {
    const [
      jobRows,
      durationRows,
      cronRows,
      loadRows,
      departureRows,
      noticeRows,
      outcomeRows,
      planRows,
      assetRows,
      depotRows,
      refusedRows,
      interfaceOn,
      securityRows,
      evseRows,
      replyRows,
      invoiceAlertRows,
      einvoiceFailureRows,
      limitSiteRows,
      unfinishedRows,
    ] = await Promise.all([
      // idx_worker_job_logs_started_at serves the window.
      db.execute(sql`
        SELECT queue, status::text AS status, count(*)::int AS count
        FROM worker_job_logs
        WHERE started_at >= NOW() - INTERVAL '1 hour'
        GROUP BY queue, status
      `),
      db.execute(sql`
        SELECT queue,
          COALESCE(AVG(duration_ms), 0)::float AS avg_ms,
          COALESCE(MAX(duration_ms), 0)::int AS max_ms
        FROM worker_job_logs
        WHERE started_at >= NOW() - INTERVAL '1 hour'
          AND completed_at >= NOW() - INTERVAL '15 minutes'
          AND duration_ms IS NOT NULL
        GROUP BY queue
      `),
      db.execute(sql`
        SELECT name, (status = 'failed')::int AS failed, schedule, last_run_at, updated_at, created_at
        FROM cronjobs
      `),
      // The latest allocation of each site with load management on (the log
      // gets a row only when the allocations change).
      db.execute(sql`
        SELECT
          count(*)::int AS enabled,
          count(*) FILTER (WHERE latest.total_draw_kw > latest.site_limit_kw)::int AS over_capacity,
          count(*) FILTER (WHERE slm.applied_at IS NULL)::int AS send_failed,
          COALESCE(MAX(EXTRACT(EPOCH FROM (NOW() - slm.applied_at))), 0)::float AS applied_age_max,
          COALESCE(SUM(latest.supply_credit_kw), 0)::float AS supply_credit_kw
        FROM site_load_management slm
        LEFT JOIN LATERAL (
          SELECT lal.total_draw_kw, lal.site_limit_kw, lal.supply_credit_kw
          FROM load_allocation_log lal
          WHERE lal.site_id = slm.site_id
          ORDER BY lal.created_at DESC
          LIMIT 1
        ) latest ON true
        WHERE slm.is_enabled = true
      `),
      db.execute(sql`
        SELECT COALESCE(readiness, 'unplanned') AS readiness, count(*)::int AS count
        FROM vehicle_departures
        WHERE status = 'scheduled'
        GROUP BY COALESCE(readiness, 'unplanned')
      `),
      db.execute(sql`
        SELECT kind, count(*)::int AS count
        FROM vehicle_departure_notices
        WHERE sent_at >= NOW() - INTERVAL '1 hour'
        GROUP BY kind
      `),
      db.execute(sql`
        SELECT outcome, count(*)::int AS count
        FROM vehicle_departures
        WHERE status = 'completed'
          AND outcome IS NOT NULL
          AND updated_at >= NOW() - INTERVAL '24 hours'
        GROUP BY outcome
      `),
      db.execute(sql`
        SELECT
          count(*) FILTER (WHERE stale_at < NOW() - INTERVAL '1 minute')::int AS stale,
          COALESCE(MAX(EXTRACT(EPOCH FROM (NOW() - stale_at))), 0)::float AS staleness_max,
          COALESCE(MAX(runtime_ms) FILTER (WHERE computed_at >= NOW() - INTERVAL '1 hour'), 0)::int AS runtime_max
        FROM site_charging_plans
      `),
      // Freshness as @evtivity/lib/energy-supply counts it: from the earlier
      // of the measured and the received time, for the asset's lifetime. Only
      // API telemetry stores readings: a simulated one is computed each cycle.
      db.execute(sql`
        SELECT a.type::text AS type,
          count(*)::int AS total,
          count(*) FILTER (
            WHERE a.telemetry = 'api'
              AND (a.connection_transformer_id IS NOT NULL OR a.connection_panel_id IS NOT NULL)
              AND (
                r.asset_id IS NULL
                OR LEAST(r.reported_at, r.received_at)
                  + make_interval(secs => a.reading_ttl_seconds) < NOW()
              )
          )::int AS stale
        FROM site_energy_assets a
        LEFT JOIN energy_asset_readings r ON r.asset_id = a.id
        GROUP BY a.type
      `),
      db.execute(sql`
        SELECT
          count(*) FILTER (WHERE is_enabled)::int AS enabled,
          count(*) FILTER (WHERE auth_locked_until > NOW())::int AS locked
        FROM depot_systems
      `),
      db.execute(sql`
        SELECT r.reason, count(*)::int AS count
        FROM depot_system_refused_requests r
        INNER JOIN depot_systems d ON d.id = r.depot_system_id
        WHERE d.is_enabled
        GROUP BY r.reason
      `),
      isVdv463Enabled(),
      // idx_security_events_created_at serves the window (receipt time).
      // Operator stations only, like the dashboard card: conformance (OCTT)
      // stations send critical events on purpose.
      db.execute(sql`
        SELECT count(*)::int AS critical
        FROM security_events e
        INNER JOIN charging_stations s ON s.id = e.station_id
        WHERE e.severity = 'critical' AND e.created_at > NOW() - INTERVAL '1 hour'
          AND ${sql.raw(operatorStationSql('s'))}
      `),
      // The EVSE limits of the last send (applied_allocations), of sites with load management on.
      db.execute(sql`
        SELECT
          (SELECT count(*)::int
            FROM site_load_management sent,
              jsonb_array_elements(
                CASE WHEN jsonb_typeof(sent.applied_allocations) = 'array'
                  THEN sent.applied_allocations ELSE '[]'::jsonb END) a,
              jsonb_array_elements(
                CASE WHEN jsonb_typeof(a->'evses') = 'array' THEN a->'evses' ELSE '[]'::jsonb END) e
            WHERE sent.is_enabled AND e->>'kind' = 'ac' AND (e->>'limitA')::numeric = 0) AS paused
      `),
      // idx_load_alloc_entries_created serves the window.
      db.execute(sql`
        SELECT
          COALESCE(reply,
            CASE WHEN created_at < NOW() - INTERVAL '2 minutes' THEN 'no_reply' ELSE 'pending' END
          ) AS reply,
          count(*)::int AS count
        FROM load_allocation_entries
        WHERE created_at >= NOW() - INTERVAL '1 hour'
        GROUP BY 1
      `),
      // idx_invoice_issue_alerts_created_at serves the window.
      db.execute(sql`
        SELECT kind, count(*)::int AS count
        FROM invoice_issue_alerts
        WHERE created_at >= NOW() - INTERVAL '1 hour'
        GROUP BY kind
      `),
      // A failure row stays only while the decided file is missing; a problem
      // names its EN 16931 term before the colon.
      db.execute(sql`
        SELECT COALESCE(split_part(p.problem, ':', 1), 'error') AS reason, count(*)::int AS count
        FROM invoice_einvoice_failures f
        LEFT JOIN LATERAL unnest(f.problems) AS p(problem) ON true
        GROUP BY 1
      `),
      // The station limit statuses: the health each cycle stored for its site.
      db.execute(sql`
        SELECT limit_health FROM site_load_management WHERE is_enabled = true
      `),
      // Jobs a stopped worker left started, in the short gauge window;
      // idx_worker_job_logs_started_at serves it.
      db.execute(sql`
        SELECT queue, count(*)::int AS unfinished
        FROM worker_job_logs
        WHERE started_at >= ${unfinished.since}
          AND started_at < ${unfinished.before}
          AND status = 'started'
        GROUP BY queue
      `),
    ]);

    // Reset first, so a label that no longer has rows drops out.
    workerJobsLastHour.reset();
    for (const row of rows(jobRows)) {
      workerJobsLastHour.set(
        { queue: String(row['queue']), status: String(row['status']) },
        num(row, 'count'),
      );
    }
    workerJobDurationAvgMs.reset();
    workerJobDurationMaxMs.reset();
    for (const row of rows(durationRows)) {
      const queue = String(row['queue']);
      workerJobDurationAvgMs.set({ queue }, num(row, 'avg_ms'));
      workerJobDurationMaxMs.set({ queue }, num(row, 'max_ms'));
    }
    cronJobLastFailed.reset();
    cronJobOverdue.reset();
    for (const row of rows(cronRows)) {
      const name = String(row['name']);
      cronJobLastFailed.set({ name }, num(row, 'failed'));
      const overdue = isCronOverdueRecently(
        {
          schedule: String(row['schedule']),
          lastRunAt: toDateOrNull(row['last_run_at'] as RawTimestamp),
          updatedAt: toDateOrNull(row['updated_at'] as RawTimestamp),
          createdAt: toDateOrNull(row['created_at'] as RawTimestamp),
        },
        now,
      );
      cronJobOverdue.set({ name }, overdue ? 1 : 0);
    }
    workerJobsUnfinished.reset();
    for (const row of rows(unfinishedRows)) {
      workerJobsUnfinished.set({ queue: String(row['queue']) }, num(row, 'unfinished'));
    }

    const load = rows(loadRows)[0];
    loadManagementSitesEnabled.set(num(load, 'enabled'));
    loadManagementSitesOverCapacity.set(num(load, 'over_capacity'));
    loadManagementSitesSendFailed.set(num(load, 'send_failed'));
    loadManagementAppliedAgeMaxSeconds.set(num(load, 'applied_age_max'));
    loadManagementSupplyCreditKw.set(num(load, 'supply_credit_kw'));
    const evse = rows(evseRows)[0];
    loadManagementEvseSessionsPaused.set(num(evse, 'paused'));
    // Every reply always exports, so an alert on rejected reads 0 instead of no data.
    loadAllocationEntriesLastHour.reset();
    for (const reply of ['accepted', 'rejected', 'not_sent', 'no_reply', 'pending']) {
      loadAllocationEntriesLastHour.set({ reply }, 0);
    }
    for (const row of rows(replyRows)) {
      loadAllocationEntriesLastHour.set({ reply: String(row['reply']) }, num(row, 'count'));
    }

    departuresScheduled.reset();
    for (const row of rows(departureRows)) {
      departuresScheduled.set({ readiness: String(row['readiness']) }, num(row, 'count'));
    }
    // Both kinds always export, so an alert on missed reads 0 instead of no data.
    departureNoticesLastHour.reset();
    departureNoticesLastHour.set({ kind: 'at_risk' }, 0);
    departureNoticesLastHour.set({ kind: 'missed' }, 0);
    for (const row of rows(noticeRows)) {
      departureNoticesLastHour.set({ kind: String(row['kind']) }, num(row, 'count'));
    }
    departuresCompletedLast24h.reset();
    for (const row of rows(outcomeRows)) {
      departuresCompletedLast24h.set({ outcome: String(row['outcome']) }, num(row, 'count'));
    }

    const plan = rows(planRows)[0];
    chargingPlansStale.set(num(plan, 'stale'));
    chargingPlanStalenessMaxSeconds.set(num(plan, 'staleness_max'));
    chargingPlanRuntimeMaxMs.set(num(plan, 'runtime_max'));

    energyAssetsTotal.reset();
    energyAssetsReadingStale.reset();
    for (const row of rows(assetRows)) {
      const type = String(row['type']);
      energyAssetsTotal.set({ type }, num(row, 'total'));
      energyAssetsReadingStale.set({ type }, num(row, 'stale'));
    }

    const depot = rows(depotRows)[0];
    depotInterfaceEnabled.set(interfaceOn ? 1 : 0);
    depotSystemsEnabled.set(num(depot, 'enabled'));
    depotSystemsAuthLocked.set(num(depot, 'locked'));
    depotSystemRefusedRequests.reset();
    for (const row of rows(refusedRows)) {
      depotSystemRefusedRequests.set({ reason: String(row['reason']) }, num(row, 'count'));
    }

    securityEventsCriticalLastHour.set(num(rows(securityRows)[0], 'critical'));

    // Every kind always exports, so an alert reads 0 instead of no data.
    invoiceIssueProblemsLastHour.reset();
    for (const kind of INVOICE_ISSUE_ALERT_KINDS) invoiceIssueProblemsLastHour.set({ kind }, 0);
    for (const row of rows(invoiceAlertRows)) {
      invoiceIssueProblemsLastHour.set({ kind: String(row['kind']) }, num(row, 'count'));
    }
    einvoicesFailing.reset();
    const failing = new Map<string, number>();
    for (const row of rows(einvoiceFailureRows)) {
      const reason = einvoiceFailureReason(row['reason']);
      failing.set(reason, (failing.get(reason) ?? 0) + num(row, 'count'));
    }
    for (const [reason, count] of failing) einvoicesFailing.set({ reason }, count);
    setStationLimitStatuses(limitSiteRows);
  } catch (err) {
    // fail-open: the gauges keep their previous values until the next tick.
    logger.error(err, 'Failed to collect feature metrics');
  }
}

const EINVOICE_FAILURE_REASONS: ReadonlySet<string> = new Set<string>([
  ...EINVOICE_MODEL_PROBLEMS,
  'error',
]);

/**
 * The `reason` label of a failing e-invoice: a known model problem, `error`
 * for a failure without one, anything else `other`. The label comes from
 * stored text, so an unknown value never becomes its own series (and never
 * carries an invoice number or other data into Prometheus).
 */
export function einvoiceFailureReason(value: unknown): string {
  return typeof value === 'string' && EINVOICE_FAILURE_REASONS.has(value) ? value : 'other';
}

/** A lowered limit no reading proves for this long raises the warning. */
export const WAITING_FOR_READING_ALERT_MS = 15 * 60_000;

/**
 * The stations by limit status of every site with load management on, from
 * the health snapshot its cycle stored after the send (`siteLimitHealth`, the
 * derivation of the Load Management tab). A site without one counts nothing.
 */
function setStationLimitStatuses(siteRows: unknown): void {
  const nowMs = Date.now();
  const counts = new Map<string, number>([['in_force', 0]]);
  for (const state of STATION_LIMIT_STATES) counts.set(state, 0);
  let waitingLong = 0;
  for (const site of rows(siteRows)) {
    for (const station of parseSiteLimitHealth(site['limit_health'])?.stations ?? []) {
      if (station.limitStatus.length === 0) {
        counts.set('in_force', (counts.get('in_force') ?? 0) + 1);
      }
      for (const issue of station.limitStatus) {
        counts.set(issue.state, (counts.get(issue.state) ?? 0) + 1);
      }
      const since = station.awaitingReadingSinceMs;
      if (since != null && nowMs - since > WAITING_FOR_READING_ALERT_MS) waitingLong += 1;
    }
  }
  loadManagementStationsByLimitStatus.reset();
  for (const [status, count] of counts) loadManagementStationsByLimitStatus.set({ status }, count);
  loadManagementStationsWaitingForReadingLong.set(waitingLong);
}
