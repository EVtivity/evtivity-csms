// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { addDays, isIsoDay } from './calendar-date.js';

/**
 * Locale-aware date and time formatting in a given time zone. Browser-safe (no
 * Node imports), so the CSMS and portal can import it via `@evtivity/lib/timezone`.
 */

import { resolveLocale } from './number.js';

/** The system.timezone setting when it is unset (seed default). */
export const DEFAULT_TIMEZONE = 'America/New_York';

const DEFAULT_DATE_TIME_FIELDS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
};

const DEFAULT_DATE_FIELDS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
};

/**
 * Without options the locale's own medium style is used. Options with
 * dateStyle/timeStyle are used as given (Intl rejects mixing them with single
 * fields); other options are merged into the numeric field defaults.
 */
function resolveOptions(
  options: Intl.DateTimeFormatOptions | undefined,
  styleDefaults: Intl.DateTimeFormatOptions,
  fieldDefaults: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatOptions {
  if (options == null) return styleDefaults;
  if (options.dateStyle != null || options.timeStyle != null) return options;
  return { ...fieldDefaults, ...options };
}

/**
 * Formats date and time in the time zone and locale, by default in the locale's
 * medium style, e.g. "Mar 5, 2026, 9:04:09 AM" (en) or "05.03.2026, 09:04:09" (de).
 */
export function formatDateTime(
  timestamp: string | Date,
  timezone: string,
  options?: Intl.DateTimeFormatOptions,
  locale = 'en-US',
): string {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : timestamp;
  return date.toLocaleString(resolveLocale(locale), {
    timeZone: timezone,
    ...resolveOptions(
      options,
      { dateStyle: 'medium', timeStyle: 'medium' },
      DEFAULT_DATE_TIME_FIELDS,
    ),
  });
}

/**
 * Formats the date in the time zone and locale, by default in the locale's
 * medium style, e.g. "Mar 5, 2026" (en) or "05.03.2026" (de).
 */
export function formatDate(
  timestamp: string | Date,
  timezone: string,
  options?: Intl.DateTimeFormatOptions,
  locale = 'en-US',
): string {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : timestamp;
  return date.toLocaleDateString(resolveLocale(locale), {
    timeZone: timezone,
    ...resolveOptions(options, { dateStyle: 'medium' }, DEFAULT_DATE_FIELDS),
  });
}

/**
 * Formats a past timestamp relative to now, e.g. "5m ago" (en) or "vor 5 Min." (de),
 * and as date and time once it is 24 hours or older.
 */
export function formatRelativeTime(
  timestamp: string | Date,
  timezone: string,
  locale = 'en-US',
): string {
  const date = typeof timestamp === 'string' ? new Date(timestamp) : timestamp;
  const now = Date.now();
  const diffMs = now - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const language = resolveLocale(locale);
  // Narrow German writes minutes as "m", which reads as metres.
  const formatter = new Intl.RelativeTimeFormat(language, {
    style: language.startsWith('de') ? 'short' : 'narrow',
  });

  if (diffSec < 60) return formatter.format(-diffSec, 'second');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return formatter.format(-diffMin, 'minute');
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return formatter.format(-diffHr, 'hour');
  return formatDateTime(timestamp, timezone, undefined, locale);
}

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    // fail-open: Intl throws for an unknown zone, which is what this check detects
    return false;
  }
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

function offsetFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = offsetFormatters.get(timeZone);
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    offsetFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Wall-clock offset of a timezone at an instant, in milliseconds (local minus UTC).
 * The parts have whole seconds, so the instant's milliseconds are taken off too.
 */
export function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = offsetFormatter(timeZone).formatToParts(at);
  const value = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  return local - (at.getTime() - at.getUTCMilliseconds());
}

/**
 * The instant of midnight at the start of a day in a timezone. Two passes, so
 * a day that starts at a DST change resolves to the offset in force then.
 */
export function zonedMidnight(year: number, month: number, day: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - zoneOffsetMs(new Date(guess), timeZone);
  const second = guess - zoneOffsetMs(new Date(first), timeZone);
  return new Date(second);
}

/** The calendar day (`YYYY-MM-DD`) of an instant in a timezone. */
export function zonedDay(at: Date, timeZone: string): string {
  return new Date(at.getTime() + zoneOffsetMs(at, timeZone)).toISOString().slice(0, 10);
}

/**
 * The value a date-time field shows for an instant: its wall clock in the
 * timezone as `YYYY-MM-DDTHH:mm` (`:ss` with `seconds`). '' for no or an
 * unreadable instant.
 */
