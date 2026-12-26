// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The body of a 3D layout car: a surface lofted along the car from cross
// sections (the side profile of site-layout-car.ts gives each section its
// height, a plan curve its width), so the nose and the tail round off, the
// sides tuck in at the sill and bulge at the shoulder and the wheel arches are
// cut in; a greenhouse with a curved windshield, a crowned roof and framed side
// windows; and the details laid on that surface (lamps, intakes, shut lines,
// handles, the plate), each projected onto it so it follows every curve.
// No car maker's shape: the proportions are the class averages of CAR_PROFILES.

import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CarBodyType, CarProfile, ProfilePoint } from '../../site-layout-car';
import type { CarMaterials } from '../../site-layout-car-geometry';
import type { Pt, Vec3 } from '../../site-layout-model-kit';

type Slot = keyof CarMaterials;

/**
 * Body shape shared by every type, derived by eye from common current cars (no
 * source gives sections): the sill tucks in 7 cm, the shoulder rounds over
 * 13 by 7.5 cm, the hood and the trunk lid crown 3 cm; the nose narrows to
 * `CarProfile.noseWidth` and the tail to 80 percent of the width over the first and last 0.62 m, where
 * the charge ports sit at full width (`CAR_PORT_INSET_M`).
 */
export const CAR_BODY = {
  archGapM: 0.055,
  sillM: 0.1,
  wellM: 0.29,
  shoulder: { inM: 0.13, downM: 0.075 },
  crownM: 0.03,
  nose: { lengthM: 0.62 },
  tail: { width: 0.8, lengthM: 0.62 },
  bedDepthM: 0.48,
  windshieldBulgeM: 0.11,
  rearGlassBulgeM: 0.09,
  roofCrownM: 0.045,
  /** How far a detail stands off the surface it lies on. */
  liftM: 0.003,
} as const;

/** Triangles with a slot each, position and normal per vertex. */
export type BodyParts = Map<Slot, number[]>;

interface Soup {
  position: number[];
  slots: Slot[];
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (t: number): number => Math.max(0, Math.min(1, t));

/** The side profile as a fine closed outline: the body points on a smooth curve, closed along the bottom. */
function outline(p: CarProfile): Pt[] {
  const curve = new THREE.CatmullRomCurve3(
    p.body.map(([u, v]) => new THREE.Vector3(u, v, 0)),
    false,
    'centripetal',
  );
  const points = curve.getPoints(p.body.length * 8).map((q): Pt => [q.x, q.y]);
  const first = p.body[0] ?? [0, p.bottom];
  const last = p.body[p.body.length - 1] ?? [p.length, p.bottom];
  return [[first[0] + 0.12, p.bottom], ...points, [last[0] - 0.12, p.bottom]];
}

/** The lowest and highest point of the outline at `u`. */
function spanAt(points: readonly Pt[], u: number): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a == null || b == null) continue;
    if ((u - a[0]) * (u - b[0]) > 0) continue;
    const v = a[0] === b[0] ? [a[1], b[1]] : [lerp(a[1], b[1], (u - a[0]) / (b[0] - a[0]))];
    low = Math.min(low, ...v);
    high = Math.max(high, ...v);
  }
  return [low, high];
}

/** Half the body width at `u`, before the sides tuck in. */
export function halfWidthAt(p: CarProfile, u: number): number {
  const ease = (from: number, s: number): number => from + (1 - from) * (1 - (1 - clamp01(s)) ** 3);
  const { nose, tail } = CAR_BODY;
  return (
    (p.width / 2) *
    Math.min(ease(p.noseWidth, u / nose.lengthM), ease(tail.width, (p.length - u) / tail.lengthM))
  );
}

/** How far the side lies inside the widest line at height `y`. */
function tuck(p: CarProfile, y: number): number {
  const belt = spanTop(p);
  const h = clamp01((y - p.bottom) / (belt - p.bottom));
  const stops: Pt[] = [
    [0, 0.07],
    [0.14, 0.022],
    [0.34, 0.03],
    [0.62, 0.002],
    [0.76, 0],
    [0.9, 0.01],
    [1, 0.02],
  ];
  for (let i = 1; i < stops.length; i += 1) {
    const a = stops[i - 1];
    const b = stops[i];
    if (a != null && b != null && h <= b[0]) {
      const t = (h - a[0]) / (b[0] - a[0]);
      return lerp(a[1], b[1], t * t * (3 - 2 * t));
    }
  }
  return 0.02;
}

function spanTop(p: CarProfile): number {
  return Math.max(...p.body.map((q) => q[1]));
}

