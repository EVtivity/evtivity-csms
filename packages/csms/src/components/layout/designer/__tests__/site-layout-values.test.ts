// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { LayoutStationKind, SiteLayoutSettings } from '@evtivity/lib/site-layout';
import {
  COUNT_FIELDS,
  layoutValueRefusal,
  nextFacing,
  withLayoutValue,
} from '../site-layout-values';

const kind = (over: Partial<LayoutStationKind> = {}): LayoutStationKind => ({
  charging: 'ac',
  depot: null,
  ports: 1,
  ...over,
});
/** `n` chargers with one EVSE each. */
const single = (n: number): LayoutStationKind[] => Array.from({ length: n }, () => kind());
/** An AC charger with two EVSEs: a spot pair on a lot, two spots along a curb. */
const twoPort = kind({ ports: 2 });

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
    expect(layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 0 }, single(0))).toEqual({
      reason: 'range',
      min: 1,
      max: 100,
    });
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 101 }, single(0))?.reason,
    ).toBe('range');
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 2.5 }, single(0))?.reason,
    ).toBe('range');
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'rows', value: 4 }, single(0)),
    ).toBeNull();
  });

  it('refuses fewer spots than stations, and keeps a change that does not shrink them', () => {
    // Lot Edge: 2 charging rows of 12 = 24 spots.
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'spotsPerRow', value: 6 }, single(11)),
    ).toBeNull();
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'spotsPerRow', value: 5 }, single(11)),
    ).toEqual({
      reason: 'capacity',
      spots: 10,
      stations: 11,
      needed: 11,
    });
    // Already too small: growing it is allowed.
    const small = { ...lot, spotsPerRow: 4 };
    expect(
      layoutValueRefusal('parking_lot', small, { field: 'spotsPerRow', value: 5 }, single(11)),
    ).toBeNull();
    // Islands to Lot Edge drops the inner row: 36 to 24 spots.
    const islands = { ...lot, chargerPlacement: 'islands' as const };
    expect(
      layoutValueRefusal(
        'parking_lot',
        islands,
        { field: 'chargerPlacement', value: 'lot_edge' },
        single(30),
      ),
    ).toMatchObject({ reason: 'capacity', spots: 24 });
  });

  it('counts the spots a charger takes, side by side, not the chargers', () => {
    const street = (left: number, right: number) => ({
      ...lot,
      siteType: 'curbside' as const,
      chargersLeft: left,
      chargersRight: right,
    });
    const refused = (left: number, right: number, change: Parameters<typeof withLayoutValue>[1]) =>
      layoutValueRefusal('curbside', street(left, right), change, [twoPort, twoPort]);
    // Two chargers with two EVSEs need four spots: two along one curb hold one of them.
    expect(refused(1, 2, { field: 'chargersLeft', value: 0 })).toEqual({
      reason: 'capacity',
      spots: 2,
      stations: 2,
      needed: 4,
    });
    expect(refused(1, 4, { field: 'chargersLeft', value: 0 })).toBeNull();
    // Four spots, but the single one at the left curb holds no charger for two.
    expect(refused(2, 3, { field: 'chargersLeft', value: 1 })).toMatchObject({
      spots: 4,
      needed: 4,
    });
    expect(refused(2, 3, { field: 'chargersRight', value: 2 })).toBeNull();
    // The same on a lot, where such a charger takes a pair of spots.
    const pairs = { ...lot, rows: 1, spotsPerRow: 5 };
    const fewer = { field: 'spotsPerRow' as const, value: 3 };
    expect(layoutValueRefusal('parking_lot', pairs, fewer, [twoPort, twoPort])).toMatchObject({
      needed: 4,
    });
    expect(layoutValueRefusal('parking_lot', pairs, fewer, [twoPort, kind()])).toBeNull();
  });

  it('counts bus bays and truck lanes by what stands in them, an AC charger in none', () => {
    const depot = { ...lot, siteType: 'depot' as const, busBays: 3, truckLanes: 1 };
    const dualOutletBus = kind({ charging: 'dc', depot: 'bus', ports: 2 });
    const truck = kind({ charging: 'dc', depot: 'truck' });
    const bays = (value: number) =>
      layoutValueRefusal('depot', depot, { field: 'busBays', value }, [
        dualOutletBus,
        truck,
        ...single(5),
      ]);
    expect(bays(2)).toBeNull();
    expect(bays(1)).toEqual({ reason: 'capacity', spots: 2, stations: 2, needed: 3 });
  });

  it('refuses an empty street and an empty depot', () => {
    const street = { ...lot, siteType: 'curbside' as const, chargersLeft: 1, chargersRight: 0 };
    expect(
      layoutValueRefusal('curbside', street, { field: 'chargersLeft', value: 0 }, single(0)),
    ).toEqual({
      reason: 'pairEmpty',
      type: 'curbside',
    });
    const depot = { ...lot, siteType: 'depot' as const, busBays: 0, truckLanes: 1 };
    expect(
      layoutValueRefusal('depot', depot, { field: 'truckLanes', value: 0 }, single(0)),
    ).toEqual({
      reason: 'pairEmpty',
      type: 'depot',
    });
    expect(
      layoutValueRefusal('depot', depot, { field: 'busBays', value: 1 }, single(0)),
    ).toBeNull();
  });

  it('never refuses a turn or a mounting', () => {
    expect(
      layoutValueRefusal('parking_lot', lot, { field: 'facingDeg', value: 90 }, single(99)),
    ).toBeNull();
    const office = { ...lot, siteType: 'office_retail' as const, chargers: 4 };
    expect(
      layoutValueRefusal('office_retail', office, { field: 'mounting', value: 'stall' }, single(4)),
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
    expect(withLayoutValue(undefined, { field: 'rows', value: 4 }, lot)).toEqual({ rows: 4 });
    expect(withLayoutValue({ rows: 4 }, { field: 'mounting', value: 'stall' }, lot)).toEqual({
      rows: 4,
      mounting: 'stall',
    });
  });

  it('keeps the other side of a street or a depot as it is shown', () => {
    const shown = { ...lot, chargersLeft: 2, chargersRight: 2, busBays: 3, truckLanes: 1 };
    expect(withLayoutValue(undefined, { field: 'chargersRight', value: 3 }, shown)).toEqual({
      chargersLeft: 2,
      chargersRight: 3,
    });
    expect(withLayoutValue({ facingDeg: 90 }, { field: 'busBays', value: 4 }, shown)).toEqual({
      facingDeg: 90,
      busBays: 4,
      truckLanes: 1,
    });
  });
});
