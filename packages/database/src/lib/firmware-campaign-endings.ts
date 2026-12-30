// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { FIRMWARE_UPDATE_TIMEOUT_GRACE_MS, OCPP_COMMAND_TIMEOUT_MS } from '@evtivity/lib';
import {
  FIRMWARE_PUBLICATION_FAILED_STATUSES,
  failFirmwarePublicationMembers,
  recordFirmwarePublicationStatus,
} from './firmware-campaign-publications.js';
import {
  applyFirmwareCampaignStationStatus,
  CAMPAIGN_CANCELED_FIRMWARE_ERROR,
  completeFirmwareCampaignIfDone,
  endEach,
  FIRMWARE_TIMEOUT_STATUS_INFO,
  FIRMWARE_UPDATE_TERMINAL_STATUSES,
  rejectFirmwareUpdate,
  type EndedFirmwareCampaignStation,
  type FirmwareLog,
} from './firmware-updates.js';

// How the CSMS itself ends campaign stations and publications: a cancel, and commands that got
// lost.

/** The reason of a queued command the campaign cancel dropped (`offline_command_queue.failed_reason`). */
const CAMPAIGN_CANCELLED_QUEUE_REASON = 'Firmware campaign cancelled';

/** How long a sent firmware command may stay without any answer or report before it counts as lost. */
export const UNREPORTED_FIRMWARE_WAIT_MS = 24 * 60 * 60 * 1000;

const CANCEL_AUDIT = { actor: 'system' as const, actorLabel: 'Firmware campaign cancel' };
const LOST_AUDIT = { actor: 'system' as const, actorLabel: 'Firmware command lost' };

/**
 * The condition that the queued command `o` (`offline_command_queue`) belongs to a cancelled
 * campaign: the update of a station, or the PublishFirmware of a Local Controller. No queue drain
 * may claim such a row.
 */
export function sendsCancelledCampaignFirmware(
  sql: postgres.Sql,
): postgres.PendingQuery<postgres.Row[]> {
  return sql`(
    (
      o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
      AND EXISTS (
        SELECT 1 FROM firmware_updates fu
        JOIN charging_stations cs ON cs.id = fu.station_id
        JOIN firmware_campaigns fc ON fc.id = fu.campaign_id
        WHERE cs.station_id = o.station_id
          AND fu.request_id::text = o.payload->>'requestId'
          AND fc.status = 'cancelled'
      )
    )
    OR (
      o.action = 'PublishFirmware'
      AND EXISTS (
        SELECT 1 FROM firmware_campaign_publications p
        JOIN charging_stations cs ON cs.id = p.controller_station_id
        JOIN firmware_campaigns fc ON fc.id = p.campaign_id
        WHERE cs.station_id = o.station_id
          AND p.request_id::text = o.payload->>'requestId'
          AND fc.status = 'cancelled'
      )
    )
  )`;
}

/**
 * Drops what the queue of one station or Local Controller still holds for cancelled campaigns: a
 * command queued, or returned to the queue, only after the cancel looked for it.
 */
export async function dropCancelledFirmwareOfStation(
  sql: postgres.Sql,
  stationOcppId: string,
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  const campaigns = await sql<Array<{ campaign_id: string }>>`
    SELECT DISTINCT COALESCE(fu.campaign_id, p.campaign_id) AS campaign_id
    FROM offline_command_queue o
    JOIN charging_stations cs ON cs.station_id = o.station_id
    LEFT JOIN firmware_updates fu ON o.action <> 'PublishFirmware'
      AND fu.station_id = cs.id AND fu.request_id::text = o.payload->>'requestId'
    LEFT JOIN firmware_campaign_publications p ON o.action = 'PublishFirmware'
      AND p.controller_station_id = cs.id AND p.request_id::text = o.payload->>'requestId'
    WHERE o.station_id = ${stationOcppId}
      AND o.status = 'pending'
      AND ${sendsCancelledCampaignFirmware(sql)}
  `;
  return endEach(campaigns, log, (row) =>
    dropQueuedCampaignFirmwareUpdates(sql, row.campaign_id, log),
  );
}

