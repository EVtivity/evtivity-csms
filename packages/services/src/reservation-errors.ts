// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AppError } from '@evtivity/lib';

/**
 * A reservation longer than the operator allows (Settings > Reservations): 400
 * RESERVATION_TOO_LONG with `details.maxHours`, which the apps put into their text.
 */
export class ReservationTooLongError extends AppError {
  constructor(public readonly maxHours: number) {
    super(`Reservation cannot exceed ${String(maxHours)} hours`, 400, 'RESERVATION_TOO_LONG');
    this.name = 'ReservationTooLongError';
  }
}
