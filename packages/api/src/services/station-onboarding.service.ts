// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, publishChargerTrustChanged, publishStationDisconnect } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  chargingSessions,
  chargingStations,
  client,
  completeFirmwareCampaignIfDone,
  db,
  evses,
  failBlockedStationFirmwareCampaigns,
  firmwareCampaignStations,
  raiseStationSimHistoryFloor,
  recordRemovedOcpiEvses,
  stationAuditLog,
  writeAudit,
} from '@evtivity/database';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { disableCssPair, resumeCssPair } from '../lib/css-pairing.js';
import { assertLocalControllerNotInUse } from '../lib/local-controller-in-use.js';
import { publishStationStatusChanged } from '../lib/station-status-events.js';

export type OnboardingStatus = 'pending' | 'accepted' | 'blocked';

/** The operator moves of a station's onboarding status. */
export const ONBOARDING_TRANSITIONS = {
  approve: { from: 'pending', to: 'accepted', notes: 'Station approved' },
  reject: { from: 'pending', to: 'blocked', notes: 'Station rejected' },
  unblock: { from: 'blocked', to: 'pending', notes: 'Station unblocked' },
} as const satisfies Record<
  string,
  { from: OnboardingStatus; to: OnboardingStatus; notes: string }
>;

export type OnboardingTransition = keyof typeof ONBOARDING_TRANSITIONS;

export interface OnboardingContext {
  actor: AuditActorInfo;
  log: FastifyBaseLogger;
}

export interface OnboardedStation {
  stationId: string;
  isSimulator: boolean;
  isOnline: boolean;
  siteId: string | null;
}

/**
 * Applies an operator approve, reject or unblock. The UPDATE is a
 * compare-and-set on the expected status, so two operators acting at once
 * (approve and reject) cannot both win: the second gets 409 (NOT_PENDING or
 * NOT_BLOCKED). Audited as onboarding_status_changed, then the dashboards and
 * roaming partners are told (fail-open): a station that is not accepted
 * publishes its EVSEs to OCPI as REMOVED. A rejected station's live connection
 * is closed (fail-open; the connection authentication refuses it from now on).
 *
 * Open registration accepts a pending station on its BootNotification in the
 * OCPP server (`handlers/boot-status.ts`); `blockStation` below blocks a
 * station from any status. Those are the other writers of the status.
 */
export async function changeStationOnboarding(
  stationDbId: string,
  transition: OnboardingTransition,
  ctx: OnboardingContext,
): Promise<OnboardedStation> {
  const { from, to, notes } = ONBOARDING_TRANSITIONS[transition];
  const [updated] = await db
    .update(chargingStations)
    .set({ onboardingStatus: to, updatedAt: new Date() })
    .where(and(eq(chargingStations.id, stationDbId), eq(chargingStations.onboardingStatus, from)))
    .returning({
      stationId: chargingStations.stationId,
      isSimulator: chargingStations.isSimulator,
      isOnline: chargingStations.isOnline,
      siteId: chargingStations.siteId,
    });
  if (updated == null) {
    const [exists] = await db
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(eq(chargingStations.id, stationDbId));
    if (exists == null) throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
    throw from === 'pending'
      ? new AppError('Station is not pending approval', 409, 'NOT_PENDING')
      : new AppError('Station is not blocked', 409, 'NOT_BLOCKED');
  }

  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationDbId,
      entityIdSnapshot: stationDbId,
      action: 'onboarding_status_changed',
      ...ctx.actor,
      before: { onboardingStatus: from },
      after: { onboardingStatus: to },
      notes,
    },
    db,
    ctx.log,
  );
  await publishStationStatusChanged({ id: stationDbId, siteId: updated.siteId }, ctx.log);
  if (to === 'blocked') await endStationWork(stationDbId, updated.stationId, ctx);
  // A real station keeps trying to connect; its simulator was stopped with the block.
  if (transition === 'unblock' && updated.isSimulator) await resumeCssPair(updated.stationId);
  return updated;
}

