// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  client,
  completeFinishedFirmwareCampaigns,
  dispatchUnsentPublishedMembers,
  endCancelledFirmwareCampaignStations,
  endLostFirmwareCommands,
  failTimedOutFirmwareUpdates,
  publishFirmwareCampaignChanges,
  rejectFirmwareUpdate,
} from '@evtivity/database';
import { FIRMWARE_UPDATE_TIMEOUT_GRACE_MS } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import type { Logger } from 'pino';

const FIRMWARE_UPDATE_ACTIONS = new Set(['UpdateFirmware', 'SignedUpdateFirmware']);

/**
 * Expires the queued commands whose time ran out. The same UPDATE masks every
 * URL password of the payload (`evtivity_mask_url_passwords_jsonb`, the rule
 * of `maskUrlPassword`): nothing delivers an expired row again. The request id
 * the firmware step reads is no URL and stays.
 */
export async function offlineCommandCleanupHandler(log: Logger): Promise<void> {
  const expired = await client<
    Array<{ id: number; action: string; payload: unknown; station_uuid: string | null }>
  >`
    UPDATE offline_command_queue q SET status = 'expired',
      payload = public.evtivity_mask_url_passwords_jsonb(q.payload)
    WHERE q.status = 'pending' AND q.expires_at <= now()
    RETURNING q.id, q.action, q.payload,
      (SELECT cs.id FROM charging_stations cs WHERE cs.station_id = q.station_id) AS station_uuid
  `;

  if (expired.length > 0) {
    log.info({ count: expired.length }, 'Expired stale offline commands');
  }

  // A firmware update that expired in the queue never reached its station, so
  // no status report follows: end it so its campaign can complete.
  for (const row of expired) {
    if (!FIRMWARE_UPDATE_ACTIONS.has(row.action) || row.station_uuid == null) continue;
    const payload = row.payload as { requestId?: unknown } | null;
    const requestId = payload?.requestId;
    if (typeof requestId !== 'number') continue;
    try {
      await rejectFirmwareUpdate(client, {
        stationUuid: row.station_uuid,
        requestId,
        reasonCode: 'QueueExpired',
        additionalInfo: 'The station stayed offline until the queued command expired',
        actor: 'system',
        actorLabel: 'Offline command expiry',
      });
    } catch (err) {
      log.warn({ err, queueId: row.id }, 'Failed to end the expired firmware update');
    }
  }

  // The stations of a cancelled campaign whose cancel could not finish, or whose update was
  // queued only after it: the station must not get the update any more, and no Local Controller
  // its PublishFirmware.
  try {
    const ended = await endCancelledFirmwareCampaignStations(client, log);
    if (ended.length > 0) {
      log.info({ count: ended.length }, 'Ended open stations of cancelled campaigns');
      await publishFirmwareCampaignChanges(getPubSub(), ended, log);
    }
  } catch (err) {
    log.warn({ err }, 'Failed to end the stations of cancelled campaigns; the next run retries');
  }

  // A command that got lost, or expired without ending its update: nothing else ends its station.
  try {
    const lost = await endLostFirmwareCommands(client, log);
    if (lost.length > 0) {
      log.info({ count: lost.length }, 'Ended campaign stations whose firmware command was lost');
      await publishFirmwareCampaignChanges(getPubSub(), lost, log);
    }
  } catch (err) {
    log.warn({ err }, 'Failed to end the lost firmware commands; the next run retries');
  }

  // An UpdateFirmware the station never answered and never reported on ends after the grace, so
  // its campaign can complete (the station may have accepted, so it waits twenty command timeouts).
  try {
    const timedOut = await failTimedOutFirmwareUpdates(
      client,
      {
        graceMs: FIRMWARE_UPDATE_TIMEOUT_GRACE_MS,
        actor: 'system',
        actorLabel: 'Firmware update timeout',
      },
      log,
    );
    if (timedOut.length > 0) {
      log.info({ count: timedOut.length }, 'Ended firmware updates the station never answered');
      // The same notices as the OCPP projection, so open campaign pages refresh.
      await publishFirmwareCampaignChanges(getPubSub(), timedOut, log);
    }
  } catch (err) {
    log.warn({ err }, 'Failed to end the unanswered firmware updates; the next run retries');
  }

  // The OCPP process stopped between recording a publication and sending its members.
  try {
    const sent = await dispatchUnsentPublishedMembers(client, getPubSub(), log);
    if (sent.length > 0) log.info({ count: sent.length }, 'Sent published firmware to members');
  } catch (err) {
    log.warn({ err }, 'Failed to send published firmware to members; the next run retries');
  }

  // Last: every station finished, but nobody completed the campaign.
  try {
    const completed = await completeFinishedFirmwareCampaigns(client, log);
    if (completed.length > 0) {
      log.info({ count: completed.length }, 'Completed firmware campaigns without open stations');
      await publishFirmwareCampaignChanges(getPubSub(), completed, log);
    }
  } catch (err) {
    log.warn({ err }, 'Failed to complete finished firmware campaigns; the next run retries');
  }
}
