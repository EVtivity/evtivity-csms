// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { textsOf, type ValueTexts } from '@/lib/sort-texts';

/** The words of a reservation's status, an unknown one as it is stored. */
export function reservationStatusLabel(status: string, t: TFunction): string {
  return t(`reservations.${status}`, { defaultValue: status });
}

/** The words of every reservation status, so a list sorts by them. */
export function reservationStatusTexts(t: TFunction): ValueTexts {
  return textsOf(['scheduled', 'active', 'in_use', 'used', 'cancelled', 'expired'], (status) =>
    reservationStatusLabel(status, t),
  );
}
