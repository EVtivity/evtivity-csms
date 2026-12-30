// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import type { OpenPaymentCall } from '@evtivity/database';
import {
  capturedCents,
  refundableCents,
  type RefundableParts,
} from '@evtivity/lib/payment-refundable';
import { hideInvisibleUsers } from './user-management-scope.js';

interface PaymentRow extends RefundableParts {
  status: string;
  openCall: OpenPaymentCall | null;
  lastActorUserId: string | null;
}

type PaymentReply<T> = Omit<T, 'openCall'> & { refundableCents: number };

/** What can still be refunded: nothing of a payment that failed. */
export const stillRefundable = (record: RefundableParts & { status: string }): number =>
  record.status === 'failed' ? 0 : refundableCents(record);

/**
 * Payment records as a reply carries them: without the stored request to the payment
 * provider (its idempotency key, who asked, the fee), and the last actor only when the
 * caller may see that user, with what was really taken (`capturedCents`) and what can still be
 * refunded. A route that says something about the request adds
 * `openRequestOf`. Every reply with a payment record goes through here.
 */
export async function paymentReplies<T extends PaymentRow>(
  request: FastifyRequest,
  records: T[],
): Promise<Array<PaymentReply<T>>> {
  const shown = await hideInvisibleUsers(request, records, ['lastActorUserId']);
  return shown.map((record) => {
    const { openCall, ...reply } = record;
    const taken = { ...reply, capturedAmountCents: capturedCents(record) };
    return { ...taken, refundableCents: stillRefundable({ ...record, openCall }) };
  });
}

/** One payment record as a reply carries it (`paymentReplies`), null without one. */
export async function paymentReply<T extends PaymentRow>(
  request: FastifyRequest,
  record: T | null | undefined,
): Promise<PaymentReply<T> | null> {
  if (record == null) return null;
  const [reply] = await paymentReplies(request, [record]);
  return reply ?? null;
}
