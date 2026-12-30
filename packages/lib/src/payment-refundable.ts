// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What of a payment can still be refunded. One rule for the server, which decides, and for every
// page that offers a refund.

import { isRefundablePayment } from './record-status.js';

export interface RefundableParts {
  capturedAmountCents: number | null;
  refundedAmountCents: number;
  providerRefunds?: readonly { state: string; amountCents: number }[] | null;
  /** The request to the provider that has no answer yet. */
  openCall?: {
    operation: string;
    stoppedAt?: string | null | undefined;
    /** With the amount, for a refund. */
    request?: object | undefined;
  } | null;
}

/**
 * What a payment took, for a reply or a page. A failed payment keeps the amount that failed in
 * `captured_amount_cents`; nothing of it was taken. Null before anything was asked for.
 */
export function capturedCents(payment: {
  status: string;
  capturedAmountCents: number | null;
}): number | null {
  if (payment.capturedAmountCents == null) return null;
  return payment.status === 'failed' ? 0 : payment.capturedAmountCents;
}

/**
 * Captured, minus what was refunded, what is on its way (pending at the provider) and what was
 * asked for without an answer. A stopped request is over: an operator looks at it and may ask again.
 */
export function refundableCents(payment: RefundableParts): number {
  const waiting = (payment.providerRefunds ?? [])
    .filter((r) => r.state === 'pending')
    .reduce((sum, r) => sum + r.amountCents, 0);
  const open = payment.openCall;
  const asked =
    open?.operation === 'refund' && open.stoppedAt == null
      ? ((open.request as { amountCents?: number } | undefined)?.amountCents ?? 0)
      : 0;
  return (payment.capturedAmountCents ?? 0) - payment.refundedAmountCents - waiting - asked;
}

/**
 * Whether a refund can be asked for now. Not while the provider has not confirmed the capture (409
 * PAYMENT_OPERATION_PENDING), and not while a refund has no answer yet: the server asks for that
 * one again by itself.
 */
export function canRefundPayment(payment: {
  status: string;
  refundableCents: number;
  pendingOperation?: string | null | undefined;
  openRequest?: { operation: string; asksAgain: boolean } | null | undefined;
}): boolean {
  const open = payment.openRequest;
  return (
    isRefundablePayment(payment.status) &&
    payment.pendingOperation !== 'capture' &&
    !(open?.operation === 'refund' && open.asksAgain) &&
    payment.refundableCents > 0
  );
}
