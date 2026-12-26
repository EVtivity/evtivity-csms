// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The curve the scene draws a cable along, without three.js: a centripetal
// Catmull-Rom spline through its points, the same as three's
// CatmullRomCurve3 default (site-layout-scene-cables.ts). A cable that clears
// itself on its points can still pass through itself on this curve, where the
// spline swings past a tight turn. Pure.

import type { Vec3 } from './site-layout-model-kit';

/** One cubic segment of the spline between p1 and p2, centripetal knots. */
function segment(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3): (w: number) => Vec3 {
  const dist = (a: Vec3, b: Vec3): number =>
    ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2) ** 0.25;
  let dt1 = dist(p1, p2);
  let dt0 = dist(p0, p1);
  let dt2 = dist(p2, p3);
  if (dt1 < 1e-4) dt1 = 1;
  if (dt0 < 1e-4) dt0 = dt1;
  if (dt2 < 1e-4) dt2 = dt1;
  const coeffs = [0, 1, 2].map((k) => {
    const x0 = p0[k] ?? 0;
    const x1 = p1[k] ?? 0;
    const x2 = p2[k] ?? 0;
    const x3 = p3[k] ?? 0;
    const t1 = ((x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1) * dt1;
    const t2 = ((x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2) * dt1;
    return [x1, t1, -3 * x1 + 3 * x2 - 2 * t1 - t2, 2 * x1 - 2 * x2 + t1 + t2] as const;
  });
  return (w) =>
    coeffs.map(([c0, c1, c2, c3]) => c0 + c1 * w + c2 * w * w + c3 * w * w * w) as unknown as Vec3;
}

/** `n + 1` points evenly in the spline's parameter along the drawn cable through `points`. */
export function drawnCurvePoints(points: readonly Vec3[], n: number): Vec3[] {
  const l = points.length;
  if (l < 2) return [...points];
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i += 1) {
    const p = ((l - 1) * i) / n;
    let at = Math.floor(p);
    let w = p - at;
    if (at >= l - 1) {
      at = l - 2;
      w = 1;
    }
    const p1 = points[at] ?? [0, 0, 0];
    const p2 = points[at + 1] ?? p1;
    const p0: Vec3 =
      at > 0 ? (points[at - 1] ?? p1) : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]];
    const p3: Vec3 =
      at + 2 < l
        ? (points[at + 2] ?? p2)
        : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]];
    out.push(segment(p0, p1, p2, p3)(w));
  }
  return out;
}

/**
 * The closest two parts of a cable more than six diameters apart along it come,
 * center to center, on the curve the scene draws (`drawnCurvePoints`, 700
 * steps): the smallest bend holds while it is at least a diameter.
 */
export function drawnSelfClearance(points: readonly Vec3[], cableDiameterM: number): number {
  const pts = drawnCurvePoints(points, 700);
  const s: number[] = [0];
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1] ?? [0, 0, 0];
    const b = pts[i] ?? a;
    s.push((s[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const gap = 6 * cableDiameterM;
  let min = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i] ?? [0, 0, 0];
    for (let j = i + 1; j < pts.length; j += 1) {
      if ((s[j] ?? 0) - (s[i] ?? 0) < gap) continue;
      const q = pts[j] ?? p;
      const dd = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      if (dd < min) min = dd;
    }
  }
  return min;
}
