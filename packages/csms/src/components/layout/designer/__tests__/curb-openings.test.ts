// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The curb is open where a lane crosses it, and nowhere else.

import { describe, expect, it, vi } from 'vitest';
import type { DesignElement, ElementOf, Point } from '@evtivity/lib/site-layout-design';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import { openedCurb } from '../curb-openings';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const curb = (points: Point[]) =>
  ({
    id: 'c',
    kind: 'curb',
    v: 1,
    geometry: { type: 'polyline', points, widthM: 0.15 },
  }) as ElementOf<'curb'>;
const lane = (points: Point[]) =>
  ({
    id: 'l',
    kind: 'lane',
    v: 1,
    oneWay: false,
    geometry: { type: 'polyline', points, widthM: 6 },
  }) as DesignElement;
const square = curb([
  { x: 0, z: 0 },
  { x: 20, z: 0 },
  { x: 20, z: 20 },
  { x: 0, z: 20 },
  { x: 0, z: 0 },
]);
const lengthOf = (lines: Point[][]): number =>
  lines.reduce(
    (sum, l) =>
      sum +
      l.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - (l[i]?.x ?? 0), p.z - (l[i]?.z ?? 0)), 0),
    0,
  );

describe('openedCurb', () => {
  it('opens as wide as the lane that crosses', () => {
    for (const ends of [
      [-6, 6],
      [6, -6],
    ]) {
      const out = openedCurb(square, [lane(ends.map((z) => ({ x: 10, z })))]);
      expect(out).toHaveLength(2);
      expect(out[0]).toEqual([
        { x: 0, z: 0 },
        { x: 7, z: 0 },
      ]);
      expect(out[1]?.[0]).toEqual({ x: 13, z: 0 });
      expect(lengthOf(out)).toBeCloseTo(80 - 6);
    }
  });

  it('opens at a corner and for two lanes', () => {
    const out = openedCurb(square, [
      lane([
        { x: 20, z: -6 },
        { x: 20, z: 6 },
      ]),
      lane([
        { x: 10, z: 14 },
        { x: 10, z: 26 },
      ]),
    ]);
    expect(lengthOf(out)).toBeCloseTo(80 - 3 - 6 - 6);
  });

  it('stays whole without one, and on every drawn layout', () => {
    expect(openedCurb(square, [])).toEqual([square.geometry.points]);
    for (const site of Object.values(SITES)) {
      for (const f of layoutForType(site, site.ownType).floors) {
        for (const e of f.elements) {
          if (e.kind === 'curb') expect(openedCurb(e, f.elements)).toEqual([e.geometry.points]);
        }
      }
    }
  });
});
