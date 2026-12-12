// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The payment state of an invoice (GitHub discussion 80, payment ledger). The
// one decision function for every display, filter and export of payment state
// and outstanding amount. Browser safe: no imports.

/**
 * How money arrived. `provider` is set only by the issue transaction of an
 * invoice created paid (a payment provider already captured its sessions);
 * people record the other five.
 */
export const RECEIVED_PAYMENT_METHODS = [
  'bank_transfer',
  'cash',
  'direct_debit',
  'card_external',
  'provider',
  'other',
] as const;
export type ReceivedPaymentMethod = (typeof RECEIVED_PAYMENT_METHODS)[number];

/** The methods a person may record (every method but `provider`). */
export const RECORDABLE_PAYMENT_METHODS = RECEIVED_PAYMENT_METHODS.filter(
  (method): method is Exclude<ReceivedPaymentMethod, 'provider'> => method !== 'provider',
);

export const INVOICE_PAYMENT_STATES = ['unpaid', 'partially_paid', 'paid', 'overdue'] as const;
export type InvoicePaymentState = (typeof INVOICE_PAYMENT_STATES)[number];

export interface InvoicePaymentStateInput {
  status: 'draft' | 'issued' | 'paid' | 'void' | 'credited';
  kind: 'invoice' | 'credit_note';
  totalCents: number;
  amountPaidCents: number;
  dueAt: Date | string | null;
}

export interface InvoicePaymentStateResult {
  /** Null for a draft, void or credited invoice and for a credit note: nothing is owed. */
  state: InvoicePaymentState | null;
  /** What is still owed: total minus the allocated sum for an issued invoice, else 0. */
  outstandingCents: number;
}

/**
 * The payment state and outstanding amount of an invoice.
 *
 * - `paid` status: paid, nothing outstanding. A paid invoice without a ledger
 *   row (written by a pod of the previous release during a rolling upgrade)
 *   reads as paid too, so no state shows money owed that was recorded.
 * - `issued`: outstanding is `max(total - amountPaid, 0)`. Past its due date
 *   with money outstanding it is `overdue`, else `partially_paid` when part is
 *   allocated, else `unpaid`. Nothing outstanding (a zero total) reads as paid.
 * - draft, void, credited and every credit note: no state, nothing outstanding.
 */
export function invoicePaymentState(
  invoice: InvoicePaymentStateInput,
  now: Date = new Date(),
): InvoicePaymentStateResult {
  if (invoice.kind === 'credit_note') return { state: null, outstandingCents: 0 };
  if (invoice.status === 'paid') return { state: 'paid', outstandingCents: 0 };
  if (invoice.status !== 'issued') return { state: null, outstandingCents: 0 };
  const outstandingCents = Math.max(invoice.totalCents - invoice.amountPaidCents, 0);
  if (outstandingCents === 0) return { state: 'paid', outstandingCents: 0 };
  const dueAt = invoice.dueAt == null ? null : new Date(invoice.dueAt);
  if (dueAt != null && now.getTime() > dueAt.getTime()) {
    return { state: 'overdue', outstandingCents };
  }
  if (invoice.amountPaidCents > 0) return { state: 'partially_paid', outstandingCents };
  return { state: 'unpaid', outstandingCents };
}
