// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  getCompanyCurrency,
  getSystemTimezone,
  invoiceLineItems,
  invoices,
} from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { fixedCell, moneyCell } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import {
  ISSUED_INVOICE_STATUSES,
  allOf,
  assertAllSitesScope,
  invoiceFilterConditions,
  readFinanceFilters,
  type FinanceFilters,
} from './finance-filters.js';
import { financeListFile } from './invoices-report.js';
import { inCompanyCurrency } from '../company-currency.js';
import type { ReportGeneratorResult } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/** Net, tax and gross of the issued lines at one tax rate, credit notes subtracted. */
export interface TaxRateRow {
  /** The rate in percent (19 for 19%). */
  ratePercent: number;
  invoiceCount: number;
  netCents: number;
  taxCents: number;
  grossCents: number;
}

/**
 * The invoice lines of issued invoices and credit notes (every status but draft and void,
 * as the invoiced figures), grouped by tax rate. Credit note lines are negative, so a
 * credited amount is subtracted at its rate. Company currency only.
 */
export async function queryTaxRates(
  filters: FinanceFilters,
  timeZone: string,
  currency: string,
): Promise<TaxRateRow[]> {
  const rows = await db
    .select({
      rate: invoiceLineItems.taxRate,
      invoiceCount: sql<number>`count(DISTINCT ${invoices.id})`.mapWith(Number),
      netCents: sql<number>`COALESCE(SUM(${invoiceLineItems.totalCents}), 0)::bigint`.mapWith(
        Number,
      ),
      taxCents: sql<number>`COALESCE(SUM(${invoiceLineItems.taxCents}), 0)::bigint`.mapWith(Number),
    })
    .from(invoiceLineItems)
    .innerJoin(invoices, eq(invoices.id, invoiceLineItems.invoiceId))
    .where(
      allOf([
        inArray(invoices.status, [...ISSUED_INVOICE_STATUSES]),
        inCompanyCurrency(invoices.currency, currency),
        ...invoiceFilterConditions(filters, timeZone),
      ]),
    )
    .groupBy(invoiceLineItems.taxRate)
    .orderBy(invoiceLineItems.taxRate);
  return rows.map((r) => ({
    ratePercent: Math.round(Number(r.rate) * 100 * 1000) / 1000,
    invoiceCount: r.invoiceCount,
    netCents: r.netCents,
    taxCents: r.taxCents,
    grossCents: r.netCents + r.taxCents,
  }));
}

/** One row per tax rate with a total row, in the company currency. */
export async function generateInvoiceTaxReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const filters = readFinanceFilters(rawFilters);
  const [timeZone, currency] = await Promise.all([getSystemTimezone(), getCompanyCurrency()]);
  const rates = await queryTaxRates(filters, timeZone, currency);
  const rl = reportLocale(language, format);
  const f = rl.labels.finance;
  const c = f.columns;
  const header = (name: string): string => rl.moneyHeader(name, currency);
  const amounts = (r: { netCents: number; taxCents: number; grossCents: number }) => [
    moneyCell(r.netCents, currency),
    moneyCell(r.taxCents, currency),
    moneyCell(r.grossCents, currency),
  ];
  const total = rates.reduce(
    (s, r) => ({
      netCents: s.netCents + r.netCents,
      taxCents: s.taxCents + r.taxCents,
      grossCents: s.grossCents + r.grossCents,
    }),
    { netCents: 0, taxCents: 0, grossCents: 0 },
  );
  const table = {
    headers: [c.taxRate, c.invoiceCount, header(c.net), header(c.tax), header(c.gross)],
    rows: [
      ...rates.map((r) => [fixedCell(r.ratePercent, 2), r.invoiceCount, ...amounts(r)]),
      [f.total, '', ...amounts(total)],
    ],
  };
  return financeListFile(table, f.sheets.invoiceTax, 'invoice-tax', filters, format);
}
