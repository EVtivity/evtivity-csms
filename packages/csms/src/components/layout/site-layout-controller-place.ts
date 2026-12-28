// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where a Local Controller stands on a site without power equipment: near its
// charger, on ground nobody drives, parks or walks on.

import type { DesignElement, ElementKind, Point } from '@evtivity/lib/site-layout-design';
import { areasOf, inside, outlinesOverlap, square } from './designer/footprints';

/** Half the ground of the outdoor cabinet, the widest controller (0.76 m plinth, derived: 0.12 m around it). */
const CONTROLLER_HALF_M = 0.5;
/** The search goes outward from the charger in steps of this, in meters. */
const STEP_M = 0.4;
const DIRECTIONS = 16;

/** Grass and names: a controller may stand there. */
const OPEN: ReadonlySet<ElementKind> = new Set<ElementKind>(['planting_area', 'label']);
/** Vehicles drive on paving, except on the raised islands in it. */
const PAVED: ReadonlySet<ElementKind> = new Set<ElementKind>(['paved_area', 'depot_yard']);

interface Area {
  outline: Point[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function areaOf(outline: Point[]): Area {
  const xs = outline.map((p) => p.x);
  const zs = outline.map((p) => p.z);
  return {
    outline,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

/**
 * The nearest free place to a charger at `from` turned by `turn`, at least
 * `nearM` away and behind it first. `taken` are the chargers and equipment
 * around it, each half as wide as `halfM`.
 */
export function controllerPlace(
  from: Point,
  turn: number,
  nearM: number,
  elements: readonly DesignElement[],
  taken: ReadonlyArray<Point & { halfM: number }>,
): Point {
  const areas = (keep: (kind: ElementKind) => boolean): Area[] =>
    elements.filter((e) => keep(e.kind)).flatMap((e) => areasOf(e).map(areaOf));
  const islands = areas((k) => k === 'curb_island');
  const paved = areas((k) => PAVED.has(k));
  const blocked = [
    ...areas((k) => k !== 'curb_island' && !PAVED.has(k) && !OPEN.has(k)),
    ...taken.map((t) => areaOf(square(t, t.halfM))),
  ];
  const free = (at: Point): boolean => {
    const own = areaOf(square(at, CONTROLLER_HALF_M));
    const meets = (a: Area): boolean =>
      a.minX < own.maxX &&
      a.maxX > own.minX &&
      a.minZ < own.maxZ &&
      a.maxZ > own.minZ &&
      outlinesOverlap(a.outline, own.outline);
    if (blocked.some(meets)) return false;
    const raised = islands.some((i) => own.outline.every((p) => inside(p, i.outline)));
    return raised || ![...paved, ...islands].some(meets);
  };
  // Past everything drawn there is always a free place.
  const all = [...blocked, ...paved, ...islands];
  const reach = Math.max(
    nearM,
    ...all.map((a) =>
      Math.hypot(
        Math.max(Math.abs(a.minX - from.x), Math.abs(a.maxX - from.x)),
        Math.max(Math.abs(a.minZ - from.z), Math.abs(a.maxZ - from.z)),
      ),
    ),
  );
  const last = reach + 2 * CONTROLLER_HALF_M;
  for (let r = nearM; r < last + STEP_M; r += STEP_M) {
    for (let i = 0; i < DIRECTIONS; i++) {
      // Behind the charger, then to both sides of that in turn.
      const side = (i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2);
      const angle = turn + Math.PI + (side * 2 * Math.PI) / DIRECTIONS;
      const at = { x: from.x + r * Math.sin(angle), z: from.z + r * Math.cos(angle) };
      if (free(at)) return at;
    }
  }
  return { x: from.x, z: from.z - last };
}
