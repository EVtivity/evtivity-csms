// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isIsoDay } from '@evtivity/lib/calendar-date';

export interface HolidayLines {
  holidays: { date: string; name: string }[];
  /** The first line that is no date and name, counted from 1. */
  wrongLine: { number: number; text: string } | null;
}

/** Reads one holiday per line: a date, then a space, comma or semicolon, then the name. */
export function parseHolidayLines(text: string): HolidayLines {
  const holidays: HolidayLines['holidays'] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (line === '') continue;
    const match = /^(\d{4}-\d{2}-\d{2})[\s,;]+(.+)$/.exec(line);
    const [, date, name] = match ?? [];
    if (date == null || name == null || !isIsoDay(date)) {
      return { holidays: [], wrongLine: { number: index + 1, text: line } };
    }
    holidays.push({ date, name });
  }
  return { holidays, wrongLine: null };
}