interface Station {
  u: number;
  /** The side starts here: the bottom line, or the wheel arch over the wheel. */
  low: number;
  high: number;
  bed: boolean;
  /** Over a wheel: the section starts at the wheel well's inner wall, else in the middle of the car. */
  arch: boolean;
}

/** The cabin under the glass, along the car: its floor at the beltline is dark, not painted. */
function cabinSpan(p: CarProfile): [number, number] {
  return [(p.glass[0]?.[0] ?? 1.5) - 0.02, (p.glass[p.glass.length - 1]?.[0] ?? 4) - 0.03];
}

/** Where the sections stand: close at the nose, the tail and round each arch, wide along the doors. */
function stations(p: CarProfile): Station[] {
  const shape = outline(p);
  const L = p.length;
  const ends = [0.0015, 0.008, 0.02, 0.04, 0.07, 0.12, 0.2, 0.31, 0.45, 0.62];
  const r = p.wheelRadius + CAR_BODY.archGapM;
  const us = new Set<number>([...ends, ...ends.map((e) => L - e)]);
  const near = (u: number): boolean =>
    [p.frontAxle, p.rearAxle].some((axle) => Math.abs(u - axle) < r + 0.03);
  const mid = [0.25, 0.5, 0.75].map((t) => lerp(p.frontAxle + r, p.rearAxle - r, t));
  const out: Station[] = [];
  const add = (u: number, low: number, bed = false, arch = false): void => {
    const [bottom, high] = spanAt(shape, u);
    out.push({ u, low: Math.max(low, bottom), high, bed, arch });
  };
  for (const u of [...us, ...mid]) if (!near(u)) add(u, p.bottom);
  for (const axle of [p.frontAxle, p.rearAxle]) {
    for (const side of [-1, 1]) add(axle + side * (r + 0.001), p.bottom);
    for (let i = 0; i <= 12; i += 1) {
      const a = (i / 12) * Math.PI;
      add(axle - r * Math.cos(a), p.wheelRadius + r * Math.sin(a), false, true);
    }
  }
  const reach = (u: number): number =>
    Math.min(Math.abs(u - p.frontAxle), Math.abs(u - p.rearAxle));
  const over = (u: number): boolean => reach(u) < r;
  const lowAt = (u: number): number =>
    over(u) ? p.wheelRadius + Math.sqrt(r * r - reach(u) ** 2) : p.bottom;
  // The cabin starts and ends on a section of its own (`cabinSpan`).
  for (const u of cabinSpan(p)) add(u, lowAt(u), false, over(u));
  if (p.bed != null) {
    const [from, to] = p.bed;
    for (const s of out) s.bed = s.u > from && s.u < to;
    add(from - 0.0005, lowAt(from), false, over(from));
    add(from, lowAt(from), true, over(from));
    add(to, lowAt(to), true, over(to));
    add(to + 0.0005, lowAt(to), false, over(to));
  }
  return out.sort((a, b) => a.u - b.u);
}

/** One section from the wheel well over the side and the shoulder to the middle: [x, y] on the left half as +x. */
function section(p: CarProfile, s: Station): Pt[] {
  const w = halfWidthAt(p, s.u);
  const c = CAR_BODY;
  const height = s.high - s.low;
  const top = s.high - c.crownM * clamp01(height / 0.2);
  const ry = Math.min(c.shoulder.downM, height * 0.4);
  const rx = c.shoulder.inM * clamp01(height / 0.3);
  const at = (y: number): number => Math.max(0.02, w - tuck(p, y));
  const yShoulder = top - ry;
  const sill = Math.max(s.low, Math.min(yShoulder, p.bottom + c.sillM));
  const out: Pt[] = [
    [s.arch ? p.width / 2 - c.wellM : 0, s.low],
    [at(s.low), s.low],
    [at(sill), sill],
  ];
  for (const f of [0.3, 0.58, 0.82, 1]) {
    const y = lerp(sill, yShoulder, f);
    out.push([at(y), y]);
  }
  const xs = at(yShoulder);
  for (const a of [30, 60, 90]) {
    const t = (a * Math.PI) / 180;
    out.push([Math.max(0.01, xs - rx * (1 - Math.cos(t))), yShoulder + ry * Math.sin(t)]);
  }
  const edge = out[out.length - 1]?.[0] ?? 0.1;
  if (s.bed) {
    const floor = top - c.bedDepthM;
    out.push([edge - 0.05, top], [edge - 0.06, floor], [0, floor]);
  } else {
    for (const f of [0.66, 0.33, 0]) {
      out.push([edge * f, top + (s.high - top) * (1 - f * f)]);
    }
  }
  return out;
}

