// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply } from 'fastify';
import { formatCurrencyAmount } from '@evtivity/lib';
import type { ProviderFailure, RefundOutcome } from '@evtivity/payments';

type RefundFailure = Extract<
  RefundOutcome,
  { status: 'provider_refused' | 'provider_unavailable' }
>;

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