/**
 * A cancelled campaign stops what has not reached a station yet:
 * - The UpdateFirmware commands of the campaign still queued for an offline
 *   station (`offline_command_queue`, `pending`) are failed, so the station
 *   does not install the firmware on its next connection, and their updates
 *   end as Rejected (`CampaignCanceled`). The `status = 'pending'` guard loses
 *   cleanly to a drain that already sent the command: that update goes on. The
 *   same UPDATE masks the firmware URL password of the dropped payload
 *   (`evtivity_mask_url_passwords_jsonb`).
 * - The PublishFirmware commands queued for an offline Local Controller the
 *   same way (`dropQueuedPublications`).
 * - The stations no update was sent to (offline since the start, or members
 *   waiting for their Local Controller) fail with the same reason: nothing is
 *   sent for a cancelled campaign, so they would stay pending for ever. The
 *   `dispatched_at IS NULL` guard loses cleanly to a dispatch that claimed the
 *   station first.
 * A rerun is safe and finishes what an interrupted one left; a station that
 * fails keeps no other from ending. Returns the campaign stations ended, and
 * the controllers whose publication ended.
 */
export async function dropQueuedCampaignFirmwareUpdates(
  sql: postgres.Sql,
  campaignId: string,
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  await sql`
    UPDATE offline_command_queue o
    SET status = 'failed', failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON},
      payload = public.evtivity_mask_url_passwords_jsonb(o.payload)
    FROM firmware_updates fu
    JOIN charging_stations cs ON cs.id = fu.station_id
    WHERE fu.campaign_id = ${campaignId}
      AND fu.request_id IS NOT NULL
      AND o.station_id = cs.station_id
      AND o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
      AND o.status = 'pending'
      AND o.payload->>'requestId' = fu.request_id::text
  `;
  // Read back instead of RETURNING: a run that stopped after the drop left its updates open.
  const open = await sql<
    Array<{ station_uuid: string; site_id: string | null; request_id: number }>
  >`
    SELECT DISTINCT fu.station_id AS station_uuid, cs.site_id, fu.request_id
    FROM firmware_updates fu
    JOIN charging_stations cs ON cs.id = fu.station_id
    JOIN offline_command_queue o ON o.station_id = cs.station_id
      AND o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
      AND o.status = 'failed'
      AND o.failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON}
      AND o.payload->>'requestId' = fu.request_id::text
    WHERE fu.campaign_id = ${campaignId}
      AND fu.request_id IS NOT NULL
      AND fu.status IS NULL
  `;
  const ended = await endEach(open, log, async (row) => {
    const rejected = await rejectFirmwareUpdate(sql, {
      stationUuid: row.station_uuid,
      requestId: row.request_id,
      reasonCode: CAMPAIGN_CANCELED_FIRMWARE_ERROR,
      additionalInfo: 'Queued for an offline station when the campaign was cancelled',
      ...CANCEL_AUDIT,
    });
    if (rejected == null) return [];
    return [{ stationUuid: row.station_uuid, siteId: row.site_id, ...rejected }];
  });
  const neverSent = await sql<Array<{ station_id: string; site_id: string | null }>>`
    UPDATE firmware_campaign_stations fcs
    SET status = 'failed', error_info = ${CAMPAIGN_CANCELED_FIRMWARE_ERROR}, updated_at = now()
    FROM firmware_campaigns fc, charging_stations cs
    WHERE fcs.campaign_id = ${campaignId}
      AND fc.id = fcs.campaign_id
      AND fc.status = 'cancelled'
      AND cs.id = fcs.station_id
      AND fcs.status = 'pending'
      AND fcs.dispatched_at IS NULL
    RETURNING fcs.station_id, cs.site_id
  `;
  for (const row of neverSent) {
    ended.push({
      stationUuid: row.station_id,
      siteId: row.site_id,
      campaignId,
      campaignCompleted: false,
    });
  }
  ended.push(...(await dropQueuedPublications(sql, campaignId, log)));
  return ended;
}

