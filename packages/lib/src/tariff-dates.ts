// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { addDays, daysInMonth, isoDay } from './calendar-date.js';

/** MM-DD in a year, the day clamped to the month (02-29 in a common year is 02-28). */
export function dateInYear(year: number, monthDay: string): string {
  const [month, day] = monthDay.split('-').map(Number) as [number, number];
  return isoDay(year, month, Math.min(day, daysInMonth(year, month)));
}

/**
 * The dates on which the yearly range of a tariff (MM-DD to MM-DD, end included, over new year when
 * the end comes first) applies: the occurrences that have not ended by `today`, end excluded. For
 * the stations and for roaming partners, which both get dates and no yearly rule.
 */
export function yearlyOccurrences(
  range: { startDate: string; endDate: string },
  today: string,
): { start: string; end: string }[] {
  const year = Number(today.slice(0, 4));
  const wraps = range.startDate > range.endDate;
  return [year - 1, year, year + 1]
    .map((y) => ({
      start: dateInYear(y, range.startDate),
      end: addDays(dateInYear(wraps ? y + 1 : y, range.endDate), 1),
    }))
    .filter((o) => o.end > today);
}
