// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The four geometry shapes of a designed floor, in site meters: x along the
// floor, z across it (the scene's ground plane), angles in degrees.

import { z } from 'zod';

/** How far from the floor origin any point may lie, in meters. */
export const MAX_COORD_M = 5000;
/** The largest size of one element, in meters. */
export const MAX_SIZE_M = 2000;
/** The most points a polygon or polyline may hold. */
export const MAX_POINTS = 500;

const coord = z.number().min(-MAX_COORD_M).max(MAX_COORD_M);
const size = z.number().positive().max(MAX_SIZE_M);
/** An angle in degrees, normalized to (-180, 180]. */
export const angleDeg = z.number().gt(-180).lte(180);

export const pointSchema = z.strictObject({ x: coord, z: coord });
export type Point = z.infer<typeof pointSchema>;

/** A rectangle by its center, its size along its own x (width) and z (depth), and its turn. */
export const rectGeometry = z.strictObject({
  type: z.literal('rect'),
  center: pointSchema,
  widthM: size,
  depthM: size,
  angleDeg,
});
export type RectGeometry = z.infer<typeof rectGeometry>;

/** What the shape checks below say; `elementFault` (`versions.ts`) reads them. */
export const SHAPE_FAULT = {
  crosses: 'polygon crosses itself',
  noArea: 'polygon has no area',
  noLength: 'polyline has no length',
} as const;

/** A closed outline; the last point joins the first. Its edges never cross. */
export const polygonGeometry = z
  .strictObject({
    type: z.literal('polygon'),
    points: z.array(pointSchema).min(3).max(MAX_POINTS),
  })
  .refine((g) => polygonArea(g.points) > 1e-6, { error: SHAPE_FAULT.noArea })
  .refine((g) => !selfIntersects(g.points, true), { error: SHAPE_FAULT.crosses });
export type PolygonGeometry = z.infer<typeof polygonGeometry>;

/** An open line of points with a width across it (a lane, a wall, a curb). */
export const polylineGeometry = z
  .strictObject({
    type: z.literal('polyline'),
    points: z.array(pointSchema).min(2).max(MAX_POINTS),
    widthM: size,
  })
  .refine((g) => polylineLength(g.points) > 1e-6, { error: SHAPE_FAULT.noLength });
export type PolylineGeometry = z.infer<typeof polylineGeometry>;

/** One placed point with a turn (a bollard, a sign, a tree). */
export const pointGeometry = z.strictObject({
  type: z.literal('point'),
  at: pointSchema,
  angleDeg,
});
export type PointGeometry = z.infer<typeof pointGeometry>;

export type Geometry = RectGeometry | PolygonGeometry | PolylineGeometry | PointGeometry;
export type GeometryType = Geometry['type'];

/** Turns an angle in degrees into (-180, 180]. */
export function normalizeDeg(deg: number): number {
  const r = ((((deg + 180) % 360) + 360) % 360) - 180;
  return r === -180 ? 180 : r;
}

/** The area of a closed outline. */
export function polygonArea(points: readonly Point[]): number {
  let sum = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    if (q != null) sum += p.x * q.z - q.x * p.z;
  });
  return Math.abs(sum / 2);
}

export function polylineLength(points: readonly Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (a != null && b != null) length += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return length;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
}

/** Whether segments ab and cd cross or touch (collinear overlaps included). */
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  const on = (p: Point, q: Point, r: Point): boolean =>
    Math.min(p.x, q.x) <= r.x &&
    r.x <= Math.max(p.x, q.x) &&
    Math.min(p.z, q.z) <= r.z &&
    r.z <= Math.max(p.z, q.z);
  return (
    (d1 === 0 && on(c, d, a)) ||
    (d2 === 0 && on(c, d, b)) ||
    (d3 === 0 && on(a, b, c)) ||
    (d4 === 0 && on(a, b, d))
  );
}

/** Whether two edges that share no end point cross (a closed outline joins its last point to its first). */
export function selfIntersects(points: readonly Point[], closed: boolean): boolean {
  const n = points.length;
  const edges = closed ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    for (let j = i + 1; j < edges; j++) {
      const adjacent = j === i + 1 || (closed && i === 0 && j === n - 1);
      if (adjacent) continue;
      const a = points[i];
      const b = points[(i + 1) % n];
      const c = points[j];
      const d = points[(j + 1) % n];
      if (a != null && b != null && c != null && d != null && segmentsIntersect(a, b, c, d)) {
        return true;
      }
    }
  }
  return false;
}

/** The four corners of a rectangle, counterclockwise from its own -x, -z corner. */
export function rectCorners(g: RectGeometry): Point[] {
  const t = (g.angleDeg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const hw = g.widthM / 2;
  const hd = g.depthM / 2;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([x = 0, zz = 0]) => ({
    x: g.center.x + x * cos - zz * sin,
    z: g.center.z + x * sin + zz * cos,
  }));
}

/**
 * Whether two convex outlines overlap by more than `toleranceM` (separating
 * axis test): outlines that only touch along an edge do not overlap.
 */
export function convexOverlap(
  a: readonly Point[],
  b: readonly Point[],
  toleranceM = 0.01,
): boolean {
  for (const shape of [a, b]) {
    for (let i = 0; i < shape.length; i++) {
      const p = shape[i];
      const q = shape[(i + 1) % shape.length];
      if (p == null || q == null) continue;
      const len = Math.hypot(q.x - p.x, q.z - p.z);
      if (len === 0) continue;
      const nx = -(q.z - p.z) / len;
      const nz = (q.x - p.x) / len;
      const project = (s: readonly Point[]) => s.map((v) => v.x * nx + v.z * nz);
      const pa = project(a);
      const pb = project(b);
      const gap =
        Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      if (gap <= toleranceM) return false;
    }
  }
  return true;
}
