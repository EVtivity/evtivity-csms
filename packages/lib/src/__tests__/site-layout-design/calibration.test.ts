// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  fitToPoints,
  planToSite,
  scaleForDistance,
  siteToPlan,
  type Calibration,
  type PixelPoint,
} from '../../site-layout-design/calibration.js';
import type { Point } from '../../site-layout-design/geometry.js';

/**
 * An asymmetric plan image, 400 by 200 px: one named point per edge middle and
 * a corner mark near the top left only, so a mirrored or quarter-turned
 * calibration puts at least one of them on the wrong side.
 */
const IMAGE: Record<string, PixelPoint> = {
  topLeft: { x: 0, y: 0 },
  topRight: { x: 400, y: 0 },
  top: { x: 200, y: 0 },
  right: { x: 400, y: 100 },
  bottom: { x: 200, y: 200 },
  left: { x: 0, y: 100 },
  cornerMark: { x: 30, y: 15 },
};

/** The truth, written out as a matrix: 20 px per meter, turned 30 degrees, pixel (0, 0) at (5, -3). */
function truth(p: PixelPoint): Point {
  const s = 1 / 20;
  const c = Math.cos(Math.PI / 6);
  const n = Math.sin(Math.PI / 6);
  return { x: 5 + s * (c * p.x - n * p.y), z: -3 + s * (n * p.x + c * p.y) };
}

describe('plan calibration', () => {
  it('gives the scale from a known distance', () => {
    expect(scaleForDistance({ x: 0, y: 0 }, { x: 300, y: 400 }, 10)).toBe(50);
    expect(scaleForDistance({ x: 10, y: 10 }, { x: 510, y: 10 }, 10)).toBe(50);
  });

  it('refuses a degenerate scale input', () => {
    expect(scaleForDistance({ x: 1, y: 1 }, { x: 1, y: 1 }, 10)).toBeNull();
    expect(scaleForDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, 0)).toBeNull();
    expect(scaleForDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, -2)).toBeNull();
    expect(scaleForDistance({ x: Number.NaN, y: 0 }, { x: 10, y: 0 }, 2)).toBeNull();
  });

  it('fits scale, turn and origin from two points and maps every other point right', () => {
    const cal = fitToPoints(
      IMAGE.topLeft!,
      IMAGE.topRight!,
      truth(IMAGE.topLeft!),
      truth(IMAGE.topRight!),
    );
    expect(cal).not.toBeNull();
    if (cal == null) return;
    expect(cal.pxPerM).toBeCloseTo(20, 9);
    expect(cal.rotationDeg).toBeCloseTo(30, 9);
    for (const [name, px] of Object.entries(IMAGE)) {
      const got = planToSite(cal, px);
      const want = truth(px);
      expect(Math.hypot(got.x - want.x, got.z - want.z), name).toBeLessThan(1e-9);
    }
  });

  it('round trips within 1e-9', () => {
    const cal: Calibration = { pxPerM: 37.5, rotationDeg: -123.4, origin: { x: 12.5, z: -40 } };
    for (const px of Object.values(IMAGE)) {
      const back = siteToPlan(cal, planToSite(cal, px));
      expect(Math.abs(back.x - px.x)).toBeLessThan(1e-9);
      expect(Math.abs(back.y - px.y)).toBeLessThan(1e-9);
    }
  });

  it('keeps the turn in (-180, 180]', () => {
    const half = fitToPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, z: 0 }, { x: -1, z: 0 });
    expect(half?.rotationDeg).toBe(180);
    const quarter = fitToPoints({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, z: 0 }, { x: 0, z: -1 });
    expect(quarter?.rotationDeg).toBeCloseTo(-90, 9);
  });

  it('refuses degenerate fit input', () => {
    const a = { x: 0, y: 0 };
    expect(fitToPoints(a, a, { x: 0, z: 0 }, { x: 1, z: 0 })).toBeNull();
    expect(fitToPoints(a, { x: 5, y: 0 }, { x: 2, z: 2 }, { x: 2, z: 2 })).toBeNull();
    expect(fitToPoints(a, { x: Number.NaN, y: 0 }, { x: 0, z: 0 }, { x: 1, z: 0 })).toBeNull();
  });
});
