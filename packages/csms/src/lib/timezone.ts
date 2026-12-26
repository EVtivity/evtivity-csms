// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useContext } from 'react';
import {
  formatDate as formatLocaleDate,
  formatDateTime as formatLocaleDateTime,
  formatRelativeTime as formatLocaleRelativeTime,
} from '@evtivity/lib/timezone';
import { useAuth } from './auth';
import { uiLocale } from './formatting';
import { SiteTimeZoneContext } from './site-timezone';
import { foreignZoneName } from './viewer-timezone';

/**
 * Format date and time in the time zone and the UI language, e.g.
 * "Mar 5, 2026, 9:04:09 AM" (en) or "05.03.2026, 09:04:09" (de). Without own
 * options the zone is named where its clock differs from the user's
 * ("Mar 5, 2026, 9:04:09 AM EST"): the times of a station, a session, a
 * reservation or a maintenance window are in the zone of their site.
 */
export function formatDateTime(
  timestamp: string | Date,
  timezone: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const text = formatLocaleDateTime(timestamp, timezone, options, uiLocale());
  if (options != null) return text;
  const zone = foreignZoneName(new Date(timestamp), timezone, uiLocale());
  return zone === '' ? text : `${text} ${zone}`;
}

/** Format the date in the time zone and the UI language, e.g. "Mar 5, 2026" or "05.03.2026". */
export function formatDate(
  timestamp: string | Date,
  timezone: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocaleDate(timestamp, timezone, options, uiLocale());
}

/** Chart axis and tooltip time (epoch ms) without year and seconds, in the time zone and UI language. */
export function formatChartTime(timestamp: number, timezone: string): string {
  return formatDateTime(new Date(timestamp), timezone, {
    year: undefined,
    second: undefined,
    month: 'short',
    day: 'numeric',
  });
}

/** Format a past timestamp relative to now in the UI language, e.g. "5m ago" or "vor 5 m". */
export function formatRelativeTime(timestamp: string | Date, timezone: string): string {
  // Date and time from 24 hours on, named like every other one.
  if (Date.now() - new Date(timestamp).getTime() >= 86_400_000) {
    return formatDateTime(timestamp, timezone);
  }
  return formatLocaleRelativeTime(timestamp, timezone, uiLocale());
}

// The zone list lives in its own module so pickers import it without the auth store.
export { TIMEZONE_OPTIONS } from './timezone-options';

/**
 * The zone times show in and date-time and day fields read and write: the
 * zone of the site on the page of a site, a station, a session or a
 * reservation (`SiteTimeZone`), else the user's own (frontend/ui.md, "Times
 * and time zones"). Fields go through `toZonedInput`,
 * `fromZonedInput`, `zonedInputToIso` and `zonedDay*` of
 * `@evtivity/lib/timezone`.
 */
export function useUserTimezone(): string {
  const own = useAuth((s) => s.user)?.timezone ?? 'America/New_York';
  return useContext(SiteTimeZoneContext) ?? own;
}
