// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A building stays a rectangle: a typed length moves one whole side, a dragged
// corner both sides that meet there. Only areas have free corners.

import { describe, expect, it } from 'vitest';
import type { DesignElement, Point } from '@evtivity/lib/site-layout-design';
import {
  draggedHandle,
  handlesOf,
  measuresOf,
  outlineOf,
  turnedBy,
  withMeasure,
} from '../shape-ops';

const outline = (w: number, d: number): Point[] => [
  { x: 0, z: 0 },
  { x: w, z: 0 },
  { x: w, z: d },
  { x: 0, z: d },
];
const shape = (points: Point[], kind = 'building'): DesignElement =>
  ({
    id: 'b',
    kind,
    v: 1,
    heightM: 4,
    facadeEdge: 2,
    geometry: { type: 'polygon', points },
  }) as DesignElement;
const sides = (e: DesignElement): number[] => {
  const p = outlineOf(e);
  return p.map((a, i) => {
    const b = p[(i + 1) % p.length] ?? a;
    return Math.round(Math.hypot(b.x - a.x, b.z - a.z) * 100) / 100;
  });
};
const typed = (e: DesignElement, id: string, v: number): DesignElement => {
  const next = withMeasure(e, id, v);
  if (next == null) throw new Error('refused');
  return next;
};

describe('a building', () => {
  it('is 30 by 16 m after 30 is typed for its 24 m side', () => {
    const next = typed(shape(outline(24, 16)), 'width', 30);
    expect(outlineOf(next)).toEqual(outline(30, 16));
  });

  it('keeps its facade in place when its depth is typed', () => {
    const next = typed(shape(outline(24, 16)), 'depth', 20);
    expect(sides(next)).toEqual([24, 20, 24, 20]);
    // The facade edge (2) runs along z 16, as before.
    expect([outlineOf(next)[2], outlineOf(next)[3]]).toEqual([
      { x: 24, z: 16 },
      { x: 0, z: 16 },
    ]);
  });

  it('stays a rectangle, turned too and drawn either way round', () => {
    for (const points of [outline(24, 16), [...outline(24, 16)].reverse()]) {
      const e = turnedBy(shape(points), 30);
      const [w, d] = sides(e);
      const wide = typed(e, 'width', 40);
      expect(sides(wide)).toEqual([40, d, 40, d]);
      const far = outlineOf(e)[0] as Point;
      const dragged = draggedHandle(e, 'corner:2', { x: 60, z: 50 }, 1);
      const [a, b, c, f] = sides(dragged);
      expect([a, b]).toEqual([c, f]);
      expect([a, b]).not.toEqual([w, d]);
      // The opposite corner did not move.
      const nearest = Math.min(
        ...outlineOf(dragged).map((p) => Math.hypot(p.x - far.x, p.z - far.z)),
      );
      expect(nearest).toBeLessThan(0.01);
    }
  });

  it('has corners to drag and no points to add; an area has both', () => {
    const kinds = (e: DesignElement) => new Set(handlesOf(e).map((h) => h.kind));
    expect(kinds(shape(outline(24, 16)))).toEqual(new Set(['turn', 'corner']));
    expect(kinds(shape(outline(24, 16), 'paved_area'))).toEqual(
      new Set(['turn', 'move', 'vertex', 'midpoint']),
    );
    expect(measuresOf(shape(outline(24, 16))).map((m) => [m.id, m.value])).toEqual([
      ['width', 24],
      ['depth', 16],
      ['angle', 0],
    ]);
  });
});