/**
 * Drops the PublishFirmware commands of a cancelled campaign still queued for an offline Local
 * Controller, with the URL password of the dropped payload masked, and ends their publications as
 * `CampaignCanceled`. A drain that sent the command first wins: that publication goes on, and its
 * members ended with the cancel. Returns the controllers whose publication ended.
 */
async function dropQueuedPublications(
  sql: postgres.Sql,
  campaignId: string,
  log: FirmwareLog | undefined,
): Promise<EndedFirmwareCampaignStation[]> {
  await sql`
    UPDATE offline_command_queue o
    SET status = 'failed', failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON},
      payload = public.evtivity_mask_url_passwords_jsonb(o.payload)
    FROM firmware_campaign_publications p
    JOIN charging_stations cs ON cs.id = p.controller_station_id
    JOIN firmware_campaigns fc ON fc.id = p.campaign_id
    WHERE p.campaign_id = ${campaignId}
      AND fc.status = 'cancelled'
      AND o.station_id = cs.station_id
      AND o.action = 'PublishFirmware'
      AND o.status = 'pending'
      AND o.payload->>'requestId' = p.request_id::text
  `;
  const open = await sql<OpenPublication[]>`
    SELECT DISTINCT p.controller_station_id, cs.site_id, p.request_id
    FROM firmware_campaign_publications p
    JOIN charging_stations cs ON cs.id = p.controller_station_id
    JOIN offline_command_queue o ON o.station_id = cs.station_id
      AND o.action = 'PublishFirmware'
      AND o.status = 'failed'
      AND o.failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON}
      AND o.payload->>'requestId' = p.request_id::text
    WHERE p.campaign_id = ${campaignId}
      AND p.status = 'Pending'
  `;
  return endEach(open, log, (row) => endPublication(sql, row, CAMPAIGN_CANCELED_FIRMWARE_ERROR));
}

interface OpenPublication {
  controller_station_id: string;
  site_id: string | null;
  request_id: number;
}

/** Ends a publication no report exists for, and the members waiting for it. */
async function endPublication(
  sql: postgres.Sql,
  publication: OpenPublication,
  status: (typeof FIRMWARE_PUBLICATION_FAILED_STATUSES)[number],
): Promise<EndedFirmwareCampaignStation[]> {
  const change = await recordFirmwarePublicationStatus(sql, {
    controllerStationId: publication.controller_station_id,
    requestId: publication.request_id,
    status,
    location: null,
    onlyUnreported: true,
  });
  if (change == null) return [];
  const members = await failFirmwarePublicationMembers(sql, {
    publicationId: change.id,
    campaignId: change.campaignId,
    errorInfo: status,
  });
  return [
    {
      stationUuid: publication.controller_station_id,
      siteId: publication.site_id,
      campaignId: change.campaignId,
      campaignCompleted: false,
    },
    ...members.map((member) => ({ ...member, campaignId: change.campaignId })),
  ];
}

/**
 * Ends the stations of cancelled campaigns the cancel itself left open: it
 * could not finish, or a command was queued only after it (the station or
 * Local Controller went offline between the send and the cancel). Runs with
 * every offline queue cleanup. Returns what ended, as
 * `dropQueuedCampaignFirmwareUpdates`.
 */
