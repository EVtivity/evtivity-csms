// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Pure helpers of the Dashboard finance cards (discussion 80, D11, D14):
// the previous period, the change against it, overdue days and the links to
// the filtered Invoices and Payments lists.

const DAY_MS = 24 * 3600_000;

/** A `YYYY-MM-DD` day as a UTC instant at midnight, so day arithmetic ignores time zones. */
function dayInstant(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function dayString(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10);
}

/** The number of days from `from` to `to`, both included. */
export function periodLength(from: string, to: string): number {
  return Math.round((dayInstant(to) - dayInstant(from)) / DAY_MS) + 1;
}

/**
 * The period of the same length right before `from`..`to` (both included):
 * 1 to 30 November gives 2 to 31 October.
 */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const length = periodLength(from, to);
  const start = dayInstant(from);
  return { from: dayString(start - length * DAY_MS), to: dayString(start - DAY_MS) };
}

/**
 * The change of a figure against the previous period in percent, to one
 * decimal. Null when the previous period has nothing to compare with (0):
 * a percent of nothing would read as a fact it is not.
 */
export function periodChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

/**
 * Whole days an invoice is past its due date at `now`, counted as the age
 * buckets count them: overdue starts the instant after the due date, so up to
 * 24 hours late is day 1.
 */
export function overdueDays(dueAt: string, now: Date): number {
  const late = now.getTime() - Date.parse(dueAt);
  return late <= 0 ? 0 : Math.ceil(late / DAY_MS);
}

/** A list URL with its filters; empty values are left out. */
function listUrl(path: string, filters: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value != null && value !== '') params.set(key, value);
  }
  const query = params.toString();
  return query === '' ? path : `${path}?${query}`;
}

/** The lists of every period: open and overdue invoices, payments not yet assigned. */
export const FINANCE_OPEN_LINKS = {
  // Open invoices of every period: an issued invoice moves to paid once fully assigned.
  outstanding: listUrl('/invoices', { status: 'issued' }),
  overdue: listUrl('/invoices', { paymentState: 'overdue' }),
  paymentsToAssign: listUrl('/payments', { unassigned: 'true' }),
} as const;

/** The filtered lists each finance card opens (`invoice-list-filters.ts`, `payment-list-filters.ts`). */
export function financeLinks(period: { from: string; to: string }): {
  invoiced: string;
  received: string;
  outstanding: string;
  overdue: string;
  issued: string;
  partiallyPaid: string;
  creditNotes: string;
  refunds: string;
  paymentsToAssign: string;
} {
  const issued = { issuedFrom: period.from, issuedTo: period.to };
  const paid = { from: period.from, to: period.to };
  return {
    invoiced: listUrl('/invoices', issued),
    received: listUrl('/payments', { source: 'ledger', ...paid }),
    outstanding: FINANCE_OPEN_LINKS.outstanding,
    overdue: FINANCE_OPEN_LINKS.overdue,
    issued: listUrl('/invoices', { kind: 'invoice', ...issued }),
    partiallyPaid: listUrl('/invoices', { paymentState: 'partially_paid' }),
    creditNotes: listUrl('/invoices', { kind: 'credit_note', ...issued }),
    refunds: listUrl('/payments', { source: 'refund', ...paid }),
    paymentsToAssign: FINANCE_OPEN_LINKS.paymentsToAssign,
  };
}
