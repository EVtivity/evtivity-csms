// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  PLAN_ZOOM,
  boxOf,
  fitPlanView,
  metersToScreen,
  screenToMeters,
  zoomPlanAt,
} from '../viewport';
import {
  anchorsOf,
  nextSnapMode,
  resolveAlignment,
  resolveSnapFlags,
  snapAngle,
  snapToGrid,
  thresholdM,
} from '../snap';

describe('plan viewport', () => {
  const view = { panX: 40, panY: -20, zoom: 12.5 };

  it('maps meters to the screen and back', () => {
    const p = { x: 31.2, z: -7.4 };
    const back = screenToMeters(view, metersToScreen(view, p));
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.z).toBeCloseTo(p.z, 9);
  });

  it('zooms around a point in meter limits', () => {
    const at = { x: 300, y: 120 };
    const before = screenToMeters(view, at);
    const v = zoomPlanAt(view, 4, at);
    expect(v.zoom).toBe(50);
    const after = screenToMeters(v, at);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.z).toBeCloseTo(before.z, 9);
    expect(zoomPlanAt(v, 1000, at).zoom).toBe(PLAN_ZOOM.max);
    expect(zoomPlanAt(v, 1e-6, at).zoom).toBe(PLAN_ZOOM.min);
  });

  it('fits and centers a box', () => {
    const box = boxOf([
      { x: 0, z: 0 },
      { x: 100, z: 40 },
    ]);
    const v = fitPlanView(box, 1048, 448, 24);
    expect(v.zoom).toBe(10);
    const center = metersToScreen(v, { x: 50, z: 20 });
    expect(center).toEqual({ x: 524, y: 224 });
    expect(boxOf([])).toBeNull();
  });
});

describe('snap', () => {
  it('turns on one snap per mode and cycles the modes', () => {
    expect(resolveSnapFlags('grid')).toEqual({ grid: true, alignment: false, angles: false });
    expect(resolveSnapFlags('off')).toEqual({ grid: false, alignment: false, angles: false });
    expect(nextSnapMode('grid')).toBe('alignment');
    expect(nextSnapMode('off')).toBe('grid');
  });

  it('turns a pixel threshold into meters by zoom', () => {
    expect(thresholdM(8, 4)).toBe(2);
    expect(thresholdM(8, 0)).toBe(0);
  });

  it('snaps to the grid', () => {
    expect(snapToGrid({ x: 1.26, z: -0.74 })).toEqual({ x: 1.5, z: -0.5 });
  });

  it('aligns the nearest anchors within the threshold and draws guides', () => {
    const moving = anchorsOf([
      { x: 10.2, z: 5 },
      { x: 12.8, z: 5 },
      { x: 12.8, z: 10.5 },
      { x: 10.2, z: 10.5 },
    ]);
    const candidates = [
      { x: 10, z: 30 },
      { x: 40, z: 10.45 },
    ];
    const snap = resolveAlignment(moving, candidates, 0.3);
    expect(snap.dx).toBeCloseTo(-0.2, 9);
    expect(snap.dz).toBeCloseTo(-0.05, 9);
    expect(snap.guides.map((g) => g.axis).sort()).toEqual(['x', 'z']);
    expect(resolveAlignment(moving, candidates, 0.01)).toEqual({ dx: 0, dz: 0, guides: [] });
  });

  it('snaps an angle only while the end moves no more than the bound', () => {
    const from = { x: 0, z: 0 };
    const near = snapAngle(from, { x: 10, z: 0.2 }, 0.5);
    expect(near.x).toBeCloseTo(Math.hypot(10, 0.2), 9);
    expect(near.z).toBeCloseTo(0, 9);
    // 1.15 degrees off at 100 m moves the end about 2 m: past the bound, kept.
    expect(snapAngle(from, { x: 100, z: 2 }, 0.5)).toEqual({ x: 100, z: 2 });
  });

  it('gives corners, edge middles and the center as anchors', () => {
    expect(
      anchorsOf([
        { x: 0, z: 0 },
        { x: 2, z: 0 },
        { x: 2, z: 2 },
        { x: 0, z: 2 },
      ]),
    ).toHaveLength(9);
  });
});
