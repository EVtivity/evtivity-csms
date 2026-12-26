// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatCents } from '@/lib/utils';

/** A cancellation fee, or the fee of a reservation nobody came to, as it was charged. */
export interface ReservationCharge {
  id: number;
  reservationId: string | null;
  type: 'cancellation' | 'no_show';
  status: 'charged' | 'pending' | 'failed';
  amountCents: number;
  refundedCents: number;
  currency: string;
  chargedAt: string;
  stationName: string | null;
  siteName: string | null;
}

export function reservationChargeLabel(charge: ReservationCharge, t: TFunction): string {
  return t(`reservationCharges.type.${charge.type}`);
}

/** The amount, or that it is still open. A failed charge took nothing. */
export function reservationChargeAmount(charge: ReservationCharge, t: TFunction): string {
  if (charge.status !== 'charged') return t(`reservationCharges.status.${charge.status}`);
  const amount = formatCents(charge.amountCents, charge.currency);
  return charge.refundedCents > 0
    ? t('reservationCharges.refunded', {
        amount,
        refund: formatCents(charge.refundedCents, charge.currency),
      })
    : amount;
}