/**
 * What a station loses when it is blocked: its connection (it is refused at its
 * next one) and its open rows of firmware campaigns, which would wait forever.
 */
async function endStationWork(
  stationDbId: string,
  stationOcppId: string,
  ctx: OnboardingContext,
): Promise<void> {
  await publishStationDisconnect(getPubSub(), stationOcppId, ctx.log);
  // Its certificate opens connections for the chargers behind it when it is a Local Controller.
  await publishChargerTrustChanged(getPubSub(), ctx.log);
  try {
    await failBlockedStationFirmwareCampaigns(client, {
      stationUuid: stationDbId,
      actor: 'system',
      actorLabel: 'Station blocked',
    });
  } catch (err) {
    ctx.log.warn(
      { err, stationId: stationDbId },
      'Could not end the firmware campaign rows of a blocked station',
    );
  }
}

/**
 * Blocks a station from any status: the CSMS refuses its connections, its
 * history stays, and Unblock puts it back in pending approval. A paired
 * simulator stops. Refused while a session runs (a blocked station cannot
 * reconnect, so the session would never end) and for a Local Controller that
 * still has members or a delegated panel.
 */
export async function blockStation(
  station: typeof chargingStations.$inferSelect,
  ctx: OnboardingContext,
): Promise<typeof chargingStations.$inferSelect> {
  if (station.kind === 'local_controller') await assertLocalControllerNotInUse(station.id);
  const [activeSession] = await db
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(and(eq(chargingSessions.stationId, station.id), eq(chargingSessions.status, 'active')))
    .limit(1);
  if (activeSession != null) {
    throw new AppError(
      'The station has an active charging session. Stop it before blocking the station.',
      409,
      'STATION_HAS_ACTIVE_SESSION',
    );
  }
  const blocked = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(chargingStations)
      .set({ onboardingStatus: 'blocked', updatedAt: new Date() })
      .where(eq(chargingStations.id, station.id))
      .returning();
    // The CSMS refuses a blocked station, so an enabled pairing would reconnect
    // and be refused forever.
    if (updated != null) await disableCssPair(updated.stationId, tx);
    return updated;
  });
  if (blocked == null) throw new AppError('Station not found', 404, 'STATION_NOT_FOUND');
  // Roaming partners get the station's EVSEs as REMOVED (OCPI 8.1): the location
  // push renders a blocked station's EVSEs that way.
  await publishStationStatusChanged({ id: blocked.id, siteId: blocked.siteId }, ctx.log);
  await endStationWork(blocked.id, blocked.stationId, ctx);
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: blocked.id,
      entityIdSnapshot: blocked.id,
      action: 'onboarding_status_changed',
      ...ctx.actor,
      before: { onboardingStatus: station.onboardingStatus },
      after: { onboardingStatus: 'blocked' },
      notes: 'Station blocked',
    },
    db,
    ctx.log,
  );
  return blocked;
}

// Records about a station that must stay. Everything else that refers to a station is its
// own configuration and goes with it (ON DELETE CASCADE).
const STATION_RECORD_TABLES = [
  'connection_logs',
  'ocpp_message_logs',
  'port_status_log',
  'security_events',
  'station_events',
  'charging_sessions',
  'meter_values',
  'reservations',
  'support_cases',
  'maintenance_event_stations',
  'payment_terminals',
  'payment_terminal_transactions',
  'station_web_payment_holds',
  'load_allocation_entries',
  'log_uploads',
  'nevi_excluded_downtime',
  'nevi_station_data',
  'pnc_contract_certificates',
  'sim_attachments',
] as const;

/**
 * True for a station that can be deleted for good: it never connected, and no
 * session, payment, log or other record refers to it. A condition over
 * `charging_stations`, so the station page and the delete use one rule.
 */
