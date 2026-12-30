// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PubSubClient } from '@evtivity/lib';
import type { EndedFirmwareCampaignStation } from './firmware-updates.js';

type NoticeLog = { warn: (obj: unknown, msg?: string) => void };

/**
 * Tells open pages that the CSMS ended campaign stations itself, with the notices a station
 * report publishes (`csms_events`). A lost notice only delays the page to its next load.
 */
export async function publishFirmwareCampaignChanges(
  pubsub: PubSubClient,
  stations: readonly EndedFirmwareCampaignStation[],
  log?: NoticeLog,
): Promise<void> {
  for (const ended of stations) {
    const events = ['firmwareCampaign.stationUpdated'];
    if (ended.campaignCompleted) events.push('firmwareCampaign.completed');
    for (const eventType of events) {
      try {
        await pubsub.publish(
          'csms_events',
          JSON.stringify({
            eventType,
            stationId: ended.stationUuid,
            siteId: ended.siteId,
            sessionId: null,
            campaignId: ended.campaignId,
          }),
        );
      } catch (err) {
        log?.warn(
          { err, eventType, campaignId: ended.campaignId },
          'Firmware campaign notice not published; the page shows it on its next load',
        );
      }
    }
  }
}
