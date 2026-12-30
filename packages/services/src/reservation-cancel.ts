// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ReservationCancelReason } from '@evtivity/lib/reservation-cancel-cause';
import { isLateCancel } from '@evtivity/lib/reservation-window';
import { OPEN_RESERVATION_STATUSES, statusGroupSql } from '@evtivity/lib/record-status';
import { priceFee } from '@evtivity/lib';
import type { PubSubClient, ServiceLogger } from '@evtivity/lib';
import { and, eq, sql } from 'drizzle-orm';
import { chargingStations, db, reservations } from '@evtivity/database';
import {
  alertStationWatchersIfAvailable,
  client,
  getCompanyCurrency,
  getReservationSettings,
  resolveReservationFeeTerms,
  writeReservationAudit,
} from '@evtivity/database';
import type { ReservationFeeTerms } from '@evtivity/database';
import {
  chargeReservationFee,
  driverHasDefaultPaymentMethod,
  reservationFeeStatus,
} from '@evtivity/payments';
import type { PaymentContext } from '@evtivity/payments';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { refreshFleetReservationStatuses } from './fleet-reservation-status.js';

/** An open reservation as the cancel locked it, with the fee terms snapshotted at creation. */
// A type alias, not an interface: db.execute rows must be Record<string, unknown>.
type OpenRow = {
  status_before: string;
  /** Its start, for an instant reservation its creation. */
  starts_at: Date | string;
  station_id: string;
  /** The OCPP identity of the station it is at now. */
  station_ocpp_id: string;
  driver_id: string | null;
  fee_tax_basis: string | null;
  fee_tax_rate: string | null;
  fee_per_minute: string | null;
  fee_cancellation_cents: number | null;
  fleet_reservation_id: string | null;
};

/** Who triggered the cancellation. */
export type ReservationCancelledBy = 'driver' | 'operator' | 'system';

export type { ReservationCancelReason };

/**
 * The audit action of a cancellation: a plain `cancelled`, a hold the station
 * refused or never answered (`station_rejected`), or a hold the station could
 * not keep because it went offline or faulted (`station_faulted`). The
 * reservation insights read the last two (`RESERVATION_INSIGHT_TRIGGERS`).
 */
export type ReservationCancelAuditAction = 'cancelled' | 'station_rejected' | 'station_faulted';

interface ReservationCancelBase {
  /** Internal reservation row id (text PK). */
  reservationDbId: string;
  /** Site for Stripe lookups (nullable when station has no site). */
  siteId: string | null;
  /** Driver to charge; null for guest/operator-only reservations (skip fee). */
  driverId: string | null;
  actor: ReservationCancelledBy;
  /**
   * Operator userId when `actor==='operator'`. Stored on the audit row.
   */
  actorUserId?: string | null | undefined;
  /**
   * Driver id when `actor==='driver'`. Stored on the audit row.
   */
  actorDriverId?: string | null | undefined;
  reason: ReservationCancelReason;
  /** Optional free-text note; persisted for operator-initiated cancels. */
  note?: string | undefined;
  /** The audit action of the cancellation (default `cancelled`). */
  auditAction?: ReservationCancelAuditAction | undefined;
  /**
   * The pub/sub client of the calling process for the `reservation.changed`
   * SSE and the station-watch alert (default `getPubSub()`, which the OCPP
   * process does not set).
   */
  pubsub?: PubSubClient | undefined;
  /**
   * Whether the caller wants to charge the cancellation fee. The actual
   * decision is gated by:
   *   - actor: 'system' is hard-no regardless of this flag
   *   - the reservation's cancellation fee (snapshotted at creation, in the
   *     company tax basis) > 0 and settings.cancellationWindowMinutes > 0
   *   - the reservation is being cancelled inside the cancellation window
   *   - the driver has a default payment method (silently skipped otherwise)
   */
  chargeFee: boolean;
  /**
   * What the driver or the operator was told the cancel costs, tax included, and agreed to
   * (0 for free). When the cancel costs another amount now, nothing is cancelled and nothing
   * is charged: `feeNow` names it. Absent for a caller that shows no amount.
   */
  agreedFeeCents?: number | undefined;
  /** The currency `agreedFeeCents` was shown in; another one now is another fee. */
  agreedCurrency?: string | undefined;
  /**
   * The driver and the station of the reservation as the caller read them (and showed them).
   * When the locked row has another one, nothing is cancelled and nothing is charged
   * (`changed`). Absent for a caller that cancels it wherever it is by now.
   */
  asShown?: { driverId: string | null; stationOcppId: string } | undefined;
  logger?: ServiceLogger | undefined;
}

