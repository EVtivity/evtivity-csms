// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';

import {
  resolveElectricityRate,
  calculateElectricityCostCents,
  deriveElectricityRatePriority,
  computeSessionElectricityCost,
  electricityRateChanges,
  type ElectricityRatePeriod,
  type ElectricityRatePeriodRestrictions,
} from '../electricity-rate.js';

function period(
  overrides: Partial<ElectricityRatePeriod> & {
    restrictions: ElectricityRatePeriodRestrictions | null;
  },
): ElectricityRatePeriod {
  return {
    id: 1,
    siteId: 'sit_test',
    name: 'rate',
    ratePerKwh: '0.10',
    priority: deriveElectricityRatePriority(overrides.restrictions),
    isDefault: overrides.restrictions == null,
    ...overrides,
  };
}

const TZ = 'UTC';
// 2026-06-08 is a Monday.
const mondayNoon = new Date('2026-06-08T12:00:00Z');
const mondayEvening = new Date('2026-06-08T20:00:00Z');
const mondayLateNight = new Date('2026-06-08T23:00:00Z');

describe('resolveElectricityRate', () => {
  it('returns null when there are no periods', () => {
    expect(resolveElectricityRate([], mondayNoon, TZ)).toBeNull();
  });

  it('falls back to the default flat-rate period', () => {
    const def = period({ id: 1, name: 'flat', ratePerKwh: '0.11', restrictions: null });
    expect(resolveElectricityRate([def], mondayNoon, TZ)?.name).toBe('flat');
  });

  it('selects the peak period during peak hours', () => {
    const def = period({ id: 1, name: 'flat', restrictions: null });
    const peak = period({
      id: 2,
      name: 'peak',
      ratePerKwh: '0.30',
      restrictions: { timeRange: { startTime: '09:00', endTime: '17:00' } },
    });
    expect(resolveElectricityRate([def, peak], mondayNoon, TZ)?.name).toBe('peak');
  });

  it('falls back to default outside peak hours', () => {
    const def = period({ id: 1, name: 'flat', restrictions: null });
    const peak = period({
      id: 2,
      name: 'peak',
      restrictions: { timeRange: { startTime: '09:00', endTime: '17:00' } },
    });
    expect(resolveElectricityRate([def, peak], mondayEvening, TZ)?.name).toBe('flat');
  });

  it('matches a daysOfWeek + timeRange period on the right day', () => {
    const def = period({ id: 1, name: 'flat', restrictions: null });
    const weekday = period({
      id: 2,
      name: 'weekday-peak',
      restrictions: {
        timeRange: { startTime: '08:00', endTime: '18:00' },
        daysOfWeek: [1, 2, 3, 4, 5],
      },
    });
    expect(resolveElectricityRate([def, weekday], mondayNoon, TZ)?.name).toBe('weekday-peak');
  });

  it('skips a daysOfWeek period on the wrong day', () => {
    const def = period({ id: 1, name: 'flat', restrictions: null });
    const weekend = period({
      id: 2,
      name: 'weekend',
      restrictions: { timeRange: { startTime: '08:00', endTime: '18:00' }, daysOfWeek: [0, 6] },
    });
    expect(resolveElectricityRate([def, weekend], mondayNoon, TZ)?.name).toBe('flat');
  });

  it('orders by priority so the more specific period wins', () => {
    const def = period({ id: 1, name: 'flat', restrictions: null }); // priority 0
    const peak = period({
      id: 2,
      name: 'peak',
      restrictions: { timeRange: { startTime: '00:00', endTime: '23:00' } }, // priority 10
    });
    const resolved = resolveElectricityRate([peak, def], mondayNoon, TZ);
    expect(resolved?.priority).toBe(10);
    expect(resolved?.name).toBe('peak');
  });

  it('handles a midnight-crossing time range', () => {
    const night = period({
      id: 1,
      name: 'night',
      restrictions: { timeRange: { startTime: '22:00', endTime: '06:00' } },
    });
    expect(resolveElectricityRate([night], mondayLateNight, TZ)?.name).toBe('night');
    expect(resolveElectricityRate([night], mondayNoon, TZ)).toBeNull();
  });
});

