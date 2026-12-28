// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The direct handling of a drawn element on the canvas, pure: its outline,
// its handles (corners, ends, points, edge middles, the turn handle, a row's
// end), what dragging a handle does to it, and the measurements drawn on it
// with what typing a number into one does. All in floor meters.

import {
  normalizeDeg,
  rectCorners,
  KINDS,
  LABEL_TEXT_MAX,
  SIGN_TEXT_MAX,
  SPACE_NUMBER_MAX,
  type Point,
  type RectGeometry,
  type DesignElement,
} from '@evtivity/lib/site-layout-design';
import { numberFits, type NumberRange } from './number-range';
import type { RoadSignFace } from '../regions/road-signs';

const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;
const pt = (x: number, z: number): Point => ({ x: r3(x), z: r3(z) });
/** The smallest side a handle can drag a shape to, in meters. */
export const MIN_SIZE_M = 0.3;
/** The longest side, edge or distance of a drawn item, in meters. */
export const LENGTH_MAX_M = 1000;
/** The widest line (a street), in meters. */
const LINE_WIDTH_MAX_M = 100;
/** The most spaces of one parking row. */
const ROW_SPACES_MAX = 200;
/** How far the turn handle stands out from its element, in meters. */
const TURN_HANDLE_M = 1.5;

/** Elements whose size comes from a standard: they turn and move, never resize. */
const FIXED_SIZE = new Set<DesignElement['kind']>([
  'pillar',
  'gatehouse',
  'stair_core',
  'elevator_core',
  'bollard',
  'wheel_stop',
  'height_clearance_bar',
  'entry_barrier',
  'sliding_gate',
  'lighting_pole',
  'tree',
  'bench',
  'direction_arrow',
  'ev_sign',
  'wall_sign',
  'road_sign',
  'label',
]);

export function resizable(e: DesignElement): boolean {
  return !FIXED_SIZE.has(e.kind);
}

/**
 * Ground and area elements (paving, lanes, curbs, islands, planting) lie under
 * everything else: a drag on them keeps orbiting the camera, and they move by
 * their move handle only.
 */
export function movesByHandle(e: DesignElement): boolean {
  return (
    KINDS[e.kind].layer === 'ground' ||
    e.kind === 'planting_area' ||
    e.kind === 'planting_bed' ||
    e.kind === 'pond' ||
    e.kind === 'restricted_area'
  );
}

export type HandleKind = 'corner' | 'vertex' | 'midpoint' | 'turn' | 'rowEnd' | 'move';

export interface Handle {
  id: string;
  kind: HandleKind;
  at: Point;
}

/** A rectangle's point from its own frame (x along its width, z along its depth). */
function fromRect(g: RectGeometry, x: number, z: number): Point {
  const t = (g.angleDeg * Math.PI) / 180;
  return pt(
    g.center.x + x * Math.cos(t) - z * Math.sin(t),
    g.center.z + x * Math.sin(t) + z * Math.cos(t),
  );
}

/** A floor point in a rectangle's own frame. */
function toRect(g: RectGeometry, p: Point): { x: number; z: number } {
  const t = (g.angleDeg * Math.PI) / 180;
  const dx = p.x - g.center.x;
  const dz = p.z - g.center.z;
  return { x: dx * Math.cos(t) + dz * Math.sin(t), z: -dx * Math.sin(t) + dz * Math.cos(t) };
}

/**
 * A building is a rectangle with a facade: its frame when its outline has four
 * corners (the box round them, should an older outline be crooked), else null.
 */
function buildingRect(e: DesignElement): RectGeometry | null {
  if (e.kind !== 'building' || e.geometry.points.length !== 4) return null;
  const [a, b] = e.geometry.points;
  if (a == null || b == null) return null;
  const angleDeg = (Math.atan2(b.z - a.z, b.x - a.x) * 180) / Math.PI;
  const frame: RectGeometry = { type: 'rect', center: a, widthM: 0, depthM: 0, angleDeg };
  const own = e.geometry.points.map((p) => toRect(frame, p));
  const xs = own.map((p) => p.x);
  const zs = own.map((p) => p.z);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  return {
    ...frame,
    center: fromRect(frame, (x0 + x1) / 2, (z0 + z1) / 2),
    widthM: x1 - x0,
    depthM: z1 - z0,
  };
}

