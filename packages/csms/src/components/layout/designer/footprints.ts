// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The ground things take: the outline an element covers, the clear ground of
// a charger and of power equipment, and whether two outlines share area. Pure,
// in site meters.

import type { DesignElement, ElementKind, Point } from '@evtivity/lib/site-layout-design';
import { outlineOf } from './shape-ops';

/** Half a transformer's 2.9 m pad. */
export const EQUIPMENT_HALF_M = 1.45;
/** Two chargers stand at least this far apart: a DC pad's 1.6 m (`CHARGER_PAD`). */
export const CHARGER_APART_M = 1.6;
/** Outlines shrink by this before the overlap test, so neighbours that only touch do not warn. */
const TOUCH_M = 0.02;

const SPACE_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'parking_space',
  'accessible_space',
  'parking_row',
  'pull_through_bay',
  'bus_bay',
  'truck_lane',
  'loading_zone',
]);
/** Whether a kind is a space a vehicle stands in. */
export function isSpaceKind(kind: ElementKind | null): boolean {
  return kind != null && SPACE_KINDS.has(kind);
}

export const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z);
/** Elements a charger never stands in. */
export function blocksCharger(e: DesignElement): boolean {
  return (
    isSpaceKind(e.kind) ||
    e.kind === 'lane' ||
    e.kind === 'street' ||
    e.kind === 'building' ||
    e.kind === 'pond'
  );
}

export const square = (at: Point, half: number): Point[] => [
  { x: at.x - half, z: at.z - half },
  { x: at.x + half, z: at.z - half },
  { x: at.x + half, z: at.z + half },
  { x: at.x - half, z: at.z + half },
];

/** The areas an element covers: a line as one box per stretch, as wide as it is. */
export function areasOf(e: DesignElement): Point[][] {
  const g = e.geometry;
  if (g.type !== 'polyline') return [outlineOf(e)];
  return g.points.slice(1).map((b, i) => {
    const a = g.points[i] ?? b;
    const len = distance(a, b) || 1;
    const n = { x: (-(b.z - a.z) / len) * (g.widthM / 2), z: ((b.x - a.x) / len) * (g.widthM / 2) };
    return [
      { x: a.x + n.x, z: a.z + n.z },
      { x: b.x + n.x, z: b.z + n.z },
      { x: b.x - n.x, z: b.z - n.z },
      { x: a.x - n.x, z: a.z - n.z },
    ];
  });
}

/** Things on the ground no vehicle can stand on. */
export function blocksPaving(e: DesignElement): boolean {
  return (
    e.kind === 'building' ||
    e.kind === 'curb_island' ||
    e.kind === 'planting_area' ||
    e.kind === 'planting_bed' ||
    e.kind === 'pond' ||
    e.kind === 'pillar' ||
    e.kind === 'wall' ||
    e.kind === 'tree'
  );
}

function shrunk(outline: readonly Point[]): Point[] {
  const c = {
    x: outline.reduce((s, p) => s + p.x, 0) / outline.length,
    z: outline.reduce((s, p) => s + p.z, 0) / outline.length,
  };
  return outline.map((p) => {
    const dx = p.x - c.x;
    const dz = p.z - c.z;
    const len = Math.hypot(dx, dz);
    const k = len > TOUCH_M ? (len - TOUCH_M) / len : 0;
    return { x: c.x + dx * k, z: c.z + dz * k };
  });
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (o: Point, p: Point, q: Point) =>
    (p.x - o.x) * (q.z - o.z) - (p.z - o.z) * (q.x - o.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** Whether a point lies inside a closed outline. */
export function inside(p: Point, poly: readonly Point[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a == null || b == null) continue;
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) {
      hit = !hit;
    }
  }
  return hit;
}

/** Whether two closed outlines share area (touching edges do not count). */
export function outlinesOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const sa = shrunk(a);
  const sb = shrunk(b);
  for (let i = 0; i < sa.length; i++) {
    const p1 = sa[i];
    const p2 = sa[(i + 1) % sa.length];
    if (p1 == null || p2 == null) continue;
    for (let j = 0; j < sb.length; j++) {
      const q1 = sb[j];
      const q2 = sb[(j + 1) % sb.length];
      if (q1 == null || q2 == null) continue;
      if (segmentsCross(p1, p2, q1, q2)) return true;
    }
  }
  return sa.some((p) => inside(p, sb)) || sb.some((p) => inside(p, sa));
}