export function toZonedInput(
  instant: string | Date | null | undefined,
  timeZone: string,
  options: { seconds?: boolean } = {},
): string {
  if (instant == null) return '';
  const at = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(at.getTime())) return '';
  const wall = new Date(at.getTime() + zoneOffsetMs(at, timeZone)).toISOString();
  return wall.slice(0, options.seconds === true ? 19 : 16);
}

const ZONED_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * The instant of a date-time field value, read as a wall clock in the
 * timezone: the inverse of `toZonedInput`. An Invalid Date for a value that
 * is not one.
 *
 * A time the clock skips (spring) moves forward by the skipped hour; a time
 * the clock shows twice (autumn) is its first occurrence, as `new Date()`
 * reads both. `original` is the instant the field was filled with: while the
 * field still shows it, it is returned unchanged, so saving a form never
 * drops the seconds of an untouched time nor moves one in a repeated hour.
 */
export function fromZonedInput(
  value: string,
  timeZone: string,
  original?: string | Date | null,
): Date {
  const match = ZONED_INPUT.exec(value.trim());
  if (match == null) return new Date(NaN);
  if (original != null) {
    const seconds = match[6] != null;
    if (toZonedInput(original, timeZone, { seconds }) === value.trim()) return new Date(original);
  }
  const [year, month, day, hour, minute, second] = match
    .slice(1)
    .map((part: string | undefined) => Number(part ?? 0));
  const wall = Date.UTC(year ?? 0, (month ?? 1) - 1, day, hour, minute, second ?? 0);
  // The offsets on both sides of any change near this time.
  const before = zoneOffsetMs(new Date(wall - 86_400_000), timeZone);
  const after = zoneOffsetMs(new Date(wall + 86_400_000), timeZone);
  const byBefore = new Date(wall - before);
  if (zoneOffsetMs(byBefore, timeZone) === before) return byBefore;
  const byAfter = new Date(wall - after);
  return zoneOffsetMs(byAfter, timeZone) === after ? byAfter : byBefore;
}

/**
 * The ISO instant of a date-time field value (`fromZonedInput`). Throws a
 * RangeError for a value that is not a date-time: validate the field first.
 */
export function zonedInputToIso(
  value: string,
  timeZone: string,
  original?: string | Date | null,
): string {
  return fromZonedInput(value, timeZone, original).toISOString();
}

/**
 * An instant as ISO 8601, or null for an Invalid Date: what a field gives while
 * it is empty, where `toISOString()` throws and takes the whole page down.
 */
export function isoOrNull(at: Date): string | null {
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The first instant of a calendar day (`YYYY-MM-DD`) in a timezone. */
export function zonedDayStart(day: string, timeZone: string): Date {
  return fromZonedInput(`${day}T00:00`, timeZone);
}

/** The last millisecond of a calendar day (`YYYY-MM-DD`) in a timezone. */
export function zonedDayEnd(day: string, timeZone: string): Date {
  const noon = Date.parse(`${day}T12:00:00Z`);
  if (Number.isNaN(noon)) return new Date(NaN);
  const next = new Date(noon + 86_400_000).toISOString().slice(0, 10);
  return new Date(zonedDayStart(next, timeZone).getTime() - 1);
}

/**
 * The instants of whole calendar days in a timezone: midnight at the start of
 * `firstDay` and the midnight after `lastDay` (exclusive end), both days
 * `YYYY-MM-DD`. UTC for an unknown timezone.
 */
export function zonedDayRange(
  firstDay: string,
  lastDay: string,
  timeZone: string,
): { startsAt: Date; endsAt: Date } {
  const zone = isValidTimezone(timeZone) ? timeZone : 'UTC';
  const midnight = (day: string): Date => {
    if (!isIsoDay(day)) throw new RangeError(`"${day}" is not a calendar day`);
    return zonedDayStart(day, zone);
  };
  return { startsAt: midnight(firstDay), endsAt: midnight(addDays(lastDay, 1)) };
}

/**
 * The same local time `days` calendar days later in a timezone. Plain 24 hour
 * days lose the hour of a daylight saving change, so a term counted from just
 * after midnight would end a day early.
 */
export function addZonedDays(at: Date, days: number, timeZone: string): Date {
  const zone = isValidTimezone(timeZone) ? timeZone : 'UTC';
  const plain = new Date(at.getTime() + days * 86_400_000);
  return new Date(plain.getTime() + zoneOffsetMs(at, zone) - zoneOffsetMs(plain, zone));
}
