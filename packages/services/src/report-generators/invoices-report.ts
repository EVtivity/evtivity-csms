// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { asc, eq, gt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  db,
  drivers,
  fleets,
  getSystemTimezone,
  invoiceDriverNameSql,
  invoiceOutstandingCentsSql,
  invoicePaymentMethodSql,
  invoicePaymentStateSql,
  invoiceRecipientNameSql,
  invoiceRecipientTypeSql,
  invoices,
} from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { csvRows, dateCell, moneyCell } from './report-cells.js';
import { reportLocale, type ReportLocale } from './report-locale.js';
import { reportFileName } from './report-dates.js';
import {
  allOf,
  assertAllSitesScope,
  companyDaySql,
  invoiceFilterConditions,
  readFinanceFilters,
  type FinanceFilters,
} from './finance-filters.js';
import { columnVisible } from '../report-registry.js';
import type {
  ReportColumnAccess,
  ReportColumnKind,
  ReportGeneratorResult,
} from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/** One invoice or credit note of a finance export, amounts in its own currency. */
export interface InvoiceReportRow {
  invoiceNumber: string;
  kind: 'invoice' | 'credit_note';
  status: string;
  paymentState: string | null;
  issuedDay: string | null;
  dueDay: string | null;
  recipientType: 'driver' | 'fleet' | 'member';
  recipientName: string | null;
  driverName: string | null;
  fleetName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  netCents: number;
  taxCents: number;
  grossCents: number;
  paidCents: number;
  outstandingCents: number;
  currency: string;
  paymentMethod: string | null;
  creditsInvoiceNumber: string | null;
  /** Days past the due date now, a started day counted as `ageBucketOf` does; null when not past due or nothing is owed. */
  daysPastDue: number | null;
}

const credited = alias(invoices, 'credited_invoice');

/**
 * The invoices and credit notes the filters select, oldest issue first. With
 * `outstandingOnly`, only invoices that still owe money now (the SQL mirror of
 * `invoicePaymentState`), by due date. Payment state and outstanding are judged at `now`.
 */
export async function queryInvoiceReportRows(
  filters: FinanceFilters,
  timeZone: string,
  options: { outstandingOnly: boolean; now: Date },
): Promise<InvoiceReportRow[]> {
  const outstanding = invoiceOutstandingCentsSql();
  const conditions: SQL[] = invoiceFilterConditions(filters, timeZone);
  if (options.outstandingOnly) conditions.push(gt(outstanding, 0));
  const nowIso = options.now.toISOString();
  const rows = await db
    .select({
      invoiceNumber: invoices.invoiceNumber,
      kind: invoices.kind,
      status: invoices.status,
      paymentState: invoicePaymentStateSql(options.now),
      issuedDay: sql<string | null>`${companyDaySql(sql`${invoices.issuedAt}`, timeZone)}`,
      dueDay: sql<string | null>`${companyDaySql(sql`${invoices.dueAt}`, timeZone)}`,
      recipientType: invoiceRecipientTypeSql,
      recipientName: invoiceRecipientNameSql,
      driverName: invoiceDriverNameSql,
      fleetName: fleets.name,
      periodStart: invoices.periodStart,
      periodEnd: invoices.periodEnd,
      netCents: invoices.subtotalCents,
      taxCents: invoices.taxCents,
      grossCents: invoices.totalCents,
      paidCents: invoices.amountPaidCents,
      outstandingCents: sql<number>`${outstanding}`.mapWith(Number),
      currency: sql<string>`upper(${invoices.currency})`,
      paymentMethod: invoicePaymentMethodSql(),
      creditsInvoiceNumber: credited.invoiceNumber,
      daysPastDue: sql<number | null>`CASE WHEN ${outstanding} > 0 AND ${invoices.dueAt} IS NOT NULL
        AND ${nowIso}::timestamptz > ${invoices.dueAt}
        THEN ceil(extract(epoch FROM ${nowIso}::timestamptz - ${invoices.dueAt}) / 86400)::int END`,
    })
    .from(invoices)
    .leftJoin(fleets, eq(fleets.id, invoices.fleetId))
    .leftJoin(drivers, eq(drivers.id, invoices.driverId))
    .leftJoin(credited, eq(credited.id, invoices.creditedInvoiceId))
    .where(allOf(conditions))
    .orderBy(
      ...(options.outstandingOnly
        ? [sql`${invoices.dueAt} ASC NULLS LAST`]
        : [sql`${invoices.issuedAt} ASC NULLS LAST`]),
      asc(invoices.invoiceNumber),
    );
  return rows;
}

type Column = [string, (r: InvoiceReportRow) => unknown, ReportColumnKind?];

/** The localized label of a stored value, the value itself when no label exists. */
export function financeLabel(map: Record<string, string>, key: string | null): string {
  if (key == null) return '';
  const labels: Partial<Record<string, string>> = map;
  return labels[key] ?? key;
}

