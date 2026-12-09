// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  SESSIONS_AT_ONCE_MAX,
  isSessionsAtOnceValue,
  sessionsAtOnce,
} from '../sessions-at-once.js';

describe('sessionsAtOnce', () => {
  it('is 1 for a prepaid card whatever its value or the company limit', () => {
    expect(sessionsAtOnce({ prepaid: true, limit: 5 }, 3)).toBe(1);
    expect(sessionsAtOnce({ prepaid: true, limit: null }, 3)).toBe(1);
  });

  it('takes the card value first', () => {
    expect(sessionsAtOnce({ prepaid: false, limit: 4 }, 2)).toBe(4);
    expect(sessionsAtOnce({ prepaid: false, limit: 1 }, 5)).toBe(1);
  });

  it('falls back to the company limit, then 1', () => {
    expect(sessionsAtOnce({ prepaid: false, limit: null }, 2)).toBe(2);
    expect(sessionsAtOnce({ prepaid: false, limit: null }, null)).toBe(1);
  });

  it('clamps to 1..100 and drops a fraction', () => {
    expect(SESSIONS_AT_ONCE_MAX).toBe(100);
    expect(sessionsAtOnce({ prepaid: false, limit: 0 }, null)).toBe(1);
    expect(sessionsAtOnce({ prepaid: false, limit: -3 }, null)).toBe(1);
    expect(sessionsAtOnce({ prepaid: false, limit: 500 }, null)).toBe(100);
    expect(sessionsAtOnce({ prepaid: false, limit: null }, 500)).toBe(100);
    expect(sessionsAtOnce({ prepaid: false, limit: 2.9 }, null)).toBe(2);
  });

  it('reads a value that is not a finite number as 1', () => {
    expect(sessionsAtOnce({ prepaid: false, limit: Number.NaN }, null)).toBe(1);
    expect(sessionsAtOnce({ prepaid: false, limit: null }, Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe('isSessionsAtOnceValue', () => {
  it('accepts whole numbers from 1 to 100 only', () => {
    for (const ok of [1, 2, 100]) expect(isSessionsAtOnceValue(ok)).toBe(true);
    for (const bad of [0, 101, 1.5, -1, '2', null, undefined, true, Number.NaN]) {
      expect(isSessionsAtOnceValue(bad)).toBe(false);
    }
  });
});
