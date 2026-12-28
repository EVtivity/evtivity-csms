// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';

import { MONTH_DAY_PATTERN } from './calendar-date.js';
import { priceEnergyCents, ratedEnergyCents } from './pricing-engine.js';
import type { RatedEnergy } from './pricing-engine.js';
import { getZonedComponents, isInDateRange, isInTimeRange, timeToMinutes } from './time-window.js';
import { zoneOffsetMs } from './timezone.js';

export interface ElectricityRatePeriodRestrictions {
  timeRange?: { startTime: string; endTime: string };
  daysOfWeek?: number[];
  dateRange?: { startDate: string; endDate: string };
}

export interface ElectricityRatePeriod {
  id: number;
  siteId: string;
  name: string;
  ratePerKwh: string;
  restrictions: ElectricityRatePeriodRestrictions | null;
  priority: number;
  isDefault: boolean;
}

const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export const electricityRateRestrictionsSchema = z
  .object({
    timeRange: z
      .object({
        startTime: z.string().regex(timePattern, 'Must be HH:MM format (00:00-23:59)'),
        endTime: z.string().regex(timePattern, 'Must be HH:MM format (00:00-23:59)'),
      })
      .refine((tr) => tr.startTime !== tr.endTime, {
        error: 'startTime and endTime must differ',
      })
      .optional(),
    daysOfWeek: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .refine((days) => new Set(days).size === days.length, {
        error: 'daysOfWeek must not contain duplicates',
      })
      .optional(),
    dateRange: z
      .object({
        startDate: z.string().regex(MONTH_DAY_PATTERN, 'Must be a calendar day as MM-DD'),
        endDate: z.string().regex(MONTH_DAY_PATTERN, 'Must be a calendar day as MM-DD'),
      })
      .optional(),
  })
  .refine((r) => !(r.daysOfWeek != null && r.timeRange == null), {
    error: 'daysOfWeek requires timeRange.',
  })
  .refine((r) => !(r.dateRange != null && (r.timeRange != null || r.daysOfWeek != null)), {
    error: 'dateRange must stand alone.',
  });

/**
 * Derive a resolution priority from the restriction shape. Higher wins. Mirrors
 * the tariff priority ladder so flat rate (no restrictions) is the fallback.
 */
export function deriveElectricityRatePriority(
  restrictions: ElectricityRatePeriodRestrictions | null,
): number {
  if (restrictions == null) return 0;
  if (restrictions.dateRange != null) return 30;
  if (restrictions.daysOfWeek != null && restrictions.timeRange != null) return 20;
  if (restrictions.timeRange != null) return 10;
  return 0;
}

function periodMatchesNow(
  restrictions: ElectricityRatePeriodRestrictions | null,
  now: Date,
  timezone?: string,
): boolean {
  // No restrictions = the default flat-rate period, matched only as the fallback
  // (priority 0) after every restricted period has been checked.
  if (restrictions == null) return true;

  const zc = getZonedComponents(now, timezone);

  if (restrictions.dateRange != null) {
    return isInDateRange(zc, restrictions.dateRange.startDate, restrictions.dateRange.endDate);
  }

  if (restrictions.daysOfWeek != null && !restrictions.daysOfWeek.includes(zc.dayOfWeek)) {
    return false;
  }

  if (restrictions.timeRange != null) {
    return isInTimeRange(zc, restrictions.timeRange.startTime, restrictions.timeRange.endTime);
  }

  return false;
}

/**
 * Resolve the active electricity rate period for a moment in time. Periods are
 * sorted by priority descending so a matching restricted period (peak/off-peak)
 * wins over the flat-rate default. Returns null when no period matches.
 */
export function resolveElectricityRate(
  periods: ElectricityRatePeriod[],
  at: Date,
  timezone?: string,
): ElectricityRatePeriod | null {
  const sorted = [...periods].sort((a, b) => b.priority - a.priority);
  for (const period of sorted) {
    if (periodMatchesNow(period.restrictions, at, timezone)) {
      return period;
    }
  }
  return null;
}

/**
 * Wholesale electricity cost in integer cents. Energy is watt-hours (the unit
 * stored on charging_sessions.energy_delivered_wh); rate is dollars per kWh.
 */
export function calculateElectricityCostCents(energyWh: number, ratePerKwh: string): number {
  return priceEnergyCents(energyWh, ratePerKwh);
}

/** Why a session gets no electricity cost (logged by the session end projection). */
export type SessionElectricityCostSkipReason =
  | 'no_periods'
  | 'no_matching_period'
  | 'zero_energy'
  | 'no_readings';

export type SessionElectricityCost =
  | { costCents: number }
  | { costCents: null; reason: SessionElectricityCostSkipReason };

/** The energy a session had delivered at a moment (Wh since its start). */
export interface SessionEnergyReading {
  at: Date;
  energyWh: number;
}

interface RateSpan {
  from: number;
  to: number;
  period: ElectricityRatePeriod | null;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** The moments between `from` and `to` at which the clock of the zone changes. */
function clockChanges(from: number, to: number, offsetAt: (at: number) => number): number[] {
  const changes: number[] = [];
  for (let start = from; start < to; start += DAY_MS) {
    let low = start;
    let high = Math.min(start + DAY_MS, to);
    const before = offsetAt(low);
    if (offsetAt(high) === before) continue;
    // A zone changes its clock on a full minute, at most once a day.
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (offsetAt(middle) === before) low = middle;
      else high = middle;
    }
    changes.push(high);
  }
  return changes;
}

