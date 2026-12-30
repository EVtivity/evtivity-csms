// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { writeAudit, type AuditActor } from './audit.js';
import { firmwareCampaignAuditLog } from '../schema/audit.js';

/**
 * Firmware update statuses that end an update. `Rejected` is the CSMS-side
 * status of an update the station never started: it refused the
 * UpdateFirmware command (Rejected, InvalidCertificate, RevokedCertificate),
 * answered with an error, or the queued command expired before the station
 * came back. `status_info.reasonCode` says which. A later report never moves a
 * row out of one of these (P5).
 */
export const FIRMWARE_UPDATE_TERMINAL_STATUSES = [
  'Installed',
  'InstallationFailed',
  'InstallVerificationFailed',
  'InvalidSignature',
  'DownloadFailed',
  'Rejected',
] as const;

const TERMINAL: string[] = [...FIRMWARE_UPDATE_TERMINAL_STATUSES];

/** The shared client or a transaction of it: the campaign station change runs in the caller's. */
export type FirmwareSql = postgres.Sql | postgres.TransactionSql;

/** UpdateFirmware response statuses that mean the station did not start the update. */
export const FIRMWARE_UPDATE_REFUSED_RESPONSES = [
  'Rejected',
  'InvalidCertificate',
  'RevokedCertificate',
] as const;

export type FirmwareCampaignStationStatus =
  | 'pending'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'installed'
  | 'failed';

/**
 * Campaign station status for each FirmwareStatus the station reports (2.1 and
 * 1.6). DownloadScheduled and Idle leave the station as it is.
 */
export const FIRMWARE_STATUS_TO_CAMPAIGN_STATION: Readonly<
  Record<string, FirmwareCampaignStationStatus>
> = {
  Downloading: 'downloading',
  DownloadPaused: 'downloading',
  Downloaded: 'downloaded',
  SignatureVerified: 'downloaded',
  InstallScheduled: 'downloaded',
  InstallRebooting: 'installing',
  Installing: 'installing',
  Installed: 'installed',
  DownloadFailed: 'failed',
  InstallationFailed: 'failed',
  InvalidSignature: 'failed',
  InstallVerificationFailed: 'failed',
};

export function isTerminalFirmwareUpdateStatus(status: string | null | undefined): boolean {
  return (
    status != null && (FIRMWARE_UPDATE_TERMINAL_STATUSES as readonly string[]).includes(status)
  );
}

export interface CampaignStationUpdate {
  /** The station row changed (it was not terminal yet). */
  changed: boolean;
  /** This update completed the campaign (every station terminal). */
  campaignCompleted: boolean;
}

interface CampaignStationChange {
  campaignId: string;
  stationUuid: string;
  status: FirmwareCampaignStationStatus;
  errorInfo?: string | null;
}

interface CampaignActor {
  actor: AuditActor;
  actorLabel: string;
}

/**
 * Moves one station of a campaign to `status`, unless the station already
 * finished (installed and failed are sticky), then completes the campaign when
 * every station is terminal and writes the completion audit. Only an active
 * campaign completes: a cancelled one keeps its status. Takes the client, never
 * a transaction: inside one, `changeCampaignStation` makes the change and
 * `completeFirmwareCampaignIfDone` follows the commit.
 */
export async function applyFirmwareCampaignStationStatus(
  sql: postgres.Sql,
  args: CampaignStationChange & CampaignActor,
): Promise<CampaignStationUpdate> {
  const changed = await changeCampaignStation(sql, args);
  const campaignCompleted = await completeFirmwareCampaignIfDone(sql, args.campaignId, args);
  return { changed, campaignCompleted };
}

/**
 * The change alone. The caller completes the campaign after the commit: two stations that finish
 * at the same moment do not see each other's change before it, so neither would complete it.
 */
async function changeCampaignStation(
  sql: FirmwareSql,
  args: CampaignStationChange,
): Promise<boolean> {
  const errorInfo = args.status === 'failed' ? (args.errorInfo ?? null) : null;
  const updated = await sql`
    UPDATE firmware_campaign_stations
    SET status = ${args.status}::firmware_campaign_station_status,
        error_info = CASE WHEN ${args.status} = 'failed' THEN ${errorInfo} ELSE error_info END,
        updated_at = now()
    WHERE station_id = ${args.stationUuid}
      AND campaign_id = ${args.campaignId}
      AND status NOT IN ('installed', 'failed')
  `;
  return updated.count > 0;
}

/**
 * Completes an active campaign whose stations are all terminal and writes the
 * audit entry. Returns whether this call completed it. Never inside a transaction.
 */