describe('deriveElectricityRatePriority', () => {
  it('maps restriction shape to priority', () => {
    expect(deriveElectricityRatePriority(null)).toBe(0);
    expect(
      deriveElectricityRatePriority({ timeRange: { startTime: '09:00', endTime: '17:00' } }),
    ).toBe(10);
    expect(
      deriveElectricityRatePriority({
        timeRange: { startTime: '09:00', endTime: '17:00' },
        daysOfWeek: [1],
      }),
    ).toBe(20);
    expect(
      deriveElectricityRatePriority({ dateRange: { startDate: '06-01', endDate: '09-30' } }),
    ).toBe(30);
  });
});

describe('calculateElectricityCostCents', () => {
  it('computes 10 kWh at $0.12/kWh as 120 cents', () => {
    expect(calculateElectricityCostCents(10000, '0.12')).toBe(120);
  });

  it('rounds to the nearest cent', () => {
    // 1234 Wh = 1.234 kWh * $0.10 = $0.1234 -> 12.34 cents -> 12
    expect(calculateElectricityCostCents(1234, '0.10')).toBe(12);
    // 1.5 kWh * $0.077 = $0.1155 -> 11.55 cents -> 12
    expect(calculateElectricityCostCents(1500, '0.077')).toBe(12);
  });

  it('returns 0 for zero energy', () => {
    expect(calculateElectricityCostCents(0, '0.30')).toBe(0);
  });

  it('handles fractional kWh and sub-dollar rates', () => {
    expect(calculateElectricityCostCents(500, '0.20')).toBe(10);
  });
});

describe('computeSessionElectricityCost', () => {
  // The seeded shape: a flat Standard default and a weekday evening peak.
  const standard = period({ id: 1, name: 'Standard', ratePerKwh: '0.12', restrictions: null });
  const peak = period({
    id: 2,
    name: 'Weekday Peak',
    ratePerKwh: '0.22',
    restrictions: {
      timeRange: { startTime: '16:00', endTime: '21:00' },
      daysOfWeek: [1, 2, 3, 4, 5],
    },
  });
  const periods = [standard, peak];

  it('prices a session without readings at the period in force at its end', () => {
    const result = computeSessionElectricityCost({
      periods,
      endedAt: mondayEvening,
      energyWh: 10_000,
      timezone: TZ,
    });
    expect(result).toEqual({ costCents: 220 });
  });

  it('uses the end, not the start, for a session without readings over a boundary', () => {
    // Started Monday 15:30 at the standard rate, ended 16:30 in the peak.
    const peakEnd = computeSessionElectricityCost({
      periods,
      endedAt: new Date('2026-06-08T16:30:00Z'),
      energyWh: 10_000,
      timezone: TZ,
    });
    expect(peakEnd.costCents).toBe(220);
    // Started 20:30 in the peak, ended 21:30 at the standard rate.
    const standardEnd = computeSessionElectricityCost({
      periods,
      endedAt: new Date('2026-06-08T21:30:00Z'),
      energyWh: 10_000,
      timezone: TZ,
    });
    expect(standardEnd.costCents).toBe(120);
  });

  it('resolves the period in the site timezone', () => {
    // 22:00 UTC on a Monday is 17:00 in America/Chicago (CDT), inside the peak.
    const at = new Date('2026-06-08T22:00:00Z');
    expect(
      computeSessionElectricityCost({ periods, endedAt: at, energyWh: 10_000, timezone: 'UTC' })
        .costCents,
    ).toBe(120);
    expect(
      computeSessionElectricityCost({
        periods,
        endedAt: at,
        energyWh: 10_000,
        timezone: 'America/Chicago',
      }).costCents,
    ).toBe(220);
  });

  it('matches resolveElectricityRate and calculateElectricityCostCents', () => {
    const at = new Date('2026-06-10T18:45:00Z');
    const rate = resolveElectricityRate(periods, at, TZ);
    expect(rate).not.toBeNull();
    expect(
      computeSessionElectricityCost({ periods, endedAt: at, energyWh: 1234, timezone: TZ })
        .costCents,
    ).toBe(calculateElectricityCostCents(1234, rate?.ratePerKwh ?? '0'));
  });

  it('returns the reason when no cost applies', () => {
    expect(
      computeSessionElectricityCost({ periods: [], endedAt: mondayNoon, energyWh: 10_000 }),
    ).toEqual({ costCents: null, reason: 'no_periods' });
    expect(
      computeSessionElectricityCost({
        periods: [peak],
        endedAt: mondayNoon,
        energyWh: 10_000,
        timezone: TZ,
      }),
    ).toEqual({ costCents: null, reason: 'no_matching_period' });
    expect(
      computeSessionElectricityCost({ periods, endedAt: mondayNoon, energyWh: 0, timezone: TZ }),
    ).toEqual({ costCents: null, reason: 'zero_energy' });
  });
});

