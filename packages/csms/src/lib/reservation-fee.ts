// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatCents, formatTaxPercent } from '@/lib/formatting';

/**
 * The cancellation fee of an open reservation from GET /v1/reservations/:id:
 * the amount charged, tax included, priced by the server's pricing engine on
 * the terms snapshotted when the reservation was made.
 */
export interface ReservationCancellationFee {
  grossCents: number;
  /** Tax rate included in grossCents, as a fraction. */
  taxRate: number;
}

/** The gross fee the driver is charged, with the tax it includes ("€3.57 incl. 19% tax"). */
export function reservationFeeLabel(
  t: TFunction,
  fee: ReservationCancellationFee,
  currency: string,
): string {
  const amount = formatCents(fee.grossCents, currency);
  return fee.taxRate > 0
    ? t('reservations.feeInclTax', { amount, rate: formatTaxPercent(fee.taxRate) })
    : amount;
}

/** `cancellationFeeNow` of `GET /v1/reservations/:id`: what a cancel by the operator charges now. */
export interface CancellationFeeNow extends ReservationCancellationFee {
  currency: string;
  /** Why `grossCents` is 0; null when a fee is due. */
  noFeeReason:
    | 'no_fee'
    | 'no_driver'
    | 'no_payment_method'
    | 'payments_not_configured'
    | 'payout_not_ready'
    /** One of the three before, for a person without `payments:read`. */
    | 'not_chargeable'
    | 'too_early'
    | null;
  /** `too_early`: from when on a cancel costs the fee. */
  feeFrom: string | null;
}
