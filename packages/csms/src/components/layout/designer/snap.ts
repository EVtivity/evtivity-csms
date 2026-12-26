// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Snapping of the site layout designer, shared by the 3D editor and the Plan
// view. Thresholds come in screen pixels and are turned into meters by the
// view's zoom, so a snap feels the same at any zoom.

import { alignmentGuides, type AlignmentGuide } from '../site-layout-grid';
import type { Point } from '@evtivity/lib/site-layout-design';

export const SNAP_MODES = ['grid', 'alignment', 'angles', 'off'] as const;
export type SnapMode = (typeof SNAP_MODES)[number];

export interface SnapFlags {
  grid: boolean;
  alignment: boolean;
  angles: boolean;
}

/** The snaps a mode turns on: each mode its own, off none. */
export function resolveSnapFlags(mode: SnapMode): SnapFlags {
  return { grid: mode === 'grid', alignment: mode === 'alignment', angles: mode === 'angles' };
}

/** The mode after `mode` (the key that cycles the snap control). */
export function nextSnapMode(mode: SnapMode): SnapMode {
  return SNAP_MODES[(SNAP_MODES.indexOf(mode) + 1) % SNAP_MODES.length] ?? 'grid';
}

/** The grid step of the designer, in meters (the custom site's 0.5 m station drag snap). */
export const GRID_STEP_M = 0.5;
/** The snap threshold, in screen pixels. */
export const SNAP_THRESHOLD_PX = 8;
/** The angle step of the angle snap, in degrees (the rotation handle's step). */
export const ANGLE_STEP_DEG = 15;

/** The meters a screen threshold covers at a zoom (pixels per meter). */
export function thresholdM(thresholdPx: number, zoom: number): number {
  return zoom > 0 ? thresholdPx / zoom : 0;
}

export function snapToGrid(p: Point, stepM: number = GRID_STEP_M): Point {
  return { x: Math.round(p.x / stepM) * stepM, z: Math.round(p.z / stepM) * stepM };
}

export interface AlignmentSnap {
  /** The move that lines the moving anchors up (0 on an axis without a match). */
  dx: number;
  dz: number;
  guides: AlignmentGuide[];
}

/**
 * Lines the moving anchors (corners, edge middles, centers) up with the
 * nearest candidate anchor on each axis within `thresholdM`, then draws the
 * guides with the free-spot alignment guide math (`alignmentGuides`).
 */
export function resolveAlignment(
  moving: readonly Point[],
  candidates: readonly Point[],
  threshold: number,
): AlignmentSnap {
  const best = (axis: 'x' | 'z'): number => {
    let delta = 0;
    let bestAbs = Infinity;
    for (const m of moving) {
      for (const c of candidates) {
        const d = c[axis] - m[axis];
        if (Math.abs(d) <= threshold && Math.abs(d) < bestAbs) {
          delta = d;
          bestAbs = Math.abs(d);
        }
      }
    }
    return delta;
  };
  const dx = best('x');
  const dz = best('z');
  const byAxis = new Map<'x' | 'z', AlignmentGuide>();
  for (const m of moving) {
    for (const g of alignmentGuides({ x: m.x + dx, z: m.z + dz }, candidates)) {
      const had = byAxis.get(g.axis);
      const length = (h: AlignmentGuide): number =>
        Math.hypot(h.to.x - h.from.x, h.to.z - h.from.z);
      if (had == null || length(g) < length(had)) byAxis.set(g.axis, g);
    }
  }
  return { dx, dz, guides: [...byAxis.values()] };
}

/**
 * The end of a line from `from` turned onto the nearest `stepDeg` angle, kept
 * at its length, but only when that moves the end by at most `maxOffsetM`
 * (a long line snaps only when its end is already close to the angle).
 */
export function snapAngle(
  from: Point,
  to: Point,
  maxOffsetM: number,
  stepDeg: number = ANGLE_STEP_DEG,
): Point {
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  if (length === 0) return to;
  const angle = Math.atan2(to.z - from.z, to.x - from.x);
  const step = (stepDeg * Math.PI) / 180;
  const snapped = Math.round(angle / step) * step;
  const end = { x: from.x + length * Math.cos(snapped), z: from.z + length * Math.sin(snapped) };
  return Math.hypot(end.x - to.x, end.z - to.z) <= maxOffsetM ? end : to;
}

/** The anchors of a set of corners: each corner, each edge middle and the center. */
export function anchorsOf(corners: readonly Point[]): Point[] {
  if (corners.length === 0) return [];
  const out: Point[] = corners.map((c) => ({ ...c }));
  corners.forEach((c, i) => {
    const n = corners[(i + 1) % corners.length];
    if (n != null && corners.length > 1) out.push({ x: (c.x + n.x) / 2, z: (c.z + n.z) / 2 });
  });
  const sum = corners.reduce((s, c) => ({ x: s.x + c.x, z: s.z + c.z }), { x: 0, z: 0 });
  out.push({ x: sum.x / corners.length, z: sum.z / corners.length });
  return out;
}
