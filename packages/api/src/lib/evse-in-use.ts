// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ReservationRefusal } from '@evtivity/payments/reservation-access';

/**
 * 409 while the start of someone else waits at the EVSE, for guests and
 * drivers with an account; no card is held or its hold is cancelled.
 */
export const EVSE_ALREADY_IN_USE = {
  error:
    'This connector is already in use. Please choose another one or try again later. No money was taken.',
  code: 'EVSE_IN_USE',
} as const;

/** The answer to a start or a status check that a reservation of someone else refuses. */
export function reservationRefusal(code: ReservationRefusal): {
  statusCode: 403 | 409;
  body: { error: string; code: ReservationRefusal };
} {
  return code === 'CONNECTOR_RESERVED'
    ? { statusCode: 403, body: { error: 'Connector is reserved for another driver', code } }
    : {
        statusCode: 409,
        body: {
          error: 'This connector has an upcoming reservation and cannot start a new session',
          code,
        },
      };
}

/** The answer when the EVSE was taken while the start was recorded. */
export function evseTakenAnswer(reservation: ReservationRefusal | null): {
  statusCode: 403 | 409;
  body: { error: string; code: string };
} {
  return reservation == null
    ? { statusCode: 409, body: EVSE_ALREADY_IN_USE }
    : reservationRefusal(reservation);
}
