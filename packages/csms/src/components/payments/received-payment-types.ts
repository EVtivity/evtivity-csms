// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { QueryClient } from '@tanstack/react-query';
import {
  invoicePaymentState,
  type InvoicePaymentStateInput,
} from '@evtivity/lib/invoice-payment-state';
import { api, ApiError } from '@/lib/api';

/**
 * True when the API refused an allocation because the invoice is billed to another payer
 * than the payment names (409 PAYMENT_PAYER_MISMATCH): the form then asks to confirm.
 */
export function isPayerMismatch(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const body = error.body as { code?: unknown } | null;
  return body != null && typeof body === 'object' && body.code === 'PAYMENT_PAYER_MISMATCH';
}

/**
 * True when the API refused the change because of what the payment or the invoice is now (409).
 * What the dialog shows is old then, so it reads both again. Not after a lost answer: the retry
 * has to send the same request, which is then recorded once.
 */
export function isLedgerConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** What an invoice owes now; null when it cannot be read. */
export async function readOutstandingCents(invoiceId: string): Promise<number | null> {
  try {
    const { invoice } = await api.get<{
      invoice: Omit<InvoicePaymentStateInput, 'amountPaidCents'> & { amountPaidCents?: number };
    }>(`/v1/invoices/${encodeURIComponent(invoiceId)}`);
    return invoicePaymentState({ ...invoice, amountPaidCents: invoice.amountPaidCents ?? 0 })
      .outstandingCents;
  } catch {
    // fail-open: the refusal is shown already; the dialog keeps the amount it had.
    return null;
  }
}

/** One allocation of a received payment to an invoice. */
export interface PaymentAllocation {
  id: number;
  invoiceId: string;
  invoiceNumber: string;
  amountCents: number;
  releasedAt: string | null;
  releasedReason: string | null;
  createdAt: string;
}

/** One recorded refund of a received payment. */
export interface PaymentRefund {
  id: number;
  amountCents: number;
  refundedAt: string;
  reference: string | null;
  /** Null for a refund recorded before v0.1.57. */
  recordedByName: string | null;
}

/** `GET /v1/received-payments/:id`. */
export interface ReceivedPaymentDetail {
  id: string;
  currency: string;
  amountCents: number;
  allocatedCents: number;
  remainderCents: number;
  receivedAt: string;
  method: string;
  reference: string | null;
  note: string | null;
  payerDriverId: string | null;
  payerFleetId: string | null;
  payerName: string | null;
  refundedCents: number;
  reversedAt: string | null;
  reversedReason: string | null;
  createdAt: string;
  allocations: PaymentAllocation[];
  /** Every recorded refund, by date. */
  refunds: PaymentRefund[];
}

export function receivedPaymentKey(id: string): readonly unknown[] {
  return ['received-payments', id];
}

export const REASON_MAX = 500;
export const REFERENCE_MAX = 200;

/** Every view a ledger write changes: the payment, the invoices, the finance figures and the history. */
export function invalidateLedgerViews(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ['received-payments'] });
  void queryClient.invalidateQueries({ queryKey: ['invoices'] });
  void queryClient.invalidateQueries({ queryKey: ['finance'] });
  void queryClient.invalidateQueries({ queryKey: ['audit', 'received_payment'] });
}
