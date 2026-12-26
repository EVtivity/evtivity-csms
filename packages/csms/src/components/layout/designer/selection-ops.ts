// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the designer works out about a selection of several items: their
// outlines and bounds, a mirrored copy, the gaps to the nearest neighbours,
// and the warnings drawn while placing (overlaps, a drive aisle narrower than
// the standard, no accessible charging space). Pure, in site meters.

import {
  normalizeDeg,
  type Point,
  type DesignElement,
  type ElementKind,
  type DesignFloor,
  type PlacedEquipment,
} from '@evtivity/lib/site-layout-design';
import type { FloorItem } from './edit-ops';
import {
  areasOf,
  blocksCharger,
  distance,
  EQUIPMENT_HALF_M,
  isSpaceKind,
  outlinesOverlap,
  square,
} from './footprints';
import { outlineOf } from './shape-ops';
import type { DesignerSiteType } from '@evtivity/lib/site-layout-design';

/** Two things this near only touch, in meters. */
const TOUCH_M = 0.02;
/** The outline drawn round a piece of equipment, in meters (its size is not in the draft). */
export const EQUIPMENT_BOX_M = 3;
/** Gaps further than this are not shown. */
const GAP_RANGE_M = 30;

const r3 = (v: number): number => Math.round(v * 1000) / 1000;

export interface Bounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** A square round a point, turned with it. */
export function boxAround(at: Point, size: number, angleDeg: number): Point[] {
  const h = size / 2;
  const t = (angleDeg * Math.PI) / 180;
  return [
    [-h, -h],
    [h, -h],
    [h, h],
    [-h, h],
  ].map(([x = 0, z = 0]) => ({
    x: at.x + x * Math.cos(t) - z * Math.sin(t),
    z: at.z + x * Math.sin(t) + z * Math.cos(t),
  }));
}

/** What a charger takes on the ground: its kind, and how far behind its point its box hangs. */
export interface ChargerBox {
  /** A post or dispenser with its cable hooks (`CHARGER_SPACE_M`), in meters. */
  sizeM: number;
  /** A wall box on a facade: its place along the charger's own z; 0 for one on the ground. */
  offsetZ: number;
}
/** The chargers' boxes by station view id. */
export type ChargerBoxes = ReadonlyMap<string, ChargerBox>;

/**
 * The room of one charger, so two stand this far apart, center to center: an
 * AC pedestal its 0.9 m deep pad, a DC dispenser 0.6 m and a cable loop of 0.3
 * m on each side (site-layout-standards.md, "Charger spacing").
 */
export const CHARGER_SPACE_M = { ac: 0.9, dc: 1.2 } as const;
const PLAIN_CHARGER: ChargerBox = { sizeM: CHARGER_SPACE_M.dc, offsetZ: 0 };
const NO_BOXES: ChargerBoxes = new Map();

const boxOf = (q: PlacedEquipment, boxes: ChargerBoxes): ChargerBox =>
  boxes.get(q.refId) ?? PLAIN_CHARGER;

/** Where the charger itself stands or hangs. */
function chargerPoint(q: PlacedEquipment, boxes: ChargerBoxes): Point {
  const z = boxOf(q, boxes).offsetZ;
  const t = (q.angleDeg * Math.PI) / 180;
  return { x: q.at.x - z * Math.sin(t), z: q.at.z + z * Math.cos(t) };
}

export function itemOutline(item: FloorItem, boxes: ChargerBoxes = NO_BOXES): Point[] {
  if (item.type === 'element') return outlineOf(item.element);
  const q = item.equipment;
  return q.kind === 'station'
    ? boxAround(chargerPoint(q, boxes), boxOf(q, boxes).sizeM, q.angleDeg)
    : boxAround(q.at, EQUIPMENT_BOX_M, q.angleDeg);
}

export function boundsOf(outlines: readonly (readonly Point[])[]): Bounds | null {
  const pts = outlines.flat();
  if (pts.length === 0) return null;
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    maxX: Math.max(...pts.map((p) => p.x)),
    minZ: Math.min(...pts.map((p) => p.z)),
    maxZ: Math.max(...pts.map((p) => p.z)),
  };
}

export function boundsMiddle(b: Bounds): Point {
  return { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 };
}

function mirrorPoint(p: Point, axisX: number): Point {
  return { x: r3(2 * axisX - p.x), z: p.z };
}