export async function endCancelledFirmwareCampaignStations(
  sql: postgres.Sql,
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  const campaigns = await sql<Array<{ id: string }>>`
    SELECT fc.id FROM firmware_campaigns fc
    WHERE fc.status = 'cancelled'
      AND (
        EXISTS (
          SELECT 1 FROM firmware_campaign_stations fcs
          WHERE fcs.campaign_id = fc.id
            AND fcs.status = 'pending'
            AND (
              fcs.dispatched_at IS NULL
              OR EXISTS (
                SELECT 1 FROM firmware_updates fu
                JOIN charging_stations cs ON cs.id = fu.station_id
                JOIN offline_command_queue o ON o.station_id = cs.station_id
                  AND o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
                  AND o.payload->>'requestId' = fu.request_id::text
                WHERE fu.campaign_id = fc.id
                  AND fu.station_id = fcs.station_id
                  AND fu.status IS NULL
                  AND (
                    o.status = 'pending'
                    OR (o.status = 'failed' AND o.failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON})
                  )
              )
            )
        )
        OR EXISTS (
          SELECT 1 FROM firmware_campaign_publications p
          JOIN charging_stations cs ON cs.id = p.controller_station_id
          JOIN offline_command_queue o ON o.station_id = cs.station_id
            AND o.action = 'PublishFirmware'
            AND o.payload->>'requestId' = p.request_id::text
          WHERE p.campaign_id = fc.id
            AND (
              o.status = 'pending'
              OR (
                p.status = 'Pending'
                AND o.status = 'failed'
                AND o.failed_reason = ${CAMPAIGN_CANCELLED_QUEUE_REASON}
              )
            )
        )
      )
  `;
  return endEach(campaigns, log, ({ id }) => dropQueuedCampaignFirmwareUpdates(sql, id, log));
}

/**
 * Ends what a lost command left open in active and cancelled campaigns, so a campaign always ends:
 * the API stopped between the claim and the send, no OCPP process took the message, or a queued
 * command expired and its update could not be ended then. Nothing is sent again: a lost command
 * cannot be told from a lost answer, and a second update could interrupt a running installation.
 *
 * Only a command without any answer or report counts, `UNREPORTED_FIRMWARE_WAIT_MS` after it was
 * sent (from the queue: after it left the queue) and after the planned download and installation. In
 * an active campaign the station must also be online, and connected for
 * `FIRMWARE_UPDATE_TIMEOUT_GRACE_MS`, so it had the chance to report. An expired queue row needs no
 * wait: nothing delivers it any more. Runs with every offline queue cleanup.
 */
export async function endLostFirmwareCommands(
  sql: postgres.Sql,
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  return [...(await endLostPublications(sql, log)), ...(await endLostUpdates(sql, log))];
}

/**
 * Completes the active campaigns whose stations all finished: two that finish at the same moment
 * each see the other one open, and a crash can follow the last change. Runs with every offline
 * queue cleanup. Returns one station of each completed campaign, for the notice.
 */
export async function completeFinishedFirmwareCampaigns(
  sql: postgres.Sql,
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  const finished = await sql<
    Array<{ id: string; station_id: string | null; site_id: string | null }>
  >`
    SELECT DISTINCT ON (fc.id) fc.id, cs.id AS station_id, cs.site_id
    FROM firmware_campaigns fc
    LEFT JOIN firmware_campaign_stations fcs ON fcs.campaign_id = fc.id
    LEFT JOIN charging_stations cs ON cs.id = fcs.station_id
    WHERE fc.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM firmware_campaign_stations open
        WHERE open.campaign_id = fc.id AND open.status NOT IN ('installed', 'failed')
      )
    ORDER BY fc.id, fcs.id
  `;
  return endEach(finished, log, async (row) => {
    const audit = { actor: 'system' as const, actorLabel: 'Firmware campaign check' };
    const campaignCompleted = await completeFirmwareCampaignIfDone(sql, row.id, audit);
    if (!campaignCompleted || row.station_id == null) return [];
    return [
      { stationUuid: row.station_id, siteId: row.site_id, campaignId: row.id, campaignCompleted },
    ];
  });
}

/**
 * Records a report about an update the clock ended (`CommandTimeout`), in `status_info.lateStatus`.
 * The update and its campaign stay as they are; the caller sets the firmware state of the station.
 * Returns false when the report is about no such update, or about one that finished late already.
 *
 * Without a `requestId` (plain OCPP 1.6) it counts for the ended update only while a newer command
 * is still on its way: without an answer or a timeout, and in the queue or sent within two command
 * timeouts. The station cannot have started that one yet.
 */
