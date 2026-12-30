// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomInt } from 'node:crypto';
import type postgres from 'postgres';
import { buildCampaignUpdateFirmware, publishOcppCommand, type PubSubClient } from '@evtivity/lib';
import { maskUrlPassword } from '@evtivity/ocpp-protocol/secret-config';
import {
  applyFirmwareCampaignStationStatus,
  endUnsentCampaignUpdate,
  isFirmwareCampaignActive,
  rejectFirmwareUpdate,
} from './firmware-updates.js';

/** A random UpdateFirmware requestId (OCPP integer, positive). */
export function newFirmwareRequestId(): number {
  return randomInt(1, 2_147_483_647);
}

interface ClaimedDispatch {
  campaign_id: string;
  firmware_url: string;
  signing_certificate: string | null;
  signature: string | null;
  retries: number | null;
  retry_interval: number | null;
  install_date_time: Date | string | null;
}

interface StationRef {
  stationUuid: string;
  stationOcppId: string;
}

type DispatchLog = { warn: (obj: unknown, msg?: string) => void };

/**
 * Sends the update of every active campaign the station is waiting for: it was
 * offline when the campaign started. Each campaign station is claimed once by
 * setting `dispatched_at` (P7), so a reconnect, a second OCPP pod or a retry
 * never sends the same campaign twice. A Local Controller member waits until
 * its controller published the firmware and then downloads from the
 * controller's location. The firmware_updates row is written before the
 * publish (P4); a publish that fails ends the station as Rejected
 * (CommandFailed), so the campaign can still complete. Returns the campaign ids
 * sent.
 */
export async function dispatchPendingFirmwareCampaigns(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  station: StationRef,
  log?: DispatchLog,
): Promise<string[]> {
  const claimed = await sql<ClaimedDispatch[]>`
    UPDATE firmware_campaign_stations fcs
    SET dispatched_at = now(), updated_at = now()
    FROM firmware_campaigns fc
    WHERE fcs.campaign_id = fc.id
      AND fc.status = 'active'
      AND fcs.station_id = ${station.stationUuid}
      AND fcs.status = 'pending'
      AND fcs.dispatched_at IS NULL
      AND (
        fcs.publication_id IS NULL
        OR EXISTS (
          SELECT 1 FROM firmware_campaign_publications p
          WHERE p.id = fcs.publication_id AND p.status = 'Published' AND p.location IS NOT NULL
        )
      )
    RETURNING fc.id AS campaign_id,
      COALESCE(
        (SELECT p.location FROM firmware_campaign_publications p WHERE p.id = fcs.publication_id),
        fc.firmware_url
      ) AS firmware_url,
      fc.signing_certificate, fc.signature,
      fc.retries, fc.retry_interval, fc.install_date_time
  `;
  const sent: string[] = [];
  for (const row of claimed) {
    if (await sendClaimedDispatch(sql, pubsub, station, row, log)) sent.push(row.campaign_id);
  }
  return sent;
}

/**
 * Sends the campaign update to the online members waiting for a publication
 * that is now Published, with the controller's location. Each row is claimed
 * once by `dispatched_at` (P7); an offline member gets it at its next connect.
 * Returns the stations sent.
 */
export async function dispatchPublishedFirmwareCampaignMembers(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  publicationId: number,
  log?: DispatchLog,
): Promise<string[]> {
  const claimed = await sql<
    (ClaimedDispatch & { station_uuid: string; station_ocpp_id: string })[]
  >`
    UPDATE firmware_campaign_stations fcs
    SET dispatched_at = now(), updated_at = now()
    FROM firmware_campaigns fc, firmware_campaign_publications p, charging_stations cs
    WHERE fcs.publication_id = ${publicationId}
      AND p.id = fcs.publication_id
      AND p.status = 'Published'
      AND p.location IS NOT NULL
      AND fc.id = fcs.campaign_id
      AND fc.status = 'active'
      AND cs.id = fcs.station_id
      AND cs.is_online = true
      AND fcs.status = 'pending'
      AND fcs.dispatched_at IS NULL
    RETURNING fc.id AS campaign_id,
      -- A member that left the controller meanwhile downloads from the vendor (CSMS review I5).
      CASE WHEN cs.local_controller_id IS NOT DISTINCT FROM p.controller_station_id
        THEN p.location ELSE fc.firmware_url END AS firmware_url,
      fc.signing_certificate, fc.signature,
      fc.retries, fc.retry_interval, fc.install_date_time,
      cs.id AS station_uuid, cs.station_id AS station_ocpp_id
  `;
  const sent: string[] = [];
  for (const row of claimed) {
    const station = { stationUuid: row.station_uuid, stationOcppId: row.station_ocpp_id };
    if (await sendClaimedDispatch(sql, pubsub, station, row, log)) sent.push(row.station_uuid);
  }
  return sent;
}

