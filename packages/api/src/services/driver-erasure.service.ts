// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OPEN_RESERVATION_STATUSES } from '@evtivity/lib/record-status';
import { writeDriverEmail } from './driver-email.service.js';
import { clearDriverTraces, readDriverTraces } from './driver-erasure-traces.js';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  db,
  drivers,
  vehicles,
  chargingSessions,
  chargingStations,
  deleteDriverNotificationPreferences,
  reservations,
  driverPushTokens,
  mfaChallenges,
  userTokens,
  driverAuditLog,
  scrubDriverLegalAcceptanceEvidence,
  writeAudit,
} from '@evtivity/database';
import { AppError } from '@evtivity/lib';
import { eraseDriverMethods } from '@evtivity/payments';
import { cancelReservationWithStation } from '@evtivity/services/reservation.service';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { paymentContext } from '../lib/payments.js';
import { applyDriverDeactivation } from './driver-status.service.js';
import { deleteRecoveryCodes, deleteWebauthnCredentials } from './mfa-factor.service.js';
import { clearAvatarInErasure, purgeDriverAvatarStorage } from './driver-avatar.service.js';
import { clearDriverTokenLabels, releaseMemberFleetCards, tokenActorOf } from './token.service.js';

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
  info: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
  debug: (obj: unknown, msg?: string) => void;
}

export interface DriverErasureResult {
  erasedAt: Date;
  paymentMethodsRemoved: number;
  vehiclesRemoved: number;
  tokensDeactivated: number;
  tokenLabelsCleared: number;
  fleetCardsReleased: number;
  avatarRemoved: boolean;
  reservationsCancelled: number;
}

/** 409 DRIVER_ERASED: the driver's personal data was erased; the stub cannot change. */
export function driverErasedError(): AppError {
  return new AppError('The driver was erased', 409, 'DRIVER_ERASED');
}

/**
 * Cancels every open reservation of an erased driver as a system cancel
 * without a fee, so the connector is freed: the erasure
 * detaches the payment methods any fee would need. Runs after the erasure
 * commit, when the inactive driver can no longer reserve. Each cancel is
 * fail-open: a hold left behind expires on its own and charges no fee
 * without a payment method.
 */
async function cancelErasedDriverReservations(driverId: string, log: Logger): Promise<number> {
  const open = await db
    .select({
      id: reservations.id,
      reservationId: reservations.reservationId,
      stationOcppId: chargingStations.stationId,
      siteId: chargingStations.siteId,
    })
    .from(reservations)
    .innerJoin(chargingStations, eq(reservations.stationId, chargingStations.id))
    .where(
      and(
        eq(reservations.driverId, driverId),
        inArray(reservations.status, [...OPEN_RESERVATION_STATUSES]),
      ),
    );
  let cancelled = 0;
  for (const row of open) {
    try {
      const result = await cancelReservationWithStation({
        reservationDbId: row.id,
        siteId: row.siteId,
        driverId,
        actor: 'system',
        reason: 'system_cleanup',
        note: 'Driver account erased',
        chargeFee: false,
        stationOcppId: row.stationOcppId,
        reservationOcppId: row.reservationId,
        waitForStation: false,
        logger: log,
      });
      if (result.cancelled) cancelled += 1;
    } catch (err: unknown) {
      log.warn(
        { err, driverId, reservationId: row.id },
        'Reservation of an erased driver not cancelled; it expires on its own',
      );
    }
  }
  return cancelled;
}

/**
 * Erases a driver's personal data (GDPR right to erasure). The only writer of
 * `drivers.erased_at`. Irreversible.
 *
 * - Anonymizes the driver row: names blank, email, phone, billing address,
 *   password, MFA and preferences cleared, inactive. The row stays as a stub,
 *   so sessions, payment records, invoices and credit notes keep their
 *   driver id and their own snapshots for accounting.
 * - Deletes the vehicles, notification preferences, push tokens, MFA
 *   challenges, recovery codes, passkeys and emailed links, and clears the
 *   avatar. After the commit every avatar object of the driver is deleted
 *   from S3 (the current image, images an earlier failed delete left and
 *   unconfirmed uploads), else queued for the worker.
 * - Clears recipient, subject and body of the notifications sent to the driver or
 *   naming the driver, and the email address of fleet invitations
 *   (driver-erasure-traces.ts).
 * - Clears the labels of the driver's tokens (free text that may hold
 *   personal data) through the token service.
 * - Cancels the open reservations as a system cancel without a fee, so their
 *   connectors are freed (`cancelErasedDriverReservations`).
 * - Detaches and deletes the saved payment methods and provider customers
 *   through the payments methods service.
 * - Deactivates the tokens, revokes the sessions and ends the portal streams
 *   through applyDriverDeactivation. The tokens stay (inactive) for the
 *   authorization history.
 * - Writes one `driver.erased` audit row holding counts only. Audit rows
 *   written before keep their snapshots: history is not rewritten.
 *
 * Refused with 409 DRIVER_HAS_ACTIVE_SESSION while a session of the driver is
 * active (its payment hold needs the saved method) and 409 DRIVER_ERASED for a
 * driver already erased.
 */
type ErasureTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function eraseDriver(
  driverId: string,
  ctx: {
    actor: AuditActorInfo;
    log: Logger;
    /**
     * A last check in the erasure's transaction, under the driver row lock
     * (the self-service deletion's blockers): an error refuses the erasure
     * and nothing is changed.
     */
    refuseInTransaction?: (tx: ErasureTx) => Promise<AppError | null>;
  },
): Promise<DriverErasureResult> {
  const [driver] = await db
    .select({ id: drivers.id, erasedAt: drivers.erasedAt })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  if (driver == null) throw new AppError('Driver not found', 404, 'DRIVER_NOT_FOUND');
  if (driver.erasedAt != null) throw driverErasedError();

  const [active] = await db
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(and(eq(chargingSessions.driverId, driverId), eq(chargingSessions.status, 'active')))
    .limit(1);
  if (active != null) {
    throw new AppError(
      'The driver has an active charging session',
      409,
      'DRIVER_HAS_ACTIVE_SESSION',
    );
  }

  const erasedAt = new Date();
  const { vehiclesRemoved, tokenLabelsCleared, avatar, fleetCards } = await db.transaction(
    async (tx) => {
      // Every erasure locks the driver row first: a hold being recorded holds it
      // FOR KEY SHARE, so it either commits before (and the checks below see it)
      // or waits and then finds the erased stub and is refused.
      await tx
        .select({ id: drivers.id })
        .from(drivers)
        .where(eq(drivers.id, driverId))
        .for('update');
      const [running] = await tx
        .select({ id: chargingSessions.id })
        .from(chargingSessions)
        .where(and(eq(chargingSessions.driverId, driverId), eq(chargingSessions.status, 'active')))
        .limit(1);
      if (running != null) {
        throw new AppError(
          'The driver has an active charging session',
          409,
          'DRIVER_HAS_ACTIVE_SESSION',
        );
      }
      if (ctx.refuseInTransaction != null) {
        const refusal = await ctx.refuseInTransaction(tx);
        if (refusal != null) throw refusal;
      }
      const traces = await readDriverTraces(tx, driverId);
      await writeDriverEmail(tx, driverId, {
        email: null,
        verified: false,
        setByOperator: false,
      });
      // Guarded on erased_at, so of two concurrent erasures one wins.
      const [stub] = await tx
        .update(drivers)
        .set({
          firstName: '',
          lastName: '',
          phone: null,
          passwordHash: null,
          totpSecretEnc: null,
          mfaEnabled: false,
          mfaMethod: null,
          isActive: false,
          priceDisplay: null,
          lastNotificationReadAt: null,
          billingName: null,
          billingStreet: null,
          billingCity: null,
          billingState: null,
          billingZip: null,
          billingCountry: null,
          erasedAt,
          updatedAt: erasedAt,
        })
        .where(and(eq(drivers.id, driverId), isNull(drivers.erasedAt)))
        .returning({ id: drivers.id });
      if (stub == null) throw driverErasedError();
      await clearDriverTraces(tx, driverId, traces, erasedAt);
      const clearedAvatar = await clearAvatarInErasure(tx, driverId);

      // Sessions keep their history: vehicle_id is set null by the foreign key.
      const removedVehicles = await tx
        .delete(vehicles)
        .where(eq(vehicles.driverId, driverId))
        .returning({ id: vehicles.id });
      // The names of the driver's vehicles deleted earlier go from every session, those
      // of other drivers of the vehicle included.
      await tx
        .update(chargingSessions)
        .set({ deletedVehicleName: null, deletedVehicleDriverId: null })
        .where(eq(chargingSessions.deletedVehicleDriverId, driverId));
      await deleteDriverNotificationPreferences(driverId, tx);
      await tx.delete(driverPushTokens).where(eq(driverPushTokens.driverId, driverId));
      await tx.delete(mfaChallenges).where(eq(mfaChallenges.driverId, driverId));
      await deleteRecoveryCodes({ driverId }, tx);
      await deleteWebauthnCredentials({ driverId }, tx);
      await tx.delete(userTokens).where(eq(userTokens.driverId, driverId));
      // Acceptance records stay as evidence; only their IP address and user agent go.
      await scrubDriverLegalAcceptanceEvidence(tx, driverId);
      // Fleet cards go back to their fleet before the labels are cleared: the
      // label is the fleet's, not the driver's.
      const releasedCards = await releaseMemberFleetCards(
        { driverId },
        tokenActorOf(ctx.actor),
        tx,
      );
      const labelsCleared = await clearDriverTokenLabels(tx, driverId);
      return {
        vehiclesRemoved: removedVehicles.length,
        tokenLabelsCleared: labelsCleared,
        avatar: clearedAvatar,
        fleetCards: releasedCards,
      };
    },
  );
  await fleetCards.afterCommit();
  const reservationsCancelled = await cancelErasedDriverReservations(driverId, ctx.log);

  // The row no longer points at an image: every object under the driver's
  // prefixes goes, and a storage failure queues the purge for the worker.
  await purgeDriverAvatarStorage(driverId, avatar.object?.bucket ?? null, ctx.log);
  const avatarRemoved = avatar.removed;

  // After the commit: the row is already anonymized, so the token
  // notifications below find no address to send to.
  const { removed: paymentMethodsRemoved } = await eraseDriverMethods(
    driverId,
    paymentContext(ctx.log, ctx.actor),
  );
  const { tokensDeactivated } = await applyDriverDeactivation(driverId, ctx);

  await writeAudit(
    { table: driverAuditLog, idColumn: 'driver_id' },
    {
      entityId: driverId,
      entityIdSnapshot: driverId,
      action: 'erased',
      ...ctx.actor,
      before: null,
      after: {
        erased: true,
        paymentMethodsRemoved,
        vehiclesRemoved,
        tokensDeactivated,
        tokenLabelsCleared,
        fleetCardsReleased: fleetCards.released,
        avatarRemoved,
        reservationsCancelled,
      },
    },
    db,
    ctx.log,
  );

  return {
    erasedAt,
    paymentMethodsRemoved,
    vehiclesRemoved,
    tokensDeactivated,
    tokenLabelsCleared,
    fleetCardsReleased: fleetCards.released,
    avatarRemoved,
    reservationsCancelled,
  };
}