export async function recordLateFirmwareReport(
  sql: postgres.Sql,
  args: { stationUuid: string; requestId: number | null; status: string },
): Promise<boolean> {
  const finished = [...FIRMWARE_UPDATE_TERMINAL_STATUSES];
  const rows = await sql`
    UPDATE firmware_updates late
    SET status_info = late.status_info || jsonb_build_object('lateStatus', ${args.status}::text),
        updated_at = now()
    WHERE late.id = (
        SELECT fu.id FROM firmware_updates fu
        WHERE fu.station_id = ${args.stationUuid}
          AND fu.status = 'Rejected'
          AND fu.status_info->>'reasonCode' = ${FIRMWARE_TIMEOUT_STATUS_INFO.reasonCode}
          AND (
            fu.request_id = ${args.requestId}::int
            OR (
              ${args.requestId}::int IS NULL
              -- The newest open update is newer, and its command has not reached the station yet.
              AND EXISTS (
                SELECT 1 FROM (
                  SELECT * FROM firmware_updates open
                  WHERE open.station_id = fu.station_id
                    AND (open.status IS NULL OR open.status::text <> ALL(${finished}::text[]))
                  ORDER BY open.created_at DESC
                  LIMIT 1
                ) newer
                JOIN charging_stations cs ON cs.id = newer.station_id
                LEFT JOIN offline_command_queue o
                  ON o.station_id = cs.station_id
                  AND o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
                  AND o.payload->>'requestId' = newer.request_id::text
                WHERE newer.created_at > fu.created_at
                  AND newer.status IS NULL
                  AND newer.accepted_at IS NULL
                  AND newer.command_timed_out_at IS NULL
                  AND (
                    o.status = 'pending'
                    OR GREATEST(newer.initiated_at, o.sent_at)
                      > now() - make_interval(secs => ${(2 * OCPP_COMMAND_TIMEOUT_MS) / 1000})
                  )
              )
            )
          )
        ORDER BY fu.created_at DESC, fu.id DESC
        LIMIT 1
      )
      AND COALESCE(late.status_info->>'lateStatus', '') <> ALL(${finished}::text[])
  `;
  return rows.count > 0;
}

/** The state of the queue row `o` of a sent command, and whether it can count as lost. */
function lostCommand(
  sql: postgres.Sql,
  sentAt: postgres.PendingQuery<postgres.Row[]>,
): postgres.PendingQuery<postgres.Row[]> {
  return sql`(
    o.status IS DISTINCT FROM 'pending'
    AND (
      o.status = 'expired'
      OR (
        GREATEST(${sentAt}, o.sent_at)
          <= now() - make_interval(secs => ${UNREPORTED_FIRMWARE_WAIT_MS / 1000})
        AND (
          fc.status = 'cancelled'
          OR (
            cs.is_online
            AND NOT EXISTS (
              SELECT 1 FROM connection_logs cl
              WHERE cl.station_id = cs.id AND cl.event = 'connected'
                AND cl.created_at
                  > now() - make_interval(secs => ${FIRMWARE_UPDATE_TIMEOUT_GRACE_MS / 1000})
            )
          )
        )
      )
    )
  )`;
}

