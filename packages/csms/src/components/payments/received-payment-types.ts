// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api';

/**
 * True when the API refused an allocation because the invoice is billed to another payer
 * than the payment names (409 PAYMENT_PAYER_MISMATCH): the form then asks to confirm.
 */
export function isPayerMismatch(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const body = error.body as { code?: unknown } | null;
  return body != null && typeof body === 'object' && body.code === 'PAYMENT_PAYER_MISMATCH';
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
