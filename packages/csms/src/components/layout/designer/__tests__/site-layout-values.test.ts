// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { SiteLayoutSettings } from '@evtivity/lib/site-layout';
import {
  COUNT_FIELDS,
  layoutValueRefusal,
  nextFacing,
  withLayoutValue,
} from '../site-layout-values';

const lot: SiteLayoutSettings = {
  siteType: 'parking_lot',
  spotsPerRow: 12,
  rows: 3,
  facingDeg: 0,
  chargerPlacement: 'lot_edge',
  transformers: [],
};

describe('layoutValueRefusal', () => {
  it('refuses a count out of range or not whole', () => {
    expect(layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 0 }, 0)).toEqual({
      reason: 'range',
      min: 1,
      max: 100,
    });
    expect(layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 101 }, 0)?.reason).toBe(
      'range',
    );
    expect(layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 2.5 }, 0)?.reason).toBe(
      'range',
    );
    expect(layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 4 }, 0)).toBeNull();
  });

  it('refuses fewer spots than stations, and keeps a change that does not shrink them', () => {
    // Lot Edge: 2 charging rows of 12 = 24 spots.
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'spotsPerRow', value: 6 }, 11),
    ).toBeNull();
    expect(layoutValueRefusal('parking_lot', lot, { field: 'spotsPerRow', value: 5 }, 11)).toEqual({
      reason: 'capacity',
      spots: 10,
      stations: 11,
    });
    // Already too small: growing it is allowed.
    const small = { ...lot, spotsPerRow: 4 };
    expect(
      layoutValueRefusal('parking_lot', small, { field: 'spotsPerRow', value: 5 }, 11),
    ).toBeNull();
    // Islands to Lot Edge drops the inner row: 36 to 24 spots.
    const islands = { ...lot, chargerPlacement: 'islands' as const };
    expect(
      layoutValueRefusal(
        'parking_lot',
        islands,
        { field: 'chargerPlacement', value: 'lot_edge' },
        30,
      ),
    ).toMatchObject({ reason: 'capacity', spots: 24 });
  });

  it('refuses an empty street and an empty depot', () => {
    const street = { ...lot, siteType: 'curbside' as const, chargersLeft: 1, chargersRight: 0 };
    expect(layoutValueRefusal('curbside', street, { field: 'chargersLeft', value: 0 }, 0)).toEqual({
      reason: 'pairEmpty',
      type: 'curbside',
    });
    const depot = { ...lot, siteType: 'depot' as const, busBays: 0, truckLanes: 1 };
    expect(layoutValueRefusal('depot', depot, { field: 'truckLanes', value: 0 }, 0)).toEqual({
      reason: 'pairEmpty',
      type: 'depot',
    });
    expect(layoutValueRefusal('depot', depot, { field: 'busBays', value: 1 }, 0)).toBeNull();
  });

  it('never refuses a turn or a mounting', () => {
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'facingDeg', value: 90 }, 99),
    ).toBeNull();
    const office = { ...lot, siteType: 'office_retail' as const, chargers: 4 };
    expect(
      layoutValueRefusal('office_retail', office, { field: 'mounting', value: 'stall' }, 4),
    ).toBeNull();
  });
});

describe('the bar controls', () => {
  it('shows the counts of the removed Site Settings panel per site type', () => {
    expect(COUNT_FIELDS).toEqual({
      parking_lot: ['spotsPerRow', 'rows'],
      office_retail: ['chargers'],
      curbside: ['chargersLeft', 'chargersRight'],
      depot: ['busBays', 'truckLanes'],
      custom: [],
    });
  });

  it('turns a quarter turn clockwise and round', () => {
    expect(nextFacing(0)).toBe(90);
    expect(nextFacing(90)).toBe(180);
    expect(nextFacing(270)).toBe(0);
  });

  it('sets one value and keeps the others', () => {
    expect(withLayoutValue(undefined, { field: 'rows', value: 4 })).toEqual({ rows: 4 });
    expect(withLayoutValue({ rows: 4 }, { field: 'mounting', value: 'stall' })).toEqual({
      rows: 4,
      mounting: 'stall',
    });
  });
});