const DARK_LOWER: ReadonlySet<CarBodyType> = new Set<CarBodyType>(['suv', 'pickup_truck', 'van']);

function push(soup: Soup, slot: Slot, a: Vec3, b: Vec3, c: Vec3): void {
  soup.position.push(...a, ...b, ...c);
  soup.slots.push(slot);
}

function pushQuad(soup: Soup, slot: Slot, a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  push(soup, slot, a, b, c);
  push(soup, slot, a, c, d);
}

/** The painted lower body, one half (x at or above 0). */
function lowerBody(p: CarProfile, type: CarBodyType): Soup {
  const soup: Soup = { position: [], slots: [] };
  const list = stations(p);
  const sections = list.map((s) => section(p, s));
  const cabin = cabinSpan(p);
  const slotOf = (row: number, bed: boolean, u: number): Slot => {
    // The underside is dark, but at the nose and the tail its row climbs the bumper.
    if (row === 0) return Math.min(u, p.length - u) < 0.1 ? 'paint' : 'tire';
    if (row === 1) return DARK_LOWER.has(type) ? 'trim' : 'paint';
    if (row >= 9 && (bed || (u > cabin[0] && u < cabin[1]))) return 'trim';
    return 'paint';
  };
  for (let i = 1; i < list.length; i += 1) {
    const a = sections[i - 1];
    const b = sections[i];
    const sa = list[i - 1];
    const sb = list[i];
    if (a == null || b == null || sa == null || sb == null) continue;
    for (let r = 1; r < a.length; r += 1) {
      const p0 = a[r - 1];
      const p1 = a[r];
      const q0 = b[r - 1];
      const q1 = b[r];
      if (p0 == null || p1 == null || q0 == null || q1 == null) continue;
      pushQuad(
        soup,
        slotOf(r - 1, sa.bed || sb.bed, (sa.u + sb.u) / 2),
        [p0[0], p0[1], sa.u],
        [p1[0], p1[1], sa.u],
        [q1[0], q1[1], sb.u],
        [q0[0], q0[1], sb.u],
      );
    }
  }
  // The nearly flat faces of the nose and the tail, closed from the middle out.
  for (const end of [0, list.length - 1]) {
    const points = sections[end];
    const u = list[end]?.u;
    if (points == null || u == null) continue;
    for (let r = 2; r < points.length; r += 1) {
      const a = points[r - 1];
      const b = points[r];
      if (a == null || b == null) continue;
      const quad: [Vec3, Vec3, Vec3, Vec3] = [
        [0, a[1], u],
        [0, b[1], u],
        [b[0], b[1], u],
        [a[0], a[1], u],
      ];
      if (end > 0) quad.reverse();
      pushQuad(soup, 'paint', ...quad);
    }
  }
  // Inside the car: a dark wall behind each wheel and the floor between them.
  const inner = p.width / 2 - CAR_BODY.wellM;
  const r = p.wheelRadius + CAR_BODY.archGapM;
  for (const axle of [p.frontAxle, p.rearAxle]) {
    const [z0, z1, y0, y1] = [axle - r, axle + r, p.bottom, p.wheelRadius + r];
    pushQuad(soup, 'tire', [inner, y0, z0], [inner, y1, z0], [inner, y1, z1], [inner, y0, z1]);
  }
  const y = p.bottom + 0.02;
  const [f, t] = [0.3, p.length - 0.3];
  pushQuad(soup, 'tire', [0, y, f], [inner, y, f], [inner, y, t], [0, y, t]);
  return soup;
}

/** A soup with creased normals: soft across a panel, sharp at an edge of 40 degrees or more. */
class Surface {
  readonly position: Float32Array;
  readonly normal: Float32Array;
  readonly slots: readonly Slot[];

  constructor(soup: Soup) {
    const g = new THREE.BufferGeometry();
    // Triangles without an area (a collapsed row over an arch) carry no normal: left out.
    const kept: number[] = [];
    const slots: Slot[] = [];
    const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    soup.slots.forEach((slot, i) => {
      const at = soup.position.slice(i * 9, i * 9 + 9);
      a.fromArray(at, 0);
      b.fromArray(at, 3);
      c.fromArray(at, 6);
      if (b.sub(a).cross(c.sub(a)).lengthSq() < 1e-14) return;
      kept.push(...at);
      slots.push(slot);
    });
    g.setAttribute('position', new THREE.Float32BufferAttribute(kept, 3));
    const smooth = toCreasedNormals(g, (40 * Math.PI) / 180);
    this.position = smooth.getAttribute('position').array as Float32Array;
    this.normal = smooth.getAttribute('normal').array as Float32Array;
    this.slots = slots;
    g.dispose();
    smooth.dispose();
  }

