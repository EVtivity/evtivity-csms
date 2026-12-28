// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { minutesBetween, minutesText, runningText } from '../duration-text.js';

describe('duration texts', () => {
  it.each([
    ['en', '45m', '1h 5m', '4m 12s'],
    ['de', '45 Min.', '1 Std. 5 Min.', '4 Min. 12 Sek.'],
    ['es', '45 min', '1 h 5 min', '4 min 12 s'],
    ['zh', '45分钟', '1小时5分钟', '4分钟12秒'],
    ['zh-TW', '45分鐘', '1小時5分鐘', '4分鐘12秒'],
    ['de-AT', '45 Min.', '1 Std. 5 Min.', '4 Min. 12 Sek.'],
    ['fr', '45m', '1h 5m', '4m 12s'],
  ])('writes %s', (language, minutes, hours, running) => {
    expect(minutesText(45, language)).toBe(minutes);
    expect(minutesText(65, language)).toBe(hours);
    expect(runningText(252.9, language)).toBe(running);
    expect(runningText(3900, language)).toBe(hours);
  });

  it('keeps the zero minutes of a full hour', () => {
    expect(minutesText(60, 'en')).toBe('1h 0m');
    expect(minutesText(0, 'en')).toBe('0m');
  });

  it('counts to the nearest minute, and nothing without a start and an end after it', () => {
    expect(minutesBetween('2026-01-01T00:00:00Z', '2026-01-01T00:04:31Z')).toBe(5);
    expect(minutesBetween(null, '2026-01-01T00:04:31Z')).toBeNull();
    expect(minutesBetween('2026-01-01T00:00:00Z', undefined)).toBeNull();
    expect(minutesBetween('2026-01-01T00:01:00Z', '2026-01-01T00:00:00Z')).toBeNull();
    expect(minutesBetween('no date', '2026-01-01T00:00:00Z')).toBeNull();
  });
});
