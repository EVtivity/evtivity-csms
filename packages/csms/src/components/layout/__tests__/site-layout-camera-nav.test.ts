// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DOUBLE_TAP_MS,
  DOUBLE_TAP_PX,
  FOCUS_EASE_MS,
  FOCUS_FILL,
  MAX_TARGET_Y,
  cameraEaseAt,
  easeOutCubic,
  focusDistance,
  isDoubleTap,
  WHOLE_FILL,
  wholeDistance,
  zoomTowardPoint,
} from '../site-layout-camera-nav';
import { CAMERA_FOV, MIN_DISTANCE } from '../site-layout-grid';
import type { OrbitState } from '../site-layout-keyboard-nav';

const pan = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
const limits = { pan, maxDistance: 300 };
const state: OrbitState = {
  target: { x: 0, y: 0.5, z: 0 },
  azimuth: 0.4,
  polar: 1,
  distance: 40,
};

/** The camera position of an orbit (three.js Spherical: y up, theta from +z). */
function cameraOf(o: OrbitState): { x: number; y: number; z: number } {
  return {
    x: o.target.x + o.distance * Math.sin(o.polar) * Math.sin(o.azimuth),
    y: o.target.y + o.distance * Math.cos(o.polar),
    z: o.target.z + o.distance * Math.sin(o.polar) * Math.cos(o.azimuth),
  };
}

describe('zoomTowardPoint', () => {
  it('keeps the point under the pointer: the camera, the point and the old camera ray line up', () => {
    const point = { x: 12, y: 1.2, z: -8 };
    const next = zoomTowardPoint(state, point, 0.5, limits);
    const k = next.distance / state.distance;
    expect(k).toBeCloseTo(Math.exp(-0.5));
    // A homothety around the point: both the target and the camera move toward it by k.
    const before = cameraOf(state);
    const after = cameraOf(next);
    expect(after.x).toBeCloseTo(point.x + (before.x - point.x) * k);
    expect(after.y).toBeCloseTo(point.y + (before.y - point.y) * k);
    expect(after.z).toBeCloseTo(point.z + (before.z - point.z) * k);
    expect(next.azimuth).toBe(state.azimuth);
    expect(next.polar).toBe(state.polar);
  });

  it('moves the orbit center to the point over many steps, never nearer than MIN_DISTANCE', () => {
    let o = state;
    const point = { x: 5, y: 1.47, z: 3 };
    for (let i = 0; i < 60; i++) o = zoomTowardPoint(o, point, 0.3, limits);
    expect(o.distance).toBe(MIN_DISTANCE);
    // The center closes in by the same factor as the distance (40 m to 1 m): within 1/40 of the gap.
    expect(Math.abs(o.target.x - 5)).toBeLessThanOrEqual(5 / 40 + 1e-9);
    expect(Math.abs(o.target.y - 1.47)).toBeLessThanOrEqual(1 / 40 + 1e-9);
  });

  it('keeps the center in the pan box, above the ground and under MAX_TARGET_Y', () => {
    const out = zoomTowardPoint(state, { x: 500, y: 50, z: 500 }, 3, limits);
    expect(out.target.x).toBe(pan.maxX);
    expect(out.target.z).toBe(pan.maxZ);
    expect(out.target.y).toBeLessThanOrEqual(MAX_TARGET_Y);
    const low = zoomTowardPoint(
      { ...state, target: { x: 0, y: 0, z: 0 } },
      { x: 0, y: 3, z: 0 },
      -2,
      limits,
    );
    expect(low.target.y).toBe(0);
    expect(low.distance).toBeCloseTo(40 * Math.exp(2));
  });

  it('stops at the zoom-out limit', () => {
    expect(zoomTowardPoint(state, state.target, -10, limits).distance).toBe(300);
  });
});

describe('focusDistance', () => {
  it('frames an object at FOCUS_FILL of the view height, only ever easing in', () => {
    const fit = 2.079 / FOCUS_FILL / (2 * Math.tan((CAMERA_FOV * Math.PI) / 360));
    expect(focusDistance(2.079, 80, CAMERA_FOV)).toBeCloseTo(fit);
    // Already closer: the distance stays.
    expect(focusDistance(2.079, 3, CAMERA_FOV)).toBe(3);
    expect(focusDistance(0.01, 80, CAMERA_FOV)).toBe(MIN_DISTANCE);
    expect(focusDistance(Number.NaN, 80, CAMERA_FOV)).toBeGreaterThanOrEqual(MIN_DISTANCE);
  });
});

