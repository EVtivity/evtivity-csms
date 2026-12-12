// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inArray } from 'drizzle-orm';
import { db, getSystemTimezone, invoices } from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { dateCell, moneyCell } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds } from './report-dates.js';
import { assertAllSitesScope, readFinanceFilters } from './finance-filters.js';
import { financeLabel, financeListFile, tableOf } from './invoices-report.js';
import { listRefunds, type RefundRow } from '../finance-summary.service.js';
import type {
  ReportColumnAccess,
  ReportColumnKind,
  ReportGeneratorResult,
} from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

const PAGE = 1000;

/** Every refund of the range from the refund history (`listRefunds`), newest first. */
export async function allRefunds(
  input: Omit<Parameters<typeof listRefunds>[0], 'page' | 'limit'>,
): Promise<RefundRow[]> {
  const rows: RefundRow[] = [];
  for (let page = 1; ; page++) {
    const { data, total } = await listRefunds({ ...input, page, limit: PAGE });
    rows.push(...data);
    if (data.length < PAGE || rows.length >= total) return rows;
  }
}

/**
 * The refund history of the period, as the Payments page Refunds filter shows it: one row
 * per provider refund entry (any state) and one per received payment with a recorded
 * refund, each in its own currency; no totals.
 */
export async function generateRefundsReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const timeZone = await getSystemTimezone();
  const filters = readFinanceFilters(rawFilters);
  const { from, until } = reportDayBounds(filters.dateFrom, filters.dateTo, timeZone);
  const refunds = await allRefunds({
    range: { since: from ?? undefined, until: until ?? undefined },
    source: filters.refundSource,
  });
  const invoiceIds = [
    ...new Set(refunds.flatMap((r) => (r.invoiceId == null ? [] : [r.invoiceId]))),
  ];
  const numbers = new Map<string, string>();
  if (invoiceIds.length > 0) {
    const rows = await db
      .select({ id: invoices.id, number: invoices.invoiceNumber })
      .from(invoices)
      .where(inArray(invoices.id, invoiceIds));
    for (const row of rows) numbers.set(row.id, row.number);
  }
  const dayOf = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const rl = reportLocale(language, format);
  const f = rl.labels.finance;
  const c = f.columns;
  const columns: Array<[string, (r: RefundRow) => unknown, ReportColumnKind?]> = [
    [c.date, (r) => dateCell(dayOf.format(r.refundedAt))],
    [c.source, (r) => f.refundSources[r.source]],
    [c.state, (r) => f.refundStates[r.state]],
    [c.amount, (r) => moneyCell(r.amountCents, r.currency)],
    [c.currency, (r) => r.currency],
    [c.provider, (r) => r.provider ?? ''],
    [c.method, (r) => financeLabel(f.methods, r.method)],
    [c.reference, (r) => r.reference ?? ''],
    [c.invoice, (r) => (r.invoiceId == null ? '' : (numbers.get(r.invoiceId) ?? ''))],
    [c.session, (r) => r.sessionId ?? ''],
    [c.receivedPayment, (r) => r.receivedPaymentId ?? ''],
  ];
  return financeListFile(
    tableOf(columns, [...refunds].reverse(), access),
    f.sheets.refunds,
    'refunds',
    filters,
    format,
  );
}
