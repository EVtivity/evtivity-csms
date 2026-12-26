// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export interface ZonedComponents {
  hour: number;
  minute: number;
  dayOfWeek: number;
  monthDay: string;
  isoDate: string;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function timeToMinutes(time: string): number {
  const [hoursStr, minutesStr] = time.split(':');
  return Number(hoursStr) * 60 + Number(minutesStr);
}

/** A formatter costs about 50 times what using it does, so one is kept per zone. */
const FORMATTERS_KEPT = 100;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (formatter == null) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const [oldest] = formatters.keys();
    if (formatters.size >= FORMATTERS_KEPT && oldest != null) formatters.delete(oldest);
    formatters.set(timezone, formatter);
  }
  return formatter;
}

let last: { timezone: string; ms: number; components: Readonly<ZonedComponents> } | null = null;

/**
 * Extract calendar components in the given timezone. Without a timezone the
 * server's local time is used. Pass the site's timezone -- typically
 * `sites.timezone`, e.g. 'America/Los_Angeles' -- so windows are evaluated
 * where the driver actually plugs in, not where the server happens to live.
 */
export function getZonedComponents(now: Date, timezone?: string): Readonly<ZonedComponents> {
  if (timezone == null) {
    return {
      hour: now.getHours(),
      minute: now.getMinutes(),
      dayOfWeek: now.getDay(),
      monthDay: `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
      isoDate: `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    };
  }
  // A resolver asks the same instant for tariff after tariff.
  const ms = now.getTime();
  if (last?.timezone === timezone && last.ms === ms) return last.components;
  const parts = formatterOf(timezone).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  const components = {
    hour,
    minute: Number(get('minute')),
    dayOfWeek: WEEKDAY_INDEX[get('weekday')] ?? 0,
    monthDay: `${get('month')}-${get('day')}`,
    isoDate: `${get('year')}-${get('month')}-${get('day')}`,
  };
  last = { timezone, ms, components };
  return components;
}

export function isInTimeRange(
  zc: Readonly<ZonedComponents>,
  startTime: string,
  endTime: string,
): boolean {
  const currentMinutes = zc.hour * 60 + zc.minute;
  const startMinutes = timeToMinutes(startTime);
  const endMinutes = timeToMinutes(endTime);

  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  // Midnight-crossing range (e.g., 22:00-06:00)
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

export function isInDateRange(
  zc: Readonly<ZonedComponents>,
  startDate: string,
  endDate: string,
): boolean {
  const currentMD = zc.monthDay;

  if (startDate <= endDate) {
    return currentMD >= startDate && currentMD <= endDate;
  }
  // Wrapping range (e.g., 11-01 to 03-31)
  return currentMD >= startDate || currentMD <= endDate;
}
