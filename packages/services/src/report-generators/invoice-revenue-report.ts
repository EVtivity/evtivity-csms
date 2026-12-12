// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { getCompanyCurrency, getSystemTimezone } from '@evtivity/database';
import { localDateInZone } from '@evtivity/lib/departure-schedule';
import type { UiLanguage } from '@evtivity/lib/languages';
import { moneyCell } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds } from './report-dates.js';
import { assertAllSitesScope, readFinanceFilters, type RevenueGroup } from './finance-filters.js';
import { financeListFile } from './invoices-report.js';
import {
  MAX_REVENUE_MONTHS,
  financeRevenue,
  monthStartBefore,
  monthsSpanned,
  type RevenueRow,
} from '../finance-summary.service.js';
import type { ReportGeneratorResult } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/**
 * The days a revenue report covers: the filter days, else the 12 months up to the month
 * of `today` (as the Dashboard revenue figures). Null when the range is longer than
 * `MAX_REVENUE_MONTHS` months.
 */
export function revenueDays(
  dateFrom: string | undefined,
  dateTo: string | undefined,
  today: string,
): { fromDate: string; toDate: string } | null {
  const toDate = dateTo ?? today;
  const fromDate = dateFrom ?? monthStartBefore(toDate, 11);
  if (fromDate > toDate || monthsSpanned(fromDate, toDate) > MAX_REVENUE_MONTHS) return null;
  return { fromDate, toDate };
}

/** Why the revenue filters cannot run, or null: at most `MAX_REVENUE_MONTHS` months. */
export function revenueFiltersError(filters: Record<string, unknown>): string | null {
  const { dateFrom, dateTo } = readFinanceFilters(filters);
  if (dateFrom == null || dateTo == null) return null;
  return revenueDays(dateFrom, dateTo, dateTo) == null
    ? `The revenue report covers at most ${String(MAX_REVENUE_MONTHS)} months`
    : null;
}

/**
 * Net, tax and gross of invoices minus credit notes, credited and received money per
 * issue month or billing period (`financeRevenue`, the Dashboard rule), with a total row.
 * Company currency only: amounts in other currencies are left out and never converted.
 */
export async function generateInvoiceRevenueReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const filters = readFinanceFilters(rawFilters);
  const [timeZone, currency] = await Promise.all([getSystemTimezone(), getCompanyCurrency()]);
  const days = revenueDays(filters.dateFrom, filters.dateTo, localDateInZone(Date.now(), timeZone));
  if (days == null) {
    throw new Error(`The revenue report covers at most ${String(MAX_REVENUE_MONTHS)} months`);
  }
  const { from, until } = reportDayBounds(days.fromDate, days.toDate, timeZone);
  if (from == null || until == null) throw new Error('Revenue report days missing');
  const groupBy: RevenueGroup = filters.groupBy;
  const rows = await financeRevenue({
    groupBy,
    fromDate: days.fromDate,
    toDate: days.toDate,
    since: from,
    until,
    timeZone,
    currency,
  });
  const rl = reportLocale(language, format);
  const f = rl.labels.finance;
  const c = f.columns;
  const header = (name: string): string => rl.moneyHeader(name, currency);
  const amounts = (r: Omit<RevenueRow, 'key' | 'periodStart' | 'periodEnd'>): unknown[] => [
    moneyCell(r.netCents, currency),
    moneyCell(r.taxCents, currency),
    moneyCell(r.grossCents, currency),
    moneyCell(r.creditedCents, currency),
    moneyCell(r.receivedCents, currency),
  ];
  const sum = (pick: (r: RevenueRow) => number): number => rows.reduce((s, r) => s + pick(r), 0);
  const total = {
    netCents: sum((r) => r.netCents),
    taxCents: sum((r) => r.taxCents),
    grossCents: sum((r) => r.grossCents),
    creditedCents: sum((r) => r.creditedCents),
    receivedCents: sum((r) => r.receivedCents),
  };
  const table = {
    headers: [
      groupBy === 'month' ? c.month : c.billingPeriod,
      header(c.net),
      header(c.tax),
      header(c.gross),
      header(c.credited),
      header(c.received),
    ],
    rows: [
      ...rows.map((r) => [
        r.periodStart != null && r.periodEnd != null ? `${r.periodStart} - ${r.periodEnd}` : r.key,
        ...amounts(r),
      ]),
      [f.total, ...amounts(total)],
    ],
  };
  return financeListFile(
    table,
    f.sheets.invoiceRevenue,
    'invoice-revenue',
    { dateFrom: days.fromDate, dateTo: days.toDate },
    format,
  );
}
