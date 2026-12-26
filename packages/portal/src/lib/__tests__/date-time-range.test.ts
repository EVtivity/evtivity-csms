// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  dateTimeRangeError,
  endNotAfterStart,
  inFiveMinutes,
  oneHourAfter,
} from '../date-time-range';

const t = ((key: string) => key) as unknown as TFunction;

const ZONE = 'America/Chicago';

describe('date-time window order', () => {
  it('flags an end at or before the start', () => {
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T09:59', ZONE)).toBe(true);
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T10:00', ZONE)).toBe(true);
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T10:01', ZONE)).toBe(false);
  });

  it('leaves an empty or unreadable end to the screen', () => {
    expect(endNotAfterStart('', '2026-11-02T10:00', ZONE)).toBe(false);
    expect(endNotAfterStart('2026-11-02T10:00', '', ZONE)).toBe(false);
    expect(endNotAfterStart('bad', '2026-11-02T10:00', ZONE)).toBe(false);
  });

  it('returns the translated error only for a wrong order', () => {
    expect(dateTimeRangeError('2026-11-02T10:00', '2026-11-01T10:00', ZONE, t)).toBe(
      'validation.endAfterStart',
    );
    expect(dateTimeRangeError('2026-11-02T10:00', '2026-11-03T10:00', ZONE, t)).toBeUndefined();
  });

  it('fills one hour after a start ', () => {
    expect(oneHourAfter('2026-11-02T23:30', ZONE)).toBe('2026-11-03T00:30');
    expect(oneHourAfter('', ZONE)).toBe('');
    expect(oneHourAfter('bad', ZONE)).toBe('');
  });

  it('starts in five minutes on the clock of the site, on a 5-minute step', () => {
    const now = Date.parse('2026-12-24T08:02:30Z');
    expect(inFiveMinutes(now, 'America/Chicago')).toBe('2026-12-24T02:10');
    expect(inFiveMinutes(now, 'Asia/Kolkata')).toBe('2026-12-24T13:40');
  });

  it('keeps an hour of real time where the clock goes back', () => {
    // 1:30 happens twice on 2026-11-01 in Chicago: the end is the first time after it that
    // the field can name.
    expect(oneHourAfter('2026-11-01T01:30', ZONE)).toBe('2026-11-01T02:00');
    expect(oneHourAfter('2026-11-01T00:30', ZONE)).toBe('2026-11-01T01:30');
  });
});
