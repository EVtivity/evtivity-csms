// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, and, eq, count, inArray, type SQL } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  sites,
  chargingStations,
  paymentRecords,
  getSystemTimezone,
  getCompanyCurrency,
  inOperatorStation,
} from '@evtivity/database';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { PdfReportBuilder } from './pdf-builder.js';
import { loadPdfBranding } from '../pdf-branding.js';
import type { UiLanguage } from '@evtivity/lib/languages';
import { inCompanyCurrency } from '../company-currency.js';
import {
  queryRevenue,
  revenueItem,
  EMPTY_REVENUE,
  itemProfitCents,
  paymentsKeptCentsSql,
  sumRevenue,
  type RevenueTotals,
} from '../session-revenue.js';
import { MoneyCell, codeCell, moneyCell, csvRows, dateCell, pdfRows } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportFileName } from './report-dates.js';
import {
  readStationFilters,
  sessionFilterConditions,
  stationFilterConditions,
  type StationReportFilters,
} from './station-filters.js';
import type { ReportGeneratorResult } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/** The sessions the report covers: its period, filters and site scope. */
function sessionConditions(filters: StationReportFilters, tz: string): SQL[] {
  // Sessions of conformance test stations are never reported.
  const conditions: SQL[] = [
    inOperatorStation(chargingSessions.stationId),
    ...sessionFilterConditions(filters),
  ];
  // Compare startedAt projected into the system timezone so YYYY-MM-DD
  // filters mean "the operator's local day" instead of UTC midnight.
  if (filters.dateFrom != null) {
    conditions.push(
      sql`(${chargingSessions.startedAt} AT TIME ZONE ${tz})::date >= ${filters.dateFrom}::date`,
    );
  }
  if (filters.dateTo != null) {
    conditions.push(
      sql`(${chargingSessions.startedAt} AT TIME ZONE ${tz})::date <= ${filters.dateTo}::date`,
    );
  }
  return conditions;
}

interface RevenueByDay {
  date: string;
  revenue: RevenueTotals;
}

interface RevenueBySite {
  siteName: string;
  revenue: RevenueTotals;
  /** Energy of the sessions started in the period. */
  energyKwh: number;
}

interface PaymentBreakdown {
  status: string;
  count: number;
  totalCents: number;
}

/** The revenue items (session-revenue.ts) the report covers, fees included. */
function revenueConditions(filters: StationReportFilters, tz: string): SQL[] {
  const where = stationFilterConditions(filters, revenueItem);
  if (filters.dateFrom != null) {
    where.push(
      sql`(${revenueItem.occurredAt} AT TIME ZONE ${tz})::date >= ${filters.dateFrom}::date`,
    );
  }
  if (filters.dateTo != null) {
    where.push(
      sql`(${revenueItem.occurredAt} AT TIME ZONE ${tz})::date <= ${filters.dateTo}::date`,
    );
  }
  return where;
}

