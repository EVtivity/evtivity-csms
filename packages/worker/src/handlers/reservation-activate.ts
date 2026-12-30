// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Job } from 'bullmq';
import { eq, and, desc, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
  client,
  db,
  reservations,
  chargingStations,
  chargingSessions,
  connectors,
  evses,
  writeReservationAudit,
  alertStationWatchersIfAvailable,
} from '@evtivity/database';
import type { OcppCommand, PubSubClient } from '@evtivity/lib';
import { createLogger, publishOcppCommand } from '@evtivity/lib';
import { refreshFleetReservationStatuses } from '@evtivity/services/fleet-reservation-status';
import { applyReservationCancellation } from '@evtivity/services/reservation-cancel';
import type { ReservationCancelReason } from '@evtivity/services/reservation-cancel';
import {
  cancelReasonNoticeFlags,
  notifyReservationDriver,
} from '@evtivity/services/reservation-notify';
import {
  publishCancelReservation,
  reserveNowPayload,
} from '@evtivity/services/reservation.service';

const log = createLogger('reservation-activate');

interface ActivationRow {
  id: string;
  reservationId: number;
  status: string;
  startsAt: Date | null;
  expiresAt: Date;
  driverId: string | null;
  tokenId: string | null;
  stationDbId: string;
  stationOcppId: string;
  siteId: string | null;
  isOnline: boolean;
  evseDbId: string | null;
}

/**
 * Cancels a scheduled reservation the station cannot take at activation
 * (offline, EVSE in use, faulted) as system through the shared cancel
 * (audit `station_rejected` with the reason, SSE, station-watch alert, no
 * fee), then tells the driver. A lost race (the row is no longer scheduled)
 * does nothing. The station gets CancelReservation: an edit shortly before the
 * start asked it already, and a hold of a lost answer would stay until its end.
 * One that holds nothing answers Rejected.
 */
async function cancelAtActivation(
  reservation: ActivationRow,
  reason: ReservationCancelReason,
  pubsub: PubSubClient,
): Promise<void> {
  const result = await applyReservationCancellation({
    reservationDbId: reservation.id,
    siteId: reservation.siteId,
    driverId: reservation.driverId,
    actor: 'system',
    reason,
    auditAction: 'station_rejected',
    chargeFee: false,
    pubsub,
    logger: log,
  });
  if (!result.cancelled) return;
  await publishCancelReservation(pubsub, reservation.stationOcppId, reservation.reservationId, log);
  await notifyReservationDriver(
    'reservation.Cancelled',
    {
      reservationDbId: reservation.id,
      reservationOcppId: reservation.reservationId,
      stationOcppId: reservation.stationOcppId,
      driverId: reservation.driverId,
      expiresAt: reservation.expiresAt,
    },
    { cancellationFeeFormatted: '', ...cancelReasonNoticeFlags(reason) },
    { pubsub, logger: log },
  );
}

const DONE = { waitUntil: null };

/** How often a start of the holder that waits for the car is looked at again. */
const HOLDER_START_RECHECK_MS = 30_000;

/**
 * The open session of the reservation's driver at its EVSE (or at the station,
 * for a reservation of the whole station), the newest first. `waiting`: a remote
 * start the station has reported no transaction for yet.
 */
async function holderSession(
  reservation: ActivationRow,
  driverId: string,
): Promise<{ id: string; evseId: string | null; waiting: boolean } | null> {
  const [session] = await db
    .select({
      id: chargingSessions.id,
      evseId: chargingSessions.evseId,
      // The table by name: a column of the only table is written without it, and
      // the subquery would read its own id.
      waiting: sql<boolean>`${chargingSessions.remoteStartId} IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM transaction_events te WHERE te.session_id = charging_sessions.id)`,
    })
    .from(chargingSessions)
    .where(
      and(
        eq(chargingSessions.stationId, reservation.stationDbId),
        eq(chargingSessions.driverId, driverId),
        isNull(chargingSessions.endedAt),
        reservation.evseDbId != null
          ? eq(chargingSessions.evseId, reservation.evseDbId)
          : undefined,
      ),
    )
    .orderBy(desc(chargingSessions.startedAt))
    .limit(1);
  return session ?? null;
}

interface TakenReservation {
  fleetReservationId: string | null;
  status: 'in_use' | 'used';
}

/**
 * The running session of the driver goes on into this reservation. A session carries one
 * reservation, and its price has the holding fee of that one: without one it takes this
 * one (`in_use`), else it keeps the first and this one is `used` at once, with no minute
 * held, since the car is there. Null, with nothing written, when the reservation is no
 * longer due or the session ended since both were read.
 */