  /**
   * The point of the painted surface hit first from outside along `axis`
   * (`front` from the nose, `rear` from the tail, `side` from the side, `top`
   * from above) at the two other coordinates, with its normal.
   */
  cast(from: Side, a: number, b: number): { at: Vec3; normal: Vec3 } | null {
    const [ia, ib, ic] = from === 'side' ? [2, 1, 0] : from === 'top' ? [0, 2, 1] : [0, 1, 2];
    const sign = from === 'front' ? -1 : 1;
    let best = -Infinity;
    let found = null as { i: number; w: Vec3 } | null;
    const P = this.position;
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i] === 'tire') continue;
      const o = i * 9;
      const ax = P[o + ia] ?? 0;
      const ay = P[o + ib] ?? 0;
      const bx = (P[o + 3 + ia] ?? 0) - ax;
      const by = (P[o + 3 + ib] ?? 0) - ay;
      const cx = (P[o + 6 + ia] ?? 0) - ax;
      const cy = (P[o + 6 + ib] ?? 0) - ay;
      const det = bx * cy - by * cx;
      if (Math.abs(det) < 1e-12) continue;
      const px = a - ax;
      const py = b - ay;
      const w1 = (px * cy - py * cx) / det;
      const w2 = (bx * py - by * px) / det;
      if (w1 < -1e-6 || w2 < -1e-6 || w1 + w2 > 1 + 1e-6) continue;
      const w0 = 1 - w1 - w2;
      const depth =
        sign * (w0 * (P[o + ic] ?? 0) + w1 * (P[o + 3 + ic] ?? 0) + w2 * (P[o + 6 + ic] ?? 0));
      if (depth > best) {
        best = depth;
        found = { i, w: [w0, w1, w2] };
      }
    }
    if (found == null) return null;
    const hit = found;
    const mix = (from9: Float32Array, k: number): number => {
      const o = hit.i * 9;
      const w = hit.w;
      return (
        w[0] * (from9[o + k] ?? 0) + w[1] * (from9[o + 3 + k] ?? 0) + w[2] * (from9[o + 6 + k] ?? 0)
      );
    };
    const n = new THREE.Vector3(mix(this.normal, 0), mix(this.normal, 1), mix(this.normal, 2));
    n.normalize();
    return {
      at: [mix(P, 0), mix(P, 1), mix(P, 2)],
      normal: [n.x, n.y, n.z],
    };
  }
}

export type Side = 'front' | 'rear' | 'side' | 'top';

/**
 * A detail on one half of the body (mirrored to the other): the patch
 * `at(s, t)` (s and t from 0 to 1) in the two coordinates of its side: front
 * and rear [x, y], side [u, y], top [x, u].
 */
export interface BodyDetail {
  slot: Slot;
  side: Side;
  n: number;
  m: number;
  /** Off the surface, in meters (`CAR_BODY.liftM`). */
  lift?: number;
  at: (s: number, t: number) => Pt;
  /** Only one side of the car has it: -1 left, 1 right. */
  only?: -1 | 1;
}

