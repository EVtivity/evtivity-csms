// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import type { PubSubClient } from '@evtivity/lib';
import {
  dispatchPublishedFirmwareCampaignMembers,
  failFirmwarePublicationMembers,
  isFailedFirmwarePublicationStatus,
  recordFirmwarePublicationStatus,
} from '@evtivity/database';

export interface FirmwarePublicationDeps {
  sql: postgres.Sql;
  pubsub: PubSubClient;
  logger: { warn: (obj: unknown, msg?: string) => void };
  /** Tells the CSMS clients a campaign station changed (and the campaign completed). */
  notifyCampaign: (stationUuid: string, campaignId: string, completed: boolean) => Promise<void>;
}

/**
 * A publication of a campaign firmware on a Local Controller moved: Published
 * sends the waiting online members their update with the controller's
 * location; a failure fails the members still waiting, so the campaign can
 * complete. A report for a finished publication changes nothing.
 */
export async function applyFirmwarePublicationStatus(
  deps: FirmwarePublicationDeps,
  args: { controllerStationId: string; requestId: number; status: string; location: unknown },
): Promise<void> {
  const change = await recordFirmwarePublicationStatus(deps.sql, args);
  if (change == null) return;
  if (change.status === 'Published') {
    await dispatchPublishedFirmwareCampaignMembers(deps.sql, deps.pubsub, change.id, deps.logger);
    return;
  }
  if (!isFailedFirmwarePublicationStatus(change.status)) return;
  const failed = await failFirmwarePublicationMembers(deps.sql, {
    publicationId: change.id,
    campaignId: change.campaignId,
    errorInfo: change.status,
  });
  for (const station of failed) {
    await deps.notifyCampaign(station.stationUuid, change.campaignId, station.campaignCompleted);
  }
}

/**
 * The controller's answer to PublishFirmware: a refusal or an OCPP error means
 * no publication follows, so it fails like a reported failure. A timeout stays
 * open: the controller may still report.
 */
export function publishFirmwareCommandOutcome(payload: {
  response?: unknown;
  error?: unknown;
}): 'Rejected' | 'CommandFailed' | null {
  const response = payload.response as { status?: unknown } | undefined;
  if (response?.status === 'Rejected') return 'Rejected';
  if (typeof payload.error === 'string') return 'CommandFailed';
  return null;
}
