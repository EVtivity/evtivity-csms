// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { siteStationWindows } from '@evtivity/services/station-site-windows';
import { sql } from 'drizzle-orm';
import {
  client,
  db,
  sites,
  getCompanyCurrency,
  getOcppFleetHealth,
  operatorStationIdSql,
  operatorStationSql,
} from '@evtivity/database';
import { portOutageCtes, roundedUptime } from '@evtivity/services/port-outages';
import {
  queryRevenue,
  revenueItem,
  sumRevenue,
  EMPTY_REVENUE,
} from '@evtivity/services/session-revenue';
import type { Logger } from 'pino';

/** Each run also writes the snapshot of each of this many earlier days that has none. */
export const SNAPSHOT_BACKFILL_DAYS = 7;

export async function dashboardSnapshotHandler(log: Logger): Promise<void> {
  const allSites = await db.select({ id: sites.id, timezone: sites.timezone }).from(sites);

  if (allSites.length === 0) {
    log.info('No sites found, skipping dashboard snapshot');
    return;
  }

  // Ping metrics are global (the fresh ocpp_server_health row of every OCPP
  // process, aggregated); every site's snapshot records the same numbers.
  // Read them once up front instead of N times inside the per-site fan-out.
  const { avgPingLatencyMs, pingSuccessRate } = await getOcppFleetHealth(client);

  const companyCurrency = await getCompanyCurrency();
  const context = { log, avgPingLatencyMs, pingSuccessRate, companyCurrency };

  const CONCURRENCY = 5;
  for (let i = 0; i < allSites.length; i += CONCURRENCY) {
    const batch = allSites.slice(i, i + CONCURRENCY);
    const results = await Promise.allSettled(
      batch.map((site) => snapshotSiteDays(site.id, site.timezone, context)),
    );
    results.forEach((result, idx) => {
      if (result.status === 'rejected') {
        const failed = batch[idx];
        log.error({ siteId: failed?.id, error: result.reason }, 'Failed to snapshot site');
      }
    });
  }

  log.info({ siteCount: allSites.length }, 'Dashboard snapshot complete');
}

interface SnapshotContext {
  log: Logger;
  avgPingLatencyMs: number;
  pingSuccessRate: number;
  companyCurrency: string;
}

/**
 * Yesterday in the site timezone (written again on every run), then each of
 * the SNAPSHOT_BACKFILL_DAYS days before it that has no snapshot yet (a run
 * that failed or did not happen). A backfilled day keeps the station counts
 * and ping health of the run: those are not kept per day.
 */
async function snapshotSiteDays(
  siteId: string,
  timezone: string,
  context: SnapshotContext,
): Promise<void> {
  const dayRows = await db.execute<{ day: string; missing: boolean }>(sql`
    SELECT d::date::text AS day,
           NOT EXISTS (
             SELECT 1 FROM dashboard_snapshots ds
             WHERE ds.site_id = ${siteId} AND ds.snapshot_date = d::date
           ) AS missing
    FROM generate_series(
      (now() AT TIME ZONE ${timezone})::date - ${SNAPSHOT_BACKFILL_DAYS + 1}::int,
      (now() AT TIME ZONE ${timezone})::date - 1,
      interval '1 day'
    ) AS d
    ORDER BY d DESC
  `);
  const [yesterday, ...earlier] = dayRows;
  if (yesterday == null) return;
  await snapshotSite(siteId, timezone, yesterday.day, 'replace', context);
  for (const day of earlier) {
    if (day.missing) await snapshotSite(siteId, timezone, day.day, 'fill', context);
  }
}