/**
 * A cancel that may charge the fee carries the calling process's payment
 * context (its provider registry); a cancel without a fee needs none.
 */
export type ReservationCancelInput =
  | (ReservationCancelBase & { chargeFee: false; payments?: undefined })
  | (ReservationCancelBase & { chargeFee: boolean; payments: PaymentContext });

export interface ReservationCancelResult {
  /**
   * Cents actually charged, tax included (0 when waived, no PM, error, etc.).
   * The fee is entered in the company tax basis and priced by the pricing
   * engine at the station tariff's tax rate.
   */
  feeChargedCents: number;
  /** True if the row was updated (false if it was already terminal). */
  cancelled: boolean;
  /** True when a fee was attempted but the Stripe charge threw. */
  feeChargeFailed: boolean;
  /**
   * True when nobody knows yet whether the fee was taken: the payment provider did not
   * answer, or its answer could not be stored. The settlement job asks again.
   */
  feeUnconfirmed?: true;
  /** Currency the fee was charged in; null when no fee was charged. */
  feeCurrency: string | null;
  /**
   * The status the winning cancel moved the row from (`active` or
   * `scheduled`); null when the row was already terminal. Only an `active`
   * hold exists on the station, so only its cancel sends CancelReservation.
   */
  statusBefore: 'active' | 'scheduled' | null;
  /** Set when the cancel was refused because it costs this instead of `agreedFeeCents`. */
  feeNow?: CancellationFee & { currency: string };
  /** Set when the cancel was refused because the driver or the station is not `asShown`. */
  changed?: true;
  /** The station the cancelled reservation was at (OCPP identity). */
  stationOcppId?: string;
}

/** A cancellation fee as it is charged, tax included. */
export interface CancellationFee {
  grossCents: number;
  /** Tax rate in grossCents, as a fraction. */
  taxRate: number;
}

const FREE: CancellationFee = { grossCents: 0, taxRate: 0 };

/** The cancellation fee on the terms, tax included; null without a fee. */
export function cancellationFeeOf(terms: ReservationFeeTerms): CancellationFee | null {
  if (terms.cancellationFeeCents <= 0) return null;
  const { grossCents, taxRate } = priceFee({
    amountCents: terms.cancellationFeeCents,
    taxRate: terms.taxRate,
    basis: terms.basis,
  });
  return { grossCents, taxRate };
}

/**
 * What a cancel by the driver at `now` costs, 0 when it is free: the one answer for the
 * reservation, the question before the cancel and the cancel itself.
 */
export function cancellationFeeAt(
  terms: ReservationFeeTerms,
  startsAt: Date,
  windowMinutes: number,
  now: Date = new Date(),
): CancellationFee {
  const fee = cancellationFeeApplies(startsAt, windowMinutes, now)
    ? cancellationFeeOf(terms)
    : null;
  return fee ?? FREE;
}

