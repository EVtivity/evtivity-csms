// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isOpenReservation } from '@evtivity/lib/record-status';
import { z } from 'zod';
import {
  getCompanyCurrency,
  getReservationSettings,
  resolveReservationFeeTerms,
} from '@evtivity/database';
import type { ReservationFeeSnapshot, ReservationFeeTerms } from '@evtivity/database';
import { reservationFeeBlocker } from '@evtivity/payments';
import type { PaymentContext } from '@evtivity/payments';
import { priceTimedFee, reservationHoldingMinutes } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import { cancellationFeeAt, cancellationFeeOf } from '@evtivity/services/reservation-cancel';

/** Response schema of a reservation's cancellation fee (portal and operator APIs). */
export const reservationCancellationFeeSchema = z
  .object({
    grossCents: z
      .number()
      .int()
      .min(0)
      .describe(
        'Cancellation fee charged when the reservation is cancelled inside the cancellation window, in cents of the company currency, tax included',
      ),
    taxRate: z
      .number()
      .min(0)
      .describe('Tax rate included in grossCents, as a fraction (0.19 for 19 %)'),
  })
  .nullable()
  .describe(
    'The cancellation fee of an open (scheduled or active) reservation, on the terms snapshotted when it was made. Null when it is not open or has no fee, and in the portal while the driver has no default payment method (a cancel then charges nothing). The cancellation window is in GET /v1/portal/features',
  );

/** Response schema of what a cancel by the driver costs now (portal API). */
export const reservationCancellationFeeNowSchema = z
  .object({
    grossCents: z
      .number()
      .int()
      .min(0)
      .describe('What cancelling now costs in cents, tax included; 0 when it is free'),
    taxRate: z.number().min(0).describe('Tax rate included in grossCents, as a fraction'),
    currency: z.string().length(3).describe('ISO 4217 currency of grossCents'),
  })
  .nullable()
  .optional()
  .describe(
    'What cancelling costs now, decided by the server; 0 without a default payment method, since nothing is charged then. Show it before the cancel and send it back as agreedFeeCents and agreedCurrency. Null when the reservation is not open, absent when it could not be worked out',
  );

/** Why a cancel by the operator charges nothing now, in the order they are asked. */
const NO_FEE_REASONS = [
  'no_fee',
  'no_driver',
  'no_payment_method',
  'payments_not_configured',
  'payout_not_ready',
  'not_chargeable',
  'too_early',
] as const;
type NoFeeReason = (typeof NO_FEE_REASONS)[number];

/** Response schema of what a cancel by the operator can charge now (operator API). */
export const operatorCancellationFeeNowSchema = z
  .object({
    grossCents: z
      .number()
      .int()
      .min(0)
      .describe('What a cancel with chargeCancellationFee charges now in cents, tax included'),
    taxRate: z.number().min(0).describe('Tax rate included in grossCents, as a fraction'),
    currency: z.string().length(3).describe('ISO 4217 currency of grossCents'),
    noFeeReason: z
      .enum(NO_FEE_REASONS)
      .nullable()
      .describe(
        'Why grossCents is 0: no_fee (the reservation has no cancellation fee), no_driver, no_payment_method (the driver has no default payment method), payments_not_configured (the payment provider of that method is not set up any more), payout_not_ready (the payout account of the site cannot take payments yet), not_chargeable (in place of these three for a reader without payments:read), too_early (before feeFrom); null when a fee is due',
      ),
    feeFrom: z.coerce
      .date()
      .nullable()
      .describe('too_early: from when on a cancel costs the fee; else null'),
  })
  .nullable()
  .optional()
  .describe(
    'What a cancel with chargeCancellationFee charges now, decided by the server. Show it before the cancel and send grossCents and currency back as agreedFeeCents and agreedCurrency, with the driver as agreedDriverId. Null when the reservation is not open, absent when it could not be worked out',
  );

/** Response schema of a reservation's no-show fee (portal API). */
export const reservationNoShowFeeSchema = z
  .object({
    grossCents: z
      .number()
      .int()
      .min(0)
      .describe(
        'No-show fee charged when the reservation expires without a charging session, for the minutes it holds the connector, in cents of the company currency, tax included',
      ),
    taxRate: z
      .number()
      .min(0)
      .describe('Tax rate included in grossCents, as a fraction (0.19 for 19 %)'),
  })
  .nullable()
  .describe(
    'The no-show fee of an open (scheduled or active) reservation: the holding fee per minute of the terms snapshotted when it was made, times the minutes from its start (or creation) to its expiry. Null when it is not open or has no holding fee',
  );

export interface ReservationCancellationFeeView {
  grossCents: number;
  taxRate: number;
}

type FeeRow = ReservationFeeSnapshot & {
  status: string;
  stationId: string;
  driverId: string | null;
};

function isOpen(row: { status: string }): boolean {
  return isOpenReservation(row.status);
}

/**
 * The no-show fee on the terms, tax included: the holding fee per minute
 * times the minutes the reservation holds the connector
 * (reservationHoldingMinutes, as the expiry job charges it). Null without a
 * holding fee.
 */