/**
 * Sends what the OCPP process recorded as published but did not send any more (it stopped in
 * between): the online members still waiting for a published publication. Runs with every offline
 * queue cleanup; `dispatched_at` still lets each member be sent once. Returns the stations sent.
 */
export async function dispatchUnsentPublishedMembers(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  log?: DispatchLog,
): Promise<string[]> {
  const waiting = await sql<Array<{ id: number }>>`
    SELECT DISTINCT p.id
    FROM firmware_campaign_publications p
    JOIN firmware_campaigns fc ON fc.id = p.campaign_id AND fc.status = 'active'
    JOIN firmware_campaign_stations fcs ON fcs.publication_id = p.id
      AND fcs.status = 'pending' AND fcs.dispatched_at IS NULL
    JOIN charging_stations cs ON cs.id = fcs.station_id AND cs.is_online
    WHERE p.status = 'Published' AND p.location IS NOT NULL
    ORDER BY p.id
  `;
  const sent: string[] = [];
  for (const { id } of waiting) {
    try {
      sent.push(...(await dispatchPublishedFirmwareCampaignMembers(sql, pubsub, id, log)));
    } catch (err) {
      log?.warn({ err, publicationId: id }, 'firmware-campaign: published members not sent');
    }
  }
  return sent;
}

async function sendClaimedDispatch(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  station: StationRef,
  row: ClaimedDispatch,
  log?: DispatchLog,
): Promise<boolean> {
  const requestId = newFirmwareRequestId();
  // Everything after the claim runs inside the try: a failed insert or
  // publish must end this campaign station (failed, CommandFailed), or the
  // claimed row stays pending with dispatched_at set and the campaign never
  // completes.
  try {
    const retrieveDateTime = new Date();
    await sql`
      INSERT INTO firmware_updates (station_id, request_id, firmware_url, retrieve_date_time, campaign_id, initiated_at)
      VALUES (${station.stationUuid}, ${requestId}, ${maskUrlPassword(row.firmware_url)}, ${retrieveDateTime}, ${row.campaign_id}, now())
      ON CONFLICT (station_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
    `;
    const payload = buildCampaignUpdateFirmware(
      {
        firmwareUrl: row.firmware_url,
        signingCertificate: row.signing_certificate,
        signature: row.signature,
        retries: row.retries,
        retryInterval: row.retry_interval,
        installDateTime: row.install_date_time,
      },
      requestId,
      retrieveDateTime,
    );
    // Cancelled since the claim: the station must not get the firmware any more.
    if (!(await isFirmwareCampaignActive(sql, row.campaign_id))) {
      await endUnsentCampaignUpdate(sql, { stationUuid: station.stationUuid, requestId });
      return false;
    }
    await publishOcppCommand(pubsub, {
      stationId: station.stationOcppId,
      action: 'UpdateFirmware',
      payload,
    });
    return true;
  } catch (err) {
    log?.warn(
      { err, campaignId: row.campaign_id, stationId: station.stationOcppId },
      'firmware-campaign: dispatch not sent',
    );
    await failClaimedDispatch(sql, station, row.campaign_id, requestId, log);
    return false;
  }
}

async function failClaimedDispatch(
  sql: postgres.Sql,
  station: { stationUuid: string; stationOcppId: string },
  campaignId: string,
  requestId: number,
  log?: { warn: (obj: unknown, msg?: string) => void },
): Promise<void> {
  const audit = { actor: 'system' as const, actorLabel: 'Firmware campaign dispatch' };
  try {
    const rejected = await rejectFirmwareUpdate(sql, {
      stationUuid: station.stationUuid,
      requestId,
      reasonCode: 'CommandFailed',
      additionalInfo: 'The command could not be sent',
      ...audit,
    });
    if (rejected == null) {
      await applyFirmwareCampaignStationStatus(sql, {
        campaignId,
        stationUuid: station.stationUuid,
        status: 'failed',
        errorInfo: 'CommandFailed',
        ...audit,
      });
    }
  } catch (err) {
    // fail-open: the next campaign of this station is still sent; the row
    // stays pending and the operator can cancel the campaign.
    log?.warn(
      { err, campaignId, stationId: station.stationOcppId },
      'firmware-campaign: failed dispatch could not be recorded',
    );
  }
}