export async function completeFirmwareCampaignIfDone(
  sql: postgres.Sql,
  campaignId: string,
  audit: CampaignActor,
): Promise<boolean> {
  const completed = await completeCampaignIfDone(sql, campaignId);
  if (completed) await noteCampaignCompleted(campaignId, audit);
  return completed;
}

async function completeCampaignIfDone(sql: postgres.Sql, campaignId: string): Promise<boolean> {
  const completed = await sql`
    UPDATE firmware_campaigns
    SET status = 'completed', updated_at = now()
    WHERE id = ${campaignId}
      AND status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM firmware_campaign_stations fcs
        WHERE fcs.campaign_id = ${campaignId}
          AND fcs.status NOT IN ('installed', 'failed')
      )
    RETURNING id
  `;
  return completed.count > 0;
}

/** After the commit: a note written earlier would stay when the change is rolled back. */
async function noteCampaignCompleted(campaignId: string, audit: CampaignActor): Promise<void> {
  await writeAudit(
    { table: firmwareCampaignAuditLog, idColumn: 'campaign_id' },
    {
      entityId: campaignId,
      entityIdSnapshot: campaignId,
      action: 'completed',
      actor: audit.actor,
      actorLabel: audit.actorLabel,
      before: { status: 'active' },
      after: { status: 'completed' },
    },
  );
}

/**
 * Records that a station never started the firmware update `requestId`
 * (status `Rejected`, `reasonCode` in status_info) and fails its campaign
 * station. A row already terminal is left alone. Returns the campaign the
 * update belongs to, or null when no open row matched or it has no campaign.
 */
export async function rejectFirmwareUpdate(
  sql: postgres.Sql,
  args: {
    stationUuid: string;
    requestId: number;
    reasonCode: string;
    additionalInfo?: string | null;
    /** Leave an update the station accepted or has reported on, whatever it reported. */
    onlyUnreported?: boolean;
    actor: AuditActor;
    actorLabel: string;
  },
): Promise<{ campaignId: string; campaignCompleted: boolean } | null> {
  const statusInfo: Record<string, string> = { reasonCode: args.reasonCode.slice(0, 20) };
  if (args.additionalInfo != null && args.additionalInfo !== '') {
    statusInfo.additionalInfo = args.additionalInfo.slice(0, 1024);
  }
  // The update and its campaign station change commit together: a crash between them would
  // leave the campaign station pending for an update that already ended.
  const campaignId = await sql.begin(async (tx) => {
    const rows = await tx<Array<{ campaign_id: string | null }>>`
      UPDATE firmware_updates
      SET status = 'Rejected',
          status_info = ${tx.json(statusInfo)},
          last_status_at = now(),
          updated_at = now()
      WHERE station_id = ${args.stationUuid}
        AND request_id = ${args.requestId}
        AND (
          (status IS NULL AND (${args.onlyUnreported !== true} OR accepted_at IS NULL))
          OR (${args.onlyUnreported !== true} AND status::text <> ALL(${TERMINAL}::text[]))
        )
      RETURNING campaign_id
    `;
    const endedCampaign = rows[0]?.campaign_id ?? null;
    if (endedCampaign == null) return null;
    await changeCampaignStation(tx, {
      campaignId: endedCampaign,
      stationUuid: args.stationUuid,
      status: 'failed',
      errorInfo: args.reasonCode,
    });
    return endedCampaign;
  });
  if (campaignId == null) return null;
  return {
    campaignId,
    campaignCompleted: await completeFirmwareCampaignIfDone(sql, campaignId, args),
  };
}

/** The error of a campaign station whose update never reached it before the cancel. */
export const CAMPAIGN_CANCELED_FIRMWARE_ERROR = 'CampaignCanceled';
/** A campaign station the CSMS ended itself; open pages refresh on `publishFirmwareCampaignChanges`. */
export interface EndedFirmwareCampaignStation {
  stationUuid: string;
  siteId: string | null;
  campaignId: string;
  campaignCompleted: boolean;
}

export interface FirmwareLog {
  warn: (obj: unknown, msg?: string) => void;
}

/** Runs `end` for each row and returns what ended. One that fails is left to the next run. */
export async function endEach<Row extends object>(
  rows: readonly Row[],
  log: FirmwareLog | undefined,
  end: (row: Row) => Promise<EndedFirmwareCampaignStation[]>,
): Promise<EndedFirmwareCampaignStation[]> {
  const ended: EndedFirmwareCampaignStation[] = [];
  for (const row of rows) {
    try {
      ended.push(...(await end(row)));
    } catch (err) {
      log?.warn({ err, row }, 'A firmware campaign row could not be ended; the next run retries');
    }
  }
  return ended;
}