export function noShowFeeOf(
  terms: ReservationFeeTerms,
  window: { startsAt: Date | string | null; createdAt: Date | string; expiresAt: Date | string },
): ReservationCancellationFeeView | null {
  if (terms.feePerMinute == null || !(Number(terms.feePerMinute) > 0)) return null;
  const fee = priceTimedFee({
    pricePerMinute: terms.feePerMinute,
    minutes: reservationHoldingMinutes(window),
    taxRate: terms.taxRate,
    basis: terms.basis,
  });
  return fee.grossCents > 0 ? { grossCents: fee.grossCents, taxRate: fee.taxRate } : null;
}

/**
 * The cancellation fee an open reservation is charged, tax included, priced
 * by the pricing engine on the reservation's fee terms (the snapshot at
 * creation, or the current terms for a reservation made before it). Null for
 * a closed reservation, one without a driver to charge or one without a fee.
 * Fail-open: a lookup error shows
 * no fee preview (logged); the cancel still charges it.
 */
export async function reservationCancellationFeeView(
  row: FeeRow,
  log: ServiceLogger,
): Promise<ReservationCancellationFeeView | null> {
  if (!isOpen(row) || row.driverId == null) return null;
  try {
    return cancellationFeeOf(await resolveReservationFeeTerms(row));
  } catch (err) {
    log.warn({ err, stationId: row.stationId }, 'Reservation cancellation fee preview failed');
    return null;
  }
}

/**
 * The cancellation and no-show fees of an open reservation, tax included,
 * from one lookup of its fee terms (see reservationCancellationFeeView). The
 * no-show fee is charged if the reservation expires without a session. Both
 * null for a closed reservation, and on a lookup error (fail-open, logged), where
 * `cancellationFeeNow` is left out: an unknown amount is never shown as free. For a driver
 * without a default payment method (`hasPaymentMethod` false) a cancel charges nothing, so
 * neither cancellation fee is named.
 */
export async function reservationFeesView(
  row: FeeRow & {
    startsAt: Date | string | null;
    createdAt: Date | string;
    expiresAt: Date | string;
  },
  log: ServiceLogger,
  hasPaymentMethod: boolean,
): Promise<{
  cancellationFee: ReservationCancellationFeeView | null;
  noShowFee: ReservationCancellationFeeView | null;
  cancellationFeeNow?: (ReservationCancellationFeeView & { currency: string }) | null;
}> {
  if (!isOpen(row)) return { cancellationFee: null, noShowFee: null, cancellationFeeNow: null };
  try {
    const terms = await resolveReservationFeeTerms(row);
    const cancelTerms = hasPaymentMethod ? terms : { ...terms, cancellationFeeCents: 0 };
    const { cancellationWindowMinutes } = await getReservationSettings();
    const startsAt = new Date(row.startsAt ?? row.createdAt);
    return {
      cancellationFee: cancellationFeeOf(cancelTerms),
      noShowFee: noShowFeeOf(terms, row),
      cancellationFeeNow: {
        ...cancellationFeeAt(cancelTerms, startsAt, cancellationWindowMinutes),
        currency: await getCompanyCurrency(),
      },
    };
  } catch (err) {
    log.warn({ err, stationId: row.stationId }, 'Reservation fee preview failed');
    return { cancellationFee: null, noShowFee: null };
  }
}

/**
 * What a cancel by the operator charges now if he asks for the fee, and why it charges
 * nothing. Decided by the rules of the cancel itself (`cancellationFeeAt`) and of the charge
 * (`reservationFeeBlocker`). Null for a closed reservation. Undefined on a lookup error (logged): an
 * unknown amount is never offered. Without `payments:read` the reply does not say what is missing
 * on the payment side: that tells of the payment method of the driver or the payout account.
 */
export async function operatorCancellationFeeNow(
  row: FeeRow & {
    siteId: string | null;
    startsAt: Date | string | null;
    createdAt: Date | string;
  },
  payments: PaymentContext,
  readsPayments: boolean,
  log: ServiceLogger,
): Promise<
  | (ReservationCancellationFeeView & {
      currency: string;
      noFeeReason: NoFeeReason | null;
      feeFrom: Date | null;
    })
  | null
  | undefined
> {
  if (!isOpen(row)) return null;
  try {
    const [terms, { cancellationWindowMinutes }, currency] = await Promise.all([
      resolveReservationFeeTerms(row),
      getReservationSettings(),
      getCompanyCurrency(),
    ]);
    const none = (noFeeReason: NoFeeReason, feeFrom: Date | null = null) => ({
      grossCents: 0,
      taxRate: 0,
      currency,
      noFeeReason,
      feeFrom,
    });
    if (cancellationFeeOf(terms) == null || cancellationWindowMinutes <= 0) return none('no_fee');
    if (row.driverId == null) return none('no_driver');
    const blocker = await reservationFeeBlocker(
      { driverId: row.driverId, siteId: row.siteId },
      payments,
    );
    if (blocker != null) return none(readsPayments ? blocker : 'not_chargeable');
    const startsAt = new Date(row.startsAt ?? row.createdAt);
    const fee = cancellationFeeAt(terms, startsAt, cancellationWindowMinutes);
    if (fee.grossCents === 0) {
      return none('too_early', new Date(startsAt.getTime() - cancellationWindowMinutes * 60_000));
    }
    return { ...fee, currency, noFeeReason: null, feeFrom: null };
  } catch (err) {
    log.warn({ err, stationId: row.stationId }, 'Reservation cancellation fee of now failed');
    return undefined;
  }
}