/** The columns of the invoice list. Recipient and driver names are driver identity. */
export function invoiceColumns(rl: ReportLocale, outstandingOnly: boolean): Column[] {
  const f = rl.labels.finance;
  const c = f.columns;
  const day = (value: string | null): unknown => (value == null ? '' : dateCell(value));
  const money = (cents: (r: InvoiceReportRow) => number) => (r: InvoiceReportRow) =>
    moneyCell(cents(r), r.currency);
  if (outstandingOnly) {
    return [
      [c.invoiceNumber, (r) => r.invoiceNumber],
      [c.issued, (r) => day(r.issuedDay)],
      [c.due, (r) => day(r.dueDay)],
      [c.daysPastDue, (r) => r.daysPastDue ?? ''],
      [c.paymentState, (r) => financeLabel(f.paymentStates, r.paymentState)],
      [c.recipientType, (r) => financeLabel(f.recipientTypes, r.recipientType)],
      [c.recipient, (r) => r.recipientName ?? '', 'driver'],
      [c.driver, (r) => r.driverName ?? '', 'driver'],
      [c.fleet, (r) => r.fleetName ?? ''],
      [c.periodStart, (r) => day(r.periodStart)],
      [c.periodEnd, (r) => day(r.periodEnd)],
      [c.gross, money((r) => r.grossCents)],
      [c.paid, money((r) => r.paidCents)],
      [c.outstanding, money((r) => r.outstandingCents)],
      [c.currency, (r) => r.currency],
      [c.paymentMethod, (r) => financeLabel(f.methods, r.paymentMethod)],
    ];
  }
  return [
    [c.invoiceNumber, (r) => r.invoiceNumber],
    [c.kind, (r) => financeLabel(f.kinds, r.kind)],
    [c.status, (r) => financeLabel(f.statuses, r.status)],
    [c.paymentState, (r) => financeLabel(f.paymentStates, r.paymentState)],
    [c.issued, (r) => day(r.issuedDay)],
    [c.due, (r) => day(r.dueDay)],
    [c.recipientType, (r) => financeLabel(f.recipientTypes, r.recipientType)],
    [c.recipient, (r) => r.recipientName ?? '', 'driver'],
    [c.driver, (r) => r.driverName ?? '', 'driver'],
    [c.fleet, (r) => r.fleetName ?? ''],
    [c.periodStart, (r) => day(r.periodStart)],
    [c.periodEnd, (r) => day(r.periodEnd)],
    [c.net, money((r) => r.netCents)],
    [c.tax, money((r) => r.taxCents)],
    [c.gross, money((r) => r.grossCents)],
    [c.paid, money((r) => r.paidCents)],
    [c.outstanding, money((r) => r.outstandingCents)],
    [c.currency, (r) => r.currency],
    [c.paymentMethod, (r) => financeLabel(f.methods, r.paymentMethod)],
    [c.creditsInvoice, (r) => r.creditsInvoiceNumber ?? ''],
  ];
}

/** A list file (CSV or XLSX; any other format gets CSV) of the finance exports. */
export async function financeListFile(
  rows: { headers: string[]; rows: unknown[][] },
  sheet: string,
  base: string,
  filters: { dateFrom?: string | undefined; dateTo?: string | undefined },
  format: string,
): Promise<ReportGeneratorResult> {
  if (format === 'xlsx') {
    return {
      data: await buildXlsx([{ name: sheet, headers: rows.headers, rows: rows.rows }]),
      fileName: reportFileName(base, filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }
  return {
    data: Buffer.from(buildCsv(rows.headers, csvRows(rows.rows)), 'utf-8'),
    fileName: reportFileName(base, filters.dateFrom, filters.dateTo, 'csv'),
  };
}

/** Visible columns as headers and cells. */
export function tableOf<T>(
  columns: Array<[string, (r: T) => unknown, ReportColumnKind?]>,
  data: readonly T[],
  access: ReportColumnAccess,
): { headers: string[]; rows: unknown[][] } {
  const visible = columns.filter(([, , kind]) => columnVisible(kind, access));
  return {
    headers: visible.map(([header]) => header),
    rows: data.map((r) => visible.map(([, cell]) => cell(r))),
  };
}

async function invoiceListReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
  outstandingOnly: boolean,
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const timeZone = await getSystemTimezone();
  const filters = readFinanceFilters(rawFilters);
  const rl = reportLocale(language, format);
  const data = await queryInvoiceReportRows(filters, timeZone, {
    outstandingOnly,
    now: new Date(),
  });
  const sheets = rl.labels.finance.sheets;
  return financeListFile(
    tableOf(invoiceColumns(rl, outstandingOnly), data, access),
    outstandingOnly ? sheets.outstandingInvoices : sheets.invoices,
    outstandingOnly ? 'outstanding-invoices' : 'invoices',
    filters,
    format,
  );
}

/**
 * Every invoice and credit note the filters select, each in its own currency, with its
 * payment state, paid and outstanding amounts and payment method.
 */
export async function generateInvoicesReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  return invoiceListReport(rawFilters, format, language, siteIds, access, false);
}

/** The invoices that still owe money now, by due date, each in its own currency. */
export async function generateOutstandingInvoicesReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  return invoiceListReport(rawFilters, format, language, siteIds, access, true);
}
