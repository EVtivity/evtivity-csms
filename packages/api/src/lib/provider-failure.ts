// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { formatCurrencyAmount } from '@evtivity/lib';
import type { ProviderFailure, RefundOutcome } from '@evtivity/payments';

type RefundFailure = Extract<
  RefundOutcome,
  { status: 'provider_refused' | 'provider_unavailable' }
>;

/** The caller's id of a refund request (`refundPaymentRecord`). */
export const refundRequestId = z
  .guid()
  .optional()
  .describe(
    'Client id of this refund. The same request sent again with the same id answers with the refund it made and refunds nothing more; the id sent with another payment, amount or reason is 409 PAYMENT_REQUEST_ID_REUSED. After a refusal by the payment provider (409 REFUND_REFUSED) a new try needs a new id. Without an id every request is a refund of its own: when the answer to a partial refund is lost and the request is sent again, the same amount can be refunded twice, up to what is left of the payment.',
  );

/** Answers a refund whose request id was used for another refund. */
export async function sendRefundIdReused(reply: FastifyReply): Promise<void> {
  await reply.status(409).send({
    error: 'requestId was already used for another refund: send a new requestId for a new refund',
    code: 'PAYMENT_REQUEST_ID_REUSED',
  });
}

/**
 * Answers a refund the payment provider refused or did not confirm: what was
 * refunded, and the provider's own reason (`details`, which the CSMS puts into
 * the translated text).
 */
export async function sendRefundFailure(
  reply: FastifyReply,
  outcome: RefundFailure,
): Promise<void> {
  const { reason } = outcome;
  if (outcome.status === 'provider_unavailable' && outcome.refundedCents > 0) {
    const refunded = formatCurrencyAmount(outcome.refundedCents, outcome.currency);
    await reply.status(503).send({
      error: `The payment provider refunded ${refunded} and did not answer for the rest, so it is not known whether the rest was refunded. Check the payment in the payment provider's dashboard before you refund again.`,
      code: 'REFUND_PARTLY_NOT_CONFIRMED',
      details: { reason, refunded },
    });
    return;
  }
  if (outcome.status === 'provider_unavailable') {
    await reply.status(503).send({
      error:
        "The payment provider did not answer, so it is not known whether the refund was made. Check the payment in the payment provider's dashboard before you refund again.",
      code: 'REFUND_NOT_CONFIRMED',
      details: { reason },
    });
    return;
  }
  if (outcome.refundedCents > 0) {
    const refunded = formatCurrencyAmount(outcome.refundedCents, outcome.currency);
    await reply.status(409).send({
      error: `The payment provider refunded ${refunded} and refused the rest: ${reason}`,
      code: 'REFUND_PARTLY_REFUSED',
      details: { reason, refunded },
    });
    return;
  }
  await reply.status(409).send({
    error: `The payment provider refused the refund, nothing was refunded: ${reason}`,
    code: 'REFUND_REFUSED',
    details: { reason },
  });
}

/** Answers a capture or release of a held amount the payment provider refused or did not confirm. */
export async function sendCaptureFailure(
  reply: FastifyReply,
  outcome: ProviderFailure,
): Promise<void> {
  const { reason } = outcome;
  if (outcome.status === 'provider_unavailable') {
    await reply.status(503).send({
      error:
        "The payment provider did not answer, so it is not known whether the held amount was charged or released. Check the payment in the payment provider's dashboard before you try again.",
      code: 'PAYMENT_CAPTURE_NOT_CONFIRMED',
      details: { reason },
    });
    return;
  }
  await reply.status(409).send({
    error: `The payment provider refused the request, the held amount did not change: ${reason}`,
    code: 'PAYMENT_CAPTURE_REFUSED',
    details: { reason },
  });
}
