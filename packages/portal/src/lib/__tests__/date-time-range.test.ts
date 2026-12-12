// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  dateTimeRangeError,
  endNotAfterStart,
  formatDateTimeLocal,
  oneHourAfter,
} from '../date-time-range';

const t = ((key: string) => key) as unknown as TFunction;

describe('date-time window order', () => {
  it('flags an end at or before the start', () => {
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T09:59')).toBe(true);
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T10:00')).toBe(true);
    expect(endNotAfterStart('2026-11-02T10:00', '2026-11-02T10:01')).toBe(false);
  });

  it('leaves an empty or unreadable end to the screen', () => {
    expect(endNotAfterStart('', '2026-11-02T10:00')).toBe(false);
    expect(endNotAfterStart('2026-11-02T10:00', '')).toBe(false);
    expect(endNotAfterStart('bad', '2026-11-02T10:00')).toBe(false);
  });

  it('returns the translated error only for a wrong order', () => {
    expect(dateTimeRangeError('2026-11-02T10:00', '2026-11-01T10:00', t)).toBe(
      'validation.endAfterStart',
    );
    expect(dateTimeRangeError('2026-11-02T10:00', '2026-11-03T10:00', t)).toBeUndefined();
  });

  it('fills one hour after a start in local time', () => {
    expect(formatDateTimeLocal(new Date(2026, 10, 2, 9, 5))).toBe('2026-11-02T09:05');
    expect(oneHourAfter('2026-11-02T23:30')).toBe('2026-11-03T00:30');
    expect(oneHourAfter('')).toBe('');
    expect(oneHourAfter('bad')).toBe('');
  });
});
