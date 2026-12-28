// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The day filter of a session list. Every row shows its start in the time zone of its own site, so
// a picked day is a day there too: two sites of one list can have it at different times. A session
// without a site is shown in the time zone of the viewer, `timeZone`.

import { and, gte, lt, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { chargingSessions, sites } from '@evtivity/database';
import { isValidTimezone, ValidationError } from '@evtivity/lib';
import { isIsoDay } from '@evtivity/lib/calendar-date';
import { parseLogTimeRange } from './date-range.js';
import {
  FLEET_SESSION_EXPORT_MAX_DAYS,
  fleetSessionExportRange,
  type SessionExportRange,
} from './fleet-session-export.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A day starts at most this long before it does in UTC (UTC+14) and ends at most 12 h after (UTC-12). */
const EARLIEST_START_MS = 14 * HOUR_MS;
const LATEST_END_MS = 12 * HOUR_MS;

export const startDaysQuery = {
  fromDay: z.iso
    .date()
    .optional()
    .describe(
      'First start day (YYYY-MM-DD), a calendar day in the time zone of the site of each session. Not together with from or to',
    ),
  toDay: z.iso
    .date()
    .optional()
    .describe('Last start day (YYYY-MM-DD), included; must not be before fromDay'),
  timeZone: z
    .string()
    .max(64)
    .optional()
    .describe(
      'IANA time zone of the days for a session without a site, with fromDay or toDay (default UTC)',
    ),
};

interface StartDaysFilter {
  from?: string | undefined;
  to?: string | undefined;
  fromDay?: string | undefined;
  toDay?: string | undefined;
  timeZone?: string | undefined;
}

export interface StartDays {
  fromDay: string | null;
  toDay: string | null;
  timeZone: string;
}

/** The picked days, or null without one; a wrong one answers 400 VALIDATION_ERROR. */
export function parseStartDays(query: StartDaysFilter): StartDays | null {
  const { fromDay = null, toDay = null, timeZone = 'UTC' } = query;
  if (fromDay == null && toDay == null) return null;
  if (query.from != null || query.to != null) {
    throw new ValidationError('Send fromDay and toDay or from and to, not both');
  }
  if ((fromDay != null && !isIsoDay(fromDay)) || (toDay != null && !isIsoDay(toDay))) {
    throw new ValidationError('fromDay and toDay are calendar days (YYYY-MM-DD)');
  }
  if (fromDay != null && toDay != null && fromDay > toDay) {
    throw new ValidationError('"fromDay" must be on or before "toDay"');
  }
  // A name only: PostgreSQL reads an offset such as +05:00 with the opposite sign.
  if (!/^[A-Za-z]/.test(timeZone) || !isValidTimezone(timeZone))
    throw new ValidationError('Unknown time zone');
  return { fromDay, toDay, timeZone };
}

const utcStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/**
 * The sessions that started on the days at their site; the query joins `sites`. The day is the date
 * on the clock there, so a day of 23 or 25 hours counts whole. The plain bounds let the index on the
 * start time work.
 */
export function startedOnDays(days: StartDays | null): SQL | undefined {
  if (days == null) return undefined;
  const day = sql`(${chargingSessions.startedAt} AT TIME ZONE COALESCE(${sites.timezone}, ${days.timeZone}))::date`;
  return and(
    days.fromDay != null
      ? gte(chargingSessions.startedAt, new Date(utcStart(days.fromDay) - EARLIEST_START_MS))
      : undefined,
    days.toDay != null
      ? lt(chargingSessions.startedAt, new Date(utcStart(days.toDay) + DAY_MS + LATEST_END_MS))
      : undefined,
    sql`${day} BETWEEN ${days.fromDay ?? '-infinity'}::date AND ${days.toDay ?? 'infinity'}::date`,
  );
}

/**
 * The start time range of a session export, by days or by times
 * (`fleetSessionExportRange`). By days it reaches as far as any time zone does;
 * `startedOnDays` in the filters of the export decides the exact bounds.
 */
export function sessionExportRange(
  query: StartDaysFilter,
  now: Date = new Date(),
): SessionExportRange {
  const days = parseStartDays(query);
  if (days == null) return fleetSessionExportRange(parseLogTimeRange(query), now);
  const end = days.toDay != null ? utcStart(days.toDay) + DAY_MS : now.getTime();
  const longestMs = FLEET_SESSION_EXPORT_MAX_DAYS * DAY_MS;
  if (days.fromDay != null && end - utcStart(days.fromDay) > longestMs) {
    throw new ValidationError(
      `The export covers at most ${String(FLEET_SESSION_EXPORT_MAX_DAYS)} days`,
    );
  }
  return {
    from: new Date(
      days.fromDay != null ? utcStart(days.fromDay) - EARLIEST_START_MS : end - longestMs,
    ),
    to: days.toDay != null ? new Date(end + LATEST_END_MS) : now,
    defaultFrom: days.fromDay == null,
    undated: false,
  };
}
