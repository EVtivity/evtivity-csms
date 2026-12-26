// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { freeSpotRects, type SiteType } from '@evtivity/lib/site-layout';
import type { SiteRegion } from '@evtivity/lib/site-region';
import { lotOf, spotRect, type Box, type Lot } from '../site-layout-grid';
import { lotDimensions } from '../regions';
import {
  accessibleSpaceBoxes,
  curbPairStalls,
  stationStalls,
} from '@evtivity/lib/site-layout-generate';
import {
  chargingStalls,
  freeChargingStalls,
  stallMarkingStyle,
  type MarkedStation,
} from '../site-layout-stall-marking';

const SITE_TYPES: readonly SiteType[] = [
  'parking_lot',
  'office_retail',
  'curbside',
  'depot',
  'custom',
];

const deLot = (siteType: 'parking_lot' | 'office_retail' | 'curbside'): Lot =>
  lotOf(
    {
      siteType,
      spotsPerRow: 8,
      rows: 4,
      facingDeg: 0,
      chargers: 8,
      chargersLeft: 8,
      chargersRight: 8,
    },
    lotDimensions('de'),
  );

const box = (b: Box) => ({
  minX: Number(b.minX.toFixed(3)),
  maxX: Number(b.maxX.toFixed(3)),
  minZ: Number(b.minZ.toFixed(3)),
  maxZ: Number(b.maxZ.toFixed(3)),
});

describe('stall marking style', () => {
  it('fills German charging stalls on a private lot RAL 6018 green with the pictogram', () => {
    for (const siteType of ['parking_lot', 'office_retail', 'custom'] as const) {
      expect(stallMarkingStyle('de', siteType)).toEqual({
        fill: '#689A45',
        pictogram: { widthM: 1.2, heightM: 1 },
      });
    }
  });

  it('draws the pictogram only on a German street', () => {
    expect(stallMarkingStyle('de', 'curbside')).toEqual({
      fill: null,
      pictogram: { widthM: 1.2, heightM: 1 },
    });
  });

  it('marks no German depot bay', () => {
    expect(stallMarkingStyle('de', 'depot')).toBeNull();
  });

  it('marks nothing beyond the lines in the EU and the US', () => {
    for (const region of ['eu', 'us'] as const satisfies readonly SiteRegion[]) {
      for (const siteType of SITE_TYPES) expect(stallMarkingStyle(region, siteType)).toBeNull();
    }
  });
});

describe('charging stalls', () => {
  it('marks the stalls of each charger on a German parking lot, no ordinary stall', () => {
    const lot = deLot('parking_lot');
    const pair = { col: 2, row: 0 };
    const pairStalls = stationStalls(pair, lot, { pair: true, access: null });
    const single = { col: 5, row: 3 };
    const singleStalls = stationStalls(single, lot, { pair: false, access: null });
    const stations: MarkedStation[] = [
      { bay: pair, stalls: pairStalls?.stalls, shiftX: pairStalls?.shiftX },
      { bay: single, stalls: singleStalls?.stalls, shiftX: singleStalls?.shiftX },
      // A station off the layout (on the grass) has no stall.
      { bay: { col: 0, row: 9 } },
    ];
    const marks = chargingStalls(lot, stations);
    expect(marks.map(box)).toEqual(
      [{ col: 2, row: 0 }, { col: 3, row: 0 }, single].map((b) => box(spotRect(b, lot))),
    );
    // Read from the aisle: row 0 faces +z, the last row is turned.
    expect(marks.map((m) => m.turn)).toEqual([0, 0, Math.PI]);
  });

  it('marks a stall two chargers both list once', () => {
    const lot = deLot('parking_lot');
    const a = stationStalls({ col: 2, row: 0 }, lot, { pair: true, access: null });
    const b = stationStalls({ col: 3, row: 0 }, lot, { pair: true, access: null });
    const marks = chargingStalls(lot, [
      { bay: { col: 2, row: 0 }, stalls: a?.stalls, shiftX: a?.shiftX },
      { bay: { col: 3, row: 0 }, stalls: b?.stalls, shiftX: b?.shiftX },
    ]);
    expect(marks).toHaveLength(2);
  });

  it('marks the vehicle space of the accessible space and keeps its hatched aisle clear', () => {
    const lot = deLot('parking_lot');
    const access = { stall: { col: 0, row: 0 }, aisle: { col: 1, row: 0 } };
    const stalls = stationStalls(access.stall, lot, { pair: false, access });
    const marks = chargingStalls(lot, [
      { bay: access.stall, stalls: stalls?.stalls, shiftX: stalls?.shiftX },
    ]);
    const { vehicle, aisle } = accessibleSpaceBoxes(access, lot);
    expect(marks.map(box)).toEqual([box(vehicle)]);
    expect(marks[0]!.maxX).toBeLessThanOrEqual(aisle.minX + 1e-9);
  });

  it('marks the stalls of a German office or retail row', () => {
    const lot = deLot('office_retail');
    const s = stationStalls({ col: 1, row: 0 }, lot, { pair: false, access: null });
    const marks = chargingStalls(lot, [
      { bay: { col: 1, row: 0 }, stalls: s?.stalls, shiftX: s?.shiftX },
    ]);
    expect(marks.map(box)).toEqual([box(spotRect({ col: 1, row: 0 }, lot))]);
  });

  it('marks the parallel stalls of curb posts on a street', () => {
    const lot = deLot('curbside');
    const pairBay = { col: 2, row: 0 };
    const pair = curbPairStalls(pairBay, lot);
    const marks = chargingStalls(lot, [
      { bay: pairBay, stalls: pair?.stalls, shiftX: pair?.shiftX },
      // A one-port post serves its own spot.
      { bay: { col: 5, row: 1 } },
    ]);
    expect(marks.map(box)).toEqual(
      [
        { col: 2, row: 0 },
        { col: 3, row: 0 },
        { col: 5, row: 1 },
      ].map((b) => box(spotRect(b, lot))),
    );
    expect(marks.map((m) => m.turn)).toEqual([0, 0, Math.PI]);
  });

  it('leaves custom site and depot stations to their own frame', () => {
    const lot = deLot('parking_lot');
    const marks = chargingStalls(lot, [
      { bay: { col: 2, row: 0 }, free: { x: 0, z: 0, rotationDeg: 0 } },
    ]);
    expect(marks).toEqual([]);
  });
});

describe('custom site charging stalls', () => {
  it('marks car spots, never bus bays or truck lanes', () => {
    const cars = freeSpotRects(2, 'car');
    expect(freeChargingStalls(2, 'car').map(box)).toEqual(cars.map(box));
    expect(freeChargingStalls(2, 'car').every((m) => m.turn === 0)).toBe(true);
    expect(freeChargingStalls(2, 'bus_bay')).toEqual([]);
    expect(freeChargingStalls(1, 'truck_pull_through')).toEqual([]);
  });
});
