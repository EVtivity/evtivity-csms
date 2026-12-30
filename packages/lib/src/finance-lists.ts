// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The values of the finance lists and charts: the API answers and takes them, the CSMS offers them.

/** The state of a received payment from its allocations, refund and reversal. */
export const LEDGER_PAYMENT_STATUSES = [
  'held',
  'unallocated',
  'partially_allocated',
  'allocated',
  'refunded',
  'reversed',
] as const;

/** The status filter of the received payments that count: every one but the reversed. */
export const NOT_REVERSED = 'not_reversed';

/** The status of a payment record (`payment_status`). */
export const PROVIDER_PAYMENT_STATUSES = [
  'pending',
  'pre_authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
] as const;

/** The state of a refund row. */
export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;

/** How long an open invoice is overdue, in order. */
export const AGE_BUCKETS = ['notDue', 'days1To30', 'days31To60', 'days61To90', 'over90'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

/** The status filter of the invoices that count as issued: every one but drafts and void ones. */
export const FINALIZED_INVOICES = 'finalized';
/** The payment state filter of the invoices with money outstanding: unpaid, partly paid, overdue. */
export const OPEN_INVOICES = 'open';

export const INVOICE_KINDS = ['invoice', 'credit_note'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];

/** The highest amount of a payment, in cents: the column is a 32-bit number. */
export const PAYMENT_MAX_CENTS = 2_147_483_647;
