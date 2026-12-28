// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** The words of a reservation's status, an unknown one as it is stored. */
export function reservationStatusLabel(status: string, t: TFunction): string {
  return t(`reservations.${status}`, { defaultValue: status });
}
