// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { db, getSystemTimezone, countedStationSql } from '@evtivity/database';
import { portOutageCtes, roundedUptime } from '../port-outages.js';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { PdfReportBuilder } from './pdf-builder.js';
import { loadPdfBranding } from '../pdf-branding.js';
import type { UiLanguage } from '@evtivity/lib/languages';
import type { ReportGeneratorResult } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';
import { codeCell, csvRows, dateCell, pdfRows, percentCell } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds, reportFileName } from './report-dates.js';
import {
  readStationFilters,
  stationFilterConditions,
  type StationReportFilters,
} from './station-filters.js';

interface Filters extends StationReportFilters {
  /** The company time zone the report days start and end in. */
  timeZone: string;
}

/**
 * `AND ...` conditions on the station alias `cs`: a station that counts (accepted,
 * never a conformance test station), the site and station filters and the report's site scope.
 */
function stationCondition(filters: Filters): SQL {
  const conditions = [
    sql.raw(countedStationSql('cs')),
    ...stationFilterConditions(filters, {
      siteId: sql.raw('cs.site_id'),
      stationId: sql.raw('cs.id'),
    }),
  ];
  return sql`AND ${sql.join(conditions, sql` AND `)}`;
}

/** The CSV and XLSX value of the uptime of a station without a recorded status. */
const NO_UPTIME = 'n/a';

export interface HealthPeriod {
  since: Date;
  end: Date;
  sinceIso: string;
  endIso: string;
}

/**
 * The period the station health covers: the report days in the company time
 * zone, ending at now at the latest, else the last 30 days.
 */
export function getDateRange(
  dateFrom: string | undefined,
  dateTo: string | undefined,
  timeZone: string,
  now: Date = new Date(),
): HealthPeriod {
  const bounds = reportDayBounds(dateFrom, dateTo, timeZone);
  const end = bounds.until != null && bounds.until.getTime() < now.getTime() ? bounds.until : now;
  const since = bounds.from ?? new Date(end.getTime() - 30 * 86400000);
  return { since, end, sinceIso: since.toISOString(), endIso: end.toISOString() };
}

interface StationUptime {
  stationName: string;
  siteName: string;
  portCount: number;
  /** Null for a station without a recorded status. */
  uptimePercent: number | null;
  downtimeMinutes: number;
}

interface FaultFrequency {
  stationName: string;
  faultCount: number;
}

interface DowntimeIncident {
  stationName: string;
  evseId: number;
  status: string;
  startedAt: string;
  durationMinutes: number;
}

async function queryStationUptime(
  filters: Filters,
  period: HealthPeriod,
): Promise<StationUptime[]> {
  const { sinceIso, endIso } = period;

  const stationFilter = stationCondition(filters);

  const rows = await db.execute(sql`
    WITH ports AS (
      SELECT e.id, e.station_id, e.evse_id
      FROM evses e
      INNER JOIN charging_stations cs ON cs.id = e.station_id
      WHERE e.retired_at IS NULL ${stationFilter}
    ),
    ${portOutageCtes({ from: sql`${sinceIso}::timestamptz`, to: sql`${endIso}::timestamptz` })},
    station_data AS (
      SELECT
        p.station_id,
        COUNT(*) AS port_count,
        AVG(u.uptime_pct) AS uptime_pct,
        COALESCE(SUM(u.down_minutes), 0) AS total_down_minutes
      FROM ports p
      LEFT JOIN port_uptime u ON u.station_id = p.station_id AND u.evse_id = p.evse_id
      GROUP BY p.station_id
    )
    SELECT
      cs.station_id AS station_name,
      COALESCE(s.name, '') AS site_name,
      sd.port_count,
      sd.uptime_pct,
      sd.total_down_minutes
    FROM station_data sd
    INNER JOIN charging_stations cs ON cs.id = sd.station_id
    LEFT JOIN sites s ON s.id = cs.site_id
    ORDER BY sd.uptime_pct ASC NULLS LAST
  `);

  return (
    rows as unknown as Array<{
      station_name: string;
      site_name: string;
      port_count: string;
      uptime_pct: string | null;
      total_down_minutes: string;
    }>
  ).map((r) => ({
    stationName: r.station_name,
    siteName: r.site_name,
    portCount: Number(r.port_count),
    uptimePercent: roundedUptime(r.uptime_pct),
    downtimeMinutes: Math.round(Number(r.total_down_minutes)),
  }));
}

async function queryFaultFrequency(
  filters: Filters,
  period: HealthPeriod,
): Promise<FaultFrequency[]> {
  const { sinceIso, endIso } = period;

  const stationFilter = stationCondition(filters);

  const rows = await db.execute(sql`
    SELECT
      cs.station_id AS station_name,
      COUNT(*) AS fault_count
    FROM port_status_log psl
    INNER JOIN charging_stations cs ON cs.id = psl.station_id
    WHERE psl.new_status = 'faulted'
      AND psl.timestamp >= ${sinceIso}::timestamptz
      AND psl.timestamp < ${endIso}::timestamptz
      ${stationFilter}
    GROUP BY cs.station_id
    ORDER BY fault_count DESC
    LIMIT 50
  `);

  return (rows as unknown as Array<{ station_name: string; fault_count: string }>).map((r) => ({
    stationName: r.station_name,
    faultCount: Number(r.fault_count),
  }));
}