/** One site's snapshot of one date: totals through the end of that date in the site timezone. */
export async function snapshotSite(
  siteId: string,
  timezone: string,
  snapshotDate: string,
  mode: 'replace' | 'fill',
  context: SnapshotContext,
): Promise<void> {
  const { log, avgPingLatencyMs, pingSuccessRate, companyCurrency } = context;

  // Day boundaries in UTC for filtering
  const dayBoundaries = await db.execute(sql`
    SELECT
      (${snapshotDate}::date AT TIME ZONE ${timezone}) AS day_start,
      ((${snapshotDate}::date + interval '1 day') AT TIME ZONE ${timezone}) AS day_end
  `);
  const { day_start: dayStartUtc, day_end: dayEndUtc } = dayBoundaries[0] as {
    day_start: string;
    day_end: string;
  };

  // Day boundaries used by every block below; compute once.
  const dayStartIso = new Date(dayStartUtc).toISOString();
  const dayEndIso = new Date(dayEndUtc).toISOString();
  const inDay = sql`cs2.started_at >= ${dayStartIso}::timestamptz AND cs2.started_at < ${dayEndIso}::timestamptz`;

  // Conformance test stations and their sessions never count (revenue leaves
  // them out in session-revenue.ts).
  const operatorStation = sql.raw(operatorStationSql('cs'));
  const operatorSession = sql.raw(operatorStationIdSql('cs2.station_id'));

  // A station that moved here counts from its arrival on.
  const windows = await siteStationWindows([siteId]);

  // The four read blocks (station counts, uptime, sessions+energy, revenue)
  // are all independent of each other. The only cross-block dependency is
  // the upsert at the end. Fire them in parallel to collapse 4 sequential
  // RTTs into one. Ping data is fetched once at the run level (singleton
  // row) and passed in, so it is not part of this fan-out.
  const [stationRows, uptimeRows, sessionRows, revenueRows] = await Promise.all([
    // 1. Station counts: accepted stations, as the live dashboard counts them.
    db.execute(sql`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE cs.is_online = true) AS online
      FROM charging_stations cs
      WHERE cs.site_id = ${siteId} AND cs.onboarding_status = 'accepted' AND ${operatorStation}
    `),

    // 2. Uptime CTE (midnight to midnight in site timezone)
    db.execute(sql`
    WITH ports AS (
      SELECT DISTINCT e.station_id, e.evse_id
      FROM evses e
      INNER JOIN charging_stations cs ON cs.id = e.station_id
      WHERE cs.site_id = ${siteId} AND e.retired_at IS NULL AND ${operatorStation}
    ),
    ${portOutageCtes({
      from: (station) => sql`GREATEST(${dayStartIso}::timestamptz, ${windows.since(station)})`,
      to: sql`LEAST(${dayEndIso}::timestamptz, now())`,
    })},
    station_uptime AS (
      SELECT station_id, AVG(uptime_pct) AS station_uptime_pct
      FROM port_uptime
      GROUP BY station_id
    )
    SELECT
      AVG(station_uptime_pct) AS uptime_percent,
      (SELECT COUNT(*) FROM ports) AS total_ports,
      COUNT(*) FILTER (WHERE station_uptime_pct < 97) AS stations_below_threshold
    FROM station_uptime
  `),

    // 3. Sessions and energy through the end of the day: sessions that
    // happened at the site (site_id is kept when a station moves). Active at
    // the end of the day: started before it and not ended by then.
    db.execute(sql`
      SELECT
        COUNT(*) AS total_sessions,
        COUNT(*) FILTER (WHERE ${inDay}) AS day_sessions,
        COALESCE(SUM(cs2.energy_delivered_wh), 0) AS total_energy_wh,
        COALESCE(SUM(cs2.energy_delivered_wh) FILTER (WHERE ${inDay}), 0) AS day_energy_wh,
        COUNT(*) FILTER (
          WHERE cs2.status = 'active' OR cs2.ended_at >= ${dayEndIso}::timestamptz
        ) AS active_sessions
      FROM charging_sessions cs2
      WHERE cs2.site_id = ${siteId}
        AND cs2.started_at < ${dayEndIso}::timestamptz
        AND ${operatorSession}
    `),

    // 4. Revenue (session-revenue.ts, the definition every revenue view
    // shares) through the end of the day: ended sessions and reservation fees
    // billed in the company currency minus refunds, with the electricity cost of
    // the same sessions, split by the snapshot day and the days before.
    queryRevenue({
      companyCurrency,
      key: sql`${revenueItem.occurredAt} >= ${dayStartIso}::timestamptz`,
      where: [
        sql`${revenueItem.siteId} = ${siteId}`,
        sql`${revenueItem.occurredAt} < ${dayEndIso}::timestamptz`,
      ],
    }),
  ]);

  const stationData = stationRows[0] as { total: string; online: string };
  const totalStations = Number(stationData.total);
  const onlineStations = Number(stationData.online);
  const onlinePercent = totalStations > 0 ? (onlineStations / totalStations) * 100 : 0;

  const uptimeData = uptimeRows[0] as
    | {
        uptime_percent: string | null;
        total_ports: string;
        stations_below_threshold: string;
      }
    | undefined;
  const uptimePercent = roundedUptime(uptimeData?.uptime_percent);
  const totalPorts = Number(uptimeData?.total_ports ?? 0);
  const stationsBelowThreshold = Number(uptimeData?.stations_below_threshold ?? 0);

  const sessData = sessionRows[0] as {
    total_sessions: string;
    day_sessions: string;
    total_energy_wh: string;
    day_energy_wh: string;
    active_sessions: string;
  };
  const dayRevenue = revenueRows.get('true') ?? EMPTY_REVENUE;
  const totalRevenue = sumRevenue(revenueRows.values());
  const totalSessionsNum = Number(sessData.total_sessions);
  const totalRevCents = totalRevenue.grossCents;
  // Average over billed sessions, as the live dashboard computes it.
  const avgRevPerSession =
    totalRevenue.sessionCount > 0
      ? Math.round(totalRevenue.sessionGrossCents / totalRevenue.sessionCount)
      : 0;

  const onConflict =
    mode === 'fill'
      ? sql`ON CONFLICT (site_id, snapshot_date) DO NOTHING`
      : sql`ON CONFLICT (site_id, snapshot_date) DO UPDATE SET
      total_stations = EXCLUDED.total_stations,
      online_stations = EXCLUDED.online_stations,
      online_percent = EXCLUDED.online_percent,
      uptime_percent = EXCLUDED.uptime_percent,
      active_sessions = EXCLUDED.active_sessions,
      total_energy_wh = EXCLUDED.total_energy_wh,
      day_energy_wh = EXCLUDED.day_energy_wh,
      total_sessions = EXCLUDED.total_sessions,
      day_sessions = EXCLUDED.day_sessions,
      connected_stations = EXCLUDED.connected_stations,
      total_revenue_cents = EXCLUDED.total_revenue_cents,
      day_revenue_cents = EXCLUDED.day_revenue_cents,
      avg_revenue_cents_per_session = EXCLUDED.avg_revenue_cents_per_session,
      billed_sessions = EXCLUDED.billed_sessions,
      session_revenue_cents = EXCLUDED.session_revenue_cents,
      total_electricity_cost_cents = EXCLUDED.total_electricity_cost_cents,
      day_electricity_cost_cents = EXCLUDED.day_electricity_cost_cents,
      total_transactions = EXCLUDED.total_transactions,
      day_transactions = EXCLUDED.day_transactions,
      total_ports = EXCLUDED.total_ports,
      stations_below_threshold = EXCLUDED.stations_below_threshold,
      avg_ping_latency_ms = EXCLUDED.avg_ping_latency_ms,
      ping_success_rate = EXCLUDED.ping_success_rate,
      currency = EXCLUDED.currency,
      created_at = now()`;

  await db.execute(sql`
    INSERT INTO dashboard_snapshots (
      site_id, snapshot_date, total_stations, online_stations, online_percent,
      uptime_percent, active_sessions, total_energy_wh, day_energy_wh,
      total_sessions, day_sessions, connected_stations,
      total_revenue_cents, day_revenue_cents, avg_revenue_cents_per_session,
      billed_sessions, session_revenue_cents,
      total_electricity_cost_cents, day_electricity_cost_cents,
      total_transactions, day_transactions, total_ports, stations_below_threshold,
      avg_ping_latency_ms, ping_success_rate, currency,
      created_at
    ) VALUES (
      ${siteId}, ${snapshotDate}::date, ${totalStations}, ${onlineStations}, ${onlinePercent},
      ${uptimePercent}, ${Number(sessData.active_sessions)}, ${Number(sessData.total_energy_wh)}, ${Number(sessData.day_energy_wh)},
      ${totalSessionsNum}, ${Number(sessData.day_sessions)}, ${onlineStations},
      ${totalRevCents}, ${dayRevenue.grossCents}, ${avgRevPerSession},
      ${totalRevenue.sessionCount}, ${totalRevenue.sessionGrossCents},
      ${totalRevenue.sessionElectricityCostCents}, ${dayRevenue.sessionElectricityCostCents},
      ${totalRevenue.itemCount}, ${dayRevenue.itemCount}, ${totalPorts}, ${stationsBelowThreshold},
      ${avgPingLatencyMs}, ${pingSuccessRate}, ${companyCurrency},
      now()
    )
    ${onConflict}
  `);

  log.info({ siteId, snapshotDate, mode }, 'Site snapshot saved');
}
