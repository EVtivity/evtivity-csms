// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The minutes a reservation holds the connector, which the no-show fee is
 * charged for: from its start (an instant reservation without one: from its
 * creation) to its expiry, to the nearest whole minute, at least one. The end of
 * an instant reservation comes from the clock of the phone and its start from the
 * server, so 60 minutes arrive as 60 minutes and a quarter of a second. This is the
 * one count for the price before the booking, the reservation itself and the charge.
 */
export function reservationHoldingMinutes(reservation: {
  startsAt: Date | string | null;
  createdAt: Date | string;
  expiresAt: Date | string;
}): number {
  const start = new Date(reservation.startsAt ?? reservation.createdAt).getTime();
  const holdingMs = new Date(reservation.expiresAt).getTime() - start;
  if (!Number.isFinite(holdingMs)) return 0;
  return holdingMs <= 0 ? 0 : Math.max(1, Math.round(holdingMs / 60_000));
}