export function stationDeletableSql(): SQL<boolean> {
  const id = sql`"charging_stations"."id"`;
  const none = STATION_RECORD_TABLES.map(
    (table) =>
      sql`NOT EXISTS (SELECT 1 FROM ${sql.identifier(table)} r WHERE r.station_id = ${id})`,
  );
  return sql<boolean>`(
    "charging_stations"."kind" = 'station'
    AND NOT "charging_stations"."is_online"
    AND "charging_stations"."last_heartbeat" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM guest_sessions g WHERE g.station_ocpp_id = "charging_stations"."station_id"
    )
    AND ${sql.join(none, sql` AND `)}
  )`;
}

/**
 * Deletes a station that was entered by mistake (`stationDeletableSql`), with
 * its EVSEs, settings and simulator pairing; 409 STATION_HAS_RECORDS for any
 * other station, which is blocked instead, and 409 STATION_IN_LOCAL_CONTROLLER
 * for a member of a Local Controller. The station row is locked first, so
 * a first connection at the same moment either waits for the delete or keeps
 * the station. The audit entry keeps what the station was.
 */
export async function deleteUnusedStation(
  station: typeof chargingStations.$inferSelect,
  ctx: OnboardingContext,
): Promise<void> {
  const campaignIds = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ localControllerId: chargingStations.localControllerId })
      .from(chargingStations)
      .where(eq(chargingStations.id, station.id))
      .for('update');
    if (locked?.localControllerId != null) {
      throw new AppError(
        'The station belongs to a Local Controller. Remove it there before you delete it.',
        409,
        'STATION_IN_LOCAL_CONTROLLER',
      );
    }
    // Its rows go with it; read before, so the campaigns they kept open can end.
    const openCampaigns = await tx
      .select({ campaignId: firmwareCampaignStations.campaignId })
      .from(firmwareCampaignStations)
      .where(eq(firmwareCampaignStations.stationId, station.id));
    if (station.siteId != null) {
      const rows = await tx
        .select({ id: evses.id })
        .from(evses)
        .where(eq(evses.stationId, station.id));
      // OCPI 8.1: an EVSE is never deleted for roaming partners, it is REMOVED.
      await recordRemovedOcpiEvses(
        station.siteId,
        rows.map((r) => r.id),
        tx,
      );
    }
    // A station with a SIM is refused below; every station delete raises the floor first.
    await raiseStationSimHistoryFloor([station.id], tx);
    const deleted = await tx
      .delete(chargingStations)
      .where(and(eq(chargingStations.id, station.id), stationDeletableSql()))
      .returning({ id: chargingStations.id });
    if (deleted.length === 0) {
      throw new AppError(
        'The station connected before, or sessions, invoices or logs refer to it. Block it instead of deleting it.',
        409,
        'STATION_HAS_RECORDS',
      );
    }
    return openCampaigns.map((row) => row.campaignId);
  });
  for (const campaignId of campaignIds) {
    try {
      await completeFirmwareCampaignIfDone(client, campaignId, {
        actor: 'system',
        actorLabel: 'Station deleted',
      });
    } catch (err) {
      // fail-open: the station is deleted; the campaign can be cancelled by hand.
      ctx.log.warn({ err, campaignId }, 'Could not end the firmware campaign of a deleted station');
    }
  }
  // A station that connected while it was being deleted is still connected.
  await publishStationDisconnect(getPubSub(), station.stationId, ctx.log);
  const before = Object.fromEntries(
    Object.entries(station).filter(([key]) => key !== 'basicAuthPasswordHash'),
  );
  await writeAudit(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: station.id,
      entityIdSnapshot: station.id,
      action: 'deleted',
      ...ctx.actor,
      before,
      notes: 'Station deleted: it never connected',
    },
    db,
    ctx.log,
  );
  await publishStationStatusChanged({ id: station.id, siteId: station.siteId }, ctx.log);
}
