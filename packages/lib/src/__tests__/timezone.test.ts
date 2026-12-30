// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import {
  addZonedDays,
  formatDateTime,
  formatDate,
  formatRelativeTime,
  isValidTimezone,
  fromZonedInput,
  toZonedInput,
  zonedDay,
  zonedDayEnd,
  zonedDayStart,
  zonedDayRange,
} from '../timezone.js';

describe('formatDateTime', () => {
  it('converts UTC to America/New_York (winter, UTC-5)', () => {
    const result = formatDateTime('2025-01-15T17:30:00Z', 'America/New_York');
    expect(result).toContain('12:30:00');
    expect(result).toContain('Jan 15, 2025');
  });

  it('converts UTC to America/Los_Angeles (winter, UTC-8)', () => {
    const result = formatDateTime('2025-01-15T17:30:00Z', 'America/Los_Angeles');
    expect(result).toContain('9:30:00');
    expect(result).toContain('Jan 15, 2025');
  });

  it('handles DST (America/New_York summer, UTC-4)', () => {
    const result = formatDateTime('2025-07-15T17:30:00Z', 'America/New_York');
    expect(result).toContain('1:30:00');
    expect(result).toContain('Jul 15, 2025');
  });

  it('formats in UTC timezone', () => {
    const result = formatDateTime('2025-01-15T17:30:00Z', 'UTC');
    expect(result).toContain('5:30:00');
    expect(result).toContain('Jan 15, 2025');
  });

  it('accepts a Date object', () => {
    const date = new Date('2025-01-15T17:30:00Z');
    const result = formatDateTime(date, 'America/New_York');
    expect(result).toContain('12:30:00');
    expect(result).toContain('Jan 15, 2025');
  });

  it('accepts custom format options', () => {
    const result = formatDateTime('2025-01-15T17:30:00Z', 'UTC', { month: 'long' });
    expect(result).toContain('January');
    expect(result).toContain('5:30:00');
  });

  it('formats in the locale (de)', () => {
    const result = formatDateTime('2025-01-15T08:04:09Z', 'Europe/Berlin', undefined, 'de');
    expect(result).toBe('15.01.2025, 09:04:09');
  });

  it('uses dateStyle and timeStyle options as given', () => {
    const options = { dateStyle: 'medium', timeStyle: 'short' } as const;
    expect(formatDateTime('2025-01-15T08:04:09Z', 'Europe/Berlin', options, 'de')).toBe(
      '15.01.2025, 09:04',
    );
    expect(formatDateTime('2025-01-15T08:04:09Z', 'Europe/Berlin', options, 'en')).toMatch(
      /^Jan 15, 2025, 9:04\sAM$/,
    );
  });

  it('falls back to en-US for an invalid locale', () => {
    const result = formatDateTime('2025-01-15T17:30:00Z', 'UTC', undefined, 'not a locale');
    expect(result).toContain('Jan 15, 2025');
  });

  it('handles midnight boundary', () => {
    const result = formatDateTime('2025-01-16T05:00:00Z', 'America/New_York');
    expect(result).toContain('12:00:00');
    expect(result).toContain('Jan 16, 2025');
  });
});

describe('formatDate', () => {
  it('handles cross-day boundary (3 AM UTC Jan 16 = Jan 15 in New York)', () => {
    const result = formatDate('2025-01-16T03:00:00Z', 'America/New_York');
    expect(result).toBe('Jan 15, 2025');
  });

  it('shows correct day in UTC', () => {
    const result = formatDate('2025-01-16T03:00:00Z', 'UTC');
    expect(result).toBe('Jan 16, 2025');
  });

  it('accepts a Date object', () => {
    const date = new Date('2025-01-16T03:00:00Z');
    const result = formatDate(date, 'America/New_York');
    expect(result).toBe('Jan 15, 2025');
  });

  it('formats in the locale (de)', () => {
    expect(formatDate('2025-01-16T03:00:00Z', 'UTC', undefined, 'de')).toBe('16.01.2025');
  });

  it('accepts custom format options', () => {
    const result = formatDate('2025-01-15T17:30:00Z', 'UTC', { month: 'long' });
    expect(result).toContain('January');
  });
});

