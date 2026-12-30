// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { RefundPart } from '@evtivity/database';
import { PaymentDeclinedError } from './errors.js';
import type { PaymentRecord } from './payment-records.js';
import type { ChargeRefund, RefundOutcome } from './refunds.js';

/** The outcome of a refund before its failure is put into the caller's words. */
export type RefundResult =
  | RefundOutcome
  | {
      status: 'partially_failed';
      failure: unknown;
      refunds: ChargeRefund[];
      recordId: number;
      currency: string;
    };

function sum(refunds: readonly { amountCents: number }[]): number {
  return refunds.reduce((total, r) => total + r.amountCents, 0);
}

/** The parts of a refund that were made or wait at the provider, as the list says. */
function madeParts(record: PaymentRecord, parts: readonly RefundPart[]): ChargeRefund[] {
  return parts.flatMap(({ paymentId, kind, amountCents, key }): ChargeRefund[] => {
    // The refund of an RFID card has no key: its id is ours.
    const entry = record.providerRefunds.find((r) => (r.key ?? r.refundId) === key);
    if (entry == null || entry.state === 'failed') return [];
    return [{ paymentId, kind, amountCents, refundId: entry.refundId, state: entry.state }];
  });
}

/** The outcome of a refund that is over: what the list says about its parts. */
export function answered(record: PaymentRecord, parts: readonly RefundPart[]): RefundResult {
  const refunds = madeParts(record, parts);
  if (refunds.length < parts.length) {
    const failure = new PaymentDeclinedError('The provider could not carry out the refund');
    const { currency } = record;
    return { status: 'partially_failed', failure, refunds, recordId: record.id, currency };
  }
  const pendingCents = sum(refunds.filter((r) => r.state === 'pending'));
  return {
    status: 'refunded',
    record,
    refundedNowCents: 0,
    pendingCents,
    refundStatus: pendingCents > 0 ? 'pending' : 'succeeded',
    repeated: true,
    full: record.status === 'refunded',
    refunds,
  };
}

/** The outcome of the parts asked now, with the parts of the same refund an earlier try made. */
export function withEarlierParts(
  result: RefundResult,
  record: PaymentRecord,
  earlier: readonly RefundPart[],
): RefundResult {
  const made = madeParts(record, earlier);
  if (made.length === 0) return result;
  if (result.status === 'provider_refused' || result.status === 'provider_unavailable') {
    return { ...result, refundedCents: result.refundedCents + sum(made) };
  }
  if (result.status !== 'refunded' && result.status !== 'partially_failed') return result;
  const refunds = [...made, ...result.refunds];
  if (result.status === 'partially_failed') return { ...result, refunds };
  const pendingCents = sum(refunds.filter((r) => r.state === 'pending'));
  return {
    ...result,
    refunds,
    pendingCents,
    refundStatus: pendingCents > 0 ? 'pending' : 'succeeded',
  };
}