describe('wholeDistance', () => {
  const level = { azimuth: 0, polar: Math.PI / 2 };
  const tan = Math.tan((CAMERA_FOV * Math.PI) / 360) * WHOLE_FILL;
  const stage = { width: 900, height: 500 };
  const from = (p: [number, number, number], free = stage, angle = level, flat = false) =>
    wholeDistance([{ x: p[0], y: p[1], z: p[2] }], angle, free, 500, CAMERA_FOV, flat);

  it('stands where the point reaches the edge of the free height or width', () => {
    expect(from([0, 10, 0])).toBeCloseTo(10 / tan);
    expect(from([0, -10, 0])).toBeCloseTo(10 / tan);
    expect(from([18, 0, 0])).toBeCloseTo(10 / tan);
    // A phone's narrow stage, and a stage panels cover, stand farther off.
    expect(from([10, 0, 0], { width: 300, height: 500 })).toBeCloseTo(10 / 0.6 / tan);
    expect(from([0, 10, 0], { width: 900, height: 250 })).toBeCloseTo(20 / tan);
  });

  it('counts what stands nearer to the camera, from the side it looks from', () => {
    expect(from([0, 10, 4])).toBeCloseTo(4 + 10 / tan);
    // From the side the depth is the width.
    const side = { azimuth: Math.PI / 2, polar: Math.PI / 2 };
    expect(from([4, 10, 0], stage, side)).toBeCloseTo(4 + 10 / tan);
    expect(from([0, 0, 18], stage, side)).toBeCloseTo(10 / tan);
    // From above the height only brings it nearer, and not even that in the plan view.
    const above = { azimuth: 0, polar: 0 };
    expect(from([0, 7, 10], stage, above)).toBeCloseTo(7 + 10 / tan);
    expect(from([0, 7, 10], stage, above, true)).toBeCloseTo(10 / tan);
  });

  it('asks for no distance without points', () => {
    expect(wholeDistance([], level, stage, 500, CAMERA_FOV)).toBe(0);
  });
});

describe('cameraEaseAt', () => {
  const to: OrbitState = { target: { x: 10, y: 1, z: 4 }, azimuth: -3, polar: 1.2, distance: 6 };
  const ease = { from: { ...state, azimuth: 3 }, to, startMs: 1000, durationMs: FOCUS_EASE_MS };

  it('starts where the camera is and ends at the target in FOCUS_EASE_MS', () => {
    expect(FOCUS_EASE_MS).toBe(300);
    expect(cameraEaseAt(ease, 1000).state.distance).toBe(40);
    const end = cameraEaseAt(ease, 1000 + FOCUS_EASE_MS);
    expect(end.done).toBe(true);
    expect(end.state.target).toEqual(to.target);
    expect(end.state.distance).toBe(6);
    expect(cameraEaseAt(ease, 1150).done).toBe(false);
  });

  it('turns the short way round', () => {
    // From 3 to -3 rad is 0.28 rad across the back, not 6 rad the long way.
    const mid = cameraEaseAt(ease, 1150).state.azimuth;
    expect(Math.abs(mid - 3)).toBeLessThan(0.3);
  });

  it('eases out: past half way at the middle, monotonic, clamped', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(2)).toBe(1);
    expect(easeOutCubic(-1)).toBe(0);
  });
});

describe('isDoubleTap', () => {
  it('needs two taps within DOUBLE_TAP_MS and DOUBLE_TAP_PX', () => {
    const first = { x: 100, y: 100, timeMs: 0 };
    expect(isDoubleTap(null, first)).toBe(false);
    expect(isDoubleTap(first, { x: 110, y: 105, timeMs: 200 })).toBe(true);
    expect(isDoubleTap(first, { x: 100, y: 100, timeMs: DOUBLE_TAP_MS + 1 })).toBe(false);
    expect(isDoubleTap(first, { x: 100 + DOUBLE_TAP_PX + 1, y: 100, timeMs: 100 })).toBe(false);
  });
});
