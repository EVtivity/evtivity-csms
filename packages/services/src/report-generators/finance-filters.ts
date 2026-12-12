// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The filters of the finance reports (GitHub discussion 80, Task 9): the report period
// on the issue date or the billing period, the invoice status, the recipient type, the
// payment method, the revenue grouping and the refund source. One reader and one SQL
// form for every finance generator, so the invoice list, the outstanding list, the tax
// report and the PDF ZIP select invoices the same way.

import { and, eq, gte, isNotNull, lt, lte, sql, type SQL } from 'drizzle-orm';
import {
  INVOICE_RECIPIENT_TYPES,
  invoicePaidByMethodSql,
  invoiceRecipientTypeIs,
  invoiceStatusEnum,
  invoices,
  type InvoiceRecipientType,
} from '@evtivity/database';
import { RECEIVED_PAYMENT_METHODS, type ReceivedPaymentMethod } from '@evtivity/lib';
import { REFUND_SOURCES, type RefundSource } from '../finance-summary.service.js';
import { REPORT_UI_FILTERS, type ReportUiFilter } from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';
import { reportDay, reportDayBounds } from './report-dates.js';

/** Which date the report period applies to: the issue date, or the billing period. */
export const FINANCE_PERIOD_BASES = ['issued', 'billing'] as const;
export type FinancePeriodBasis = (typeof FINANCE_PERIOD_BASES)[number];

/** How the revenue report groups: by issue month, or by billing period. */
export const REVENUE_GROUPS = ['month', 'period'] as const;
export type RevenueGroup = (typeof REVENUE_GROUPS)[number];

export type InvoiceStatus = (typeof invoiceStatusEnum.enumValues)[number];

/** The statuses of invoices that were issued: every status but draft and void. */
export const ISSUED_INVOICE_STATUSES = [
  'issued',
  'paid',
  'credited',
] as const satisfies readonly InvoiceStatus[];

const FILTER_VALUES = {
  periodBasis: FINANCE_PERIOD_BASES,
  status: invoiceStatusEnum.enumValues,
  recipientType: INVOICE_RECIPIENT_TYPES,
  paymentMethod: RECEIVED_PAYMENT_METHODS,
  groupBy: REVENUE_GROUPS,
  refundSource: REFUND_SOURCES,
} as const satisfies Partial<Record<ReportUiFilter, readonly string[]>>;

/**
 * Why the filters cannot run a finance report that takes `accepted`, or null when they
 * can. A filter of another report (a site or station, or a finance filter the type does
 * not take) is refused, so a report never runs wider than asked for.
 */
export function financeFiltersError(
  filters: Record<string, unknown>,
  accepted: readonly ReportUiFilter[],
): string | null {
  for (const key of REPORT_UI_FILTERS) {
    const value = filters[key];
    if (value == null || value === '') continue;
    if (!accepted.includes(key)) return `${key} does not apply to this report`;
    const values: readonly string[] | undefined = (
      FILTER_VALUES as Partial<Record<ReportUiFilter, readonly string[]>>
    )[key];
    if (values != null && (typeof value !== 'string' || !values.includes(value))) {
      return `${key} must be one of ${values.join(', ')}`;
    }
  }
  return null;
}

export interface FinanceFilters {
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  periodBasis: FinancePeriodBasis;
  status?: InvoiceStatus | undefined;
  recipientType?: InvoiceRecipientType | undefined;
  paymentMethod?: ReceivedPaymentMethod | undefined;
  groupBy: RevenueGroup;
  refundSource?: RefundSource | undefined;
}

function pick<T extends string>(value: unknown, values: readonly T[]): T | undefined {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

/** The finance filters of a stored report. Values the routes would refuse read as unset. */
export function readFinanceFilters(raw: Record<string, unknown>): FinanceFilters {
  return {
    dateFrom: reportDay(raw['dateFrom']),
    dateTo: reportDay(raw['dateTo']),
    periodBasis: pick(raw['periodBasis'], FINANCE_PERIOD_BASES) ?? 'issued',
    status: pick(raw['status'], invoiceStatusEnum.enumValues),
    recipientType: pick(raw['recipientType'], INVOICE_RECIPIENT_TYPES),
    paymentMethod: pick(raw['paymentMethod'], RECEIVED_PAYMENT_METHODS),
    groupBy: pick(raw['groupBy'], REVENUE_GROUPS) ?? 'month',
    refundSource: pick(raw['refundSource'], REFUND_SOURCES),
  };
}

/**
 * The invoices a finance report covers, over the `invoices` table: issued in the period
 * (company time zone, whole days), or with a billing period that overlaps it (only fleet
 * and member invoices carry one, D19); then the status, recipient type and payment method
 * (an active allocation of that method, as the invoice list).
 */
export function invoiceFilterConditions(filters: FinanceFilters, timeZone: string): SQL[] {
  const conditions: SQL[] = [];
  if (filters.periodBasis === 'billing') {
    conditions.push(isNotNull(invoices.periodStart));
    if (filters.dateTo != null) conditions.push(lte(invoices.periodStart, filters.dateTo));
    if (filters.dateFrom != null) conditions.push(gte(invoices.periodEnd, filters.dateFrom));
  } else {
    const { from, until } = reportDayBounds(filters.dateFrom, filters.dateTo, timeZone);
    if (from != null) conditions.push(gte(invoices.issuedAt, from));
    if (until != null) conditions.push(lt(invoices.issuedAt, until));
  }
  if (filters.status != null) conditions.push(eq(invoices.status, filters.status));
  if (filters.recipientType != null) {
    conditions.push(invoiceRecipientTypeIs(filters.recipientType));
  }
  if (filters.paymentMethod != null) {
    conditions.push(invoicePaidByMethodSql(filters.paymentMethod));
  }
  return conditions;
}

/** The conditions as one WHERE (TRUE without any). */
export function allOf(conditions: readonly SQL[]): SQL {
  return conditions.length > 0 ? (and(...conditions) as SQL) : sql`TRUE`;
}

/** A date or instant column as a `YYYY-MM-DD` day in the company time zone. */
export function companyDaySql(column: SQL | typeof invoices.issuedAt, timeZone: string): SQL {
  return sql`to_char(${column} AT TIME ZONE ${timeZone}, 'YYYY-MM-DD')`;
}

/**
 * Finance reports hold company-wide money: invoices and the payment ledger span sites, so
 * only a report of an all-site requester (scope null) may hold them. The routes refuse a
 * restricted requester first; this keeps a stored report that names sites from running.
 */
export function assertAllSitesScope(siteIds: ReportSiteScope): void {
  if (siteIds != null) {
    throw new Error(
      'Finance reports cover every site; a site-restricted requester cannot run them',
    );
  }
}