async function endLostUpdates(
  sql: postgres.Sql,
  log: FirmwareLog | undefined,
): Promise<EndedFirmwareCampaignStation[]> {
  const due = await sql<
    Array<{
      campaign_id: string;
      station_id: string;
      site_id: string | null;
      request_id: number | null;
      expired: boolean;
    }>
  >`
    SELECT fcs.campaign_id, fcs.station_id, cs.site_id, fu.request_id,
      o.status IS NOT DISTINCT FROM 'expired' AS expired
    FROM firmware_campaign_stations fcs
    JOIN firmware_campaigns fc
      ON fc.id = fcs.campaign_id AND fc.status IN ('active', 'cancelled')
    JOIN charging_stations cs ON cs.id = fcs.station_id
    LEFT JOIN firmware_updates fu
      ON fu.campaign_id = fcs.campaign_id AND fu.station_id = fcs.station_id
    LEFT JOIN offline_command_queue o
      ON o.station_id = cs.station_id
      AND o.action IN ('UpdateFirmware', 'SignedUpdateFirmware')
      AND o.payload->>'requestId' = fu.request_id::text
    WHERE fcs.status = 'pending'
      AND fcs.dispatched_at IS NOT NULL
      AND fu.status IS NULL
      AND fu.accepted_at IS NULL
      AND ${lostCommand(
        sql,
        sql`GREATEST(fcs.dispatched_at, fu.retrieve_date_time, fc.install_date_time)`,
      )}
    ORDER BY fcs.id
  `;
  return endEach(due, log, async (row) => {
    const reasonCode = row.expired ? 'QueueExpired' : FIRMWARE_TIMEOUT_STATUS_INFO.reasonCode;
    const change =
      row.request_id == null
        ? await applyFirmwareCampaignStationStatus(sql, {
            campaignId: row.campaign_id,
            stationUuid: row.station_id,
            status: 'failed',
            errorInfo: reasonCode,
            ...LOST_AUDIT,
          })
        : await rejectFirmwareUpdate(sql, {
            stationUuid: row.station_id,
            requestId: row.request_id,
            reasonCode,
            additionalInfo: row.expired
              ? 'The station stayed offline until the queued command expired'
              : FIRMWARE_TIMEOUT_STATUS_INFO.additionalInfo,
            onlyUnreported: true,
            ...LOST_AUDIT,
          });
    if (change == null) return [];
    return [
      {
        stationUuid: row.station_id,
        siteId: row.site_id,
        campaignId: row.campaign_id,
        campaignCompleted: change.campaignCompleted,
      },
    ];
  });
}

async function endLostPublications(
  sql: postgres.Sql,
  log: FirmwareLog | undefined,
): Promise<EndedFirmwareCampaignStation[]> {
  const due = await sql<Array<OpenPublication & { expired: boolean }>>`
    SELECT p.controller_station_id, cs.site_id, p.request_id,
      o.status IS NOT DISTINCT FROM 'expired' AS expired
    FROM firmware_campaign_publications p
    JOIN firmware_campaigns fc
      ON fc.id = p.campaign_id AND fc.status IN ('active', 'cancelled')
    JOIN charging_stations cs ON cs.id = p.controller_station_id
    LEFT JOIN offline_command_queue o
      ON o.station_id = cs.station_id
      AND o.action = 'PublishFirmware'
      AND o.payload->>'requestId' = p.request_id::text
    WHERE p.status = 'Pending'
      AND ${lostCommand(sql, sql`p.created_at`)}
    ORDER BY p.id
  `;
  const ended = await endEach(due, log, (row) =>
    endPublication(sql, row, row.expired ? 'ControllerOffline' : 'ControllerTimeout'),
  );
  // Members a crash left waiting for a publication that already failed.
  const failed = await sql<Array<{ id: number; campaign_id: string; status: string }>>`
    SELECT p.id, p.campaign_id, p.status
    FROM firmware_campaign_publications p
    JOIN firmware_campaigns fc
      ON fc.id = p.campaign_id AND fc.status IN ('active', 'cancelled')
    WHERE p.status IN ${sql(FIRMWARE_PUBLICATION_FAILED_STATUSES)}
      AND EXISTS (
        SELECT 1 FROM firmware_campaign_stations fcs
        WHERE fcs.publication_id = p.id
          AND fcs.status = 'pending'
          AND fcs.dispatched_at IS NULL
      )
    ORDER BY p.id
  `;
  const left = await endEach(failed, log, async (row) => {
    const members = await failFirmwarePublicationMembers(sql, {
      publicationId: row.id,
      campaignId: row.campaign_id,
      errorInfo: row.status,
    });
    return members.map((member) => ({ ...member, campaignId: row.campaign_id }));
  });
  return [...ended, ...left];
}