describe('computeSessionElectricityCost over a rate change', () => {
  const flat = period({ id: 1, ratePerKwh: '0.10', restrictions: null });
  const windowOf = (startTime: string, endTime: string, ratePerKwh = '0.40') =>
    period({ id: 2, ratePerKwh, restrictions: { timeRange: { startTime, endTime } } });
  const at = (iso: string) => new Date(iso);
  /** Constant power: a reading every `stepMin` minutes strictly between start and end. */
  const steady = (start: Date, end: Date, energyWh: number, stepMin = 1) => {
    const readings = [];
    const total = end.getTime() - start.getTime();
    for (let ms = stepMin * 60_000; ms < total; ms += stepMin * 60_000) {
      readings.push({
        at: new Date(start.getTime() + ms),
        energyWh: (energyWh * ms) / total,
      });
    }
    return readings;
  };

  it('prices each part at the rate in force when it was delivered, over midnight', () => {
    // 23:00 to 01:00 in Bangkok (UTC+7), 12 kWh evenly; $0.40 from 23:30 to 00:15 (45 min).
    const startedAt = at('2026-12-24T16:00:00Z');
    const endedAt = at('2026-12-24T18:00:00Z');
    const cost = computeSessionElectricityCost({
      periods: [flat, windowOf('23:30', '00:15')],
      startedAt,
      endedAt,
      energyWh: 12_000,
      timezone: 'Asia/Bangkok',
      readings: steady(startedAt, endedAt, 12_000),
    });
    // 4.5 kWh x 0.40 + 7.5 kWh x 0.10
    expect(cost).toEqual({ costCents: 255 });
  });

  it('splits the energy between two readings at the boundary, by time', () => {
    const cost = computeSessionElectricityCost({
      periods: [flat, windowOf('16:00', '21:00')],
      startedAt: at('2026-06-08T15:00:00Z'),
      endedAt: at('2026-06-08T17:00:00Z'),
      energyWh: 10_000,
      timezone: 'UTC',
      // 15:50 to 16:10 delivers 4 kWh: 2 before the boundary, 2 after.
      readings: [
        { at: at('2026-06-08T15:50:00Z'), energyWh: 1000 },
        { at: at('2026-06-08T16:10:00Z'), energyWh: 5000 },
      ],
    });
    // 3 kWh x 0.10 + 7 kWh x 0.40
    expect(cost).toEqual({ costCents: 310 });
  });

  it('adds the parts before it rounds, once', () => {
    // 3 x 0.4 cents: rounded one by one they would cost nothing.
    const cost = computeSessionElectricityCost({
      periods: [
        flat,
        windowOf('10:00', '11:00', '0.100001'),
        { ...windowOf('11:00', '12:00', '0.100002'), id: 3 },
      ],
      startedAt: at('2026-06-08T09:00:00Z'),
      endedAt: at('2026-06-08T12:00:00Z'),
      energyWh: 120,
      timezone: 'UTC',
      readings: steady(at('2026-06-08T09:00:00Z'), at('2026-06-08T12:00:00Z'), 120, 60),
    });
    expect(cost).toEqual({ costCents: 1 });
  });

  it('costs the same as before when one rate applies all the time', () => {
    const startedAt = at('2026-06-08T09:00:00Z');
    const endedAt = at('2026-06-08T11:00:00Z');
    expect(
      computeSessionElectricityCost({
        periods: [flat, windowOf('16:00', '21:00')],
        startedAt,
        endedAt,
        energyWh: 1234,
        timezone: 'UTC',
        readings: steady(startedAt, endedAt, 1234, 7),
      }),
    ).toEqual({ costCents: calculateElectricityCostCents(1234, '0.10') });
  });

  it('follows the wall clock when daylight saving starts and ends', () => {
    // New York, 2026-03-08: 02:00 to 03:00 does not exist. $0.40 from 01:30 to 03:30 is one hour.
    const spring = [at('2026-03-08T06:00:00Z'), at('2026-03-08T08:00:00Z')] as const;
    expect(
      computeSessionElectricityCost({
        periods: [flat, windowOf('01:30', '03:30')],
        startedAt: spring[0],
        endedAt: spring[1],
        energyWh: 2000,
        timezone: 'America/New_York',
        readings: steady(spring[0], spring[1], 2000),
      }),
    ).toEqual({ costCents: 50 });
    // 2026-11-01: 01:00 to 02:00 happens twice, so 01:00 to 02:00 is two hours.
    const autumn = [at('2026-11-01T04:00:00Z'), at('2026-11-01T08:00:00Z')] as const;
    expect(
      computeSessionElectricityCost({
        periods: [flat, windowOf('01:00', '02:00')],
        startedAt: autumn[0],
        endedAt: autumn[1],
        energyWh: 4000,
        timezone: 'America/New_York',
        readings: steady(autumn[0], autumn[1], 4000),
      }),
    ).toEqual({ costCents: 100 });
  });

  it('changes a date range and a weekday at midnight', () => {
    const july = period({
      id: 2,
      ratePerKwh: '0.40',
      restrictions: { dateRange: { startDate: '07-01', endDate: '07-31' } },
    });
    const startedAt = at('2026-06-30T23:00:00Z');
    const endedAt = at('2026-07-01T01:00:00Z');
    expect(
      computeSessionElectricityCost({
        periods: [flat, july],
        startedAt,
        endedAt,
        energyWh: 2000,
        timezone: 'UTC',
        readings: steady(startedAt, endedAt, 2000),
      }),
    ).toEqual({ costCents: 50 });
  });

  it('never lets a wrong high reading move energy, and ignores readings outside the session', () => {
    const cost = computeSessionElectricityCost({
      periods: [flat, windowOf('16:00', '21:00')],
      startedAt: at('2026-06-08T15:00:00Z'),
      endedAt: at('2026-06-08T17:00:00Z'),
      energyWh: 2000,
      timezone: 'UTC',
      readings: [
        { at: at('2026-06-08T14:00:00Z'), energyWh: 900 },
        { at: at('2026-06-08T15:30:00Z'), energyWh: 99_000 },
        { at: at('2026-06-08T16:00:00Z'), energyWh: 1000 },
        { at: at('2026-06-08T18:00:00Z'), energyWh: 9000 },
      ],
    });
    expect(cost).toEqual({ costCents: 50 });
  });

  it('gives no cost when energy flowed at a time without a rate, and a cost when none did', () => {
    const only = [windowOf('16:00', '21:00')];
    const base = {
      periods: only,
      startedAt: at('2026-06-08T15:00:00Z'),
      endedAt: at('2026-06-08T17:00:00Z'),
      energyWh: 2000,
      timezone: 'UTC',
    };
    expect(
      computeSessionElectricityCost({
        ...base,
        readings: [{ at: at('2026-06-08T16:00:00Z'), energyWh: 1000 }],
      }),
    ).toEqual({ costCents: null, reason: 'no_matching_period' });
    expect(
      computeSessionElectricityCost({
        ...base,
        readings: [{ at: at('2026-06-08T16:00:00Z'), energyWh: 0 }],
      }),
    ).toEqual({ costCents: 80 });
  });

  it('knows whether the rate changes during a session', () => {
    const periods = [flat, windowOf('16:00', '21:00')];
    const changes = (from: string, to: string) =>
      electricityRateChanges(periods, at(from), at(to), 'UTC');
    expect(changes('2026-06-08T10:00:00Z', '2026-06-08T15:59:00Z')).toBe(false);
    expect(changes('2026-06-08T15:00:00Z', '2026-06-08T16:01:00Z')).toBe(true);
    expect(changes('2026-06-08T10:00:00Z', '2026-06-09T10:00:00Z')).toBe(true);
    expect(
      electricityRateChanges([flat], at('2026-06-08T10:00:00Z'), at('2027-06-08T10:00:00Z')),
    ).toBe(false);
  });
});
