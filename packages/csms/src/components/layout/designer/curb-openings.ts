// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// An entrance: where a lane or a street crosses a curb, the curb is open, the
// width of the lane. The curb element stays whole in the design; only its
// drawing has the gap, so it closes again when the lane moves away. Pure.

import type { DesignElement, ElementOf, Point } from '@evtivity/lib/site-layout-design';
import { areasOf } from './footprints';

/** Pieces shorter than this are not drawn, in meters. */
const MIN_PIECE_M = 0.05;

/** The part of the way from `a` to `b` (0 to 1) that lies inside a convex area, or null. */
function insideSpan(a: Point, b: Point, area: readonly Point[]): [number, number] | null {
  let from = 0;
  let to = 1;
  const twice = area.reduce((sum, p, i) => {
    const q = area[(i + 1) % area.length] ?? p;
    return sum + p.x * q.z - q.x * p.z;
  }, 0);
  const side = twice >= 0 ? 1 : -1;
  for (let i = 0; i < area.length; i += 1) {
    const p = area[i];
    const q = area[(i + 1) % area.length];
    if (p == null || q == null) continue;
    // How far inside this edge each end lies (positive: inside).
    const depth = (r: Point): number =>
      side * ((q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x));
    const da = depth(a);
    const db = depth(b);
    if (da <= 0 && db <= 0) return null;
    const cut = da / (da - db);
    if (da < 0) from = Math.max(from, cut);
    else if (db < 0) to = Math.min(to, cut);
  }
  return to > from ? [from, to] : null;
}

/** The lines a curb draws as, each stretch a lane or street of `elements` crosses left out. */
export function openedCurb(curb: ElementOf<'curb'>, elements: readonly DesignElement[]): Point[][] {
  const { points } = curb.geometry;
  const lanes = elements
    .filter((e) => e.kind === 'lane' || e.kind === 'street')
    .flatMap((e) => areasOf(e));
  const out: Point[][] = [];
  let line: Point[] = [];
  const end = (): void => {
    if (line.length > 1) out.push(line);
    line = [];
  };
  let opened = false;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a == null || b == null) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const at = (k: number): Point => ({ x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k });
    const gaps = lanes
      .flatMap((area) => {
        const span = insideSpan(a, b, area);
        return span == null || (span[1] - span[0]) * length < MIN_PIECE_M ? [] : [span];
      })
      .sort((x, y) => x[0] - y[0]);
    let done = 0;
    if (line.length === 0) line.push(a);
    for (const [from, to] of gaps) {
      opened = true;
      if (to <= done) continue;
      if ((from - done) * length >= MIN_PIECE_M) line.push(at(from));
      else if (line.length === 1) line = [];
      end();
      done = Math.max(done, to);
      if ((1 - done) * length >= MIN_PIECE_M) line.push(at(done));
    }
    if ((1 - done) * length >= MIN_PIECE_M) line.push(b);
  }
  end();
  return opened ? out : [[...points]];
}