async function takeByRunningSession(
  reservation: ActivationRow,
  sessionId: string,
): Promise<TakenReservation | null> {
  return db.transaction(async (tx): Promise<TakenReservation | null> => {
    // The reservation first, as the OCPP projection locks them.
    const [due] = await tx
      .select({ id: reservations.id, fleetReservationId: reservations.fleetReservationId })
      .from(reservations)
      .where(
        and(
          eq(reservations.id, reservation.id),
          eq(reservations.status, 'scheduled'),
          eq(reservations.driverId, reservation.driverId ?? ''),
          or(isNull(reservations.startsAt), lte(reservations.startsAt, new Date())),
        ),
      )
      .for('update');
    if (due == null) return null;
    const [session] = await tx
      .select({ reservationId: chargingSessions.reservationId })
      .from(chargingSessions)
      .where(and(eq(chargingSessions.id, sessionId), isNull(chargingSessions.endedAt)))
      .for('update');
    if (session == null) return null;
    const isFirst = session.reservationId == null || session.reservationId === due.id;
    const status = isFirst ? 'in_use' : 'used';
    await tx
      .update(reservations)
      .set({ status, updatedAt: new Date() })
      .where(eq(reservations.id, due.id));
    if (isFirst) {
      await tx
        .update(chargingSessions)
        .set({ reservationId: due.id, updatedAt: new Date() })
        .where(eq(chargingSessions.id, sessionId));
    }
    return { fleetReservationId: due.fleetReservationId, status };
  });
}

/**
 * Activates a scheduled reservation at its start: ReserveNow to the station,
 * or a cancel when the station cannot take it. A start still ahead (the
 * reservation was moved to a later time after this job was queued) is left
 * scheduled and answered as `waitUntil`: the stored start decides, never the
 * delay the job was given.
 */
