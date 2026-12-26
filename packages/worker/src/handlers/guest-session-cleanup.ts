// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Logger } from 'pino';
import { expireGuestSessions, pruneGuestStartRequests } from '@evtivity/payments';
import { paymentContext } from '../lib/payments.js';

/**
 * Guest checkouts whose token expired before charging started: the hold is
 * cancelled (best effort) and the guest session marked expired. Then the
 * start keys nobody needs any more are dropped.
 */
export async function guestSessionCleanupHandler(log: Logger): Promise<void> {
  const count = await expireGuestSessions(paymentContext(log, 'guest-session-cleanup'));
  if (count > 0) {
    log.info({ count }, 'Expired guest sessions cleaned up');
  }
  const pruned = await pruneGuestStartRequests();
  if (pruned > 0) {
    log.info({ count: pruned }, 'Old guest start keys removed');
  }
}