async function queryDowntimeIncidents(
  filters: Filters,
  period: HealthPeriod,
): Promise<DowntimeIncident[]> {
  const { sinceIso, endIso } = period;
  const stationFilter = stationCondition(filters);
  const tz = filters.timeZone;
  // The outages that began in the period, until the port could charge again or the period end.
  const rows = await db.execute(sql`
    WITH ports AS (
      SELECT e.id, e.station_id, e.evse_id
      FROM evses e
      INNER JOIN charging_stations cs ON cs.id = e.station_id
      WHERE true ${stationFilter}
    ),
    ${portOutageCtes({ from: sql`'-infinity'::timestamptz`, to: sql`${endIso}::timestamptz` })}
    SELECT
      cs.station_id AS station_name,
      o.evse_id,
      o.status,
      (o.started_at AT TIME ZONE ${tz})::text AS started_at,
      EXTRACT(EPOCH FROM (o.ended_at - o.started_at)) / 60 AS duration_minutes
    FROM port_outages o
    INNER JOIN charging_stations cs ON cs.id = o.station_id
    WHERE o.started_at >= ${sinceIso}::timestamptz
    ORDER BY o.started_at DESC
    LIMIT 500
  `);

  return (
    rows as unknown as Array<{
      station_name: string;
      evse_id: number;
      status: string;
      started_at: string;
      duration_minutes: string;
    }>
  ).map((r) => ({
    stationName: r.station_name,
    evseId: r.evse_id,
    status: r.status,
    startedAt: r.started_at,
    durationMinutes: Math.round(Number(r.duration_minutes)),
  }));
}

export async function generateStationHealthReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<ReportGeneratorResult> {
  const tz = await getSystemTimezone();
  const filters = { ...readStationFilters(rawFilters, siteIds), timeZone: tz };
  const period = getDateRange(filters.dateFrom, filters.dateTo, tz);
  const rl = reportLocale(language, format);
  const { common, columns } = rl.labels;
  const l = rl.labels.stationHealth;

  const [uptime, faults, incidents] = await Promise.all([
    queryStationUptime(filters, period),
    queryFaultFrequency(filters, period),
    queryDowntimeIncidents(filters, period),
  ]);

  const known = uptime.flatMap((r) => r.uptimePercent ?? []);
  const avgUptime = roundedUptime(
    known.length === 0 ? null : known.reduce((s, v) => s + v, 0) / known.length,
  );

  const uptimeHeaders = [
    columns.station,
    columns.site,
    l.columns.ports,
    l.columns.uptimePercent,
    l.columns.downtimeMin,
  ];
  const uptimeRows: unknown[][] = uptime.map((r) => [
    r.stationName,
    r.siteName,
    r.portCount,
    r.uptimePercent == null
      ? codeCell(NO_UPTIME, { [NO_UPTIME]: common.notAvailable })
      : percentCell(r.uptimePercent),
    r.downtimeMinutes,
  ]);
  const faultHeaders = [columns.station, l.columns.faultCount];
  const faultRows: unknown[][] = faults.map((f) => [f.stationName, f.faultCount]);
  const incidentHeaders = [
    columns.station,
    l.columns.evse,
    columns.status,
    columns.started,
    columns.durationMin,
  ];
  const incidentRow = (i: DowntimeIncident): unknown[] => [
    i.stationName,
    i.evseId,
    codeCell(i.status, rl.labels.values.portStatuses),
    dateCell(i.startedAt),
    i.durationMinutes,
  ];

  if (format === 'csv') {
    const rows: unknown[][] = [
      ...uptimeRows,
      [],
      [l.sheets.faultFrequency],
      faultHeaders,
      ...faultRows,
      [],
      [l.sheets.downtimeIncidents],
      incidentHeaders,
      ...incidents.map(incidentRow),
    ];
    const csv = buildCsv(uptimeHeaders, csvRows(rows));
    return {
      data: Buffer.from(csv, 'utf-8'),
      fileName: reportFileName('station-health', filters.dateFrom, filters.dateTo, 'csv'),
    };
  } else if (format === 'xlsx') {
    const tables: Array<{ name: string; headers: string[]; rows: unknown[][] }> = [
      { name: l.sheets.uptime, headers: uptimeHeaders, rows: uptimeRows },
    ];

    if (faults.length > 0) {
      tables.push({ name: l.sheets.faultFrequency, headers: faultHeaders, rows: faultRows });
    }

    tables.push({
      name: l.sheets.downtimeIncidents,
      headers: incidentHeaders,
      rows: incidents.map(incidentRow),
    });

    const data = await buildXlsx(tables);
    return {
      data,
      fileName: reportFileName('station-health', filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }

  const pdf = new PdfReportBuilder(rl.language, await loadPdfBranding());
  pdf.addTitle(l.title);
  pdf.addSubtitle(rl.period(filters.dateFrom, filters.dateTo, common.last30Days));
  pdf.addSummaryRow(
    rl.summary(l.summary.averageUptime),
    avgUptime == null ? common.notAvailable : rl.percent(avgUptime),
  );
  pdf.addSummaryRow(rl.summary(l.summary.stationsReported), rl.number(uptime.length));
  if (uptime.length === 0) pdf.addNote(common.noStations);
  else if (avgUptime == null) pdf.addNote(l.noUptime);

  pdf.addTable(uptimeHeaders, pdfRows(uptimeRows, rl));

  if (faults.length > 0) {
    pdf.addTable(faultHeaders, pdfRows(faultRows, rl));
  }

  pdf.addTable(incidentHeaders, pdfRows(incidents.slice(0, 200).map(incidentRow), rl));

  const data = await pdf.build();
  return {
    data,
    fileName: reportFileName('station-health', filters.dateFrom, filters.dateTo, 'pdf'),
  };
}