export async function handleReservationActivate(
  job: Job,
  pubsub: PubSubClient,
): Promise<{ waitUntil: Date | null }> {
  const { reservationDbId } = job.data as { reservationDbId: string };

  // Load reservation with station and EVSE info
  const [reservation] = await db
    .select({
      id: reservations.id,
      reservationId: reservations.reservationId,
      status: reservations.status,
      startsAt: reservations.startsAt,
      expiresAt: reservations.expiresAt,
      driverId: reservations.driverId,
      tokenId: reservations.tokenId,
      stationDbId: reservations.stationId,
      stationOcppId: chargingStations.stationId,
      siteId: chargingStations.siteId,
      isOnline: chargingStations.isOnline,
      evseDbId: reservations.evseId,
    })
    .from(reservations)
    .innerJoin(chargingStations, eq(reservations.stationId, chargingStations.id))
    .where(eq(reservations.id, reservationDbId));

  if (reservation == null) {
    log.warn({ reservationDbId }, 'Reservation not found, skipping activation');
    return DONE;
  }

  if (reservation.status !== 'scheduled') {
    log.info(
      { reservationDbId, status: reservation.status },
      'Reservation is no longer scheduled, skipping activation',
    );
    return DONE;
  }

  if (reservation.startsAt != null && reservation.startsAt.getTime() > Date.now()) {
    log.info(
      { reservationDbId, startsAt: reservation.startsAt },
      'Reservation starts later now, activation waits for it',
    );
    return { waitUntil: reservation.startsAt };
  }

  // Tell the CSMS so the Reservations page reloads itself. Best-effort.
  const notifyReservationChanged = (): void => {
    void pubsub
      .publish(
        'csms_events',
        JSON.stringify({
          eventType: 'reservation.changed',
          stationId: reservation.stationDbId,
          siteId: reservation.siteId,
          sessionId: null,
        }),
      )
      .catch((err: unknown) => {
        // fail-open: the Reservations page refreshes on its next fetch (P9).
        log.warn({ err, reservationDbId }, 'reservation.changed publish failed');
      });
  };

  // Check if already expired
  if (reservation.expiresAt <= new Date()) {
    const expiredRows = await db
      .update(reservations)
      .set({ status: 'expired', updatedAt: new Date() })
      .where(and(eq(reservations.id, reservationDbId), eq(reservations.status, 'scheduled')))
      .returning({ id: reservations.id, fleetReservationId: reservations.fleetReservationId });
    if (expiredRows.length > 0) {
      await refreshFleetReservationStatuses(
        expiredRows.map((r) => r.fleetReservationId),
        log,
      );
      await writeReservationAudit({
        reservationId: reservationDbId,
        action: 'expired',
        actor: 'system',
        driverIdBefore: reservation.driverId,
        driverIdAfter: reservation.driverId,
        statusBefore: 'scheduled',
        statusAfter: 'expired',
        // Never on the station: not a no-show (RESERVATION_EXPIRY_REASONS).
        reason: 'not_on_station',
        notes: 'expired before scheduled activation',
      });
      notifyReservationChanged();
      // The lapsed reservation no longer holds the EVSE: alert watching drivers
      // when the station is now free by the shared rule. Fail-open.
      try {
        await alertStationWatchersIfAvailable(client, reservation.stationDbId);
      } catch (err) {
        log.warn({ err, reservationDbId }, 'Station-watch check after reservation expiry failed');
      }
    }
    log.info({ reservationDbId }, 'Scheduled reservation expired before activation');
    return DONE;
  }

  // An offline station cannot take the hold: cancel so the driver knows,
  // instead of a scheduled reservation silently disappearing.
  if (!reservation.isOnline) {
    log.warn(
      { reservationDbId, stationId: reservation.stationOcppId },
      'Station offline, cancelling scheduled reservation',
    );
    await cancelAtActivation(reservation, 'station_offline_at_activation', pubsub);
    return DONE;
  }

  // Re-validate connector state at activation time. The create-time guard
  // only fires when the start is within `reservation.activeSessionCheckHours`
  // of "now"; far-future reservations skip that check on the assumption the
  // EVSE will free up by activation. If the assumption breaks (in-flight
  // session ran long, driver showed up early and plugged in, station fault),
  // the worker must catch it here -- otherwise ReserveNow lands on a
  // busy/faulted connector, the station rejects, the projection cancels, and
  // the driver gets a "cancelled" notification at exactly the moment they
  // expected to charge.
  const targetConditions = [eq(evses.stationId, reservation.stationDbId)];
  if (reservation.evseDbId != null) {
    targetConditions.push(eq(evses.id, reservation.evseDbId));
  }
  const connectorRows = await db
    .select({
      status: connectors.status,
      evseId: connectors.evseId,
    })
    .from(connectors)
    .innerJoin(evses, eq(connectors.evseId, evses.id))
    .where(and(...targetConditions));

  const availableEvses = new Set(
    connectorRows.filter((c) => c.status === 'available').map((c) => c.evseId),
  );
  // Reserved, and no other reservation is active there: the hold is this one's, from an
  // edit whose answer was lost. ReserveNow with the same id replaces it, and a station
  // that means another one refuses.
  const reservedEvses = new Set(
    connectorRows.filter((c) => c.status === 'reserved').map((c) => c.evseId),
  );
  if (reservedEvses.size > 0) {
    const others = await db
      .select({ evseId: reservations.evseId })
      .from(reservations)
      .where(
        and(
          eq(reservations.stationId, reservation.stationDbId),
          eq(reservations.status, 'active'),
          ne(reservations.id, reservation.id),
        ),
      );
    for (const other of others) {
      if (other.evseId == null) reservedEvses.clear();
      else reservedEvses.delete(other.evseId);
    }
  }

  // The reservation's own driver came early: with a Buffer Time the start of
  // the session already used the reservation (reservation-projections.ts), so
  // this is a start still waiting for the car, or one made before the Buffer Time.
  const ownSession =
    reservation.driverId != null ? await holderSession(reservation, reservation.driverId) : null;
  if (ownSession?.waiting === true) {
    // ReserveNow would meet the driver's own start. It becomes a session, which
    // uses the reservation, or ends at the connection timeout.
    log.info(
      { reservationDbId, sessionId: ownSession.id },
      'A start of the same driver waits for the car, activation waits for it',
    );
    return { waitUntil: new Date(Date.now() + HOLDER_START_RECHECK_MS) };
  }
  // A session whose connector reads available has lost its end: it uses nothing.
  const isCharging =
    ownSession != null &&
    (ownSession.evseId == null
      ? availableEvses.size === 0
      : !availableEvses.has(ownSession.evseId));
  if (isCharging) {
    const taken = await takeByRunningSession(reservation, ownSession.id);
    // The session ended, or the start moved, since it was read: look again.
    if (taken == null) return { waitUntil: new Date(Date.now() + 1000) };
    await refreshFleetReservationStatuses([taken.fleetReservationId], log);
    await writeReservationAudit({
      reservationId: reservationDbId,
      action: 'used',
      actor: 'system',
      driverIdBefore: reservation.driverId,
      driverIdAfter: reservation.driverId,
      statusBefore: 'scheduled',
      statusAfter: taken.status,
      notes: `same-driver session ${ownSession.id} present at activation`,
    });
    log.info(
      {
        reservationDbId,
        sessionId: ownSession.id,
        stationId: reservation.stationOcppId,
        status: taken.status,
      },
      'Same-driver session active on reserved EVSE; reservation taken without ReserveNow',
    );
    notifyReservationChanged();
    return DONE;
  }

  if (availableEvses.size === 0 && reservedEvses.size === 0 && connectorRows.length > 0) {
    // No same-driver session: cancel up front with a reason that matches
    // the connector state. `station_faulted_at_activation` if every
    // connector is non-operational, otherwise `evse_in_use_at_activation`
    // (covers cable-plugged-in-idle and different-driver-charging cases).
    const allFaultedOrUnavailable = connectorRows.every(
      (c) => c.status === 'faulted' || c.status === 'unavailable',
    );
    const cancelReason = allFaultedOrUnavailable
      ? ('station_faulted_at_activation' as const)
      : ('evse_in_use_at_activation' as const);

    log.warn(
      {
        reservationDbId,
        stationId: reservation.stationOcppId,
        cancelReason,
        connectorStatuses: connectorRows.map((c) => c.status),
      },
      'Reserved EVSE not available at activation, cancelling',
    );
    await cancelAtActivation(reservation, cancelReason, pubsub);
    return DONE;
  }

  // ReserveNow carries the bound token (E14), or the driver id as Central
  // for a driver without one. No `version`: the command listener translates
  // the 2.1 payload for an OCPP 1.6 station (reservationId, connectorId,
  // idTag, expiryDate).
  const command: OcppCommand = {
    stationId: reservation.stationOcppId,
    action: 'ReserveNow',
    payload: await reserveNowPayload({
      reservationId: reservation.reservationId,
      expiresAt: reservation.expiresAt,
      evseId: reservation.evseDbId,
      tokenId: reservation.tokenId,
      driverId: reservation.driverId,
    }),
  };

  // Flip status BEFORE publish so a concurrent run cannot double-send: the
  // guarded update succeeds only while the row is still 'scheduled'.
  const updated = await db
    .update(reservations)
    .set({ status: 'active', updatedAt: new Date() })
    .where(
      and(
        eq(reservations.id, reservationDbId),
        eq(reservations.status, 'scheduled'),
        // Not when an edit moved the start later since it was read above.
        or(isNull(reservations.startsAt), lte(reservations.startsAt, new Date())),
      ),
    )
    .returning({ id: reservations.id, fleetReservationId: reservations.fleetReservationId });

  if (updated.length === 0) {
    const [current] = await db
      .select({ status: reservations.status, startsAt: reservations.startsAt })
      .from(reservations)
      .where(eq(reservations.id, reservationDbId));
    if (current?.status === 'scheduled') return { waitUntil: current.startsAt };
    log.info(
      { reservationDbId },
      'Reservation already activated (or no longer scheduled); skipping ReserveNow publish',
    );
    return DONE;
  }
  await refreshFleetReservationStatuses(
    updated.map((r) => r.fleetReservationId),
    log,
  );

  // Conditional UPDATE guarantees exactly one writer wins, so audit fires
  // exactly once per scheduled->active transition.
  await writeReservationAudit({
    reservationId: reservationDbId,
    action: 'activated',
    actor: 'system',
    driverIdBefore: reservation.driverId,
    driverIdAfter: reservation.driverId,
    statusBefore: 'scheduled',
    statusAfter: 'active',
    notes: 'scheduled activation',
  });

  try {
    await publishOcppCommand(pubsub, command);
  } catch (err) {
    // Nothing reached the station (G5): put the row back to `scheduled` so
    // the BullMQ retry sends ReserveNow once. The guard leaves a row the
    // station already accepted, or one cancelled meanwhile, alone.
    const reverted = await db
      .update(reservations)
      .set({ status: 'scheduled', updatedAt: new Date() })
      .where(
        and(
          eq(reservations.id, reservationDbId),
          eq(reservations.status, 'active'),
          isNull(reservations.stationAckAt),
        ),
      )
      .returning({ id: reservations.id, fleetReservationId: reservations.fleetReservationId });
    if (reverted.length > 0) {
      await refreshFleetReservationStatuses(
        reverted.map((r) => r.fleetReservationId),
        log,
      );
      await writeReservationAudit(
        {
          reservationId: reservationDbId,
          action: 'updated',
          actor: 'system',
          driverIdBefore: reservation.driverId,
          driverIdAfter: reservation.driverId,
          statusBefore: 'active',
          statusAfter: 'scheduled',
          notes: 'activation reverted: ReserveNow publish failed',
        },
        undefined,
        log,
      );
    }
    log.warn(
      { err, reservationDbId, reverted: reverted.length > 0 },
      'ReserveNow publish failed; rethrown for the BullMQ retry',
    );
    throw err;
  }
  notifyReservationChanged();

  log.info(
    {
      reservationDbId,
      stationId: reservation.stationOcppId,
      reservationId: reservation.reservationId,
    },
    'Scheduled reservation activated and ReserveNow sent',
  );
  return DONE;
}
