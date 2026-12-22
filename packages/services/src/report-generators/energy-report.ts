// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, and, gte, lt, eq, count, type SQL } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  chargingStations,
  sites,
  getSystemTimezone,
  inOperatorStation,
} from '@evtivity/database';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { PdfReportBuilder } from './pdf-builder.js';
import { loadPdfBranding } from '../pdf-branding.js';
import type { UiLanguage } from '@evtivity/lib/languages';
import type { ReportGeneratorResult } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';
import { csvRows, dateCell, fixedCell, pdfRows } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds, reportFileName } from './report-dates.js';
import {
  readStationFilters,
  sessionFilterConditions,
  type StationReportFilters,
} from './station-filters.js';

interface Filters extends StationReportFilters {
  /** The company time zone the report days start and end in. */
  timeZone: string;
}

/** The sessions the report covers: its period, filters and site scope. */
function sessionConditions(filters: Filters): SQL[] {
  // Sessions of conformance test stations are never reported.
  const conditions: SQL[] = [
    inOperatorStation(chargingSessions.stationId),
    ...sessionFilterConditions(filters),
  ];
  const { from, until } = reportDayBounds(filters.dateFrom, filters.dateTo, filters.timeZone);
  if (from != null) conditions.push(gte(chargingSessions.startedAt, from));
  if (until != null) conditions.push(lt(chargingSessions.startedAt, until));
  return conditions;
}

interface EnergyByDay {
  date: string;
  energyKwh: number;
  sessionCount: number;
}

interface EnergyByStation {
  stationName: string;
  siteName: string;
  energyKwh: number;
  sessionCount: number;
}

interface EnergyBySite {
  siteName: string;
  energyKwh: number;
  sessionCount: number;
  avgKwhPerSession: number;
}

async function queryEnergyByDay(filters: Filters, tz: string): Promise<EnergyByDay[]> {
  return db
    .select({
      date: sql<string>`date_trunc('day', ${chargingSessions.startedAt} AT TIME ZONE ${tz})::date::text`,
      energyKwh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric / 1000), 0)`,
      sessionCount: count(),
    })
    .from(chargingSessions)
    .where(and(...sessionConditions(filters)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
}

async function queryEnergyByStation(filters: Filters, noSite: string): Promise<EnergyByStation[]> {
  const rows = await db
    .select({
      stationName: sql<string>`coalesce(${chargingStations.stationId}, ${chargingStations.id}::text)`,
      siteName: sql<string>`coalesce(${sites.name}, ${noSite})`,
      energyKwh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric / 1000), 0)`,
      sessionCount: count(),
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
    .where(and(...sessionConditions(filters)))
    .groupBy(chargingStations.id, chargingStations.stationId, sites.name)
    .orderBy(sql`3 desc`);

  return rows;
}

async function queryEnergyBySite(filters: Filters, noSite: string): Promise<EnergyBySite[]> {
  const rows = await db
    .select({
      siteName: sql<string>`coalesce(${sites.name}, ${noSite})`,
      energyKwh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric / 1000), 0)`,
      sessionCount: count(),
      avgKwhPerSession: sql<number>`coalesce(avg(${chargingSessions.energyDeliveredWh}::numeric / 1000), 0)`,
    })
    .from(chargingSessions)
    .leftJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
    .where(and(...sessionConditions(filters)))
    .groupBy(sites.id, sites.name)
    .orderBy(sql`2 desc`);

  return rows;
}

export async function generateEnergyReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<ReportGeneratorResult> {
  const tz = await getSystemTimezone();
  const filters = { ...readStationFilters(rawFilters, siteIds), timeZone: tz };
  const rl = reportLocale(language, format);
  const { common, columns } = rl.labels;
  const l = rl.labels.energy;

  const [byDay, byStation, bySite] = await Promise.all([
    queryEnergyByDay(filters, tz),
    queryEnergyByStation(filters, common.noSite),
    queryEnergyBySite(filters, common.noSite),
  ]);

  const totalKwh = bySite.reduce((sum, r) => sum + parseFloat(String(r.energyKwh)), 0);
  const totalSessions = bySite.reduce((sum, r) => sum + parseFloat(String(r.sessionCount)), 0);
  const kwh = (value: unknown) => fixedCell(parseFloat(String(value)), 2);

  const dayHeaders = [columns.date, columns.energyKwh, columns.sessions];
  const dayRows: unknown[][] = byDay.map((r) => [
    dateCell(r.date),
    kwh(r.energyKwh),
    r.sessionCount,
  ]);
  const stationHeaders = [columns.station, columns.site, columns.energyKwh, columns.sessions];
  const stationRows: unknown[][] = byStation.map((r) => [
    r.stationName,
    r.siteName,
    kwh(r.energyKwh),
    r.sessionCount,
  ]);
  const siteHeaders = [
    columns.site,
    columns.energyKwh,
    columns.sessions,
    l.columns.avgKwhPerSession,
  ];
  const siteRows: unknown[][] = bySite.map((r) => [
    r.siteName,
    kwh(r.energyKwh),
    r.sessionCount,
    kwh(r.avgKwhPerSession),
  ]);

  if (format === 'csv') {
    const rows: unknown[][] = [
      ...dayRows,
      [],
      stationHeaders,
      ...stationRows,
      [],
      siteHeaders,
      ...siteRows,
    ];
    const csv = buildCsv(dayHeaders, csvRows(rows));
    return {
      data: Buffer.from(csv, 'utf-8'),
      fileName: reportFileName('energy-report', filters.dateFrom, filters.dateTo, 'csv'),
    };
  } else if (format === 'xlsx') {
    const data = await buildXlsx([
      { name: l.sheets.byDay, headers: dayHeaders, rows: dayRows },
      { name: l.sheets.byStation, headers: stationHeaders, rows: stationRows },
      { name: l.sheets.bySite, headers: siteHeaders, rows: siteRows },
    ]);
    return {
      data,
      fileName: reportFileName('energy-report', filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }

  // PDF
  const pdf = new PdfReportBuilder(rl.language, await loadPdfBranding());
  pdf.addTitle(l.title);
  pdf.addSubtitle(rl.period(filters.dateFrom, filters.dateTo, common.allTime));
  pdf.addSummaryRow(
    rl.summary(l.summary.totalEnergy),
    rl.fill(common.kwh, { value: rl.number(totalKwh, 2) }),
  );
  pdf.addSummaryRow(rl.summary(l.summary.totalSessions), rl.number(totalSessions));

  pdf.addTable(dayHeaders, pdfRows(dayRows, rl));
  pdf.addTable(stationHeaders, pdfRows(stationRows, rl));
  pdf.addTable(siteHeaders, pdfRows(siteRows, rl));

  const data = await pdf.build();
  return {
    data,
    fileName: reportFileName('energy-report', filters.dateFrom, filters.dateTo, 'pdf'),
  };
}
