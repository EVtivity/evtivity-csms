// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import { retryShortfalls } from '@evtivity/payments';
import { paymentContext } from '../lib/payments.js';

/**
 * Daily retry of capture shortfalls: records whose top-up (the final cost
 * above the hold) was declined are `captured` with a `Top-up declined:`
 * reason. The top-up is charged again on the same card and payout account
 * with the key `topup_retry_<paymentId>_<captured>_<refused tries>`; a record
 * still declined keeps the new reason for the next run, and one without an
 * answer is left to the `payment-settlement` job.
 */
export async function paymentCaptureRetryHandler(log: Logger): Promise<void> {
  const result = await retryShortfalls(paymentContext(log, 'payment-capture-retry'));
  if (result.total === 0) {
    log.debug('No payment records with capture shortfall to retry');
    return;
  }
  log.info(
    {
      recovered: result.recovered,
      stillFailed: result.stillFailed,
      notCollectable: result.notCollectable,
      notConfirmed: result.notConfirmed,
      total: result.total,
    },
    'Capture retry pass complete',
  );
}