/** An element mirrored left to right across the line x = `axisX`. */
export function mirroredElement(e: DesignElement, axisX: number): DesignElement {
  const g = e.geometry;
  switch (g.type) {
    case 'rect': {
      const out = {
        ...e,
        geometry: {
          ...g,
          center: mirrorPoint(g.center, axisX),
          angleDeg: normalizeDeg(-g.angleDeg),
        },
      } as DesignElement;
      if (out.kind === 'accessible_space') {
        return { ...out, aisleSide: out.aisleSide === 'left' ? 'right' : 'left' };
      }
      return out;
    }
    case 'point':
      return {
        ...e,
        geometry: { ...g, at: mirrorPoint(g.at, axisX), angleDeg: normalizeDeg(-g.angleDeg) },
      } as DesignElement;
    case 'polyline':
      return {
        ...e,
        geometry: { ...g, points: g.points.map((p) => mirrorPoint(p, axisX)) },
      } as DesignElement;
    case 'polygon': {
      // Reversed, so the outline keeps its winding; the facade edge follows its points.
      const n = g.points.length;
      const points = g.points.map((p) => mirrorPoint(p, axisX)).reverse();
      const out = { ...e, geometry: { ...g, points } } as DesignElement;
      if (out.kind === 'building' && out.facadeEdge != null) {
        return { ...out, facadeEdge: (((n - 2 - out.facadeEdge) % n) + n) % n };
      }
      return out;
    }
  }
}

/** The items with `ids` mirrored across their middle line; read-only items stay. */
export function mirroredItems(
  items: Readonly<Record<string, FloorItem>>,
  ids: readonly string[],
  locked: ReadonlySet<string>,
): Record<string, FloorItem> {
  const movable = ids.filter((id) => items[id] != null && !locked.has(id));
  const b = boundsOf(movable.map((id) => itemOutline(items[id] as FloorItem)));
  const out: Record<string, FloorItem> = { ...items };
  if (b == null) return out;
  const axisX = (b.minX + b.maxX) / 2;
  for (const id of movable) {
    const item = items[id];
    if (item == null) continue;
    if (item.type === 'element') {
      out[id] = { type: 'element', element: mirroredElement(item.element, axisX) };
    } else {
      const q = item.equipment;
      // A battery cabinet and a panel have no turn: they only move.
      const turns = q.kind !== 'battery' && q.kind !== 'panel';
      out[id] = {
        type: 'equipment',
        equipment: {
          ...q,
          at: mirrorPoint(q.at, axisX),
          angleDeg: turns ? normalizeDeg(-q.angleDeg) : q.angleDeg,
        },
      };
    }
  }
  return out;
}

export type GapSide = 'left' | 'right' | 'front' | 'back';

export interface Gap {
  side: GapSide;
  valueM: number;
  from: Point;
  to: Point;
  /** The kind of the neighbour, for the aisle check (null: equipment). */
  neighbourKind: ElementKind | null;
}

/**
 * The nearest neighbour on each side of the selection (left and right along
 * x, front and back along z), measured between bounding boxes that face each
 * other; items that wrap round the selection (paving, a yard) are not
 * neighbours.
 */
export function neighbourGaps(
  selection: Bounds,
  others: ReadonlyArray<{ bounds: Bounds; kind: ElementKind | null }>,
): Gap[] {
  const out: Gap[] = [];
  const nearest = (side: GapSide): Gap | null => {
    let best: Gap | null = null;
    for (const o of others) {
      const b = o.bounds;
      const alongX = side === 'left' || side === 'right';
      const lo = alongX ? Math.max(selection.minZ, b.minZ) : Math.max(selection.minX, b.minX);
      const hi = alongX ? Math.min(selection.maxZ, b.maxZ) : Math.min(selection.maxX, b.maxX);
      if (hi - lo <= 0) continue;
      const value =
        side === 'left'
          ? selection.minX - b.maxX
          : side === 'right'
            ? b.minX - selection.maxX
            : side === 'front'
              ? selection.minZ - b.maxZ
              : b.minZ - selection.maxZ;
      if (value < 0 || value > GAP_RANGE_M) continue;
      if (best != null && value >= best.valueM) continue;
      const mid = (lo + hi) / 2;
      const from: Point =
        side === 'left'
          ? { x: selection.minX, z: mid }
          : side === 'right'
            ? { x: selection.maxX, z: mid }
            : side === 'front'
              ? { x: mid, z: selection.minZ }
              : { x: mid, z: selection.maxZ };
      const to: Point = alongX
        ? { x: side === 'left' ? b.maxX : b.minX, z: mid }
        : { x: mid, z: side === 'front' ? b.maxZ : b.minZ };
      best = { side, valueM: r3(value), from, to, neighbourKind: o.kind };
    }
    return best;
  };
  for (const side of ['left', 'right', 'front', 'back'] as const) {
    const g = nearest(side);
    if (g != null) out.push(g);
  }
  return out;
}