/** Read right before a send: a campaign cancelled since its stations were claimed sends nothing. */
export async function isFirmwareCampaignActive(
  sql: postgres.Sql,
  campaignId: string,
): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM firmware_campaigns WHERE id = ${campaignId} AND status = 'active'
  `;
  return rows.length > 0;
}

/** Ends an update that was recorded, but not sent because its campaign was cancelled first. */
export async function endUnsentCampaignUpdate(
  sql: postgres.Sql,
  args: { stationUuid: string; requestId: number },
): Promise<void> {
  await rejectFirmwareUpdate(sql, {
    ...args,
    reasonCode: CAMPAIGN_CANCELED_FIRMWARE_ERROR,
    additionalInfo: 'The campaign was cancelled before the update was sent',
    actor: 'system',
    actorLabel: 'Firmware campaign cancel',
  });
}

/**
 * The station answered AcceptedCanceled: it cancelled the update it was
 * running for the new one (L01.FR.24) and may never report the cancelled one
 * again. Fails the campaign station of every other open campaign update of
 * the station, so its campaign can still complete. The firmware_updates rows
 * keep their last reported status.
 */
export async function failCanceledFirmwareCampaignUpdates(
  sql: postgres.Sql,
  args: { stationUuid: string; requestId: number; actor: AuditActor; actorLabel: string },
): Promise<Array<{ campaignId: string; campaignCompleted: boolean }>> {
  const rows = await sql<Array<{ campaign_id: string }>>`
    SELECT DISTINCT campaign_id FROM firmware_updates
    WHERE station_id = ${args.stationUuid}
      AND campaign_id IS NOT NULL
      AND request_id IS DISTINCT FROM ${args.requestId}
      AND (status IS NULL OR status::text <> ALL(${TERMINAL}::text[]))
  `;
  const touched: Array<{ campaignId: string; campaignCompleted: boolean }> = [];
  for (const row of rows) {
    const { changed, campaignCompleted } = await applyFirmwareCampaignStationStatus(sql, {
      campaignId: row.campaign_id,
      stationUuid: args.stationUuid,
      status: 'failed',
      errorInfo: 'AcceptedCanceled',
      actor: args.actor,
      actorLabel: args.actorLabel,
    });
    if (changed) touched.push({ campaignId: row.campaign_id, campaignCompleted });
  }
  return touched;
}

/** The error of a campaign station the operator blocked: it can never report. */
export const STATION_BLOCKED_FIRMWARE_ERROR = 'StationBlocked';

/**
 * The operator blocked the station: the CSMS refuses its connections, so it can
 * neither get nor report a firmware update. Fails its open rows of every active
 * and cancelled campaign, so a campaign ends when no station is open any more.
 */
export async function failBlockedStationFirmwareCampaigns(
  sql: postgres.Sql,
  args: { stationUuid: string; actor: AuditActor; actorLabel: string },
): Promise<void> {
  const rows = await sql<Array<{ campaign_id: string }>>`
    SELECT fcs.campaign_id FROM firmware_campaign_stations fcs
    JOIN firmware_campaigns fc ON fc.id = fcs.campaign_id AND fc.status IN ('active', 'cancelled')
    WHERE fcs.station_id = ${args.stationUuid}
      AND fcs.status NOT IN ('installed', 'failed')
  `;
  for (const row of rows) {
    await applyFirmwareCampaignStationStatus(sql, {
      campaignId: row.campaign_id,
      stationUuid: args.stationUuid,
      status: 'failed',
      errorInfo: STATION_BLOCKED_FIRMWARE_ERROR,
      actor: args.actor,
      actorLabel: args.actorLabel,
    });
  }
}

/**
 * The station did not answer an UpdateFirmware within the command timeout. It may still have
 * accepted, so the update stays open; the time is recorded for `failTimedOutFirmwareUpdates`.
 * The update is the row of `requestId` (every campaign update and every 2.x update has one), or
 * for a version-native OCPP 1.6 UpdateFirmware, which has no requestId, the station's newest open
 * update without one (the projection wrote it for this command). A row the station already
 * reported on is left alone.
 */
export async function markFirmwareUpdateTimedOut(
  sql: postgres.Sql,
  args: { stationUuid: string; requestId: number | null },
): Promise<boolean> {
  const rows =
    args.requestId != null
      ? await sql`
          UPDATE firmware_updates
          SET command_timed_out_at = now(), updated_at = now()
          WHERE station_id = ${args.stationUuid}
            AND request_id = ${args.requestId}
            AND status IS NULL
        `
      : await sql`
          UPDATE firmware_updates
          SET command_timed_out_at = now(), updated_at = now()
          WHERE id = (
            SELECT id FROM firmware_updates
            WHERE station_id = ${args.stationUuid}
              AND request_id IS NULL
              AND status IS NULL
            ORDER BY initiated_at DESC, id DESC
            LIMIT 1
          )
        `;
  return rows.count > 0;
}

/**
 * The station accepted the update: from now on only its reports or a cancel end it, never the
 * clock. The row is found as in `markFirmwareUpdateTimedOut`. Returns its campaign, null without
 * one.
 */
export async function markFirmwareUpdateAccepted(
  sql: postgres.Sql,
  args: { stationUuid: string; requestId: number | null },
): Promise<string | null> {
  const rows = await sql<Array<{ campaign_id: string | null }>>`
    UPDATE firmware_updates
    SET accepted_at = now(), updated_at = now()
    WHERE accepted_at IS NULL
      AND id = (
        SELECT id FROM firmware_updates
        WHERE station_id = ${args.stationUuid}
          AND request_id IS NOT DISTINCT FROM ${args.requestId}
          AND (request_id IS NOT NULL OR status IS NULL)
        ORDER BY initiated_at DESC, id DESC
        LIMIT 1
      )
    RETURNING campaign_id
  `;
  return rows[0]?.campaign_id ?? null;
}

/** Why an update without any answer or report ended (`status_info`). */
export const FIRMWARE_TIMEOUT_STATUS_INFO = {
  reasonCode: 'CommandTimeout',
  additionalInfo: 'The station did not answer UpdateFirmware and reported no firmware status',
};

/**
 * Ends every firmware update whose UpdateFirmware went unanswered, once its station is online and
 * no status report came within `graceMs` after the latest of the timeout, the retrieve time and
 * the station's last connect: status `Rejected` with reasonCode `CommandTimeout`, and its
 * campaign station fails, so the campaign can complete. An offline station is never ended: the
 * grace only runs while the station is connected and could report. Each update and its campaign
 * station change commit in one transaction, which checks the conditions again, so a report that
 * lands first keeps the update open. A later report never reopens it, and still sets the state
 * of the station (`recordLateFirmwareReport`). One that fails keeps no other from ending. Returns
 * the campaign stations touched.
 */
export async function failTimedOutFirmwareUpdates(
  sql: postgres.Sql,
  args: { graceMs: number; actor: AuditActor; actorLabel: string },
  log?: FirmwareLog,
): Promise<EndedFirmwareCampaignStation[]> {
  const graceSeconds = args.graceMs / 1000;
  const due = await sql<Array<{ id: number }>>`
    SELECT fu.id FROM firmware_updates fu
    JOIN charging_stations cs ON cs.id = fu.station_id
    WHERE fu.command_timed_out_at IS NOT NULL
      AND fu.status IS NULL
      AND fu.accepted_at IS NULL
      AND cs.is_online
      AND GREATEST(
            fu.command_timed_out_at,
            fu.retrieve_date_time,
            (SELECT max(cl.created_at) FROM connection_logs cl
             WHERE cl.station_id = fu.station_id AND cl.event = 'connected')
          ) + make_interval(secs => ${graceSeconds}) <= now()
    ORDER BY fu.id
  `;
  return endEach(due, log, async ({ id }) => {
    const ended = await sql.begin(async (tx) => {
      const rows = await tx<
        Array<{ station_id: string; campaign_id: string | null; site_id: string | null }>
      >`
        UPDATE firmware_updates fu
        SET status = 'Rejected',
            status_info = ${tx.json(FIRMWARE_TIMEOUT_STATUS_INFO)},
            last_status_at = now(),
            updated_at = now()
        FROM charging_stations cs
        WHERE fu.id = ${id}
          AND cs.id = fu.station_id
          AND fu.command_timed_out_at IS NOT NULL
          AND fu.status IS NULL
          AND fu.accepted_at IS NULL
          AND cs.is_online
          AND GREATEST(
                fu.command_timed_out_at,
                fu.retrieve_date_time,
                (SELECT max(cl.created_at) FROM connection_logs cl
                 WHERE cl.station_id = fu.station_id AND cl.event = 'connected')
              ) + make_interval(secs => ${graceSeconds}) <= now()
        RETURNING fu.station_id, fu.campaign_id, cs.site_id
      `;
      const row = rows[0];
      if (row?.campaign_id == null) return null;
      await changeCampaignStation(tx, {
        campaignId: row.campaign_id,
        stationUuid: row.station_id,
        status: 'failed',
        errorInfo: FIRMWARE_TIMEOUT_STATUS_INFO.reasonCode,
      });
      return {
        stationUuid: row.station_id,
        siteId: row.site_id,
        campaignId: row.campaign_id,
      };
    });
    if (ended == null) return [];
    const campaignCompleted = await completeFirmwareCampaignIfDone(sql, ended.campaignId, args);
    return [{ ...ended, campaignCompleted }];
  });
}
