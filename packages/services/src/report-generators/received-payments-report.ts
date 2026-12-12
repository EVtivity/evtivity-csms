// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { db, getSystemTimezone } from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { dateCell, moneyCell } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds } from './report-dates.js';
import { assertAllSitesScope, readFinanceFilters, type FinanceFilters } from './finance-filters.js';
import { financeLabel, financeListFile, tableOf } from './invoices-report.js';
import type {
  ReportColumnAccess,
  ReportColumnKind,
  ReportGeneratorResult,
} from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/** One received payment of the ledger, amounts in its own currency. */
export interface ReceivedPaymentRow {
  receivedDay: string;
  amountCents: number;
  allocatedCents: number;
  /** What is left to assign: 0 for a reversed payment. */
  unallocatedCents: number;
  refundedCents: number;
  currency: string;
  method: string;
  reference: string | null;
  payerDriverName: string | null;
  payerFleetName: string | null;
  allocatedInvoices: string;
  reversedDay: string | null;
  reversalReason: string | null;
  note: string | null;
}

interface RawRow {
  received_day: string;
  amount_cents: number;
  allocated_cents: string | number;
  refunded_cents: number;
  currency: string;
  method: string;
  reference: string | null;
  driver_name: string | null;
  fleet_name: string | null;
  invoice_numbers: string | null;
  reversed_day: string | null;
  reversed_reason: string | null;
  note: string | null;
}

/**
 * The received payments of the period (payment date, company time zone), oldest first,
 * reversed ones included and marked. Allocated counts active allocations only, as the
 * Payments page.
 */
export async function queryReceivedPaymentRows(
  filters: FinanceFilters,
  timeZone: string,
): Promise<ReceivedPaymentRow[]> {
  const { from, until } = reportDayBounds(filters.dateFrom, filters.dateTo, timeZone);
  const conditions: SQL[] = [sql`TRUE`];
  if (from != null) conditions.push(sql`rp.received_at >= ${from.toISOString()}::timestamptz`);
  if (until != null) conditions.push(sql`rp.received_at < ${until.toISOString()}::timestamptz`);
  if (filters.paymentMethod != null) conditions.push(sql`rp.method = ${filters.paymentMethod}`);
  const day = (column: SQL): SQL => sql`to_char(${column} AT TIME ZONE ${timeZone}, 'YYYY-MM-DD')`;
  const rows = (await db.execute(sql`
    SELECT ${day(sql`rp.received_at`)} AS received_day, rp.amount_cents,
      COALESCE((SELECT SUM(a.amount_cents) FROM received_payment_allocations a
        WHERE a.payment_id = rp.id AND a.released_at IS NULL), 0)::bigint AS allocated_cents,
      rp.refunded_cents, upper(rp.currency) AS currency, rp.method::text AS method, rp.reference,
      nullif(trim(concat_ws(' ', d.first_name, d.last_name)), '') AS driver_name,
      f.name AS fleet_name,
      (SELECT string_agg(i.invoice_number, ', ' ORDER BY i.invoice_number)
        FROM received_payment_allocations a JOIN invoices i ON i.id = a.invoice_id
        WHERE a.payment_id = rp.id AND a.released_at IS NULL) AS invoice_numbers,
      CASE WHEN rp.reversed_at IS NOT NULL THEN ${day(sql`rp.reversed_at`)} END AS reversed_day,
      rp.reversed_reason, rp.note
    FROM received_payments rp
    LEFT JOIN drivers d ON d.id = rp.payer_driver_id
    LEFT JOIN fleets f ON f.id = rp.payer_fleet_id
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY rp.received_at, rp.id
  `)) as unknown as RawRow[];
  return rows.map((r) => {
    const allocated = Number(r.allocated_cents);
    return {
      receivedDay: r.received_day,
      amountCents: r.amount_cents,
      allocatedCents: allocated,
      unallocatedCents: r.reversed_day != null ? 0 : r.amount_cents - r.refunded_cents - allocated,
      refundedCents: r.refunded_cents,
      currency: r.currency,
      method: r.method,
      reference: r.reference,
      payerDriverName: r.driver_name,
      payerFleetName: r.fleet_name,
      allocatedInvoices: r.invoice_numbers ?? '',
      reversedDay: r.reversed_day,
      reversalReason: r.reversed_reason,
      note: r.note,
    };
  });
}

/** Every received payment of the period, each in its own currency; no totals. */
export async function generateReceivedPaymentsReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const timeZone = await getSystemTimezone();
  const filters = readFinanceFilters(rawFilters);
  const data = await queryReceivedPaymentRows(filters, timeZone);
  const rl = reportLocale(language, format);
  const f = rl.labels.finance;
  const c = f.columns;
  const money = (cents: (r: ReceivedPaymentRow) => number) => (r: ReceivedPaymentRow) =>
    moneyCell(cents(r), r.currency);
  const columns: Array<[string, (r: ReceivedPaymentRow) => unknown, ReportColumnKind?]> = [
    [c.receivedOn, (r) => dateCell(r.receivedDay)],
    [c.amount, money((r) => r.amountCents)],
    [c.allocated, money((r) => r.allocatedCents)],
    [c.unallocated, money((r) => r.unallocatedCents)],
    [c.refunded, money((r) => r.refundedCents)],
    [c.currency, (r) => r.currency],
    [c.method, (r) => financeLabel(f.methods, r.method)],
    [c.reference, (r) => r.reference ?? ''],
    [c.payer, (r) => r.payerDriverName ?? '', 'driver'],
    [c.fleet, (r) => r.payerFleetName ?? ''],
    [c.allocatedInvoices, (r) => r.allocatedInvoices],
    [c.reversed, (r) => (r.reversedDay == null ? '' : dateCell(r.reversedDay))],
    [c.reversalReason, (r) => r.reversalReason ?? ''],
    [c.note, (r) => r.note ?? ''],
  ];
  return financeListFile(
    tableOf(columns, data, access),
    f.sheets.receivedPayments,
    'received-payments',
    filters,
    format,
  );
}
