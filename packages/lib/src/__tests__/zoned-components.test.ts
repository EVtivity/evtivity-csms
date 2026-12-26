// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getZonedComponents } from '../time-window.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getZonedComponents', () => {
  it('makes one formatter per zone and never mixes zones or instants', () => {
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    const at = (time: string): Date => new Date(`2026-07-04T${time}:00Z`);
    for (let i = 0; i < 3; i++) {
      expect(getZonedComponents(at('22:30'), 'Asia/Tokyo')).toMatchObject({
        hour: 7,
        dayOfWeek: 0,
        isoDate: '2026-07-05',
      });
      expect(getZonedComponents(at('22:30'), 'America/Denver')).toMatchObject({
        hour: 16,
        dayOfWeek: 6,
        isoDate: '2026-07-04',
      });
      expect(getZonedComponents(at('23:45'), 'America/Denver')).toMatchObject({ minute: 45 });
    }
    expect(made).toHaveBeenCalledTimes(2);
  });

  it('keeps answering for more zones than it keeps', () => {
    const zones = Intl.supportedValuesOf('timeZone').slice(0, 150);
    const at = new Date('2026-07-04T12:00:00Z');
    const read = () => zones.map((zone) => getZonedComponents(at, zone));
    expect(read()).toEqual(read());
    expect(() => getZonedComponents(at, 'Not/AZone')).toThrow(RangeError);
  });
});
