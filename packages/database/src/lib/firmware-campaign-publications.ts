// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomInt } from 'node:crypto';
import type postgres from 'postgres';
import { db } from '../config.js';
import { firmwareCampaignPublications } from '../schema/firmware-campaigns.js';
import { applyFirmwareCampaignStationStatus, type FirmwareSql } from './firmware-updates.js';

/** Publication statuses after which nothing changes the row (sticky). */
export const FIRMWARE_PUBLICATION_TERMINAL_STATUSES = [
  'Published',
  'DownloadFailed',
  'InvalidChecksum',
  'PublishFailed',
  'Rejected',
  'CommandFailed',
  'ControllerOffline',
  'ControllerTimeout',
  'CampaignCanceled',
] as const;

/**
 * Publication statuses that fail the members waiting for it. The last three are set by the CSMS
 * (`firmware-campaign-endings.ts`): the queued command expired, it was lost, or the campaign was
 * cancelled before it was sent.
 */
export const FIRMWARE_PUBLICATION_FAILED_STATUSES = [
  'DownloadFailed',
  'InvalidChecksum',
  'PublishFailed',
  'Rejected',
  'CommandFailed',
  'ControllerOffline',
  'ControllerTimeout',
  'CampaignCanceled',
] as const;

export function isFailedFirmwarePublicationStatus(status: string): boolean {
  return (FIRMWARE_PUBLICATION_FAILED_STATUSES as readonly string[]).includes(status);
}

/**
 * The location members download from: the first HTTPS URI the controller
 * reported. The controller serves under its TLS certificate, which members
 * trust; any other scheme is not used.
 */
export function publicationHttpsLocation(location: unknown): string | null {
  const list = Array.isArray(location) ? location : typeof location === 'string' ? [location] : [];
  for (const entry of list) {
    if (typeof entry !== 'string' || entry.length > 2000) continue;
    const url = URL.parse(entry);
    if (url?.protocol === 'https:') return entry;
  }
  return null;
}

export interface FirmwarePublication {
  id: number;
  campaignId: string;
  controllerStationId: string;
  requestId: number;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Creates the publication of a campaign for each controller (one per campaign
 * and controller), with its PublishFirmware requestId. Runs in the start
 * transaction, so the rows exist before any PublishFirmware goes out.
 */
export async function createFirmwareCampaignPublications(
  tx: Tx,
  campaignId: string,
  controllerStationIds: readonly string[],
): Promise<FirmwarePublication[]> {
  if (controllerStationIds.length === 0) return [];
  const rows = await tx
    .insert(firmwareCampaignPublications)
    .values(
      controllerStationIds.map((controllerStationId) => ({
        campaignId,
        controllerStationId,
        requestId: randomInt(1, 2_147_483_647),
      })),
    )
    .returning({
      id: firmwareCampaignPublications.id,
      campaignId: firmwareCampaignPublications.campaignId,
      controllerStationId: firmwareCampaignPublications.controllerStationId,
      requestId: firmwareCampaignPublications.requestId,
    });
  return rows;
}

export interface PublicationStatusChange {
  id: number;
  campaignId: string;
  status: string;
  location: string | null;
}

/**
 * Records a PublishFirmwareStatusNotification of a controller. A terminal row
 * is never moved (a late report changes nothing), and Idle belongs to no
 * publication. Published needs an HTTPS location: without one the
 * publication is recorded PublishFailed, so its members fail instead of
 * waiting. Returns the changed row, or null when nothing matched.
 */
export async function recordFirmwarePublicationStatus(
  sql: FirmwareSql,
  args: {
    controllerStationId: string;
    requestId: number;
    status: string;
    location: unknown;
    /** Leave a publication the controller has reported on. */
    onlyUnreported?: boolean;
  },
): Promise<PublicationStatusChange | null> {
  if (args.status === 'Idle') return null;
  const location = args.status === 'Published' ? publicationHttpsLocation(args.location) : null;
  const status = args.status === 'Published' && location == null ? 'PublishFailed' : args.status;
  const rows = await sql<
    { id: number; campaign_id: string; status: string; location: string | null }[]
  >`
    UPDATE firmware_campaign_publications
    SET status = ${status},
        location = ${location},
        updated_at = now()
    WHERE controller_station_id = ${args.controllerStationId}
      AND request_id = ${args.requestId}
      AND status NOT IN ${sql(FIRMWARE_PUBLICATION_TERMINAL_STATUSES)}
      AND (${args.onlyUnreported !== true} OR status = 'Pending')
    RETURNING id, campaign_id, status, location
  `;
  const row = rows[0];
  if (row == null) return null;
  return { id: row.id, campaignId: row.campaign_id, status: row.status, location: row.location };
}

/**
 * Fails the campaign stations still waiting for a publication that failed,
 * through the campaign station writer (sticky, completes the campaign when
 * every station is done). Returns each failed station and whether that
 * completed the campaign.
 */
export async function failFirmwarePublicationMembers(
  sql: postgres.Sql,
  args: { publicationId: number; campaignId: string; errorInfo: string },
): Promise<{ stationUuid: string; siteId: string | null; campaignCompleted: boolean }[]> {
  const waiting = await sql<{ station_id: string; site_id: string | null }[]>`
    SELECT fcs.station_id, cs.site_id FROM firmware_campaign_stations fcs
    JOIN charging_stations cs ON cs.id = fcs.station_id
    WHERE fcs.publication_id = ${args.publicationId}
      AND fcs.dispatched_at IS NULL
      AND fcs.status NOT IN ('installed', 'failed')
    ORDER BY fcs.id
  `;
  const failed: { stationUuid: string; siteId: string | null; campaignCompleted: boolean }[] = [];
  for (const { station_id, site_id } of waiting) {
    const result = await applyFirmwareCampaignStationStatus(sql, {
      campaignId: args.campaignId,
      stationUuid: station_id,
      status: 'failed',
      errorInfo: args.errorInfo,
      actor: 'system',
      actorLabel: 'Firmware publication failed',
    });
    if (result.changed)
      failed.push({
        stationUuid: station_id,
        siteId: site_id,
        campaignCompleted: result.campaignCompleted,
      });
  }
  return failed;
}
