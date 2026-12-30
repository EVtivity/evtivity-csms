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

/**
 * Another reservation holds the time: 409 RESERVATION_CONFLICT. With `details.connector` (the
 * EVSE number) when one connector was asked for, so the apps can name it; without details when
 * the whole station was.
 */
export class ReservationConflictError extends AppError {
  constructor(public readonly connector: number | null) {
    super(
      connector != null
        ? `Connector ${String(connector)} already has a reservation during the requested window`
        : 'The station already has a reservation during the requested window',
      409,
      'RESERVATION_CONFLICT',
    );
    this.name = 'ReservationConflictError';
  }
}
