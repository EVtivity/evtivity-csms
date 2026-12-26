// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { fromZonedInput, toZonedInput } from '@evtivity/lib/timezone';

// Every value is a wall clock (`YYYY-MM-DDTHH:mm`) in the timezone it is given with: the
// time at the site, whatever the device's clock shows.

/** The instant a value names, NaN when it is empty or unreadable. */
function instantOf(value: string, timeZone: string): number {
  return fromZonedInput(value, timeZone).getTime();
}

/**
 * The first instant at or after `at` (whole minutes) that a value names exactly: in the hour
 * a clock change repeats, a wall-clock value always means its first occurrence.
 */
function nextNameable(at: number, timeZone: string): Date {
  let t = Math.floor(at / 60_000) * 60_000;
  for (let i = 0; i < 4 * 60; i++) {
    if (instantOf(toZonedInput(new Date(t), timeZone), timeZone) === t) break;
    t += 60_000;
  }
  return new Date(t);
}

/** Five minutes from `now`, rounded up to the next 5-minute boundary. */
export function inFiveMinutes(now: number, timeZone: string): string {
  const step = 5 * 60_000;
  return toZonedInput(nextNameable(Math.ceil((now + step) / step) * step, timeZone), timeZone);
}

/** One hour of real time after a start, or '' when the start is not readable. */
export function oneHourAfter(from: string, timeZone: string): string {
  const start = instantOf(from, timeZone);
  if (!Number.isFinite(start)) return '';
  return toZonedInput(nextNameable(start + 60 * 60_000, timeZone), timeZone);
}

/**
 * True when both ends of a window are set and the end is not after the start. An empty or
 * unreadable end is not an order error: each screen keeps its own required check.
 */
export function endNotAfterStart(from: string, to: string, timeZone: string): boolean {
  const start = instantOf(from, timeZone);
  const end = instantOf(to, timeZone);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return end <= start;
}

/** The end-after-start error of a date-time window, or undefined when the order is fine. */
export function dateTimeRangeError(
  from: string,
  to: string,
  timeZone: string,
  t: TFunction,
): string | undefined {
  return endNotAfterStart(from, to, timeZone) ? t('validation.endAfterStart') : undefined;
}