/** The move that makes the gap on `side` equal to `valueM`. */
export function moveForGap(gap: Gap, valueM: number): { dx: number; dz: number } {
  const d = gap.valueM - valueM;
  switch (gap.side) {
    case 'left':
      return { dx: -d, dz: 0 };
    case 'right':
      return { dx: d, dz: 0 };
    case 'front':
      return { dx: 0, dz: -d };
    case 'back':
      return { dx: 0, dz: d };
  }
}

const SOLID_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'building',
  'pillar',
  'gatehouse',
  'bus_wash_bay',
  'maintenance_building',
  'obstacle',
  'stair_core',
  'elevator_core',
  'curb_island',
  'planting_area',
  'planting_bed',
  'pond',
]);

/** Spaces, solid structures and movable equipment take room of their own; two of them may not overlap. */
function takesRoom(item: FloorItem): boolean {
  if (item.type === 'equipment') {
    // A solar canopy roofs the stalls below it; chargers have their own check (`chargerBlocked`).
    const q = item.equipment;
    return !q.readOnly && !q.hidden && q.kind !== 'solar_canopy';
  }
  return isSpaceKind(item.element.kind) || SOLID_KINDS.has(item.element.kind);
}

/** The post of a charger, from its middle: a charger may touch the line of the next space. */
const CHARGER_HALF_M = 0.05;

/** Half the pad of a piece of power equipment, in meters; a panelboard rack is narrow. */
const PAD_HALF_M = {
  transformer: EQUIPMENT_HALF_M,
  battery: EQUIPMENT_HALF_M,
  panel: 0.45,
} as const;

const padOf = (q: PlacedEquipment): Point[] | null =>
  q.hidden || q.kind === 'station' || q.kind === 'solar_canopy'
    ? null
    : square(q.at, PAD_HALF_M[q.kind]);

/** Whether a charger stands too near another one, on power equipment, or in a lane, a building or a space of others. */
function chargerBlocked(charger: PlacedEquipment, other: FloorItem, boxes: ChargerBoxes): boolean {
  const at = chargerPoint(charger, boxes);
  const post = square(at, CHARGER_HALF_M);
  if (other.type === 'equipment') {
    const q = other.equipment;
    if (q.kind === 'station') {
      const apart = (boxOf(charger, boxes).sizeM + boxOf(q, boxes).sizeM) / 2;
      return !q.hidden && distance(chargerPoint(q, boxes), at) < apart - TOUCH_M;
    }
    const pad = padOf(q);
    return pad != null && outlinesOverlap(post, pad);
  }
  // A wall box hangs on the building.
  if (other.element.kind === 'building' && boxOf(charger, boxes).offsetZ !== 0) return false;
  return (
    blocksCharger(other.element) &&
    areasOf(other.element).some((area) => outlinesOverlap(post, area))
  );
}

/** Whether power equipment stands where vehicles drive. */
function equipmentInLane(a: FloorItem, b: FloorItem): boolean {
  if (a.type !== 'equipment' || b.type !== 'element') return false;
  const pad = padOf(a.equipment);
  return (
    pad != null &&
    (b.element.kind === 'lane' || b.element.kind === 'street') &&
    areasOf(b.element).some((area) => outlinesOverlap(pad, area))
  );
}

/** A garage pillar stands on the island between the spaces. */
const onIsland = (a: FloorItem | undefined, b: FloorItem | undefined): boolean =>
  a?.type === 'element' &&
  b?.type === 'element' &&
  ((a.element.kind === 'pillar' && b.element.kind === 'curb_island') ||
    (a.element.kind === 'curb_island' && b.element.kind === 'pillar'));

const chargerOf = (item: FloorItem | undefined): PlacedEquipment | null =>
  item?.type === 'equipment' && item.equipment.kind === 'station' && !item.equipment.hidden
    ? item.equipment
    : null;

/**
 * The ids of placed items (`ids`) that overlap another item that takes room.
 * `linked`: the items that belong together (a charger with its spaces), which
 * never warn about each other.
 */
