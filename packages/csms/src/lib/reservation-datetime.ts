// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Shared datetime helpers for reservation create flows (single + bulk).
// Pre-fill defaults align to a tidy clock minute and stay in the future even
// after a few seconds of form-fill, avoiding the foot-gun where the pre-filled
// "now" becomes a past timestamp by the time the user hits Save.

// Values are wall clocks in the user's time zone, the zone every list shows.

import { fromZonedInput, toZonedInput } from '@evtivity/lib/timezone';

// The first instant at or after `d` (whole minutes) that a date-time field
// value names exactly. In the hour a fall-back DST change repeats, a
// wall-clock value always means its first occurrence, so an instant in the
// second occurrence has no value of its own; formatting it and parsing it
// back would move it an hour earlier.
export function nextRepresentableLocal(d: Date, timezone: string): Date {
  const t = new Date(Math.floor(d.getTime() / 60_000) * 60_000);
  // A DST overlap lasts at most an hour; stop well past it.
  for (let i = 0; i < 4 * 60; i++) {
    if (fromZonedInput(toZonedInput(t, timezone), timezone).getTime() === t.getTime()) return t;
    t.setTime(t.getTime() + 60_000);
  }
  return t;
}

// Default startsAt: now + 5 min, rounded UP to the next 5-minute boundary,
// moved past a repeated DST hour it cannot name (see nextRepresentableLocal).
export function getDefaultStartsAt(timezone: string): string {
  const step = 5 * 60_000;
  const minute = Math.floor((Date.now() + step) / 60_000) * 60_000;
  return toZonedInput(
    nextRepresentableLocal(new Date(Math.ceil(minute / step) * step), timezone),
    timezone,
  );
}

// Default reservation length: 1 hour of real elapsed time after startsAt, or
// the first instant after it a date-time field value can name. Across a
// fall-back DST change, start + 1 h can fall in the repeated hour, whose
// value would read back as the start itself.
export function getDefaultExpiresAt(startsAtLocal: string, timezone: string): string {
  const start = fromZonedInput(startsAtLocal, timezone).getTime();
  if (!Number.isFinite(start)) return '';
  return toZonedInput(nextRepresentableLocal(new Date(start + 60 * 60 * 1000), timezone), timezone);
}

// Returns true when startsAt is more than 60s in the future. Used to surface
// the "scheduled" UI hint and to pick `scheduled` vs `active` semantics.
export function isStartsAtInFuture(startsAtLocal: string, timezone: string): boolean {
  return fromZonedInput(startsAtLocal, timezone).getTime() > Date.now() + 60_000;
}

export interface DateRangeValidationOpts {
  startsAt: string;
  expiresAt: string;
  timezone: string;
  maxHours: number; // 0 = no cap
  startsAtRequired: boolean;
}

// Mirrors the server-side checks in routes/reservations.ts so the user sees
// errors before submit instead of after a round-trip.
export function validateReservationDateRange(opts: DateRangeValidationOpts): {
  startsAtError: string | null;
  expiresAtError: string | null;
} {
  const MIN_DURATION_MS = 60_000;
  // The server takes a start of the last five minutes as now (START_GRACE_MS).
  const START_GRACE_MS = 5 * 60_000;
  const startsAtTrim = opts.startsAt.trim();
  const expiresAtTrim = opts.expiresAt.trim();

  if (opts.startsAtRequired && startsAtTrim === '') {
    return { startsAtError: 'required', expiresAtError: null };
  }
  if (expiresAtTrim === '') {
    return { startsAtError: null, expiresAtError: 'required' };
  }

  const expiresAtTime = fromZonedInput(expiresAtTrim, opts.timezone).getTime();
  const startsAtTime =
    startsAtTrim !== '' ? fromZonedInput(startsAtTrim, opts.timezone).getTime() : Date.now();

  if (!Number.isFinite(expiresAtTime)) {
    return { startsAtError: null, expiresAtError: 'invalid' };
  }
  if (startsAtTrim !== '' && !Number.isFinite(startsAtTime)) {
    return { startsAtError: 'invalid', expiresAtError: null };
  }

  if (startsAtTrim !== '' && startsAtTime < Date.now() - START_GRACE_MS) {
    return { startsAtError: 'startsInPast', expiresAtError: null };
  }
  if (expiresAtTime - Date.now() < MIN_DURATION_MS) {
    return { startsAtError: null, expiresAtError: 'expiresTooSoon' };
  }
  if (expiresAtTime - startsAtTime < MIN_DURATION_MS) {
    return { startsAtError: null, expiresAtError: 'windowTooShort' };
  }
  if (opts.maxHours > 0 && expiresAtTime - startsAtTime > opts.maxHours * 60 * 60 * 1000) {
    return { startsAtError: null, expiresAtError: 'tooLong' };
  }
  return { startsAtError: null, expiresAtError: null };
}