/** The building with the outline of `g`, its facade on the same side. */
function withBuildingRect(e: DesignElement, g: RectGeometry): DesignElement {
  if (e.kind !== 'building') return e;
  const [a, , c] = e.geometry.points;
  const [from] = rectCorners(g);
  const points = rectCorners(g).map((p) => pt(p.x, p.z));
  // An outline drawn the other way round keeps its direction, so the facade edge stays its own.
  const old = buildingRect(e);
  const flipped =
    old != null && a != null && c != null && from != null && toRect(old, a).z > toRect(old, c).z;
  const [p0, p1, p2, p3] = points;
  const ordered =
    flipped && p0 != null && p1 != null && p2 != null && p3 != null ? [p3, p2, p1, p0] : points;
  return { ...e, geometry: { ...e.geometry, points: ordered } };
}

/** The outline drawn round an element: a rectangle's corners, the points, or a small square. */
export function outlineOf(e: DesignElement): Point[] {
  const g = e.geometry;
  switch (g.type) {
    case 'rect':
      return rectCorners(g);
    case 'polygon':
    case 'polyline':
      return g.points;
    case 'point': {
      const h = 0.6;
      return [
        pt(g.at.x - h, g.at.z - h),
        pt(g.at.x + h, g.at.z - h),
        pt(g.at.x + h, g.at.z + h),
        pt(g.at.x - h, g.at.z + h),
      ];
    }
  }
}

/** Whether the outline closes (a polyline stays open). */
export function outlineClosed(e: DesignElement): boolean {
  return e.geometry.type !== 'polyline';
}

