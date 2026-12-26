// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { dateTimeRangeError, endNotAfterStart } from '../date-time-range';

const t = ((key: string) => key) as unknown as TFunction;
const ZONE = 'Europe/Berlin';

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

  it('orders the window in its own zone, not the browser zone', () => {
    // The clock of Berlin skips 02:00 to 03:00 on this night: 02:30 is 03:30.
    expect(endNotAfterStart('2026-03-29T02:30', '2026-03-29T03:15', ZONE)).toBe(true);
    expect(endNotAfterStart('2026-03-29T02:30', '2026-03-29T03:15', 'UTC')).toBe(false);
  });
});
