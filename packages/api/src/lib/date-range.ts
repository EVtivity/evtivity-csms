// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { ValidationError, zonedDay, zonedDayRange } from '@evtivity/lib';

export const dateRangeQuery = z.object({
  days: z
    .string()
    .optional()
    .describe(
      'Number of trailing days to include (1-90, defaults to 7; a value above 90 counts as 90, below 1 is refused). Ignored when both `from` and `to` are provided.',
    ),
  from: z
    .string()
    .optional()
    .describe(
      'Range start as a calendar date (YYYY-MM-DD; a datetime counts by its date part). Must be combined with `to`.',
    ),
  to: z
    .string()
    .optional()
    .describe(
      'Range end as a calendar date (YYYY-MM-DD), included. Must be combined with `from`. Range cannot exceed 90 days.',
    ),
});

/** Strictly parse a YYYY-MM-DD string into an epoch ms (UTC midnight).
 * Returns null when the input doesn't round-trip — catches inputs like
 * "2024-02-30" that pass the regex shape check but represent dates the
 * calendar doesn't have. */
export function parseCalendarDate(s: string): number | null {
  const parts = s.split('-');
  if (parts.length !== 3) return null;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.getTime();
}

/** `days` as a whole number of days: at most 90, a value below 1 refused. */
function parseDays(days: string): number {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1) {
    throw new ValidationError('"days" must be a whole number of at least 1');
  }
  return Math.min(n, 90);
}

const MAX_RANGE_DAYS = 90;
const DAY_MS = 86_400_000;

/** A range of whole calendar days in a timezone, as the dashboard charts group them. */
export interface CalendarDayRange {
  /** Midnight at the start of the first day, in the timezone. */
  since: Date;
  /** Midnight after the last day (exclusive end). */
  until: Date;
  /** The end of the period so far: `until`, or now when the range runs through today. */
  periodEnd: Date;
  /** Every calendar date of the range up to today (YYYY-MM-DD), oldest first. */
  dates: string[];
}

/** The calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function calendarDateIn(at: Date, timeZone: string): string {
  return zonedDay(at, timeZone);
}

function addDays(date: string, days: number): string {
  const ms = parseCalendarDate(date);
  if (ms == null) throw new ValidationError(`"${date}" is not a valid calendar date`);
  return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

/** Midnight at the start of a calendar date in a timezone and the midnight after it. */
export function calendarDayBounds(date: string, timeZone: string): { since: Date; until: Date } {
  const { startsAt, endsAt } = zonedDayRange(date, date, timeZone);
  return { since: startsAt, until: endsAt };
}

/** The calendar date `days` days after `date` (before it when negative). */
export function addCalendarDays(date: string, days: number): string {
  return addDays(date, days);
}

function calendarDateParam(value: string, name: string): string {
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || parseCalendarDate(date) == null) {
    throw new ValidationError(`"${name}" is not a valid calendar date`);
  }
  return date;
}

/**
 * The dashboard date range as whole calendar days in the timezone the charts
 * group by: `from` and `to` are dates (to included, so the end is the
 * midnight after it), and `days=N` is today and the N days before it.
 */
export function resolveCalendarRange(
  query: { days?: string; from?: string; to?: string },
  timeZone: string,
  now: Date = new Date(),
): CalendarDayRange {
  const today = calendarDateIn(now, timeZone);
  let first: string;
  let last: string;
  if (query.from && query.to) {
    first = calendarDateParam(query.from, 'from');
    last = calendarDateParam(query.to, 'to');
    if (first > last) throw new ValidationError('"from" date must be on or before "to" date');
    if (first > today) throw new ValidationError('"from" date cannot be in the future');
    const spanDays =
      ((parseCalendarDate(last) ?? 0) - (parseCalendarDate(first) ?? 0)) / DAY_MS + 1;
    if (spanDays > MAX_RANGE_DAYS) {
      throw new ValidationError('date range cannot exceed 90 days');
    }
  } else {
    const daysNum = parseDays(query.days ?? '7');
    first = addDays(today, -daysNum);
    last = today;
  }
  const { startsAt: since, endsAt: until } = zonedDayRange(first, last, timeZone);
  const dates: string[] = [];
  const lastShown = last < today ? last : today;
  for (let d = first; d <= lastShown; d = addDays(d, 1)) dates.push(d);
  return {
    since,
    until,
    periodEnd: until.getTime() < now.getTime() ? until : now,
    dates,
  };
}

/** One row per date of the range, a missing date filled with `empty`. */
export function fillDates<T extends { date: string }>(
  dates: readonly string[],
  rows: readonly T[],
  empty: (date: string) => T,
): T[] {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  return dates.map((date) => byDate.get(date) ?? empty(date));
}

/**
 * Optional time bounds of a log list, both included (as the audit list). The
 * CSMS sends the start of the first picked day and the end of the last one.
 */
export const logTimeRangeQuery = {
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('ISO datetime, inclusive lower bound of the entry time'),
  to: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('ISO datetime, inclusive upper bound of the entry time; must not be before `from`'),
};

/** The bounds as dates; a `from` after `to` is refused (400 `VALIDATION_ERROR`). */
export function parseLogTimeRange(query: { from?: string | undefined; to?: string | undefined }): {
  from: Date | null;
  to: Date | null;
} {
  const from = query.from != null ? new Date(query.from) : null;
  const to = query.to != null ? new Date(query.to) : null;
  if (from != null && to != null && from.getTime() > to.getTime()) {
    throw new ValidationError('"from" must be on or before "to"');
  }
  return { from, to };
}
