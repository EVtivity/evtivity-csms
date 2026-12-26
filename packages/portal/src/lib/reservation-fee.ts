// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatCents, formatNumberUpTo, formatTaxPercent } from '@/lib/utils';

/**
 * A fee of an open reservation from the portal reservation API (cancellation
 * or no-show fee): the amount charged, tax included, priced by the server's
 * pricing engine on the terms snapshotted when the reservation was made.
 */
export interface ReservationFee {
  grossCents: number;
  /** Tax rate included in grossCents, as a fraction. */
  taxRate: number;
}

/** The gross fee the driver is charged, with the tax it includes ("3,57 € incl. 19% tax"). */
export function reservationFeeLabel(t: TFunction, fee: ReservationFee, currency: string): string {
  const amount = formatCents(fee.grossCents, currency);
  return fee.taxRate > 0
    ? t('reservations.feeInclTax', { amount, rate: formatTaxPercent(fee.taxRate) })
    : amount;
}

/** The cancel dialog warning, with the gross fee and its tax label. */
export function cancellationFeeWarning(
  t: TFunction,
  fee: ReservationFee,
  currency: string,
): string {
  return t('reservations.cancellationFeeWarning', {
    fee: reservationFeeLabel(t, fee, currency),
  });
}

/** What an open reservation costs until charging starts, and at most when nobody comes. */
export function noShowFeeNote(t: TFunction, fee: ReservationFee, currency: string): string {
  return t('reservations.noShowFeeAmount', { fee: reservationFeeLabel(t, fee, currency) });
}

/** The cancellation window as a driver counts it: "24 hours", "1.5 hours", "45 minutes". */
export function formatWindow(t: TFunction, minutes: number): string {
  if (minutes < 60)
    return t('common.minutes', { count: minutes, value: formatNumberUpTo(minutes, 0) });
  const hours = minutes / 60;
  return t('common.hours', { count: hours, value: formatNumberUpTo(hours, 1) });
}
