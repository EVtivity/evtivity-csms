// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import { getPubSub } from '@evtivity/lib/pubsub-instance';

/**
 * Tells the dashboards that a display message of a station changed (its message
 * list and the open site layout). Fail-open: the change is already stored.
 */
export async function publishDisplayMessageUpdated(
  station: { id: string; siteId: string | null },
  logger: FastifyBaseLogger,
): Promise<void> {
  try {
    await getPubSub().publish(
      'csms_events',
      JSON.stringify({
        eventType: 'displayMessage.updated',
        stationId: station.id,
        siteId: station.siteId,
      }),
    );
  } catch (err) {
    logger.warn({ err, stationId: station.id }, 'displayMessage.updated publish failed');
  }
}
