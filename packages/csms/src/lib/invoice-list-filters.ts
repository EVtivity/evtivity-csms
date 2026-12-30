// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { SUPPORTED_CURRENCIES } from '@evtivity/lib/currency';
import { FINALIZED_INVOICES, INVOICE_KINDS, OPEN_INVOICES } from '@evtivity/lib/finance-lists';
import {
  INVOICE_PAYMENT_STATES,
  RECEIVED_PAYMENT_METHODS,
} from '@evtivity/lib/invoice-payment-state';
import { zonedDayEnd, zonedDayStart } from '@evtivity/lib/timezone';
import { validDay } from '@/lib/date-range';

export const INVOICE_STATUSES = ['draft', 'issued', 'paid', 'void', 'credited'] as const;
/** The statuses a report filter takes, and every status that counts as issued. */
const INVOICE_STATUS_CHOICES = [FINALIZED_INVOICES, ...INVOICE_STATUSES] as const;
export const INVOICE_RECIPIENT_TYPES = ['driver', 'fleet', 'member'] as const;

/** The choice filters of the Invoices page, each with the values `GET /v1/invoices` takes. */
export const INVOICE_CHOICE_FILTERS = {
  paymentState: [OPEN_INVOICES, ...INVOICE_PAYMENT_STATES],
  recipientType: INVOICE_RECIPIENT_TYPES,
  paymentMethod: RECEIVED_PAYMENT_METHODS,
  status: INVOICE_STATUS_CHOICES,
  kind: INVOICE_KINDS,
  currency: SUPPORTED_CURRENCIES,
} as const;
export type InvoiceChoiceFilter = keyof typeof INVOICE_CHOICE_FILTERS;

/** The day filters, each a `YYYY-MM-DD` day in the URL. */
export const INVOICE_DAY_FILTERS = [
  'issuedFrom',
  'issuedTo',
  'dueFrom',
  'dueTo',
  'periodFrom',
  'periodTo',
] as const;
export type InvoiceDayFilter = (typeof INVOICE_DAY_FILTERS)[number];

export type InvoiceFilterKey = InvoiceChoiceFilter | InvoiceDayFilter;
export type InvoiceFilters = Partial<Record<InvoiceFilterKey, string>>;

/** Every filter key the page keeps in the URL (the search is kept as `search`). */
export const INVOICE_FILTER_KEYS: readonly InvoiceFilterKey[] = [
  ...(Object.keys(INVOICE_CHOICE_FILTERS) as InvoiceChoiceFilter[]),
  ...INVOICE_DAY_FILTERS,
];

/**
 * The filters a URL holds. A value the API would refuse reads as unset, so a
 * link such as `/invoices?paymentState=overdue` filters and a broken one lists all.
 */
export function readInvoiceFilters(params: URLSearchParams): InvoiceFilters {
  const filters: InvoiceFilters = {};
  for (const [key, values] of Object.entries(INVOICE_CHOICE_FILTERS) as Array<
    [InvoiceChoiceFilter, readonly string[]]
  >) {
    const value = params.get(key);
    if (value != null && values.includes(value)) filters[key] = value;
  }
  for (const key of INVOICE_DAY_FILTERS) {
    const day = validDay(params.get(key));
    if (day !== '') filters[key] = day;
  }
  return filters;
}

/**
 * The query parameters of `GET /v1/invoices` for the filters: the issue and due
 * days as instants of the company time zone (whole days, both ends included),
 * the billing period days as days.
 */
export function invoiceListApiParams(
  filters: InvoiceFilters,
  timezone: string,
): Record<string, string> {
  const params: Record<string, string> = {};
  for (const key of Object.keys(INVOICE_CHOICE_FILTERS) as InvoiceChoiceFilter[]) {
    const value = filters[key];
    if (value != null) params[key] = value;
  }
  if (filters.issuedFrom != null)
    params['issuedFrom'] = zonedDayStart(filters.issuedFrom, timezone).toISOString();
  if (filters.issuedTo != null)
    params['issuedTo'] = zonedDayEnd(filters.issuedTo, timezone).toISOString();
  if (filters.dueFrom != null)
    params['dueFrom'] = zonedDayStart(filters.dueFrom, timezone).toISOString();
  if (filters.dueTo != null) params['dueTo'] = zonedDayEnd(filters.dueTo, timezone).toISOString();
  if (filters.periodFrom != null) params['periodFrom'] = filters.periodFrom;
  if (filters.periodTo != null) params['periodTo'] = filters.periodTo;
  return params;
}

/**
 * The filters of the `invoices` export report for the filters on screen. The
 * report takes one period, on the issue date or the billing period, plus the
 * status, recipient type and payment method; the issue days win when both
 * periods are set. The payment state, kind, currency, due days, search and the
 * status that stands for several have no report filter.
 */
export function invoiceExportFilters(filters: InvoiceFilters): Record<string, string> {
  const report: Record<string, string> = {};
  const issued = filters.issuedFrom != null || filters.issuedTo != null;
  const billing = !issued && (filters.periodFrom != null || filters.periodTo != null);
  report['periodBasis'] = billing ? 'billing' : 'issued';
  const from = billing ? filters.periodFrom : filters.issuedFrom;
  const to = billing ? filters.periodTo : filters.issuedTo;
  if (from != null) report['dateFrom'] = from;
  if (to != null) report['dateTo'] = to;
  if (filters.status != null && filters.status !== FINALIZED_INVOICES)
    report['status'] = filters.status;
  if (filters.recipientType != null) report['recipientType'] = filters.recipientType;
  if (filters.paymentMethod != null) report['paymentMethod'] = filters.paymentMethod;
  return report;
}

/** Filters on screen the export cannot carry, so the page can say the file lists more. */
export function invoiceFiltersOutsideExport(
  filters: InvoiceFilters,
  search: string,
): Array<InvoiceFilterKey | 'search'> {
  const left: Array<InvoiceFilterKey | 'search'> = [];
  if (search !== '') left.push('search');
  for (const key of ['paymentState', 'kind', 'currency', 'dueFrom', 'dueTo'] as const) {
    if (filters[key] != null) left.push(key);
  }
  if (filters.status === FINALIZED_INVOICES) left.push('status');
  const issued = filters.issuedFrom != null || filters.issuedTo != null;
  if (issued) {
    if (filters.periodFrom != null) left.push('periodFrom');
    if (filters.periodTo != null) left.push('periodTo');
  }
  return left;
}