/** Whether a cancel at `now` is late enough to cost the cancellation fee. */
export function cancellationFeeApplies(
  startsAt: Date,
  windowMinutes: number,
  now: Date = new Date(),
): boolean {
  return isLateCancel(startsAt, windowMinutes, now);
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What the cancel charges after it: the terms it was decided on, or why they were not read. */
type FeeDue =
  | { terms: ReservationFeeTerms; hasPaymentMethod: boolean; currency: string }
  | { error: unknown };

/**
 * Locks the reservation while it is open, decides what the cancel costs and cancels it, or
 * leaves it alone when that is not what the driver agreed to. Null when it is not open any
 * more: the lock waits for another writer and Postgres then checks the status again, so a
 * reservation just taken into use is never cancelled.
 */
async function cancelLockedReservation(
  tx: Transaction,
  input: ReservationCancelInput,
  windowMinutes: number,
  wantsFee: boolean,
): Promise<
  | { row: OpenRow; fee: FeeDue | null }
  | { feeNow: CancellationFee & { currency: string } }
  | { changed: true }
  | null
> {
  const rows = await tx.execute<OpenRow>(sql`
    SELECT status AS status_before, coalesce(starts_at, created_at) AS starts_at, station_id,
           driver_id,
           (SELECT cs.station_id FROM ${chargingStations} cs
            WHERE cs.id = ${reservations}.station_id) AS station_ocpp_id,
           fee_tax_basis, fee_tax_rate, fee_per_minute, fee_cancellation_cents,
           fleet_reservation_id
    FROM ${reservations}
    WHERE id = ${input.reservationDbId} AND status IN (${sql.raw(statusGroupSql(OPEN_RESERVATION_STATUSES))})
    FOR UPDATE
  `);
  const row = (rows as unknown as OpenRow[])[0];
  if (row == null) return null;
  const { asShown } = input;
  if (
    asShown != null &&
    (row.driver_id !== asShown.driverId || row.station_ocpp_id !== asShown.stationOcppId)
  ) {
    return { changed: true };
  }

  const startsAt = new Date(row.starts_at);
  const now = new Date();
  const agreed = input.agreedFeeCents;
  let fee: FeeDue | null = null;
  if ((wantsFee || agreed != null) && cancellationFeeApplies(startsAt, windowMinutes, now)) {
    try {
      const terms = await resolveReservationFeeTerms({
        stationId: row.station_id,
        driverId: row.driver_id,
        feeTaxBasis: row.fee_tax_basis,
        feeTaxRate: row.fee_tax_rate,
        feePerMinute: row.fee_per_minute,
        feeCancellationCents: row.fee_cancellation_cents,
      });
      // Only a caller that was told the amount knows that nothing is charged without a
      // payment method, so only it is held to that: one saved in this moment is not charged.
      // Without a driver there is nobody to charge.
      const hasPaymentMethod =
        agreed == null || terms.cancellationFeeCents <= 0
          ? true
          : row.driver_id != null && (await driverHasDefaultPaymentMethod(row.driver_id));
      fee = { terms, hasPaymentMethod, currency: await getCompanyCurrency() };
    } catch (err) {
      // Never cancelled on an agreement nobody could check; else the cancel stands and
      // its fee is reported as failed.
      if (agreed != null) throw err;
      fee = { error: err };
    }
  }

  if (agreed != null) {
    const feeNow =
      fee != null && 'terms' in fee && fee.hasPaymentMethod
        ? cancellationFeeAt(fee.terms, startsAt, windowMinutes, now)
        : FREE;
    const currency = fee != null && 'terms' in fee ? fee.currency : await getCompanyCurrency();
    const otherCurrency =
      feeNow.grossCents > 0 && input.agreedCurrency != null && input.agreedCurrency !== currency;
    if (feeNow.grossCents !== agreed || otherCurrency) {
      return { feeNow: { ...feeNow, currency } };
    }
  }

  await tx.execute(sql`
    UPDATE ${reservations}
    SET status = 'cancelled',
        cancelled_by = ${input.actor}::reservation_cancelled_by,
        cancel_reason = ${input.reason}::reservation_cancel_reason,
        cancel_note = ${input.note ?? null},
        cancellation_fee_cents = 0,
        updated_at = now()
    WHERE id = ${input.reservationDbId}
  `);
  return { row, fee: wantsFee ? fee : null };
}

/**
 * Centralized cancellation: writes the actor + reason metadata, optionally
 * charges the fee, and marks the row cancelled. Every cancel path (operator
 * route, portal route, command.ReserveNow projection, fleet routes, etc.)
 * must go through this helper so the metadata stays consistent and the
 * system path can never accidentally charge a fee.
 *
 * Concurrency contract:
 *   1. One transaction locks the row while it is still active/scheduled, reads
 *      its fee terms and start, compares the amount the driver agreed to and
 *      flips the status, so the fee charged is the fee that was compared. If
 *      two concurrent cancels race, only one wins; the loser sees
 *      `cancelled: false` and skips fee dispatch. The driver and the station come
 *      from the locked row; one that is not `asShown` refuses the cancel.
 *   2. The UPDATE writes `cancellation_fee_cents = 0`. The Stripe charge runs
 *      ONLY after the transaction committed, then a follow-up
 *      UPDATE writes the actual `cancellation_fee_cents = feeChargedCents`.
 *      A process crash between charge and the second UPDATE leaves the audit
 *      row showing 0 cents while Stripe holds the money -- that's recoverable
 *      by reconciling against Stripe (the idempotency key is the reservation
 *      id, so retried calls won't double-charge). The opposite direction
 *      (write planned fee first, charge later) would leak the row showing a
 *      fee that was never collected.
 *   3. If the charge throws, its payment record says what became of it: none or a
 *      failed one is `feeChargeFailed`, a pending one is `feeUnconfirmed` (the
 *      settlement job asks again). The row already shows 0 cents.
 *   4. The audit row of the cancel names the fee that was due, before the charge, so
 *      a crash in between can be seen.
 *
 * The OCPP CancelReservation command and driver notification are still
 * dispatched by the caller -- this helper only handles DB state and the
 * payment side effect.
 */
export async function applyReservationCancellation(
  input: ReservationCancelInput,
): Promise<ReservationCancelResult> {
  const settings = await getReservationSettings();
  const pubsub = input.pubsub ?? getPubSub();

  // The system actor never pays a fee, whatever the caller passed.
  const feePayments = input.chargeFee && input.actor !== 'system' ? input.payments : undefined;
  const wantsFee = feePayments != null;

  const outcome = await db.transaction((tx) =>
    cancelLockedReservation(tx, input, settings.cancellationWindowMinutes, wantsFee),
  );
  if (outcome == null || !('row' in outcome)) {
    // Lost the race, already terminal, changed, or it costs another amount than agreed.
    return {
      feeChargedCents: 0,
      cancelled: false,
      feeChargeFailed: false,
      feeCurrency: null,
      statusBefore: null,
      ...outcome,
    };
  }
  const { row: winningRow, fee } = outcome;
  const statusBefore = winningRow.status_before === 'scheduled' ? 'scheduled' : 'active';
  const driverId = winningRow.driver_id;
  const stationOcppId = winningRow.station_ocpp_id;
  const feeWanted =
    fee != null && 'terms' in fee && fee.hasPaymentMethod && driverId != null
      ? cancellationFeeOf(fee.terms)
      : null;

  // Exactly one writer (the conditional-UPDATE winner) writes the audit row.
  // Concurrent cancels that lose the race above return early and skip this.
  // notes carries only the optional free-text note; the reason enum is
  // after.reason, which the reservation insights read.
  await writeReservationAudit({
    reservationId: input.reservationDbId,
    action: input.auditAction ?? 'cancelled',
    actor: input.actor,
    actorUserId: input.actorUserId ?? null,
    actorDriverId: input.actorDriverId ?? null,
    driverIdBefore: driverId,
    driverIdAfter: driverId,
    statusBefore: winningRow.status_before,
    statusAfter: 'cancelled',
    reason: input.reason,
    notes: input.note != null && input.note !== '' ? input.note : null,
    ...(feeWanted != null && fee != null && 'terms' in fee
      ? { cancellationFeeDue: { cents: feeWanted.grossCents, currency: fee.currency } }
      : {}),
  });

  // A fleet slot moves its booking's status (cancelled, partial). Fail-open.
  await refreshFleetReservationStatuses([winningRow.fleet_reservation_id], input.logger);

  // Tell the CSMS so the Reservations page reloads itself. Covers every cancel
  // path (operator, portal, fleet, maintenance). Best-effort.
  void pubsub
    .publish(
      'csms_events',
      JSON.stringify({
        eventType: 'reservation.changed',
        stationId: null,
        siteId: input.siteId,
        sessionId: null,
      }),
    )
    .catch(() => {
      /* best-effort */
    });

  // The reservation no longer holds the EVSE, which changes no connector status
  // until the station reports one, so a watching driver is alerted here when the
  // station is now free by the shared rule. Fail-open: the cancel is stored.
  try {
    await alertStationWatchersIfAvailable(client, winningRow.station_id);
  } catch (err) {
    input.logger?.warn(
      { err, reservationId: input.reservationDbId },
      'Station-watch check after reservation cancel failed',
    );
  }

  if (fee == null || feePayments == null || driverId == null) {
    return {
      feeChargedCents: 0,
      cancelled: true,
      feeChargeFailed: false,
      feeCurrency: null,
      statusBefore,
      stationOcppId,
    };
  }

  // The fee is a payment record priced by the pricing engine in the tax basis
  // it was entered in, at the tax rate of the station tariff, and charged
  // through the site's payout account (chargeReservationFee). The terms are
  // the reservation's snapshot at creation, read with the cancel above; a
  // reservation created before migration 0341 has none and is charged on the
  // terms current now (resolveReservationFeeTerms).
  let feeChargedCents = 0;
  let feeChargeFailed = false;
  let feeUnconfirmed = false;
  let feeCurrency: string | null = null;
  let plannedFeeCents = 0;
  try {
    if ('error' in fee) throw fee.error;
    const { terms, hasPaymentMethod, currency } = fee;
    plannedFeeCents = terms.cancellationFeeCents;
    if (plannedFeeCents <= 0) {
      return {
        feeChargedCents: 0,
        cancelled: true,
        feeChargeFailed: false,
        feeCurrency: null,
        statusBefore,
        stationOcppId,
      };
    }
    const result = await chargeReservationFee(
      {
        type: 'reservation_cancellation',
        reservationId: input.reservationDbId,
        driverId,
        siteId: input.siteId,
        fee: { amountCents: plannedFeeCents },
        basis: terms.basis,
        taxRate: terms.taxRate,
        currency,
        ...(hasPaymentMethod ? {} : { hasPaymentMethod }),
      },
      feePayments,
    );
    if (result.status === 'charged') {
      feeChargedCents = result.grossCents;
      feeCurrency = result.currency;
      // Fee captured; persist the amount charged (tax included) on the row.
      await db
        .update(reservations)
        .set({ cancellationFeeCents: feeChargedCents, updatedAt: new Date() })
        .where(eq(reservations.id, input.reservationDbId));
    } else if (result.status === 'failed') {
      feeChargeFailed = true;
      input.logger?.warn(
        { reservationId: input.reservationDbId, paymentRecordId: result.paymentRecordId },
        `cancellation fee charge failed: ${result.reason}`,
      );
    } else if (result.status === 'unconfirmed') {
      // Not a failure: the settlement job asks again and stores the fee then.
      feeUnconfirmed = true;
      input.logger?.warn(
        { reservationId: input.reservationDbId, paymentRecordId: result.paymentRecordId },
        `cancellation fee charge not confirmed yet: ${result.reason}`,
      );
    }
  } catch (err) {
    // Charged, but its amount not stored on the row: not a failed charge.
    feeChargeFailed = feeChargedCents === 0;
    // Its payment record says whether the settlement job asks again.
    feeUnconfirmed =
      feeChargeFailed &&
      !('error' in fee) &&
      (await mayStillBeTaken(input.reservationDbId, input.logger));
    input.logger?.error(
      { err, reservationId: input.reservationDbId, actor: input.actor, plannedFeeCents },
      'cancellation fee charge failed',
    );
    // Row already shows cancellation_fee_cents = 0; nothing to patch.
  }

  return {
    feeChargedCents,
    cancelled: true,
    feeChargeFailed,
    ...(feeUnconfirmed ? { feeUnconfirmed: true } : {}),
    feeCurrency,
    statusBefore,
    stationOcppId,
  };
}

/**
 * Whether a cancellation fee whose charge threw may still be taken: it has a payment record the
 * settlement job asks about. A record that cannot be read counts as one (nobody may collect the
 * fee another way on a guess).
 */
async function mayStillBeTaken(
  reservationId: string,
  logger: ServiceLogger | undefined,
): Promise<boolean> {
  try {
    const status = await reservationFeeStatus(reservationId, 'reservation_cancellation');
    return status != null && status !== 'failed';
  } catch (err) {
    logger?.warn({ err, reservationId }, 'Payment record of the cancellation fee not read');
    return true;
  }
}

/**
 * Stores a cancellation fee whose charge was confirmed after the cancellation
 * (the provider did not answer at first, `payment-settlement`): only on a
 * cancelled reservation that has none yet.
 */
export async function storeLateCancellationFee(fee: {
  reservationId: string;
  grossCents: number;
}): Promise<boolean> {
  const rows = await db
    .update(reservations)
    .set({ cancellationFeeCents: fee.grossCents, updatedAt: new Date() })
    .where(
      and(
        eq(reservations.id, fee.reservationId),
        eq(reservations.status, 'cancelled'),
        sql`coalesce(${reservations.cancellationFeeCents}, 0) = 0`,
      ),
    )
    .returning({ id: reservations.id });
  return rows.length > 0;
}

/**
 * Whether a cancel that did not win may still answer "cancelled": another cancel was
 * first. False when the reservation was taken into use or expired meanwhile.
 */
export async function isReservationCancelled(reservationDbId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: reservations.status })
    .from(reservations)
    .where(eq(reservations.id, reservationDbId));
  return row?.status === 'cancelled';
}