export function overlappingIds(
  items: Readonly<Record<string, FloorItem>>,
  ids: readonly string[],
  linked: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  boxes: ChargerBoxes = NO_BOXES,
): Set<string> {
  const out = new Set<string>();
  const solid = Object.entries(items).filter(([, item]) => takesRoom(item));
  const outlines = new Map(solid.map(([id, item]) => [id, itemOutline(item)]));
  for (const id of ids) {
    const item = items[id];
    if (item == null) continue;
    const charger = chargerOf(item);
    const meetsCharger = Object.entries(items).some(([other, o]) => {
      if (other === id || linked.get(id)?.has(other) === true) return false;
      if (equipmentInLane(item, o) || equipmentInLane(o, item)) return true;
      if (charger != null) return chargerBlocked(charger, o, boxes);
      const q = chargerOf(o);
      return q != null && chargerBlocked(q, item, boxes);
    });
    if (meetsCharger) {
      out.add(id);
      continue;
    }
    const own = outlines.get(id);
    if (own == null) continue;
    const b = boundsOf([own]);
    if (b == null) continue;
    for (const [other, outline] of outlines) {
      if (other === id || onIsland(item, items[other])) continue;
      const ob = boundsOf([outline]);
      if (
        ob == null ||
        ob.maxX < b.minX ||
        ob.minX > b.maxX ||
        ob.maxZ < b.minZ ||
        ob.minZ > b.maxZ
      )
        continue;
      if (outlinesOverlap(own, outline)) {
        out.add(id);
        break;
      }
    }
  }
  return out;
}

/**
 * A gap between two rows of spaces narrower than the two-way drive aisle of the site's
 * country (`aisleM`, the `laneWidthM` its rows are drawn with).
 */
export function narrowAisle(gap: Gap, selectionHasSpaces: boolean, aisleM: number): boolean {
  return (
    selectionHasSpaces &&
    isSpaceKind(gap.neighbourKind) &&
    gap.valueM > 0.05 &&
    gap.valueM < aisleM - 0.005
  );
}

/**
 * Site types open to the public, which need at least one accessible charging
 * space (the layout rules: a parking lot and an office or retail site
 * do; a depot, a curb and a private home do not).
 */
const PUBLIC_TYPES: ReadonlySet<DesignerSiteType> = new Set<DesignerSiteType>([
  'parking_lot',
  'office_retail',
  'underground_garage',
  'multi_storey',
  'large_public',
  'fast_charging_hub',
  'campus',
]);

/** A public floor with charging spaces and no accessible space. */
export function missingAccessibleSpace(floor: DesignFloor, siteType: DesignerSiteType): boolean {
  if (!PUBLIC_TYPES.has(siteType) || floor.evseSpaces.length === 0) return false;
  return !floor.elements.some((e) => e.kind === 'accessible_space');
}

/**
 * Where a wall sign near `p` goes: on the nearest wall face or building edge
 * within `maxM`, on the side `p` is on, turned to face away from the wall
 * (its front is its own +z); null when no wall is that near.
 */
export function wallSnap(
  elements: readonly DesignElement[],
  p: Point,
  maxM: number,
): { at: Point; angleDeg: number; wallHeightM: number | null } | null {
  const hits: { at: Point; angleDeg: number; dist: number; wallHeightM: number | null }[] = [];
  const consider = (a: Point, b: Point, half: number, wallHeightM: number | null) => {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    if (len2 === 0) return;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
    const q = { x: a.x + t * dx, z: a.z + t * dz };
    const d = Math.hypot(p.x - q.x, p.z - q.z);
    if (d - half > maxM) return;
    const len = Math.sqrt(len2);
    // Away from the wall on the side of p (the wall's left when p is on it).
    const n = d > 1e-6 ? { x: (p.x - q.x) / d, z: (p.z - q.z) / d } : { x: -dz / len, z: dx / len };
    const theta = Math.atan2(n.x, n.z);
    hits.push({
      at: { x: r3(q.x + n.x * half), z: r3(q.z + n.z * half) },
      angleDeg: normalizeDeg(r3((-theta * 180) / Math.PI)),
      dist: d - half,
      wallHeightM,
    });
  };
  for (const e of elements) {
    const g = e.geometry;
    if (e.kind === 'wall' && g.type === 'polyline') {
      for (let i = 1; i < g.points.length; i++) {
        const a = g.points[i - 1];
        const b = g.points[i];
        if (a != null && b != null) consider(a, b, g.widthM / 2, e.heightM);
      }
    } else if (e.kind === 'building' && g.type === 'polygon') {
      g.points.forEach((a, i) => {
        const b = g.points[(i + 1) % g.points.length];
        if (b != null) consider(a, b, 0, null);
      });
    }
  }
  const best = hits.reduce<(typeof hits)[number] | null>(
    (b, h) => (b == null || h.dist < b.dist ? h : b),
    null,
  );
  return best == null
    ? null
    : { at: best.at, angleDeg: best.angleDeg, wallHeightM: best.wallHeightM };
}
