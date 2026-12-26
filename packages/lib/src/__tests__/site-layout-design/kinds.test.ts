// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  ELEMENT_KINDS,
  ELEMENT_SCHEMAS,
  KINDS,
  type ElementKind,
} from '../../site-layout-design/kinds.js';
import {
  MAX_COORD_M,
  convexOverlap,
  normalizeDeg,
  rectCorners,
  selfIntersects,
} from '../../site-layout-design/geometry.js';
import { readFileSync } from 'node:fs';

const stored = JSON.parse(
  readFileSync(new URL('../fixtures/site-layout-design/elements-v1.json', import.meta.url), 'utf8'),
) as unknown[];

const sample = (kind: ElementKind): Record<string, unknown> => {
  const found = (stored as Array<Record<string, unknown>>).find((e) => e['kind'] === kind);
  if (found == null) throw new Error(`no fixture for ${kind}`);
  return structuredClone(found);
};

/** Moves the geometry's first point past the coordinate limit. */
function outOfRange(e: Record<string, unknown>): Record<string, unknown> {
  const g = e['geometry'] as Record<string, unknown>;
  const far = { x: MAX_COORD_M + 1, z: 0 };
  if (g['type'] === 'rect') g['center'] = far;
  else if (g['type'] === 'point') g['at'] = far;
  else (g['points'] as unknown[])[0] = far;
  return e;
}

describe('element kinds', () => {
  it('has a stored fixture for every kind', () => {
    expect(new Set((stored as Array<{ kind: string }>).map((e) => e.kind))).toEqual(
      new Set(ELEMENT_KINDS),
    );
  });

  describe.each(ELEMENT_KINDS)('%s', (kind) => {
    const schema = ELEMENT_SCHEMAS[kind];

    it('accepts a valid element of its geometry type', () => {
      const e = sample(kind);
      expect((e['geometry'] as { type: string }).type).toBe(KINDS[kind].geometry);
      expect(schema.safeParse(e).success).toBe(true);
    });

    it('refuses a point out of range', () => {
      expect(schema.safeParse(outOfRange(sample(kind))).success).toBe(false);
    });

    it('refuses an unknown key', () => {
      expect(schema.safeParse({ ...sample(kind), extra: 1 }).success).toBe(false);
      const e = sample(kind);
      (e['geometry'] as Record<string, unknown>)['extra'] = 1;
      expect(schema.safeParse(e).success).toBe(false);
    });

    it('refuses the geometry of another type', () => {
      const other = ELEMENT_KINDS.find((k) => KINDS[k].geometry !== KINDS[kind].geometry);
      if (other == null) throw new Error('every kind has the same geometry');
      expect(
        schema.safeParse({ ...sample(kind), geometry: sample(other)['geometry'] }).success,
      ).toBe(false);
    });

    if (KINDS[kind].geometry === 'polygon') {
      it('refuses a polygon that crosses itself', () => {
        const e = sample(kind);
        (e['geometry'] as Record<string, unknown>)['points'] = [
          { x: 0, z: 0 },
          { x: 10, z: 10 },
          { x: 10, z: 0 },
          { x: 0, z: 10 },
        ];
        expect(schema.safeParse(e).success).toBe(false);
      });
    }
  });

  it('refuses a zero size, a flat polygon and a zero length polyline', () => {
    const space = sample('parking_space');
    (space['geometry'] as Record<string, unknown>)['widthM'] = 0;
    expect(ELEMENT_SCHEMAS.parking_space.safeParse(space).success).toBe(false);
    const area = sample('paved_area');
    (area['geometry'] as Record<string, unknown>)['points'] = [
      { x: 0, z: 0 },
      { x: 5, z: 0 },
      { x: 10, z: 0 },
    ];
    expect(ELEMENT_SCHEMAS.paved_area.safeParse(area).success).toBe(false);
    const lane = sample('lane');
    (lane['geometry'] as Record<string, unknown>)['points'] = [
      { x: 1, z: 1 },
      { x: 1, z: 1 },
    ];
    expect(ELEMENT_SCHEMAS.lane.safeParse(lane).success).toBe(false);
  });

  it('refuses a stall angle without a published size', () => {
    expect(
      ELEMENT_SCHEMAS.parking_space.safeParse({ ...sample('parking_space'), stallAngle: 75 })
        .success,
    ).toBe(false);
  });

  it('keeps an angle in (-180, 180]', () => {
    expect(normalizeDeg(-180)).toBe(180);
    expect(normalizeDeg(190)).toBe(-170);
    expect(normalizeDeg(540)).toBe(180);
    expect(normalizeDeg(-30)).toBe(-30);
  });

  it('turns rectangle corners the way the scene turns a free placement', () => {
    const [a] = rectCorners({
      type: 'rect',
      center: { x: 0, z: 0 },
      widthM: 2,
      depthM: 2,
      angleDeg: 90,
    });
    expect(a?.x).toBeCloseTo(1);
    expect(a?.z).toBeCloseTo(-1);
  });

  it('finds a crossing only between edges that share no point', () => {
    const square = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
      { x: 0, z: 1 },
    ];
    expect(selfIntersects(square, true)).toBe(false);
    expect(selfIntersects([square[0]!, square[2]!, square[1]!, square[3]!], true)).toBe(true);
  });

  it('tells overlapping outlines from ones that only touch', () => {
    const sq = (x: number, z: number, s = 2) => [
      { x, z },
      { x: x + s, z },
      { x: x + s, z: z + s },
      { x, z: z + s },
    ];
    expect(convexOverlap(sq(0, 0), sq(2, 0))).toBe(false);
    expect(convexOverlap(sq(0, 0), sq(1.5, 0.5))).toBe(true);
    expect(convexOverlap(sq(0, 0), sq(5, 5))).toBe(false);
    const turned = rectCorners({
      type: 'rect',
      center: { x: 2.9, z: 1 },
      widthM: 2,
      depthM: 2,
      angleDeg: 45,
    });
    expect(convexOverlap(sq(0, 0), turned)).toBe(true);
  });
});
