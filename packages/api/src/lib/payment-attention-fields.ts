// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import type { OpenPaymentCall } from '@evtivity/database';
import {
  PAYMENT_ATTENTION_DESCRIPTION,
  PAYMENT_ATTENTION_REASONS,
} from '@evtivity/services/payment-attention';

export const settleCentsField = z
  .number()
  .int()
  .nullable()
  .describe(
    'The amount of a request the payment provider can no longer be asked about, or refused after an operator had recorded it as taken, in cents: an operator who looked it up there says with POST /v1/payments/{id}/settle-request whether it was taken. Null when there is none',
  );

export const settleRequestedAtField = z
  .string()
  .nullable()
  .describe(
    'The requestedAt to send to POST /v1/payments/{id}/settle-request, ISO 8601. It names the request settleCents is about: one without an answer, or one an operator recorded as taken and the payment provider refused afterwards. Null when there is none',
  );

export const openRequestField = z
  .object({
    operation: z
      .enum(['capture', 'cancel', 'top_up', 'refund', 'check'])
      .describe(
        'capture (take the hold), cancel (release the hold), top_up (charge the rest of the cost), refund, or check (look up a payment of an earlier release)',
      ),
    requestedAt: z.string().describe('When the payment provider was asked first, ISO 8601'),
    asksAgain: z
      .boolean()
      .describe(
        'True while the CSMS asks the payment provider again on its own; false when the provider can no longer say what happened, so an operator checks it there',
      ),
    notInAccount: z
      .boolean()
      .describe(
        'True when the account of the payment provider that is saved now does not have this payment: it was made with the key of another account',
      ),
  })
  .nullable()
  .describe('The request the payment provider has not answered yet, null when none is open');

export const paymentAttentionField = z
  .object({
    reason: z.enum(PAYMENT_ATTENTION_REASONS).describe(PAYMENT_ATTENTION_DESCRIPTION),
    detail: z
      .string()
      .nullable()
      .describe(
        'What the payment provider said when it refused the request or the rest of the cost, else null',
      ),
    captureCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'POST /v1/sessions/{id}/capture can take this amount from the hold now (the cost, at most the hold), null when it cannot',
      ),
    releaseCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'The hold POST /v1/sessions/{id}/capture with amountCents 0 can end now, null when it cannot',
      ),
    topUpCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'The rest of the cost POST /v1/payments/{id}/retry-capture can charge now, null when it cannot',
      ),
    settleCents: settleCentsField,
    settleRequestedAt: settleRequestedAtField,
  })
  .nullable()
  .describe('Set when an operator has to act on the payment, else null');

/** The open request of a payment record as the API shows it. */
export function openRequestOf(call: OpenPaymentCall | null): z.infer<typeof openRequestField> {
  if (call == null) return null;
  const { operation, requestedAt, stoppedAt, missing } = call;
  return {
    operation,
    requestedAt,
    asksAgain: stoppedAt == null,
    notInAccount: missing === true,
  };
}
