// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { zonedDay, zonedDayEnd, zonedDayStart } from '@evtivity/lib/timezone';

/** The calendar day `days` after (or, negative, before) a `YYYY-MM-DD` day. */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// The visible date window a `days=N` preset implies, mirroring the API's
// resolveCalendarRange (today and the N days before it), in the user's time zone.
export function presetRange(days: number, timezone: string): { from: string; to: string } {
  const to = zonedDay(new Date(), timezone);
  return { from: addDays(to, -days), to };
}

/** The longest range of the day charts, both days included (`MAX_RANGE_DAYS` in the API). */
export const CHART_MAX_RANGE_DAYS = 90;

/** The number of days from `from` to `to`, both included. */
export function rangeDays(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

/** The calendar month of today, up to today, and the whole month before it, in the user's time zone. */
export function monthRanges(
  timezone: string,
): Record<'thisMonth' | 'lastMonth', { from: string; to: string }> {
  const today = zonedDay(new Date(), timezone);
  const start = `${today.slice(0, 7)}-01`;
  const lastEnd = addDays(start, -1);
  return {
    thisMonth: { from: start, to: today },
    lastMonth: { from: `${lastEnd.slice(0, 7)}-01`, to: lastEnd },
  };
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A `yyyy-mm-dd` value that is a real calendar day, else ''. */
export function validDay(value: string | null): string {
  if (value == null || !DAY_PATTERN.test(value)) return '';
  return Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? '' : value;
}

/**
 * The API bounds of picked days in the user's time zone: the start of `from`
 * and the last millisecond of `to` (the log and audit lists include both bounds).
 */
export function dayRangeApiParams(
  from: string,
  to: string,
  timezone: string,
): Record<string, string> {
  const params: Record<string, string> = {};
  if (validDay(from) !== '') params['from'] = zonedDayStart(from, timezone).toISOString();
  if (validDay(to) !== '') params['to'] = zonedDayEnd(to, timezone).toISOString();
  return params;
}
