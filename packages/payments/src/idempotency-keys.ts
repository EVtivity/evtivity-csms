// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';

/**
 * Idempotency keys of operations on an existing provider payment (P7).
 *
 * Providers keep a key and replay its first answer: Adyen for at least 7 days
 * per merchant account, Stripe for 24 hours. A key built from a local record
 * id repeats when a database is restored or re-created, or when two
 * environments share one provider account, and the provider then answers a
 * new operation with an old one (a capture reported done that never
 * happened). These keys are built from the provider's payment id, which is
 * unique at the provider, plus what tells two different operations on that
 * payment apart. They stay deterministic, so a retry reuses its key.
 *
 * Keys that create a payment are built from a globally unique id where they
 * are made: `preauth_<sessionId>`, `guest_preauth_<sessionToken>`, and the
 * top-ups below (the parent payment id).
 */

/** Adyen accepts keys of at most 64 characters (Stripe 255). */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 64;

/**
 * The key as is when it fits, else `<prefix>_<sha256(key)[:40]>`, which is as
 * deterministic and as unique.
 */
function bounded(prefix: string, key: string): string {
  if (key.length <= MAX_IDEMPOTENCY_KEY_LENGTH) return key;
  return `${prefix}_${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
}

/** Capture of a hold. One capture per hold, whoever asks (settlement, operator, guest worker). */
export function captureKey(paymentId: string): string {
  return bounded('capture', `capture_${paymentId}`);
}

/** Cancel of a hold. One cancel per hold, whichever path cancels it. */
export function cancelKey(paymentId: string): string {
  return bounded('cancel', `cancel_${paymentId}`);
}

/** The settlement top-up of a hold's shortfall (creates a payment: one per hold). */
export function topUpKey(paymentId: string): string {
  return bounded('topup', `topup_${paymentId}`);
}

/**
 * The top-up after `tries` refused ones. A provider replays a refusal while it
 * keeps the key (Adyen for days), so a new try needs a new key; a try without
 * an answer keeps its key, because only a refusal counts (`topUpTries`).
 */
export function topUpRetryKey(paymentId: string, capturedCents: number, tries: number): string {
  return bounded(
    'topup_retry',
    `topup_retry_${paymentId}_${String(capturedCents)}_${String(Math.max(1, tries))}`,
  );
}

/**
 * How long a provider surely replays its first answer to a key, from the first
 * try: an hour less than Stripe's 24 hours, half a day less than the 7 days
 * Adyen keeps a key at least. Any other provider counts as the shortest.
 */
const KEY_KEPT_HOURS: Record<string, number> = { stripe: 23, adyen: 156 };

export function keyKeptHours(provider: string | null): number {
  return KEY_KEPT_HOURS[provider ?? ''] ?? 23;
}

/** Authorisation adjustment of a hold to a new total. */
export function adjustKey(paymentId: string, newTotalCents: number): string {
  return bounded('adjust', `adjust_${paymentId}_${String(newTotalCents)}`);
}

/** What tells the refund requests on one payment apart. */
export interface RefundKeyInput {
  /** Pending refunds included. */
  refundedSoFarCents: number;
  amountCents: number;
  ledgerEntries: number;
  /** Refunds the provider refused outright (`refundRefusals`). */
  refusals: number;
}

/** The keys of a payment without a refusal stay those of earlier releases. */
function refusedSuffix({ refusals }: RefundKeyInput): string {
  return refusals === 0 ? '' : `_r${String(refusals)}`;
}

/**
 * A refund request on a payment (the hold's payment id). The refunded total
 * so far (pending refunds included), the amount and the number of refunds the
 * record lists (`provider_refunds`, failed ones included) tell requests apart:
 * a retry of a request that wrote nothing reuses its key, a request after a
 * refund failed gets a new one. So does a request after a refusal (`_r<n>`),
 * which a provider replays for the key; a request without an answer never does.
 * Top-up n of the request adds `_topup_<n>`.
 */
export function refundKey(paymentId: string, input: RefundKeyInput, topUpNumber?: number): string {
  const request = `refund_${paymentId}_${String(input.refundedSoFarCents)}_${String(input.amountCents)}_${String(input.ledgerEntries)}${refusedSuffix(input)}`;
  const key = topUpNumber == null ? request : `${request}_topup_${String(topUpNumber)}`;
  return bounded('refund', key);
}

/**
 * The operator re-bill of a session the CSMS gave up ending (creates a
 * payment: one per session, so two requests or a retry charge once). It is
 * also the charge's provider reference.
 */
export function rebillKey(sessionId: string): string {
  return bounded('rebill', `rebill_${sessionId}`);
}

/**
 * A reservation cancellation or no-show fee charge (creates a payment: one
 * per reservation and fee type). It is also the charge's provider reference,
 * which a refund of the fee reuses. Not bounded: it must stay the key the
 * existing charges were made with.
 */
export function reservationFeeKey(
  type: 'reservation_cancellation' | 'reservation_no_show',
  reservationId: string,
): string {
  const prefix = type === 'reservation_cancellation' ? 'cancellation-fee' : 'no-show-fee';
  return `${prefix}-${reservationId}`;
}

/**
 * A payment started on a terminal: the CSMS terminal transaction id (a
 * nanoid made before the call, globally unique), so a retried start replays
 * the provider's first answer and never opens a second hold.
 */
export function terminalAuthKey(terminalTransactionId: string): string {
  return bounded('terminal_auth', `terminal_auth_${terminalTransactionId}`);
}

/** Capture of a terminal hold: one per provider transaction. */
export function terminalCaptureKey(providerTxnRef: string): string {
  return bounded('terminal_capture', `terminal_capture_${providerTxnRef}`);
}

/** Void of a terminal hold: one per provider transaction, whichever path voids it. */
export function terminalVoidKey(providerTxnRef: string): string {
  return bounded('terminal_void', `terminal_void_${providerTxnRef}`);
}

/**
 * A refund of a terminal capture: the refunded total so far, the amount and the
 * number of refunds the record lists (failed ones included) and refusals tell requests
 * apart, as `refundKey` does. The first refund keeps the key of earlier releases.
 */
export function terminalRefundKey(providerTxnRef: string, input: RefundKeyInput): string {
  const request = `terminal_refund_${providerTxnRef}_${String(input.refundedSoFarCents)}_${String(input.amountCents)}`;
  const listed = input.ledgerEntries === 0 ? request : `${request}_${String(input.ledgerEntries)}`;
  return bounded('terminal_refund', `${listed}${refusedSuffix(input)}`);
}
