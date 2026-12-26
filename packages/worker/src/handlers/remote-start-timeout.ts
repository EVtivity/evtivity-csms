// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { RemoteStartTimeoutTarget } from '@evtivity/database';
import type { PubSubClient } from '@evtivity/lib';
import {
  announceUnstartedSession,
  closeUnstartedRemoteStart,
  failUnstartedGuestSession,
  PaymentProviderNotConfiguredError,
} from '@evtivity/payments';
import type { Logger } from 'pino';
import { paymentContext } from '../lib/payments.js';

/**
 * The timeout job of an accepted portal or guest start (queue
 * `remote-start-timeouts`), run the station's connection timeout plus a
 * margin after the start. When the station reported no transaction for it,
 * the driver session fails (`EVConnectTimeout`, cost 0) or the guest session
 * fails, and the hold is cancelled through the payments service: no capture,
 * no receipt, no PaymentReceived. A start whose transaction began is left
 * alone. A provider error is thrown so BullMQ retries; the retry finds the
 * session already closed and cancels again under the same key. A provider
 * this process cannot use is logged and not retried (the hold expires at the
 * provider).
 */
export async function handleRemoteStartTimeout(
  target: RemoteStartTimeoutTarget,
  log: Logger,
  pubsub: PubSubClient | null,
): Promise<void> {
  try {
    if (target.kind === 'guest') {
      const result = await failUnstartedGuestSession(
        target.guestSessionId,
        paymentContext(log, 'remote-start-timeout'),
      );
      log.info(
        { guestSessionId: target.guestSessionId, ...result },
        'Remote start timeout checked (guest)',
      );
      return;
    }
    const result = await closeUnstartedRemoteStart(
      target.sessionId,
      paymentContext(log, 'remote-start-timeout'),
    );
    log.info(
      {
        sessionId: target.sessionId,
        outcome: result.outcome,
        ...('hold' in result ? { hold: result.hold.status } : {}),
      },
      'Remote start timeout checked',
    );
    if (result.outcome === 'failed') {
      await announceUnstartedSession(result.session, 'remote-start-timeout', log, pubsub);
    }
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      log.error(
        { err, target },
        'Payment provider of the hold not configured; hold of the unstarted start left open',
      );
      return;
    }
    throw err;
  }
}
