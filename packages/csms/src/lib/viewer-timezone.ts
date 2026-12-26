// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { zoneOffsetMs } from '@evtivity/lib/timezone';

let viewerTimezone: string | null = null;

/** The profile time zone of the signed-in user (the auth store sets it), or null. */
export function setViewerTimezone(timezone: string | null): void {
  viewerTimezone = timezone;
}

/**
 * The short name of a time zone at an instant ("GMT+2", "EST") where its clock
 * differs from the user's, else ''. A time in another zone always carries it,
 * so two pages never show one moment as two unexplained times.
 */
export function foreignZoneName(at: Date, timezone: string, locale: string): string {
  if (viewerTimezone == null || Number.isNaN(at.getTime())) return '';
  if (zoneOffsetMs(at, timezone) === zoneOffsetMs(at, viewerTimezone)) return '';
  return (
    new Intl.DateTimeFormat(locale, { timeZone: timezone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value ?? ''
  );
}