describe('formatRelativeTime', () => {
  it('shows seconds for less than a minute', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const thirtySecsAgo = new Date(now - 30_000);
    const result = formatRelativeTime(thirtySecsAgo, 'UTC');
    expect(result).toBe('30s ago');
    vi.restoreAllMocks();
  });

  it('shows minutes for less than an hour', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const fiveMinAgo = new Date(now - 5 * 60_000);
    const result = formatRelativeTime(fiveMinAgo, 'UTC');
    expect(result).toBe('5m ago');
    vi.restoreAllMocks();
  });

  it('shows hours for less than a day', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const threeHrsAgo = new Date(now - 3 * 3600_000);
    const result = formatRelativeTime(threeHrsAgo, 'UTC');
    expect(result).toBe('3h ago');
    vi.restoreAllMocks();
  });

  it('falls back to full date/time for 24+ hours', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const twoDaysAgo = new Date(now - 48 * 3600_000);
    const result = formatRelativeTime(twoDaysAgo, 'UTC');
    expect(result).not.toContain('ago');
    expect(result).toMatch(/\d{4}/);
    vi.restoreAllMocks();
  });

  it('falls back to full date/time for exactly 24 hours', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const oneDayAgo = new Date(now - 24 * 3600_000);
    const result = formatRelativeTime(oneDayAgo, 'UTC');
    expect(result).not.toContain('ago');
    expect(result).toMatch(/\d{4}/);
    vi.restoreAllMocks();
  });

  it('falls back to full date/time for string timestamp older than 24 hours', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const threeDaysAgo = new Date(now - 72 * 3600_000).toISOString();
    const result = formatRelativeTime(threeDaysAgo, 'America/New_York');
    expect(result).not.toContain('ago');
    expect(result).toMatch(/\d{4}/);
    vi.restoreAllMocks();
  });

  it('accepts a string timestamp', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const tenSecsAgo = new Date(now - 10_000).toISOString();
    const result = formatRelativeTime(tenSecsAgo, 'UTC');
    expect(result).toBe('10s ago');
    vi.restoreAllMocks();
  });

  it('shows 0s ago for current time', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const result = formatRelativeTime(new Date(now), 'UTC');
    expect(result).toBe('0s ago');
    vi.restoreAllMocks();
  });
});

describe('formatRelativeTime with locale', () => {
  it('formats relative time in the locale (de)', () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    // Short, not narrow: "vor 14 m" reads as metres. The labels differ between ICU versions, so compare against the runtime's own output.
    const de = new Intl.RelativeTimeFormat('de', { style: 'short' });
    expect(formatRelativeTime(new Date(now - 30_000), 'UTC', 'de')).toBe(de.format(-30, 'second'));
    expect(formatRelativeTime(new Date(now - 14 * 60_000), 'UTC', 'de')).toBe('vor 14 Min.');
    expect(formatRelativeTime(new Date(now - 14 * 60_000), 'UTC', 'en')).toBe('14m ago');
    expect(formatRelativeTime(new Date(now - 3 * 3600_000), 'UTC', 'de')).toBe(
      de.format(-3, 'hour'),
    );
    vi.restoreAllMocks();
  });

  it('falls back to date and time in the locale (de)', () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2025-01-17T12:00:00Z').getTime());
    expect(formatRelativeTime('2025-01-15T08:04:09Z', 'UTC', 'de')).toBe('15.01.2025, 08:04:09');
    vi.restoreAllMocks();
  });
});

describe('isValidTimezone', () => {
  it('returns true for valid IANA timezone names', () => {
    expect(isValidTimezone('America/New_York')).toBe(true);
    expect(isValidTimezone('America/Los_Angeles')).toBe(true);
    expect(isValidTimezone('America/Chicago')).toBe(true);
    expect(isValidTimezone('UTC')).toBe(true);
    expect(isValidTimezone('Europe/London')).toBe(true);
  });

  it('returns false for invalid timezone strings', () => {
    expect(isValidTimezone('Invalid/Timezone')).toBe(false);
    expect(isValidTimezone('')).toBe(false);
    expect(isValidTimezone('foobar')).toBe(false);
  });

  it('returns false for non-standard timezone strings', () => {
    expect(isValidTimezone('US/Bogus')).toBe(false);
    expect(isValidTimezone('America/Nowhere')).toBe(false);
  });
});

