// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SessionLimitPush } from '@evtivity/database';
import { publishOcppCommand } from '@evtivity/lib';
import type { FastifyBaseLogger } from 'fastify';
import { getPubSub } from '@evtivity/lib/pubsub-instance';

/**
 * Tells the stations of running sessions their new cost limit at once, after the commit of the
 * limit that changed it. OCPP carries a limit only in the answer to a TransactionEvent
 * (E16.FR.02), so the CSMS asks for one (TriggerMessage, F06); its answer holds the limit, and a
 * station that paused at the old one resumes (E16.FR.14). It runs in the background,
 * after the audit. Fail-open: the first failure ends it (the connection is down for all), and the
 * limit goes out with the next event each station sends.
 */
export async function pushSessionLimits(
  sessions: readonly SessionLimitPush[],
  log: Pick<FastifyBaseLogger, 'warn'>,
): Promise<void> {
  try {
    for (const session of sessions) {
      await publishOcppCommand(getPubSub(), {
        stationId: session.stationId,
        action: 'TriggerMessage',
        payload: {
          requestedMessage: 'TransactionEvent',
          ...(session.evseId != null ? { evse: { id: session.evseId } } : {}),
        },
        // An offline station sends its transaction events when it is back.
        noQueue: true,
      });
    }
  } catch (err) {
    log.warn({ err, sessions: sessions.length }, 'New session limits not announced');
  }
}
