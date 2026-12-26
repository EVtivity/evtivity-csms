// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import type { OpenPaymentCall } from '@evtivity/database';
import { hideInvisibleUsers } from './user-management-scope.js';

interface PaymentRow {
  openCall: OpenPaymentCall | null;
  lastActorUserId: string | null;
}

/**
 * Payment records as a reply carries them: without the stored request to the payment
 * provider (its idempotency key, who asked, the fee), and the last actor only when the
 * caller may see that user. A route that says something about the request adds
 * `openRequestOf`. Every reply with a payment record goes through here.
 */
export async function paymentReplies<T extends PaymentRow>(
  request: FastifyRequest,
  records: T[],
): Promise<Array<Omit<T, 'openCall'>>> {
  const shown = await hideInvisibleUsers(request, records, ['lastActorUserId']);
  return shown.map((record) => {
    const reply: Omit<T, 'openCall'> & { openCall?: unknown } = { ...record };
    delete reply.openCall;
    return reply;
  });
}

/** One payment record as a reply carries it (`paymentReplies`), null without one. */
export async function paymentReply<T extends PaymentRow>(
  request: FastifyRequest,
  record: T | null | undefined,
): Promise<Omit<T, 'openCall'> | null> {
  if (record == null) return null;
  const [reply] = await paymentReplies(request, [record]);
  return reply ?? null;
}