describe('date-time field values in a timezone', () => {
  const iso = (value: string, zone: string, original?: string): string =>
    fromZonedInput(value, zone, original).toISOString();

  it('reads and writes the wall clock of zones east and west of UTC', () => {
    for (const [zone, wall] of [
      ['America/Los_Angeles', '2026-07-01T02:15'],
      ['Europe/Berlin', '2026-07-01T11:15'],
      ['Asia/Kolkata', '2026-07-01T14:45'],
      ['Pacific/Auckland', '2026-07-01T21:15'],
    ] as const) {
      expect(toZonedInput('2026-07-01T09:15:42.123Z', zone)).toBe(wall);
      expect(iso(wall, zone)).toBe('2026-07-01T09:15:00.000Z');
    }
    expect(toZonedInput('2026-07-01T09:15:42Z', 'UTC', { seconds: true })).toBe(
      '2026-07-01T09:15:42',
    );
    expect(iso('2026-07-01T09:15:42', 'UTC')).toBe('2026-07-01T09:15:42.000Z');
  });

  it('moves a time the clock skips forward by the skipped hour', () => {
    expect(iso('2026-03-29T02:30', 'Europe/Berlin')).toBe('2026-03-29T01:30:00.000Z');
    expect(iso('2026-03-08T02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
  });

  it('reads a repeated time as its first occurrence, either side of the change exactly', () => {
    expect(iso('2026-10-25T02:30', 'Europe/Berlin')).toBe('2026-10-25T00:30:00.000Z');
    expect(iso('2026-11-01T01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    expect(iso('2026-10-25T03:00', 'Europe/Berlin')).toBe('2026-10-25T02:00:00.000Z');
    expect(iso('2026-10-25T01:59', 'Europe/Berlin')).toBe('2026-10-24T23:59:00.000Z');
  });

  it('keeps the original instant while the field still shows it', () => {
    // The second 02:30 of the night the clock goes back, with its seconds.
    const original = '2026-10-25T01:30:42.500Z';
    const shown = toZonedInput(original, 'Europe/Berlin');
    expect(shown).toBe('2026-10-25T02:30');
    expect(iso(shown, 'Europe/Berlin', original)).toBe(original);
    expect(iso('2026-10-25T02:31', 'Europe/Berlin', original)).toBe('2026-10-25T00:31:00.000Z');
  });

  it('has no value for no instant and no instant for a value that is not a date-time', () => {
    expect(toZonedInput(null, 'UTC')).toBe('');
    expect(toZonedInput('later', 'UTC')).toBe('');
    expect(Number.isNaN(fromZonedInput('', 'UTC').getTime())).toBe(true);
    expect(Number.isNaN(fromZonedInput('soon', 'UTC').getTime())).toBe(true);
  });

  it('bounds a calendar day in the timezone, daylight saving days included', () => {
    expect(zonedDay(new Date('2026-07-01T03:00:00Z'), 'America/New_York')).toBe('2026-06-30');
    expect(zonedDay(new Date('2026-07-01T23:00:00Z'), 'Europe/Berlin')).toBe('2026-07-02');
    expect(zonedDayStart('2026-10-25', 'Europe/Berlin').toISOString()).toBe(
      '2026-10-24T22:00:00.000Z',
    );
    expect(zonedDayEnd('2026-10-25', 'Europe/Berlin').toISOString()).toBe(
      '2026-10-25T22:59:59.999Z',
    );
    // Beirut starts daylight saving at midnight: the day begins at 01:00.
    expect(toZonedInput(zonedDayStart('2026-03-29', 'Asia/Beirut'), 'Asia/Beirut')).toBe(
      '2026-03-29T01:00',
    );
    expect(Number.isNaN(zonedDayEnd('x', 'UTC').getTime())).toBe(true);
  });
});

describe('zonedDayRange', () => {
  const range = (first: string, last: string, zone: string): string[] => {
    const { startsAt, endsAt } = zonedDayRange(first, last, zone);
    return [startsAt.toISOString(), endsAt.toISOString()];
  };

  it('covers whole days west and east of UTC, over a month end', () => {
    expect(range('2026-12-24', '2026-12-24', 'America/New_York')).toEqual([
      '2026-12-24T05:00:00.000Z',
      '2026-12-25T05:00:00.000Z',
    ]);
    expect(range('2026-11-30', '2026-12-31', 'Pacific/Auckland')).toEqual([
      '2026-11-29T11:00:00.000Z',
      '2026-12-31T11:00:00.000Z',
    ]);
  });

  it('follows daylight saving: a 23 hour and a 25 hour day', () => {
    expect(range('2026-03-29', '2026-03-29', 'Europe/Berlin')).toEqual([
      '2026-03-28T23:00:00.000Z',
      '2026-03-29T22:00:00.000Z',
    ]);
    expect(range('2026-10-25', '2026-10-25', 'Europe/Berlin')).toEqual([
      '2026-10-24T22:00:00.000Z',
      '2026-10-25T23:00:00.000Z',
    ]);
  });

  it('uses UTC for an unknown timezone and refuses a day that does not exist', () => {
    expect(range('2026-01-31', '2026-01-31', 'Mars/Base')).toEqual([
      '2026-01-31T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z',
    ]);
    expect(() => zonedDayRange('2026-02-30', '2026-03-01', 'UTC')).toThrow(RangeError);
  });
});

describe('addZonedDays', () => {
  it('keeps the local time over a daylight saving change', () => {
    // 00:30 in Berlin on 15 October; 30 days later it is winter time.
    expect(addZonedDays(new Date('2026-10-14T22:30:00Z'), 30, 'Europe/Berlin').toISOString()).toBe(
      '2026-11-13T23:30:00.000Z',
    );
    expect(addZonedDays(new Date('2026-03-01T12:00:00Z'), 30, 'UTC').toISOString()).toBe(
      '2026-03-31T12:00:00.000Z',
    );
  });
});
