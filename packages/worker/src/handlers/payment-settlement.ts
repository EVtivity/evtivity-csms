// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import {
  dispatchPaymentWebhookNotices,
  dispatchPrepaidLowCreditNotice,
  handleGuestSessionEvent,
  notifyPaymentAttention,
  PAYMENT_SETTLEMENT_JOB,
  runPaymentSettlement,
} from '@evtivity/payments';
import { storeLateCancellationFee } from '@evtivity/services/reservation-cancel';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { config } from '../lib/config.js';
import { guestEventDeps, PAYMENT_TEMPLATES_DIRS, paymentContext } from '../lib/payments.js';

/**
 * Cron `payment-settlement` (every 10 minutes): finishes payments whose
 * outcome a lost answer, a crash or a provider outage left open, and settles
 * ended sessions no settlement ran for (features/payments.md, "Payment
 * outcomes"). Drivers and operators hear about the outcome here, because the
 * process that asked first said nothing.
 */
export async function paymentSettlementHandler(log: Logger): Promise<void> {
  const guestDeps = guestEventDeps(log);
  const result = await runPaymentSettlement(paymentContext(log, PAYMENT_SETTLEMENT_JOB), {
    finishGuest: (sessionId) =>
      handleGuestSessionEvent({ type: 'TransactionEnded', sessionId }, guestDeps),
  });
  const deps = {
    templatesDirs: PAYMENT_TEMPLATES_DIRS,
    csmsUrl: config.CSMS_URL,
    pubsub: getPubSub(),
    logger: log,
  };
  await dispatchPaymentWebhookNotices(result.notices, deps);
  for (const debit of result.prepaidDebits) {
    try {
      await dispatchPrepaidLowCreditNotice(debit, deps);
    } catch (err) {
      log.warn({ err, tokenId: debit.tokenId }, 'Prepaid low credit notice failed; continuing');
    }
  }
  for (const fee of result.cancellationFees) {
    try {
      await storeLateCancellationFee(fee);
    } catch (err) {
      log.warn({ err, reservationId: fee.reservationId }, 'Late cancellation fee not stored');
    }
  }
  await notifyPaymentAttention({ ...result.attention, differences: 0 }, deps);
  const { settled, open, sessions, attention } = result;
  const { unknown, left, terminals } = attention;
  const level = open + unknown.length + left.length + terminals.length > 0 ? 'warn' : 'info';
  log[level](
    {
      settled,
      open,
      sessions,
      unknown: unknown.length,
      left: left.length,
      terminals: terminals.length,
      failed: attention.failed.length,
      found: attention.found.length,
      invoiced: attention.invoiced.length,
      returnedRefunds: attention.returned.length,
    },
    'Payment settlement completed',
  );
}