/** The middle of an element. */
export function middleOf(e: DesignElement): Point {
  const g = e.geometry;
  if (g.type === 'rect') return g.center;
  if (g.type === 'point') return g.at;
  const xs = g.points.map((p) => p.x);
  const zs = g.points.map((p) => p.z);
  return pt((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2);
}

function turnHandleAt(e: DesignElement): Point {
  const g = e.geometry;
  if (g.type === 'rect') return fromRect(g, 0, -g.depthM / 2 - TURN_HANDLE_M);
  if (g.type === 'point') {
    const t = (g.angleDeg * Math.PI) / 180;
    return pt(g.at.x + TURN_HANDLE_M * Math.sin(t), g.at.z - TURN_HANDLE_M * Math.cos(t));
  }
  const zs = g.points.map((p) => p.z);
  return pt(middleOf(e).x, Math.min(...zs) - TURN_HANDLE_M);
}

/** Where the turn reads: just past the turn handle, so the two never cover each other. */
function turnLabelAt(e: DesignElement): Point {
  const c = middleOf(e);
  const h = turnHandleAt(e);
  const d = Math.hypot(h.x - c.x, h.z - c.z);
  const k = d === 0 ? 1 : (d + 1.4) / d;
  return pt(c.x + (h.x - c.x) * k, c.z + (h.z - c.z) * k);
}

/**
 * Where the handle that adds a point to the edge from `a` to `b` stands: in its
 * middle, or a quarter along it where the middle is the `move` handle's (the
 * only edge of a straight entrance or street).
 */
function midpointAt(a: Point, b: Point, move: Point | null): Point {
  const along = (t: number): Point => pt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
  const far = (p: Point): number =>
    move == null ? Infinity : Math.hypot(p.x - move.x, p.z - move.z);
  const middle = along(0.5);
  if (far(middle) >= Math.hypot(b.x - a.x, b.z - a.z) / 4) return middle;
  const [first, second] = [along(0.25), along(0.75)];
  return far(first) >= far(second) ? first : second;
}

/** The handles of a selected element. */
export function handlesOf(e: DesignElement): Handle[] {
  const g = e.geometry;
  const move = movesByHandle(e) ? middleOf(e) : null;
  const out: Handle[] = [{ id: 'turn', kind: 'turn', at: turnHandleAt(e) }];
  if (move != null) out.push({ id: 'move', kind: 'move', at: move });
  if (!resizable(e)) return out;
  if (g.type === 'rect') {
    if (e.kind === 'parking_row') {
      out.push({ id: 'rowEnd', kind: 'rowEnd', at: fromRect(g, g.widthM / 2, 0) });
    } else {
      rectCorners(g).forEach((c, i) => {
        out.push({ id: `corner:${String(i)}`, kind: 'corner', at: c });
      });
    }
  } else if (buildingRect(e) != null) {
    outlineOf(e).forEach((c, i) => {
      out.push({ id: `corner:${String(i)}`, kind: 'corner', at: c });
    });
  } else if (g.type === 'polygon' || g.type === 'polyline') {
    const closed = g.type === 'polygon';
    g.points.forEach((p, i) => {
      out.push({ id: `vertex:${String(i)}`, kind: 'vertex', at: p });
      const n = g.points[i + 1] ?? (closed ? g.points[0] : undefined);
      if (n != null) {
        out.push({
          id: `midpoint:${String(i)}`,
          kind: 'midpoint',
          at: midpointAt(p, n, move),
        });
      }
    });
  }
  return out;
}

/** Turns an element about its middle by `deg` (clockwise from above). */
export function turnedBy(e: DesignElement, deg: number): DesignElement {
  const c = middleOf(e);
  const t = (deg * Math.PI) / 180;
  const turn = (p: Point): Point => {
    const x = p.x - c.x;
    const z = p.z - c.z;
    return pt(c.x + x * Math.cos(t) - z * Math.sin(t), c.z + x * Math.sin(t) + z * Math.cos(t));
  };
  const g = e.geometry;
  switch (g.type) {
    case 'rect':
      return {
        ...e,
        geometry: { ...g, angleDeg: r3(normalizeDeg(g.angleDeg + deg)) },
      } as DesignElement;
    case 'point':
      return {
        ...e,
        geometry: { ...g, angleDeg: r3(normalizeDeg(g.angleDeg + deg)) },
      } as DesignElement;
    case 'polygon':
    case 'polyline':
      return { ...e, geometry: { ...g, points: g.points.map(turn) } } as DesignElement;
  }
}

/** Moves an element by (dx, dz). */
export function movedBy(e: DesignElement, dx: number, dz: number): DesignElement {
  const g = e.geometry;
  const m = (p: Point): Point => pt(p.x + dx, p.z + dz);
  switch (g.type) {
    case 'rect':
      return { ...e, geometry: { ...g, center: m(g.center) } } as DesignElement;
    case 'point':
      return { ...e, geometry: { ...g, at: m(g.at) } } as DesignElement;
    case 'polygon':
    case 'polyline':
      return { ...e, geometry: { ...g, points: g.points.map(m) } } as DesignElement;
  }
}

/**
 * The element after dragging handle `id` to floor point `to`, from the
 * element as it was when the drag began. `stepDeg` snaps a turn (1 for none).
 */
export function draggedHandle(
  e: DesignElement,
  id: string,
  target: Point,
  stepDeg: number,
): DesignElement {
  const g = e.geometry;
  // Near the horizon the ground under the pointer lies kilometers away.
  const c0 = middleOf(e);
  const away = Math.hypot(target.x - c0.x, target.z - c0.z);
  const k0 = Math.min(1, LENGTH_MAX_M / 2 / (away || 1));
  const to = k0 === 1 ? target : pt(c0.x + (target.x - c0.x) * k0, c0.z + (target.z - c0.z) * k0);
  const [kind, index = '0'] = id.split(':');
  const i = Number(index);
  if (kind === 'move') {
    const m = middleOf(e);
    return movedBy(e, to.x - m.x, to.z - m.z);
  }
  if (kind === 'turn') {
    const c = middleOf(e);
    const from = turnHandleAt(e);
    const a0 = Math.atan2(from.z - c.z, from.x - c.x);
    const a1 = Math.atan2(to.z - c.z, to.x - c.x);
    const raw = ((a1 - a0) * 180) / Math.PI;
    const deg = Math.round(raw / stepDeg) * stepDeg;
    return turnedBy(e, deg);
  }
  const building = buildingRect(e);
  if (building != null && kind === 'corner') {
    return withBuildingRect(e, draggedCorner(building, outlineOf(e)[(i + 2) % 4], to));
  }
  if (g.type === 'rect' && kind === 'corner') {
    const next = draggedCorner(g, rectCorners(g)[(i + 2) % 4], to);
    return { ...e, geometry: next } as DesignElement;
  }
  if (g.type === 'rect' && kind === 'rowEnd' && e.kind === 'parking_row') {
    // The row's -x end stays; whole spaces are added or taken off at the dragged end.
    const spot = g.widthM / e.spaces;
    const a = toRect(g, to);
    const spaces = Math.max(1, Math.min(ROW_SPACES_MAX, Math.round((a.x + g.widthM / 2) / spot)));
    return withRowSpaces(e, spaces);
  }
  if ((g.type === 'polygon' || g.type === 'polyline') && kind === 'vertex') {
    const points = g.points.map((p, k) => (k === i ? pt(to.x, to.z) : p));
    return { ...e, geometry: { ...g, points } } as DesignElement;
  }
  if ((g.type === 'polygon' || g.type === 'polyline') && kind === 'midpoint') {
    // A new point in the edge, where it is dragged to.
    const points = [...g.points.slice(0, i + 1), pt(to.x, to.z), ...g.points.slice(i + 1)];
    return { ...e, geometry: { ...g, points } } as DesignElement;
  }
  return e;
}

/** The rectangle after one corner is dragged to `to`: the `opposite` corner stays where it is. */
function draggedCorner(g: RectGeometry, opposite: Point | undefined, to: Point): RectGeometry {
  if (opposite == null) return g;
  const a = toRect(g, to);
  const o = toRect(g, opposite);
  const w = Math.max(MIN_SIZE_M, Math.abs(a.x - o.x));
  const d = Math.max(MIN_SIZE_M, Math.abs(a.z - o.z));
  const sx = a.x >= o.x ? 1 : -1;
  const sz = a.z >= o.z ? 1 : -1;
  const center = fromRect(g, o.x + (sx * w) / 2, o.z + (sz * d) / 2);
  return { ...g, center, widthM: r3(w), depthM: r3(d) };
}

/** A parking row with `spaces` spaces, its -x end kept. */
function withRowSpaces(e: Extract<DesignElement, { kind: 'parking_row' }>, spaces: number) {
  const g = e.geometry;
  const spot = g.widthM / e.spaces;
  const width = spot * spaces;
  const center = fromRect(g, -g.widthM / 2 + width / 2, 0);
  return { ...e, spaces, geometry: { ...g, center, widthM: r3(width) } };
}

export type MeasureUnit = 'm' | 'deg' | 'count';

export interface Measure {
  id: string;
  at: Point;
  value: number;
  unit: MeasureUnit;
  /** The values that can be typed. */
  range: NumberRange;
}

/** The values measurement `id` takes. */
export function measureRange(id: string): NumberRange {
  if (id === 'angle') return { min: -360, max: 360 };
  if (id === 'spaces') return { min: 1, max: ROW_SPACES_MAX, whole: true };
  if (id === 'lineWidth') return { min: 0.05, max: LINE_WIDTH_MAX_M };
  if (id.startsWith('gap:')) return { min: 0, max: LENGTH_MAX_M };
  return { min: MIN_SIZE_M, max: LENGTH_MAX_M };
}

/** The measurements drawn on an element: sides, lengths, its turn, a row's spaces. */
export function measuresOf(e: DesignElement): Measure[] {
  const g = e.geometry;
  const out: Array<Omit<Measure, 'range'>> = [];
  const building = buildingRect(e);
  const sides = (r: RectGeometry): void => {
    out.push({ id: 'width', at: fromRect(r, 0, r.depthM / 2 + 0.8), value: r.widthM, unit: 'm' });
    out.push({ id: 'depth', at: fromRect(r, -r.widthM / 2 - 0.8, 0), value: r.depthM, unit: 'm' });
  };
  if (building != null) {
    sides(building);
    out.push({
      id: 'angle',
      at: turnLabelAt(e),
      value: normalizeDeg(building.angleDeg),
      unit: 'deg',
    });
  } else if (g.type === 'rect') {
    if (resizable(e)) sides(g);
    if (e.kind === 'parking_row') {
      out.push({ id: 'spaces', at: g.center, value: e.spaces, unit: 'count' });
    }
    out.push({ id: 'angle', at: turnLabelAt(e), value: g.angleDeg, unit: 'deg' });
  } else if (g.type === 'point') {
    out.push({ id: 'angle', at: turnLabelAt(e), value: g.angleDeg, unit: 'deg' });
  } else {
    const closed = g.type === 'polygon';
    g.points.forEach((p, i) => {
      const n = g.points[i + 1] ?? (closed ? g.points[0] : undefined);
      if (n == null) return;
      out.push({
        id: `edge:${String(i)}`,
        at: pt((p.x + n.x) / 2, (p.z + n.z) / 2),
        value: Math.hypot(n.x - p.x, n.z - p.z),
        unit: 'm',
      });
    });
    if (g.type === 'polyline' && KINDS[e.kind].geometry === 'polyline') {
      const a = g.points[0];
      if (a != null) out.push({ id: 'lineWidth', at: a, value: g.widthM, unit: 'm' });
    }
  }
  return out.map((m) => ({ ...m, value: r3(m.value), range: measureRange(m.id) }));
}

/** The element with measurement `id` set to `value` (a number typed in place), or null when refused. */
export function withMeasure(e: DesignElement, id: string, value: number): DesignElement | null {
  if (!numberFits(value, measureRange(id))) return null;
  const g = e.geometry;
  if (id === 'angle') {
    const turned = buildingRect(e);
    if (turned != null) return turnedBy(e, value - turned.angleDeg);
    if (g.type === 'rect' || g.type === 'point') {
      return { ...e, geometry: { ...g, angleDeg: r3(normalizeDeg(value)) } } as DesignElement;
    }
    return null;
  }
  const building = buildingRect(e);
  if (building != null && (id === 'width' || id === 'depth')) {
    // The facade stays where it is, and the side the width is measured from.
    const front = e.kind === 'building' && e.facadeEdge === 0 ? -1 : 1;
    const { widthM: w, depthM: d } = building;
    const next =
      id === 'width'
        ? { center: fromRect(building, (value - w) / 2, 0), widthM: r3(value) }
        : { center: fromRect(building, 0, (front * (d - value)) / 2), depthM: r3(value) };
    return withBuildingRect(e, { ...building, ...next });
  }
  if (g.type === 'rect' && (id === 'width' || id === 'depth')) {
    return {
      ...e,
      geometry: { ...g, ...(id === 'width' ? { widthM: r3(value) } : { depthM: r3(value) }) },
    } as DesignElement;
  }
  if (id === 'spaces' && e.kind === 'parking_row') {
    return withRowSpaces(e, value);
  }
  if (g.type === 'polyline' && id === 'lineWidth') {
    return { ...e, geometry: { ...g, widthM: r3(value) } } as DesignElement;
  }
  if ((g.type === 'polygon' || g.type === 'polyline') && id.startsWith('edge:')) {
    // The edge's far point moves along it; on a line every point after it moves along too.
    const i = Number(id.slice(5));
    const n = (i + 1) % g.points.length;
    const a = g.points[i];
    const b = g.points[n];
    if (a == null || b == null) return null;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length === 0) return null;
    const dx = ((b.x - a.x) / length) * (value - length);
    const dz = ((b.z - a.z) / length) * (value - length);
    const points = g.points.map((p, k) =>
      k === n || (g.type === 'polyline' && k > n) ? pt(p.x + dx, p.z + dz) : p,
    );
    return { ...e, geometry: { ...g, points } } as DesignElement;
  }
  return null;
}