/**
 * The rate in force from `from` to `to`, as consecutive spans: cut where the
 * site's wall clock reaches a period boundary or midnight, and where the clock
 * itself changes (daylight saving).
 */
function rateSpans(
  periods: ElectricityRatePeriod[],
  from: number,
  to: number,
  timezone?: string,
): RateSpan[] {
  const zone = timezone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offsetAt = (at: number): number => zoneOffsetMs(new Date(at), zone);
  const minutes = new Set([0]);
  for (const { restrictions } of periods) {
    if (restrictions?.timeRange == null) continue;
    minutes.add(timeToMinutes(restrictions.timeRange.startTime));
    minutes.add(timeToMinutes(restrictions.timeRange.endTime));
  }
  const changes = clockChanges(from, to, offsetAt);
  const cuts = new Set([from, ...changes]);
  const edges = [from, ...changes, to];
  edges.slice(0, -1).forEach((start, i) => {
    const end = edges[i + 1] ?? to;
    const offset = offsetAt(start);
    for (
      let midnight = Math.floor((start + offset) / DAY_MS) * DAY_MS - offset;
      midnight < end;
      midnight += DAY_MS
    ) {
      for (const minute of minutes) {
        const cut = midnight + minute * MINUTE_MS;
        if (cut > start && cut < end) cuts.add(cut);
      }
    }
  });
  const starts = [...cuts].sort((a, b) => a - b);
  const spans: RateSpan[] = [];
  starts.forEach((start, i) => {
    const period = resolveElectricityRate(periods, new Date(start), timezone);
    const last = spans[spans.length - 1];
    if (last != null && last.period?.id === period?.id) last.to = starts[i + 1] ?? to;
    else spans.push({ from: start, to: starts[i + 1] ?? to, period });
  });
  return spans;
}

/** Whether the site's rate changes between two moments: only then the readings matter. */
export function electricityRateChanges(
  periods: ElectricityRatePeriod[],
  startedAt: Date,
  endedAt: Date,
  timezone?: string | null,
): boolean {
  if (periods.length < 2 && periods[0]?.restrictions == null) return false;
  if (!(endedAt.getTime() > startedAt.getTime())) return false;
  const from = startedAt.getTime();
  return rateSpans(periods, from, endedAt.getTime(), timezone ?? undefined).length > 1;
}

/**
 * The energy of each span: the readings make a curve from 0 at the start to the
 * session's energy at its end, straight between two readings. The curve never
 * falls and never passes the energy at the end.
 */
function energyPerSpan(
  spans: readonly RateSpan[],
  readings: readonly SessionEnergyReading[],
  from: number,
  to: number,
  energyWh: number,
): number[] {
  const points = [{ at: from, wh: 0 }];
  for (const { at, energyWh: wh } of readings) points.push({ at: at.getTime(), wh });
  points.push({ at: to, wh: energyWh });
  let most = energyWh;
  for (const point of [...points].reverse()) {
    most = Math.min(most, Math.max(0, point.wh));
    point.wh = most;
  }
  const energyAt = (at: number): number => {
    const next = points.findIndex((p) => p.at >= at);
    const right = points[next];
    const left = points[next - 1];
    if (right == null || left == null || right.at === at) return right?.wh ?? energyWh;
    return left.wh + ((right.wh - left.wh) * (at - left.at)) / (right.at - left.at);
  };
  return spans.map((span) => energyAt(span.to) - energyAt(span.from));
}

/**
 * The operator's electricity cost of one ended session: each part of its energy
 * at the site's rate in force when it was delivered (site timezone), from the
 * energy readings between its start and end, added and rounded once. Without
 * such a reading nothing says when the energy flowed: all of it takes the rate
 * in force at the end. A session with energy at a time no rate covers gets no
 * cost. The one computation every writer of
 * charging_sessions.electricity_cost_cents uses (`sessionElectricityCost`
 * reads the readings). A null cost carries the reason.
 */
export function computeSessionElectricityCost(input: {
  periods: ElectricityRatePeriod[];
  startedAt?: Date | null;
  endedAt: Date;
  energyWh: number;
  timezone?: string | null | undefined;
  /** In time order (sessionEnergyReadings). */
  readings?: readonly SessionEnergyReading[];
}): SessionElectricityCost {
  const { periods, endedAt, energyWh } = input;
  const timezone = input.timezone ?? undefined;
  if (periods.length === 0) return { costCents: null, reason: 'no_periods' };
  const to = endedAt.getTime();
  const from = input.startedAt?.getTime() ?? to;
  const between = (input.readings ?? []).filter(
    (r) => r.at.getTime() > from && r.at.getTime() < to,
  );
  if (energyWh > 0 && between.length > 0) {
    const spans = rateSpans(periods, from, to, timezone);
    const energy = energyPerSpan(spans, between, from, to, energyWh);
    const parts: RatedEnergy[] = [];
    for (const [i, span] of spans.entries()) {
      const wh = energy[i] ?? 0;
      if (!(wh > 0)) continue;
      if (span.period == null) return { costCents: null, reason: 'no_matching_period' };
      parts.push({ energyWh: wh, ratePerKwh: span.period.ratePerKwh });
    }
    return { costCents: ratedEnergyCents(parts) };
  }
  const period = resolveElectricityRate(periods, endedAt, timezone);
  if (period == null) return { costCents: null, reason: 'no_matching_period' };
  if (!(energyWh > 0)) return { costCents: null, reason: 'zero_energy' };
  return { costCents: calculateElectricityCostCents(energyWh, period.ratePerKwh) };
}