/** A straight or bent shut line `w` wide through points in its side's coordinates. */
export function shutLine(side: Side, points: readonly Pt[], w = 0.007, only?: -1 | 1): BodyDetail {
  const lengths = [0];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1] ?? [0, 0];
    const b = points[i] ?? a;
    lengths.push((lengths[i - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = lengths[lengths.length - 1] ?? 1;
  const on = (s: number): { p: Pt; d: Pt } => {
    const at = s * total;
    let i = 1;
    while (i < points.length - 1 && (lengths[i] ?? 0) < at) i += 1;
    const a = points[i - 1] ?? [0, 0];
    const b = points[i] ?? a;
    const len = Math.max(1e-6, (lengths[i] ?? 0) - (lengths[i - 1] ?? 0));
    const k = clamp01((at - (lengths[i - 1] ?? 0)) / len);
    return {
      p: [lerp(a[0], b[0], k), lerp(a[1], b[1], k)],
      d: [(b[0] - a[0]) / len, (b[1] - a[1]) / len],
    };
  };
  return {
    slot: 'trim',
    side,
    n: Math.max(points.length - 1, Math.ceil(total / 0.07)),
    m: 1,
    lift: 0.003,
    ...(only != null ? { only } : {}),
    at: (s, t) => {
      const { p, d } = on(s);
      return [p[0] - d[1] * (t - 0.5) * w, p[1] + d[0] * (t - 0.5) * w];
    },
  };
}

/** A panel lying on the body between four corners of its side's coordinates, its corners cut by `round`. */
export function bodyPanel(
  slot: Slot,
  side: Side,
  corners: readonly [Pt, Pt, Pt, Pt],
  n = 6,
  m = 1,
  lift: number = CAR_BODY.liftM,
): BodyDetail {
  const [a, b, c, d] = corners;
  return {
    slot,
    side,
    n,
    m,
    lift,
    at: (s, t) => [
      lerp(lerp(a[0], b[0], s), lerp(d[0], c[0], s), t),
      lerp(lerp(a[1], b[1], s), lerp(d[1], c[1], s), t),
    ],
  };
}

function emit(out: BodyParts, slot: Slot, vertices: ReadonlyArray<{ at: Vec3; normal: Vec3 }>) {
  const list = out.get(slot) ?? [];
  for (const v of vertices) list.push(...v.at, ...v.normal);
  out.set(slot, list);
}

/** Adds a triangle and its mirror image on the other side of the car. */
function both(
  out: BodyParts,
  slot: Slot,
  tri: ReadonlyArray<{ at: Vec3; normal: Vec3 }>,
  only?: -1 | 1,
): void {
  const flip = (v: { at: Vec3; normal: Vec3 }) => ({
    at: [-v.at[0], v.at[1], v.at[2]] as Vec3,
    normal: [-v.normal[0], v.normal[1], v.normal[2]] as Vec3,
  });
  if (only !== -1) emit(out, slot, tri);
  if (only !== 1) emit(out, slot, [...tri].reverse().map(flip));
}

function layDetail(out: BodyParts, surface: Surface, d: BodyDetail): void {
  const lift = d.lift ?? CAR_BODY.liftM;
  const grid: Array<Array<{ at: Vec3; normal: Vec3 } | null>> = [];
  for (let i = 0; i <= d.n; i += 1) {
    const row: Array<{ at: Vec3; normal: Vec3 } | null> = [];
    for (let j = 0; j <= d.m; j += 1) {
      const [a, b] = d.at(i / d.n, j / d.m);
      const hit = surface.cast(d.side, a, b);
      row.push(
        hit == null
          ? null
          : {
              at: [
                Math.max(0, hit.at[0] + hit.normal[0] * lift),
                hit.at[1] + hit.normal[1] * lift,
                hit.at[2] + hit.normal[2] * lift,
              ],
              normal: hit.normal,
            },
      );
    }
    grid.push(row);
  }
  for (let i = 1; i <= d.n; i += 1) {
    for (let j = 1; j <= d.m; j += 1) {
      const a = grid[i - 1]?.[j - 1];
      const b = grid[i]?.[j - 1];
      const c = grid[i]?.[j];
      const e = grid[i - 1]?.[j];
      if (a == null || b == null || c == null || e == null) continue;
      for (const tri of [
        [a, b, c],
        [a, c, e],
      ] as const) {
        const [p, q, r] = tri.map((v) => new THREE.Vector3(...v.at)) as [
          THREE.Vector3,
          THREE.Vector3,
          THREE.Vector3,
        ];
        const face = q.clone().sub(p).cross(r.clone().sub(p));
        const outward = face.dot(new THREE.Vector3(...tri[0].normal)) >= 0;
        both(out, d.slot, outward ? tri : [tri[0], tri[2], tri[1]], d.only);
      }
    }
  }
}

/** The greenhouse outline at height `v`: half its width there (`edgeAt`) and its front and rear ends. */
export interface Greenhouse {
  edgeAt: (v: number) => number;
  /** The side window openings [u, v], counter clockwise seen from the left (+u right). */
  windows: ReadonlyArray<readonly ProfilePoint[]>;
  /** The dark strips between windows (from, to along the car). */
  pillars: ReadonlyArray<readonly [number, number]>;
}

/** The height of the roof line (the top of the glass) at `u`. */
export function roofLineAt(p: CarProfile, u: number): number {
  const line = p.glass.slice(1, -1);
  const last = line[line.length - 1]?.[1] ?? p.height;
  if (u <= (line[0]?.[0] ?? 0)) return line[0]?.[1] ?? last;
  for (let i = 1; i < line.length; i += 1) {
    const a = line[i - 1];
    const b = line[i];
    if (a != null && b != null && u <= b[0]) return lerp(a[1], b[1], (u - a[0]) / (b[0] - a[0]));
  }
  return last;
}

/** The windshield, roof, rear window and framed side windows, added to `out` for both sides. */
/** A box from its middle and size, its top leaned back by `lean`, one mirrored half (x at or above 0). */
function cabinBox(out: BodyParts, at: Vec3, size: Vec3, lean = 0, taper = 1): void {
  const g = new THREE.BoxGeometry(...size).toNonIndexed();
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i += 1) {
    if (pos.getY(i) <= 0) continue;
    pos.setX(i, pos.getX(i) * taper);
    pos.setZ(i, pos.getZ(i) + lean);
  }
  g.computeVertexNormals();
  const nor = g.getAttribute('normal');
  const v = (i: number) => ({
    at: [pos.getX(i) + at[0], pos.getY(i) + at[1], pos.getZ(i) + at[2]] as Vec3,
    normal: [nor.getX(i), nor.getY(i), nor.getZ(i)] as Vec3,
  });
  for (let i = 0; i < pos.count; i += 3) both(out, 'trim', [v(i), v(i + 1), v(i + 2)]);
  g.dispose();
}

/**
 * What shows through the glass: the headliner, the dash with the steering
 * wheel hub, front seats and a rear bench with their headrests, all over the
 * dark cabin floor at the beltline. Places derived from the glass outline.
 */
function addCabin(out: BodyParts, p: CarProfile, g: Greenhouse): void {
  const base = p.glass[0] ?? [1.5, 1];
  const front = p.glass[1] ?? [2.2, 1.4];
  const rear = p.glass[p.glass.length - 2] ?? [3.5, 1.4];
  const back = p.glass[p.glass.length - 1] ?? [4.2, 1];
  const y = Math.max(base[1], back[1]);
  const roof = Math.min(front[1], rear[1]);
  const half = g.edgeAt(roof) - 0.03;
  // The headliner, seen from below.
  const liner = (u: number, x: number) => ({
    at: [x, roof - 0.015, u] as Vec3,
    normal: [0, -1, 0] as Vec3,
  });
  const [a, b, c, d] = [
    liner(front[0], 0),
    liner(front[0], half),
    liner(rear[0], half),
    liner(rear[0], 0),
  ];
  both(out, 'trim', [a, b, c]);
  both(out, 'trim', [a, c, d]);
  const room = roof - y;
  // The dash rises to the glass; the front seats stand behind the A pillar.
  cabinBox(out, [half * 0.5, y + 0.03, base[0] + 0.42], [half, 0.1, 0.3], 0.03);
  const seat = Math.max(front[0] + 0.32, base[0] + 1.02);
  const rows = p.bed != null ? [seat, seat + 0.62] : [seat, Math.min(seat + 0.95, back[0] - 0.5)];
  for (const u of rows) {
    cabinBox(out, [half * 0.55, y + room * 0.24, u], [0.46, room * 0.56, 0.12], 0.07, 0.86);
    cabinBox(out, [half * 0.55, y + room * 0.66, u + 0.09], [0.24, room * 0.22, 0.08], 0.02, 0.9);
  }
}

export function addGreenhouse(out: BodyParts, p: CarProfile, g: Greenhouse): void {
  const pts = p.glass;
  const base = pts[0] ?? [1.5, 1];
  const front = pts[1] ?? [2.2, 1.4];
  const rear = pts[pts.length - 2] ?? [3.5, 1.4];
  const back = pts[pts.length - 1] ?? [4.2, 1];
  const c = CAR_BODY;
  const isPickup = p.bed != null;
  // A curved sheet: rows from `lo` to `hi`, columns from the middle to the edge.
  const sheet = (
    slotAt: (s: number, t: number) => Slot,
    at: (s: number, t: number) => Vec3,
    cols: readonly number[],
    rows: readonly number[],
    outward: THREE.Vector3,
  ): void => {
    const eps = 1e-3;
    const normalAt = (s: number, t: number): Vec3 => {
      const q = (a: number, b: number): THREE.Vector3 => new THREE.Vector3(...at(a, b));
      const ds = q(Math.min(1, s + eps), t).sub(q(Math.max(-1, s - eps), t));
      const dt = q(s, Math.min(1, t + eps)).sub(q(s, Math.max(0, t - eps)));
      const n = ds.cross(dt).normalize();
      if (n.dot(outward) < 0) n.negate();
      return [n.x, n.y, n.z];
    };
    for (let i = 1; i < cols.length; i += 1) {
      for (let j = 1; j < rows.length; j += 1) {
        const [s0, s1, t0, t1] = [cols[i - 1] ?? 0, cols[i] ?? 0, rows[j - 1] ?? 0, rows[j] ?? 0];
        const v = (s: number, t: number) => ({ at: at(s, t), normal: normalAt(s, t) });
        const slot = slotAt((s0 + s1) / 2, (t0 + t1) / 2);
        const [a, b, d, e] = [v(s0, t0), v(s1, t0), v(s1, t1), v(s0, t1)];
        for (const tri of [
          [a, b, d],
          [a, d, e],
        ] as const) {
          const [x, y, z] = tri.map((k) => new THREE.Vector3(...k.at)) as [
            THREE.Vector3,
            THREE.Vector3,
            THREE.Vector3,
          ];
          const face = y.sub(x).cross(z.sub(x));
          if (face.lengthSq() < 1e-14) continue;
          both(out, slot, face.dot(outward) >= 0 ? tri : [tri[0], tri[2], tri[1]]);
        }
      }
    }
  };
  const bow = (s: number): number => 1 - s * s;
  const cols = [0, 0.3, 0.58, 0.8, 0.925, 1];
  // The windshield: bowed forward in the middle, its painted pillars along the edges,
  // a dark band round the glass.
  sheet(
    (s, t) => (s > 0.925 ? 'paint' : s > 0.8 && t > 0.96 ? 'trim' : t > 0.94 ? 'trim' : 'window'),
    (s, t) => {
      const y = lerp(base[1] - 0.05, front[1], t);
      const u = lerp(base[0] - 0.05 * ((front[0] - base[0]) / (front[1] - base[1])), front[0], t);
      return [
        s * g.edgeAt(y),
        y + 0.012 * bow(s) * t,
        u - bow(s) * lerp(c.windshieldBulgeM, 0.05, t),
      ];
    },
    cols,
    [0, 0.5, 0.94, 1],
    new THREE.Vector3(0, 0.6, -0.8),
  );
  // The rear window (a pickup's cab back wall is nearly flat).
  // Never past the bumper.
  const rearBow = isPickup
    ? 0.015
    : Math.max(0.015, Math.min(c.rearGlassBulgeM, p.length - back[0]));
  const rearEdge = isPickup ? 0.8 : 0.925;
  sheet(
    (s, t) =>
      s > rearEdge ? 'paint' : t > 0.93 || t < 0.1 ? (isPickup ? 'paint' : 'trim') : 'window',
    (s, t) => {
      const y = lerp(back[1] - 0.05, rear[1], t);
      return [
        s * g.edgeAt(y),
        y + 0.012 * bow(s) * t,
        lerp(back[0], rear[0], t) + bow(s) * lerp(rearBow, rearBow * 0.5, t),
      ];
    },
    cols,
    [0, 0.1, 0.5, 0.93, 1],
    new THREE.Vector3(0, 0.4, 0.9),
  );
  // The roof: crowned across, rounded into the side frames, following the profile along.
  const roofAt = (u: number): number => roofLineAt(p, u);
  sheet(
    () => 'paint',
    (s, t) => {
      const uLine = lerp(front[0], rear[0], t);
      const y = roofAt(uLine);
      const bend = Math.sin(t * Math.PI) * 0.018;
      // Rolled down onto the windshield and the rear window at its two ends.
      const roll = Math.sqrt(1 - (1 - Math.min(1, Math.min(t, 1 - t) / 0.12)) ** 2);
      const ends = lerp(-0.05, rearBow * 0.5, t) * bow(s);
      const rail = 1 - Math.max(0, (Math.abs(s) - 0.86) / 0.14) ** 2;
      return [
        s * (g.edgeAt(y) + 0.004),
        y -
          0.012 * roll +
          (c.roofCrownM * (0.72 + 0.28 * bow(s)) + bend * bow(s)) *
            Math.sqrt(Math.max(0, rail)) *
            roll +
          0.012 * bow(s),
        uLine + ends,
      ];
    },
    [0, 0.34, 0.66, 0.86, 0.94, 0.985, 1],
    [0, 0.03, 0.1, 0.3, 0.5, 0.7, 0.9, 0.97, 1],
    new THREE.Vector3(0, 1, 0),
  );
  // The sides: a painted frame with the window openings, their dark surround and the glass
  // a few millimeters behind it, on the plane the greenhouse leans in.
  const flat = (
    slot: Slot,
    points: readonly ProfilePoint[],
    holes: ReadonlyArray<readonly ProfilePoint[]>,
    off: number,
  ): void => {
    const shape = new THREE.Shape(points.map(([u, v]) => new THREE.Vector2(u, v)));
    for (const h of holes)
      shape.holes.push(new THREE.Path(h.map(([u, v]) => new THREE.Vector2(u, v))));
    const geometry = new THREE.ShapeGeometry(shape, 1);
    const pos = geometry.getAttribute('position');
    const index = geometry.index;
    const low = g.edgeAt(base[1]);
    const high = g.edgeAt(front[1]);
    const n = new THREE.Vector3(front[1] - base[1], low - high, 0).normalize();
    const vertex = (i: number) => {
      const v = pos.getY(i);
      return {
        at: [g.edgeAt(v) + off, v, pos.getX(i)] as Vec3,
        normal: [n.x, n.y, 0] as Vec3,
      };
    };
    const count = index?.count ?? pos.count;
    for (let i = 0; i < count; i += 3) {
      const tri = [0, 1, 2].map((k) => vertex(index?.getX(i + k) ?? i + k)) as [
        ReturnType<typeof vertex>,
        ReturnType<typeof vertex>,
        ReturnType<typeof vertex>,
      ];
      const [x, y, z] = tri.map((k) => new THREE.Vector3(...k.at)) as [
        THREE.Vector3,
        THREE.Vector3,
        THREE.Vector3,
      ];
      const right = y.sub(x).cross(z.sub(x)).x >= 0;
      both(out, slot, right ? tri : [tri[0], tri[2], tri[1]]);
    }
    geometry.dispose();
  };
  const silhouette: ProfilePoint[] = [
    [base[0] - 0.06, base[1] - 0.05],
    ...pts,
    [back[0] + 0.01, back[1] - 0.05],
  ];
  const grown = (w: readonly ProfilePoint[], by: number): ProfilePoint[] => {
    const cu = w.reduce((a, q) => a + q[0], 0) / w.length;
    const cv = w.reduce((a, q) => a + q[1], 0) / w.length;
    // Away from the middle, so a corner near it never crosses the opposite edge.
    return w.map(([u, v]) => {
      const k = by / Math.max(1e-6, Math.hypot(u - cu, v - cv));
      return [u + (u - cu) * k, v + (v - cv) * k];
    });
  };
  flat('paint', silhouette, g.windows, 0.004);
  for (const w of g.windows) {
    flat('trim', grown(w, 0.006), [grown(w, -0.02)], 0.002);
    flat('window', grown(w, 0.002), [], 0);
  }
  for (const [from, to] of g.pillars) {
    const vs = [base[1] + 0.02, roofAt((from + to) / 2) - 0.04] as const;
    flat(
      'trim',
      [
        [from, vs[0]],
        [to, vs[0]],
        [to, vs[1]],
        [from, vs[1]],
      ],
      [],
      0.006,
    );
  }
  addCabin(out, p, g);
}

/** The body, its greenhouse and its details as one geometry per slot. */
export function createCarBody(
  p: CarProfile,
  type: CarBodyType,
  greenhouse: Greenhouse,
  details: readonly BodyDetail[],
): Array<{ slot: Slot; geometry: THREE.BufferGeometry }> {
  const out: BodyParts = new Map();
  const surface = new Surface(lowerBody(p, type));
  for (let i = 0; i < surface.slots.length; i += 1) {
    const slot = surface.slots[i] ?? 'paint';
    const tri = [0, 1, 2].map((k) => {
      const o = i * 9 + k * 3;
      const v = (from: Float32Array): Vec3 => [from[o] ?? 0, from[o + 1] ?? 0, from[o + 2] ?? 0];
      return { at: v(surface.position), normal: v(surface.normal) };
    });
    // The half was built with x to the left of travel; its triangles face out on +x.
    both(out, slot, tri);
  }
  addGreenhouse(out, p, greenhouse);
  for (const d of details) layDetail(out, surface, d);
  return [...out].map(([slot, list]) => {
    const geometry = new THREE.BufferGeometry();
    const interleaved = new Float32Array(list);
    const n = interleaved.length / 6;
    const position = new Float32Array(n * 3);
    const normal = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) {
      position.set(interleaved.subarray(i * 6, i * 6 + 3), i * 3);
      normal.set(interleaved.subarray(i * 6 + 3, i * 6 + 6), i * 3);
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    return { slot, geometry };
  });
}