/** Text typed on the object: a label's text, a space's number. */
export interface TextField {
  id: 'text' | 'spaceNumber' | 'signText';
  at: Point;
  value: string;
  /** The most characters it takes. */
  max: number;
}

/** `standardSign`: the standard legend of a road sign face in the site's country. */
export function textsOf(
  e: DesignElement,
  standardSign: (face: RoadSignFace) => string,
): TextField[] {
  if (e.kind === 'label')
    return [{ id: 'text', at: middleOf(e), value: e.text, max: LABEL_TEXT_MAX }];
  if (e.kind === 'wall_sign') {
    return [{ id: 'signText', at: middleOf(e), value: e.text, max: SIGN_TEXT_MAX }];
  }
  if (e.kind === 'road_sign') {
    const value = e.text ?? standardSign(e.face);
    return [{ id: 'signText', at: middleOf(e), value, max: SIGN_TEXT_MAX }];
  }
  if (e.kind === 'parking_space' || e.kind === 'accessible_space') {
    const value = e.spaceNumber ?? '';
    return [{ id: 'spaceNumber', at: middleOf(e), value, max: SPACE_NUMBER_MAX }];
  }
  return [];
}

/** Whether a text fits `max` characters, as it is kept: without the spaces round it. */
export function textFits(text: string, max: number): boolean {
  return text.trim().length <= max;
}

/** The element with its text set (a space number may be cleared), or null when refused: a text too long is never cut. */
export function withText(
  e: DesignElement,
  id: TextField['id'],
  value: string,
  standardSign: (face: RoadSignFace) => string,
): DesignElement | null {
  const v = value.trim();
  const field = textsOf(e, standardSign).find((f) => f.id === id);
  if (field == null || !textFits(v, field.max)) return null;
  if (id === 'text' && e.kind === 'label') {
    return v === '' ? null : { ...e, text: v };
  }
  if (id === 'signText' && e.kind === 'wall_sign') {
    return v === '' ? null : { ...e, text: v };
  }
  if (id === 'signText' && e.kind === 'road_sign') {
    // Empty, or the standard legend again, goes back to the standard legend.
    if (v === '' || v === standardSign(e.face)) {
      const rest = { ...e };
      delete rest.text;
      return rest;
    }
    return { ...e, text: v };
  }
  if (id === 'spaceNumber' && (e.kind === 'parking_space' || e.kind === 'accessible_space')) {
    if (v === '') {
      const rest = { ...e };
      delete rest.spaceNumber;
      return rest;
    }
    return { ...e, spaceNumber: v };
  }
  return null;
}