// Electricity cost and profit come from the revenue items, as on the Dashboard
// (itemProfitCents): a fleet invoice paid later moves the cost of its sessions with
// their revenue, so a closed month keeps its profit.
async function queryRevenueByDay(
  filters: StationReportFilters,
  tz: string,
  currency: string,
): Promise<RevenueByDay[]> {
  const revenue = await queryRevenue({
    companyCurrency: currency,
    key: sql`date_trunc('day', ${revenueItem.occurredAt} AT TIME ZONE ${tz})::date`,
    where: revenueConditions(filters, tz),
  });
  return [...revenue]
    .flatMap(([date, totals]) => (date == null ? [] : [{ date, revenue: totals }]))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function queryRevenueBySite(
  filters: StationReportFilters,
  tz: string,
  currency: string,
  noSite: string,
): Promise<RevenueBySite[]> {
  const billed = inCompanyCurrency(chargingSessions.currency, currency);

  const [rows, revenue] = await Promise.all([
    db
      .select({
        siteId: sites.id,
        siteName: sql<string>`coalesce(${sites.name}, ${noSite})`,
        energyKwh: sql<number>`coalesce(sum(${chargingSessions.energyDeliveredWh}::numeric / 1000), 0)::float8`,
      })
      .from(chargingSessions)
      .leftJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
      .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
      .where(and(...sessionConditions(filters, tz), billed))
      .groupBy(sites.id, sites.name),
    queryRevenue({
      companyCurrency: currency,
      key: revenueItem.siteId,
      where: revenueConditions(filters, tz),
    }),
  ]);

  const bySite = new Map<string | null, RevenueBySite>();
  for (const row of rows) {
    bySite.set(row.siteId, {
      siteName: row.siteName,
      revenue: EMPTY_REVENUE,
      energyKwh: row.energyKwh,
    });
  }
  // Sites with revenue but no billed session in the range (reservation fees, paid invoices).
  const missing = [...revenue.keys()].filter((id): id is string => id != null && !bySite.has(id));
  if (missing.length > 0) {
    const names = await db
      .select({ id: sites.id, name: sites.name })
      .from(sites)
      .where(inArray(sites.id, missing));
    for (const site of names) {
      bySite.set(site.id, { siteName: site.name, revenue: EMPTY_REVENUE, energyKwh: 0 });
    }
  }
  for (const [siteId, totals] of revenue) {
    const site = bySite.get(siteId) ?? { siteName: noSite, revenue: totals, energyKwh: 0 };
    bySite.set(siteId, { ...site, revenue: totals });
  }
  // Biggest sites first.
  return [...bySite.values()].sort((a, b) => b.revenue.grossCents - a.revenue.grossCents);
}

async function queryPaymentBreakdown(
  filters: StationReportFilters,
  tz: string,
  currency: string,
): Promise<PaymentBreakdown[]> {
  return db
    .select({
      status: paymentRecords.status,
      count: count(),
      totalCents: sql<number>`${paymentsKeptCentsSql(currency)}::float8`,
    })
    .from(paymentRecords)
    .innerJoin(chargingSessions, eq(paymentRecords.sessionId, chargingSessions.id))
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .where(and(...sessionConditions(filters, tz)))
    .groupBy(paymentRecords.status);
}

export async function generateRevenueReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<ReportGeneratorResult> {
  const filters = readStationFilters(rawFilters, siteIds);
  const rl = reportLocale(language, format);
  const { common, columns } = rl.labels;
  const l = rl.labels.revenue;
  const [tz, currency] = await Promise.all([getSystemTimezone(), getCompanyCurrency()]);
  const money = (cents: number): MoneyCell => moneyCell(cents, currency);

  const [byDay, bySite, payments] = await Promise.all([
    queryRevenueByDay(filters, tz, currency),
    queryRevenueBySite(filters, tz, currency, common.noSite),
    queryPaymentBreakdown(filters, tz, currency),
  ]);

  const total = sumRevenue(bySite.map((r) => r.revenue));

  // Revenue is billed sessions and reservation fees minus refunds
  // (session-revenue.ts); unpaid account sessions are a column of their own
  // (billed on account), and so are sessions nobody can be billed for
  // (uncollected); neither is revenue. Profit is revenue excluding tax minus the electricity
  // cost of the same sessions: the tax collected is owed to the tax authority, not earned.
  // Sessions without an electricity cost are left out of profit and counted in a column.
  const moneyColumns = [
    rl.moneyHeader(l.columns.revenue, currency, common.inclTax),
    rl.moneyHeader(l.columns.tax, currency),
    rl.moneyHeader(l.columns.revenue, currency, common.exclTax),
    rl.moneyHeader(l.columns.electricityCost, currency),
    rl.moneyHeader(l.columns.profit, currency),
    rl.moneyHeader(l.columns.billedOnAccount, currency, common.inclTax),
    rl.moneyHeader(l.columns.uncollected, currency, common.inclTax),
  ];
  const moneyCells = (r: RevenueTotals): MoneyCell[] => [
    money(r.grossCents),
    money(r.taxCents),
    money(r.netCents),
    money(r.sessionElectricityCostCents),
    money(itemProfitCents(r)),
    money(r.billedOnAccountCents),
    money(r.uncollectedCents),
  ];
  const dayHeaders = [
    columns.date,
    ...moneyColumns,
    columns.sessions,
    l.columns.sessionsWithoutElectricityCost,
  ];
  const dayRows = byDay.map((r) => [
    dateCell(r.date),
    ...moneyCells(r.revenue),
    r.revenue.sessionCount,
    r.revenue.costMissingCount,
  ]);
  const siteHeaders = [
    columns.site,
    ...moneyColumns,
    columns.sessions,
    l.columns.sessionsWithoutElectricityCost,
    columns.energyKwh,
  ];
  const siteRows = bySite.map((r) => [
    r.siteName,
    ...moneyCells(r.revenue),
    r.revenue.sessionCount,
    r.revenue.costMissingCount,
    Math.round(r.energyKwh * 10) / 10,
  ]);
  const paymentHeaders = [
    l.columns.paymentStatus,
    columns.count,
    rl.moneyHeader(columns.total, currency),
  ];
  const paymentRows = payments.map((r) => [
    codeCell(r.status, rl.labels.values.paymentStatuses),
    r.count,
    money(r.totalCents),
  ]);

  if (format === 'csv') {
    const rows: unknown[][] = [...dayRows, [], siteHeaders, ...siteRows, [], paymentHeaders];
    rows.push(...paymentRows);

    rows.push([], [l.profitNote]);

    const csv = buildCsv(dayHeaders, csvRows(rows));
    return {
      data: Buffer.from(csv, 'utf-8'),
      fileName: reportFileName('revenue-report', filters.dateFrom, filters.dateTo, 'csv'),
    };
  } else if (format === 'xlsx') {
    const data = await buildXlsx([
      { name: l.sheets.byDay, headers: dayHeaders, rows: dayRows },
      { name: l.sheets.bySite, headers: siteHeaders, rows: siteRows },
      { name: l.sheets.payments, headers: paymentHeaders, rows: paymentRows },
      { name: l.sheets.notes, headers: [l.columns.profit], rows: [[l.profitNote]] },
    ]);
    return {
      data,
      fileName: reportFileName('revenue-report', filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }

  // PDF
  const fmt = (cents: number): string => rl.money(cents, currency);
  const pdf = new PdfReportBuilder(rl.language, await loadPdfBranding());
  pdf.addTitle(l.title);
  pdf.addSubtitle(rl.period(filters.dateFrom, filters.dateTo, common.allTime));
  pdf.addSummaryRow(rl.summary(l.summary.totalRevenueInclTax), fmt(total.grossCents));
  pdf.addSummaryRow(rl.summary(l.summary.totalTax), fmt(total.taxCents));
  pdf.addSummaryRow(rl.summary(l.summary.totalRevenueExclTax), fmt(total.netCents));
  pdf.addSummaryRow(
    rl.summary(l.summary.totalElectricityCost),
    fmt(total.sessionElectricityCostCents),
  );
  pdf.addSummaryRow(rl.summary(l.summary.totalProfit), fmt(itemProfitCents(total)));
  pdf.addSummaryRow(
    rl.summary(l.summary.totalSessionsWithoutElectricityCost),
    rl.number(total.costMissingCount),
  );
  pdf.addSummaryRow(rl.summary(l.summary.totalBilledOnAccount), fmt(total.billedOnAccountCents));
  pdf.addSummaryRow(rl.summary(l.summary.totalUncollected), fmt(total.uncollectedCents));
  pdf.addSummaryRow(rl.summary(l.summary.totalSessions), rl.number(total.sessionCount));

  pdf.addNote(l.profitNote);

  pdf.addTable(dayHeaders, pdfRows(dayRows, rl));
  pdf.addTable(siteHeaders, pdfRows(siteRows, rl));
  pdf.addTable(paymentHeaders, pdfRows(paymentRows, rl));

  const data = await pdf.build();
  return {
    data,
    fileName: reportFileName('revenue-report', filters.dateFrom, filters.dateTo, 'pdf'),
  };
}
