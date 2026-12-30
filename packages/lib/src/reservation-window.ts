// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * When a reservation starts: one made without a start time starts when it is made. Every list
 * and page shows it, and the lists sort by it (`startsAt` in `reservation-list-sort.ts`).
 */
export function reservationStart<T extends string | Date>(reservation: {
  startsAt: T | null;
  createdAt: T;
}): T {
  return reservation.startsAt ?? reservation.createdAt;
}

/**
 * Whether a cancel at `now` falls in the window before the start that costs the fee, in whole
 * minutes: the server charges by it, the app and the portal warn by it.
 */
export function isLateCancel(startsAt: Date | string, windowMinutes: number, now: Date): boolean {
  if (windowMinutes <= 0) return false;
  return Math.floor((new Date(startsAt).getTime() - now.getTime()) / 60_000) < windowMinutes;
}
