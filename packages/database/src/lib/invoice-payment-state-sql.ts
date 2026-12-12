// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import type { InvoicePaymentState } from '@evtivity/lib';
import { invoices } from '../schema/invoices.js';
import { receivedPaymentAllocations, receivedPayments } from '../schema/received-payments.js';

// The SQL form of `invoicePaymentState` (`@evtivity/lib`, invoice-payment-state.ts) for
// list filters, sorting and exports over the `invoices` table (GitHub discussion 80). Each
// expression mirrors the function branch by branch; integration 30-invoices compares the
// two for every state against the real database. Change both together.

/** The moment a state is judged at: `now()` of the statement, or a fixed time. */
function nowSql(now: Date | undefined): SQL {
  return now == null ? sql`now()` : sql`${now.toISOString()}::timestamptz`;
}

/**
 * What is still owed on an invoice: `max(total - amountPaid, 0)` for an issued invoice,
 * 0 for every other status and every credit note.
 */
export function invoiceOutstandingCentsSql(): SQL<number> {
  return sql<number>`(CASE WHEN ${invoices.kind} = 'invoice' AND ${invoices.status} = 'issued' THEN GREATEST(${invoices.totalCents} - ${invoices.amountPaidCents}, 0) ELSE 0 END)`;
}

/**
 * The payment state of an invoice, null for a credit note and for a draft, void or credited
 * invoice. A paid status reads as paid with or without a ledger row; an issued invoice with
 * nothing outstanding reads as paid; past `due_at` with money outstanding it is overdue.
 */
export function invoicePaymentStateSql(now?: Date): SQL<InvoicePaymentState | null> {
  return sql<InvoicePaymentState | null>`(CASE
    WHEN ${invoices.kind} = 'credit_note' THEN NULL
    WHEN ${invoices.status} = 'paid' THEN 'paid'
    WHEN ${invoices.status} <> 'issued' THEN NULL
    WHEN GREATEST(${invoices.totalCents} - ${invoices.amountPaidCents}, 0) = 0 THEN 'paid'
    WHEN ${invoices.dueAt} IS NOT NULL AND ${nowSql(now)} > ${invoices.dueAt} THEN 'overdue'
    WHEN ${invoices.amountPaidCents} > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END)`;
}

/**
 * The method of the money allocated to an invoice: the method of its active allocations'
 * payments, `mixed` when they differ, null without an active allocation.
 */
export function invoicePaymentMethodSql(): SQL<string | null> {
  return sql<
    string | null
  >`(SELECT CASE WHEN count(DISTINCT ${receivedPayments.method}) > 1 THEN 'mixed' ELSE min(${receivedPayments.method}) END
    FROM ${receivedPaymentAllocations}
    JOIN ${receivedPayments} ON ${receivedPayments.id} = ${receivedPaymentAllocations.paymentId}
    WHERE ${receivedPaymentAllocations.invoiceId} = ${invoices.id} AND ${receivedPaymentAllocations.releasedAt} IS NULL)`;
}

/** Whether an invoice holds an active allocation of a payment made by this method. */
export function invoicePaidByMethodSql(method: string): SQL<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM ${receivedPaymentAllocations}
    JOIN ${receivedPayments} ON ${receivedPayments.id} = ${receivedPaymentAllocations.paymentId}
    WHERE ${receivedPaymentAllocations.invoiceId} = ${invoices.id} AND ${receivedPaymentAllocations.releasedAt} IS NULL AND ${receivedPayments.method} = ${method})`;
}
