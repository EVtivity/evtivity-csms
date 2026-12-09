// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The most sessions one RFID card may run at once (company setting and card value). */
export const SESSIONS_AT_ONCE_MAX = 100;

export interface SessionsAtOnceCard {
  /** The card has a prepaid balance: its credit reservation needs one session at a time. */
  prepaid: boolean;
  /** The card's own value, null for none. */
  limit: number | null;
}

/** True for a whole number from 1 to 100, the values the company setting and a card take. */
export function isSessionsAtOnceValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= SESSIONS_AT_ONCE_MAX
  );
}

/**
 * How many sessions a card may run at once: a prepaid card 1, else its own
 * value, else the company limit, else 1, as a whole number from 1 to 100.
 * A value that is not a finite number reads as 1.
 */
export function sessionsAtOnce(card: SessionsAtOnceCard, companyLimit: number | null): number {
  if (card.prepaid) return 1;
  const value = card.limit ?? companyLimit ?? 1;
  if (!Number.isFinite(value)) return 1;
  return Math.min(SESSIONS_AT_ONCE_MAX, Math.max(1, Math.trunc(value)));
}
