// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The uptime of a port as 23 CFR 680.116(b) and the EV-ChART guidance (Module 3) ask for it.
// Uptime is "calculated on a monthly basis for the previous twelve months": each month of a
// quarter has a window of twelve months that ends with its last day. Outage and excluded
// minutes cover the same window. All bounds are UTC days (guidance, Table 9). Pure: times are
// milliseconds since 1970.

/** From and to, the end not included. */
export type Interval = readonly [from: number, to: number];

/** Minutes of a year in the formula of the rule, also for a window with February 29. */
export const NEVI_YEAR_MINUTES = 525_600;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** Uptime of a window before a port was put into service (EV-ChART columns are English). */
export const NOT_IN_SERVICE = 'Not in Service';

/** The uptime of a window whose outages the status log does not know in full. */
export const NOT_RECORDED = 'Not Recorded';

export interface UptimeWindow {
  /** The month the window ends with, `YYYY-MM`. */
  month: string;
  monthStart: number;
  /** Twelve months before `end`. */
  start: number;
  /** The first moment after the month. */
  end: number;
}

/** What is known of one port. */
export interface PortHistory {
  inServiceSince: number | null;
  /** From when the status log knows the port. */
  recordedFrom: number | null;
  retiredAt: number | null;
  outages: readonly Interval[];
  /** The excluded periods an operator entered; an open one ends at Infinity. */
  excluded: readonly Interval[];
}

export interface WindowFigures {
  /** Null while it must stay blank: under a year of service, or a month that has not ended. */
  uptimePercent: number | null;
  outageMinutes: number;
  excludedMinutes: number;
}

/** The three windows of a quarter (1 to 4). */
export function uptimeWindows(
  quarter: number,
  year: number,
): [UptimeWindow, UptimeWindow, UptimeWindow] {
  const window = (index: number): UptimeWindow => {
    const month = (quarter - 1) * 3 + index;
    return {
      month: `${String(year)}-${String(month + 1).padStart(2, '0')}`,
      monthStart: Date.UTC(year, month, 1),
      start: Date.UTC(year - 1, month + 1, 1),
      end: Date.UTC(year, month + 1, 1),
    };
  };
  return [window(0), window(1), window(2)];
}

/** The intervals cut to `within`, overlapping and touching ones merged, empty ones dropped. */
function union(intervals: readonly Interval[], within: Interval): Interval[] {
  const cut = intervals
    .map(([from, to]): Interval => [Math.max(from, within[0]), Math.min(to, within[1])])
    .filter(([from, to]) => from < to)
    .sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [from, to] of cut) {
    const last = merged.at(-1);
    if (last != null && from <= last[1])
      merged[merged.length - 1] = [last[0], Math.max(last[1], to)];
    else merged.push([from, to]);
  }
  return merged;
}

function minutes(intervals: readonly Interval[]): number {
  return intervals.reduce((sum, [from, to]) => sum + (to - from), 0) / MINUTE_MS;
}

const utcDay = (at: number): number => Math.floor(at / DAY_MS) * DAY_MS;

/**
 * The figures of one port for one window. A text says why there are none; null is a month that
 * has not begun. Never counts time it does not know as up, and rounds the uptime down, so the
 * file never states more than was reached (97% is a limit).
 */
export function portWindowFigures(
  port: PortHistory,
  window: UptimeWindow,
  now: number,
): WindowFigures | typeof NOT_IN_SERVICE | typeof NOT_RECORDED | null {
  if (window.monthStart >= now) return null;
  if (port.inServiceSince == null) return NOT_IN_SERVICE;
  // A port is in service, and known, from the day of its first status on.
  const serviceDay = utcDay(port.inServiceSince);
  const from = Math.max(window.start, serviceDay);
  const to = Math.min(window.end, now, port.retiredAt ?? Infinity);
  if (from >= to) return NOT_IN_SERVICE;
  if (port.recordedFrom == null || utcDay(port.recordedFrom) > from) return NOT_RECORDED;

  const outages = union(port.outages, [from, to]);
  const outageMinutes = minutes(outages);
  // T_excluded is minutes of outage: only the part of an excluded period inside an outage, once.
  const excludedMinutes = minutes(
    union(port.excluded, [from, to]).flatMap((period) => union(outages, period)),
  );
  const fullYear = from === window.start && to === window.end;
  const uptime =
    ((NEVI_YEAR_MINUTES - (outageMinutes - excludedMinutes)) / NEVI_YEAR_MINUTES) * 100;
  return {
    // The small part added is the error of the binary fraction, not rounding up.
    uptimePercent: fullYear ? Math.max(0, Math.floor(uptime * 100 + 1e-6) / 100) : null,
    outageMinutes,
    excludedMinutes,
  };
}
