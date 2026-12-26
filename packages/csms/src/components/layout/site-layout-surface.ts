// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The fine structure of the large surfaces of the 3D site layout: asphalt
// aggregate, concrete, grass, brick, siding, shingles and so on. A surface is a
// small tileable texture made in code (no file) that a standard material reads
// at its real size in meters from the world position of each pixel, so the
// merged model kits need no texture coordinates, a wall of any length keeps its
// brick size, and one extra texture replaces thousands of modelled ribs and
// joints. Far away the texture averages out to the plain color, so nothing
// flickers.
//
// Texture channels: r the brightness (128 is unchanged), g and b the slope of
// the relief along and up the face, a the slow stains of a grain surface, the
// joint mask of a patterned one or, between leaves, the gaps.

import { SURFACE_TILE } from '@evtivity/lib/site-layout-design';
import * as THREE from 'three';
import { coarsePointer } from './site-layout-device';

const IN = 0.0254;

export const SURFACE_LOOKS = [
  'asphalt',
  'concrete',
  'grass',
  'mulch',
  'bark',
  'foliage',
  'water',
  'stucco',
  'membrane',
  'brick',
  'stone',
  'siding',
  'shingle',
  'wood',
  'ribs',
  'rooms',
] as const;
export type SurfaceLook = (typeof SURFACE_LOOKS)[number];

interface LookSpec {
  /** The size of one texture tile in meters, along and up the face. */
  tileM: readonly [number, number];
  px: readonly [number, number];
  /** How much of the texture's brightness shows, how strong its relief is. */
  tone: number;
  relief: number;
  /** Grain surfaces: slow stains, their strength and tile size in meters. */
  stain?: { strength: number; tileM: number };
  /** Patterned surfaces: the color of the joints. */
  joint?: string;
  draw: (t: Texel) => void;
}

/**
 * Real sizes of the patterns:
 * - brick: a modular brick with its 3/8 in joint, 8 by 2 2/3 in (ASTM C216
 *   modular size 7 5/8 by 2 1/4 in; `SURFACE_TILE.brick`).
 * - stone: 0.6 by 0.3 m blocks in running bond (`SURFACE_TILE.stoneM`).
 * - siding: horizontal lap siding with a 4 in exposure (the common
 *   double 4 in vinyl profile; the size not read in a standard).
 * - shingle: three tab strip shingles, 36 in long with 12 in tabs, 5 in to the
 *   weather, each course offset by half a tab (the common product size).
 * - wood: boards 0.15 m wide (`SURFACE_TILE.woodBoardM`).
 * - ribs: a wall panel rib every 0.2 m (`SURFACE_TILE.metalRibM`).
 * - membrane: roll roofing 1 m wide (the common 39 3/8 in roll).
 * - concrete: a plain finish, its texture without a source (derived by eye).
 * - foliage: leaves 6 to 9 cm long with gaps between them, so the edge of a
 *   leaf mass is ragged and the sky shows through it.
 * - rooms: what shows dimly behind building and bus glazing: bays 1.35 m wide, some
 *   lit, some with a blind part way down, a ceiling line every 3.3 m (derived, a
 *   common office module; no source).
 * - asphalt: a dense surface course with 3/8 to 1/2 in aggregate (the common
 *   parking lot mix), the stones drawn 4 to 12 mm.
 */
const LOOKS: Readonly<Record<SurfaceLook, LookSpec>> = {
  asphalt: {
    tileM: [1.5, 1.5],
    px: [512, 512],
    tone: 0.9,
    relief: 0.5,
    stain: { strength: 0.16, tileM: 23 },
    draw: drawAsphalt,
  },
  concrete: {
    tileM: [1.6, 1.6],
    px: [512, 512],
    tone: 0.8,
    relief: 0.25,
    stain: { strength: 0.12, tileM: 7 },
    draw: drawConcrete,
  },
  grass: {
    tileM: [1.8, 1.8],
    px: [512, 512],
    tone: 1,
    relief: 0.8,
    stain: { strength: 0.13, tileM: 43 },
    draw: drawGrass,
  },
  mulch: {
    tileM: [0.8, 0.8],
    px: [256, 256],
    tone: 1,
    relief: 1,
    stain: { strength: 0.15, tileM: 3 },
    draw: drawMulch,
  },
  bark: {
    tileM: [0.5, 1],
    px: [256, 256],
    tone: 1,
    relief: 1,
    stain: { strength: 0.1, tileM: 2 },
    draw: drawBark,
  },
  foliage: {
    tileM: [1.1, 1.1],
    px: [256, 256],
    tone: 1,
    relief: 1.2,
    draw: drawFoliage,
  },
  water: {
    tileM: [2.6, 2.6],
    px: [256, 256],
    tone: 0,
    relief: 0.5,
    stain: { strength: 0, tileM: 9 },
    draw: drawWater,
  },
  stucco: {
    tileM: [0.6, 0.6],
    px: [256, 256],
    tone: 0.6,
    relief: 0.5,
    stain: { strength: 0.05, tileM: 5 },
    draw: drawStucco,
  },
  membrane: {
    tileM: [1, 4],
    px: [256, 512],
    tone: 0.7,
    relief: 0.3,
    draw: drawMembrane,
  },
  brick: {
    tileM: [8 * SURFACE_TILE.brick.widthM, 14 * SURFACE_TILE.brick.courseM],
    px: [512, 512],
    tone: 1,
    relief: 0.8,
    joint: '#b4aca0',
    draw: (t) => {
      drawBond(t, { cols: 8, rows: 14, joint: 0.375 * IN, spread: 0.13 });
    },
  },
  stone: {
    tileM: [6 * SURFACE_TILE.stoneM.widthM, 10 * SURFACE_TILE.stoneM.heightM],
    px: [512, 512],
    tone: 1,
    relief: 0.8,
    joint: '#8d877c',
    draw: (t) => {
      drawBond(t, { cols: 6, rows: 10, joint: 0.012, spread: 0.09 });
    },
  },
  siding: {
    tileM: [3.6, 16 * IN],
    px: [128, 256],
    tone: 1,
    relief: 0.7,
    draw: drawSiding,
  },
  shingle: {
    tileM: [36 * IN, 30 * IN],
    px: [512, 512],
    tone: 1,
    relief: 0.8,
    draw: drawShingle,
  },
  wood: {
    tileM: [8 * SURFACE_TILE.woodBoardM, 2.4],
    px: [512, 256],
    tone: 1,
    relief: 0.6,
    draw: drawWood,
  },
  ribs: {
    tileM: [4 * SURFACE_TILE.metalRibM, 0.8],
    px: [256, 8],
    tone: 1,
    relief: 1,
    draw: drawRibs,
  },
  rooms: { tileM: [10.8, 3.3], px: [256, 128], tone: 1, relief: 0, draw: drawRooms },
};

/** A texture being drawn: its height field in meters and its two value channels. */
interface Texel {
  /** 1 at the full size of the look, 0.5 when drawn at half: scales strokes and counts. */
  k: number;
  w: number;
  h: number;
  /** Meters per texel along and up. */
  mx: number;
  my: number;
  tone: Float32Array;
  height: Float32Array;
  extra: Float32Array;
}

/** A repeatable random generator (mulberry32). */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** Tileable value noise of `cols` by `rows` cells over the texture, -1 to 1. */
function noise(w: number, h: number, cols: number, rows: number, seed: number): Float32Array {
  const rand = random(seed);
  const grid = Float32Array.from({ length: cols * rows }, () => rand() * 2 - 1);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const fy = (y / h) * rows;
    const y0 = Math.floor(fy);
    const ty = smooth(fy - y0);
    for (let x = 0; x < w; x += 1) {
      const fx = (x / w) * cols;
      const x0 = Math.floor(fx);
      const tx = smooth(fx - x0);
      const at = (cx: number, cy: number): number => grid[(cy % rows) * cols + (cx % cols)] ?? 0;
      const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
      const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
      out[y * w + x] = a + (b - a) * ty;
    }
  }
  return out;
}

/** Adds `strength` of octaves of noise, each twice as fine and half as strong. */
function addClouds(to: Float32Array, t: Texel, cells: number, octaves: number, strength: number) {
  let s = strength;
  let c = cells;
  for (let i = 0; i < octaves; i += 1) {
    const n = noise(t.w, t.h, c, c, 101 + i * 17 + c);
    for (let k = 0; k < to.length; k += 1) to[k] = (to[k] ?? 0) + (n[k] ?? 0) * s;
    s /= 2;
    c *= 2;
  }
}

/** Calls `f` on every texel within a stroke of half width `r` texels from (x, y), wrapping at the edges. */
function stroke(
  t: Texel,
  x: number,
  y: number,
  dx: number,
  dy: number,
  r: number,
  f: (i: number, along: number, across: number) => void,
): void {
  // Sizes are in px of the full texture.
  dx *= t.k;
  dy *= t.k;
  r *= t.k;
  const len = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(len));
  const nx = len > 0 ? -dy / len : 1;
  const ny = len > 0 ? dx / len : 0;
  const wide = Math.max(0, Math.ceil(r - 0.5));
  for (let s = 0; s <= steps; s += 1) {
    const k = s / steps;
    for (let o = -wide; o <= wide; o += 1) {
      const px = Math.round(x + dx * k + nx * o);
      const py = Math.round(y + dy * k + ny * o);
      const i = (((py % t.h) + t.h) % t.h) * t.w + (((px % t.w) + t.w) % t.w);
      f(i, k, wide > 0 ? o / wide : 0);
    }
  }
}

/** A round stone or pit: `f` gets the texel and 1 at the middle to 0 at the rim. */
function disc(t: Texel, x: number, y: number, r: number, f: (i: number, k: number) => void): void {
  // `r` in px of the full texture; a grain stays at least one px.
  r = Math.max(0.6, r * t.k);
  const n = Math.ceil(r);
  for (let oy = -n; oy <= n; oy += 1) {
    for (let ox = -n; ox <= n; ox += 1) {
      const d = Math.hypot(ox, oy) / r;
      if (d > 1) continue;
      const px = (((Math.round(x) + ox) % t.w) + t.w) % t.w;
      const py = (((Math.round(y) + oy) % t.h) + t.h) % t.h;
      f(py * t.w + px, Math.sqrt(1 - d * d));
    }
  }
}

function drawAsphalt(t: Texel): void {
  const rand = random(11);
  for (let i = 0; i < t.tone.length; i += 1) t.tone[i] = 0.86 + rand() * 0.16;
  for (let n = 0; n < 9000; n += 1) {
    const r = 0.7 + rand() ** 2 * 1.7;
    const shade = 0.72 + rand() ** 1.5 * 0.85;
    disc(t, rand() * t.w, rand() * t.h, r, (i, k) => {
      t.tone[i] = shade;
      t.height[i] = 0.0022 * k * r;
    });
  }
  addClouds(t.extra, t, 3, 4, 0.55);
}

function drawConcrete(t: Texel): void {
  const rand = random(23);
  addClouds(t.tone, t, 5, 5, 0.07);
  for (let i = 0; i < t.tone.length; i += 1)
    t.tone[i] = 1 + (t.tone[i] ?? 0) + (rand() - 0.5) * 0.08;
  addClouds(t.height, t, 40, 3, 0.0004);
  for (let n = 0; n < 260; n += 1) {
    const r = 0.8 + rand() * 1.2;
    disc(t, rand() * t.w, rand() * t.h, r, (i, k) => {
      t.tone[i] = (t.tone[i] ?? 1) * (1 - 0.22 * k);
      t.height[i] = (t.height[i] ?? 0) - 0.0012 * k;
    });
  }
  addClouds(t.extra, t, 3, 4, 0.55);
}

function drawGrass(t: Texel): void {
  const rand = random(37);
  t.tone.fill(0.5);
  for (let n = 0; n < 17000; n += 1) {
    const a = rand() * Math.PI * 2;
    const len = 5 + rand() * 11;
    // Later blades lie on top and catch more light.
    const shade = 0.62 + (n / 17000) * 0.5 + rand() * 0.28;
    stroke(t, rand() * t.w, rand() * t.h, Math.cos(a) * len, Math.sin(a) * len, 0.9, (i, k) => {
      t.tone[i] = shade * (0.75 + 0.3 * k);
      t.height[i] = 0.004 * k + (n / 17000) * 0.006;
    });
  }
  addClouds(t.extra, t, 3, 5, 0.55);
}

function drawMulch(t: Texel): void {
  const rand = random(41);
  t.tone.fill(0.45);
  for (let n = 0; n < 1500; n += 1) {
    const a = rand() * Math.PI * 2;
    const len = 8 + rand() * 14;
    const shade = 0.6 + rand() * 0.95;
    const lift = rand() * 0.008;
    stroke(
      t,
      rand() * t.w,
      rand() * t.h,
      Math.cos(a) * len,
      Math.sin(a) * len,
      2 + rand() * 1.4,
      (i, _k, o) => {
        t.tone[i] = shade * (1 - 0.25 * Math.abs(o));
        t.height[i] = lift + 0.004 * (1 - Math.abs(o));
      },
    );
  }
  addClouds(t.extra, t, 3, 3, 0.55);
}

function drawBark(t: Texel): void {
  const long = noise(t.w, t.h, 22, 5, 5);
  const fine = noise(t.w, t.h, 60, 14, 6);
  for (let i = 0; i < t.tone.length; i += 1) {
    const ridge = 1 - Math.abs(long[i] ?? 0) * 1.6;
    const v = Math.max(-1, Math.min(1, ridge + (fine[i] ?? 0) * 0.35));
    t.tone[i] = 0.95 + v * 0.35;
    t.height[i] = v * 0.006;
  }
  addClouds(t.extra, t, 3, 3, 0.55);
}

function drawFoliage(t: Texel): void {
  const rand = random(53);
  t.tone.fill(0.3);
  t.extra.fill(-1);
  for (let n = 0; n < 560; n += 1) {
    const a = rand() * Math.PI * 2;
    const len = 14 + rand() * 7;
    const wide = 2.6 + rand() * 1.4;
    const shade = 0.55 + (n / 560) * 0.5 + rand() * 0.4;
    const [x, y] = [rand() * t.w, rand() * t.h];
    // A leaf: pointed at both ends, a light midrib.
    stroke(t, x, y, Math.cos(a) * len, Math.sin(a) * len, wide, (i, k, o) => {
      if (Math.abs(o) > Math.sin(Math.PI * Math.min(1, 0.08 + k * 0.92)) + 0.1) return;
      t.tone[i] = shade * (Math.abs(o) < 0.2 ? 1.12 : 1 - 0.1 * Math.abs(o));
      t.height[i] = (n / 560) * 0.02 + 0.004 * (1 - Math.abs(o));
      t.extra[i] = 1;
    });
  }
}

/** Ripples of a light breeze: slopes of a few degrees, no change of color. */
function drawWater(t: Texel): void {
  t.tone.fill(1);
  addClouds(t.height, t, 6, 3, 0.014);
}

function drawStucco(t: Texel): void {
  addClouds(t.height, t, 32, 3, 0.0012);
  addClouds(t.tone, t, 24, 3, 0.06);
  for (let i = 0; i < t.tone.length; i += 1) t.tone[i] = 1 + (t.tone[i] ?? 0);
  addClouds(t.extra, t, 3, 3, 0.55);
}

/** Granule surfaced rolls: a lap line along each roll, its end lap every 4 m. */
function drawMembrane(t: Texel): void {
  const rand = random(61);
  addClouds(t.tone, t, 4, 4, 0.1);
  for (let y = 0; y < t.h; y += 1) {
    for (let x = 0; x < t.w; x += 1) {
      const i = y * t.w + x;
      const lap = x * t.mx < 0.012 || y * t.my < 0.016;
      t.tone[i] = (1 + (t.tone[i] ?? 0) + (rand() - 0.5) * 0.12) * (lap ? 0.62 : 1);
      t.height[i] = lap ? -0.002 : 0;
    }
  }
}

/** Bricks or blocks in running bond, each with its own tone, the joints 1 in the mask. */
function drawBond(
  t: Texel,
  o: { cols: number; rows: number; joint: number; spread: number },
): void {
  const rand = random(71);
  const tones = Array.from({ length: o.cols * o.rows }, () => 1 + (rand() - 0.5) * 2 * o.spread);
  const bw = (t.w * t.mx) / o.cols;
  const bh = (t.h * t.my) / o.rows;
  for (let y = 0; y < t.h; y += 1) {
    const v = (y + 0.5) * t.my;
    const row = Math.floor(v / bh);
    for (let x = 0; x < t.w; x += 1) {
      const u = (x + 0.5) * t.mx + (row % 2) * (bw / 2);
      const col = Math.floor(u / bw) % o.cols;
      const du = Math.min(u % bw, bw - (u % bw));
      const dv = Math.min(v % bh, bh - (v % bh));
      const inside = Math.min(du, dv) - o.joint / 2;
      const i = y * t.w + x;
      const soft = Math.max(0, Math.min(1, inside / (t.mx * 1.2) + 0.5));
      t.extra[i] = (1 - soft) * 2 - 1;
      t.tone[i] =
        ((tones[row * o.cols + col] ?? 1) + (rand() - 0.5) * 0.16) * soft + 0.9 * (1 - soft);
      t.height[i] = soft * o.joint * 0.35;
    }
  }
}

/** Lap siding: each course leans out to its butt edge, which shades the course below. */
function drawSiding(t: Texel): void {
  const courses = 4;
  const exposure = (t.h * t.my) / courses;
  for (let y = 0; y < t.h; y += 1) {
    const v = ((y + 0.5) * t.my) % exposure;
    const k = v / exposure;
    for (let x = 0; x < t.w; x += 1) {
      const i = y * t.w + x;
      // k runs up a course: the butt at the bottom stands out, the top tucks in.
      t.height[i] = 0.012 * (1 - k);
      t.tone[i] = k > 0.93 ? 0.55 : k > 0.85 ? 0.88 : k < 0.04 ? 1.06 : 1;
    }
  }
}

/** Three tab strip shingles with their cutouts and mineral granules. */
function drawShingle(t: Texel): void {
  const rand = random(83);
  const rows = 6;
  const tab = 12 * IN;
  const course = (t.h * t.my) / rows;
  const tones = Array.from({ length: rows * 3 }, () => 0.85 + rand() * 0.32);
  for (let y = 0; y < t.h; y += 1) {
    const v = (y + 0.5) * t.my;
    const row = Math.floor(v / course);
    const k = (v % course) / course;
    for (let x = 0; x < t.w; x += 1) {
      const u = (x + 0.5) * t.mx + (row % 2) * (tab / 2);
      const col = Math.floor(u / tab) % 3;
      const edge = Math.min(u % tab, tab - (u % tab));
      const cut = edge < 0.0055;
      const i = y * t.w + x;
      const shadow = k > 0.93 ? 0.5 : k > 0.86 ? 0.82 : 1;
      t.tone[i] = (tones[row * 3 + col] ?? 1) * shadow * (cut ? 0.55 : 1) * (0.86 + rand() * 0.28);
      t.height[i] = 0.004 * (1 - k) - (cut ? 0.003 : 0);
    }
  }
}

function drawWood(t: Texel): void {
  const rand = random(97);
  const boards = 8;
  const bw = t.w / boards;
  const tones = Array.from({ length: boards }, () => 0.88 + rand() * 0.24);
  const grain = noise(t.w, t.h, 128, 5, 9);
  const wave = noise(t.w, t.h, 16, 4, 12);
  for (let y = 0; y < t.h; y += 1) {
    for (let x = 0; x < t.w; x += 1) {
      const i = y * t.w + x;
      const board = Math.floor(x / bw);
      const at = (x % bw) * t.mx;
      const gap = at < 0.004;
      t.tone[i] =
        (tones[board] ?? 1) *
        (1 + (grain[i] ?? 0) * 0.13 + (wave[i] ?? 0) * 0.08) *
        (gap ? 0.45 : 1);
      t.height[i] = gap ? -0.004 : (grain[i] ?? 0) * 0.0004;
    }
  }
}

/** Trapezoid ribs of a wall panel, 25 mm deep, every 0.2 m. */
function drawRibs(t: Texel): void {
  for (let x = 0; x < t.w; x += 1) {
    const u = (((x + 0.5) * t.mx) % SURFACE_TILE.metalRibM) / SURFACE_TILE.metalRibM;
    const up = Math.max(0, Math.min(1, u < 0.5 ? (u - 0.1) / 0.12 : (0.72 - u) / 0.12));
    for (let y = 0; y < t.h; y += 1) {
      const i = y * t.w + x;
      t.height[i] = 0.025 * smooth(up);
      t.tone[i] = 0.9 + 0.12 * up;
    }
  }
}

/** Dim rooms behind glass: bays of their own brightness, blinds, a bright ceiling edge, a dark sill. */
function drawRooms(t: Texel): void {
  const rand = random(113);
  const bays = 8;
  const lit = Array.from({ length: bays }, () => 0.62 + rand() * 0.7);
  const blind = Array.from({ length: bays }, () => (rand() < 0.45 ? 0.35 + rand() * 0.45 : 0));
  const soft = noise(t.w, t.h, 24, 8, 21);
  for (let y = 0; y < t.h; y += 1) {
    const v = (y + 0.5) / t.h;
    for (let x = 0; x < t.w; x += 1) {
      const u = ((x + 0.5) / t.w) * bays;
      const bay = Math.floor(u) % bays;
      const edge = Math.min(u % 1, 1 - (u % 1));
      const wall = Math.min(1, edge / 0.06);
      const depth = 0.62 + 0.55 * v + (soft[y * t.w + x] ?? 0) * 0.16;
      const down = 1 - (blind[bay] ?? 0);
      const slat = (y % 3 === 0 ? 0.9 : 1.05) * 1.35;
      t.tone[y * t.w + x] =
        (v > down && (blind[bay] ?? 0) > 0 ? slat : (lit[bay] ?? 1) * depth) * (0.75 + 0.25 * wall);
    }
  }
  // No joints: the mask stays off.
  t.extra.fill(-1);
}

const cache = new Map<string, Uint8Array<ArrayBuffer>>();

/** The longest side of a surface texture on a phone or tablet, in px. */
export const TOUCH_SURFACE_PX = 256;

/** The size a surface is drawn at: at most `TOUCH_SURFACE_PX` a side with `small`. */
export function surfaceSize(look: SurfaceLook, small: boolean): readonly [number, number] {
  const [w, h] = LOOKS[look].px;
  const k = small ? Math.min(1, TOUCH_SURFACE_PX / Math.max(w, h)) : 1;
  return [w * k, h * k];
}

/** The pixels of a surface texture (made once per page and size), RGBA. */
export function surfacePixels(look: SurfaceLook, small = false): Uint8Array<ArrayBuffer> {
  const [w, h] = surfaceSize(look, small);
  const key = `${look}:${String(w)}`;
  const cached = cache.get(key);
  if (cached != null) return cached;
  const spec = LOOKS[look];
  const t: Texel = {
    k: w / spec.px[0],
    w,
    h,
    mx: spec.tileM[0] / w,
    my: spec.tileM[1] / h,
    tone: new Float32Array(w * h),
    height: new Float32Array(w * h),
    extra: new Float32Array(w * h),
  };
  spec.draw(t);
  const out = new Uint8Array(w * h * 4);
  const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  // The mean brightness is 1, so a surface keeps its color from far away.
  let sum = 0;
  for (const v of t.tone) sum += v;
  const mean = sum / t.tone.length;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const slope = (a: number, b: number, d: number): number =>
        ((t.height[a] ?? 0) - (t.height[b] ?? 0)) / (2 * d);
      const gx = slope(y * w + ((x + 1) % w), y * w + ((x + w - 1) % w), t.mx);
      const gy = slope(((y + 1) % h) * w + x, ((y + h - 1) % h) * w + x, t.my);
      out[i * 4] = byte(((t.tone[i] ?? 1) / mean) * 128);
      out[i * 4 + 1] = byte(128 + Math.max(-1, Math.min(1, gx)) * 127);
      out[i * 4 + 2] = byte(128 + Math.max(-1, Math.min(1, gy)) * 127);
      out[i * 4 + 3] = byte(128 + Math.max(-1, Math.min(1, t.extra[i] ?? 0)) * 127);
    }
  }
  cache.set(key, out);
  return out;
}

/** The texture of a surface for one scene (the caller disposes it). */
export function surfaceTexture(look: SurfaceLook, small = coarsePointer()): THREE.DataTexture {
  const [w, h] = surfaceSize(look, small);
  const texture = new THREE.DataTexture(surfacePixels(look, small), w, h, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Whether a surface follows the slope of its face (courses, ribs), not a world axis. */
const PATTERNED: ReadonlySet<SurfaceLook> = new Set<SurfaceLook>([
  'membrane',
  'brick',
  'stone',
  'siding',
  'shingle',
  'wood',
  'ribs',
  'rooms',
]);

const DECLARE = /* glsl */ `
uniform sampler2D surfMap;
uniform vec2 surfScale;
uniform vec4 surfAmount;
uniform vec3 surfJoint;
`;

// After the normal is known: the world position and normal of the pixel give the
// face's own axes, the texture its tone, relief and joints. On a pattern the
// gradients are taken from the world position, so a change of axis draws no line.
const APPLY = /* glsl */ `
{
  vec3 surfP = cameraPosition - ( vec4( vViewPosition, 0.0 ) * viewMatrix ).xyz;
  vec3 surfN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
  vec3 surfT;
  vec3 surfB;
  #ifdef SURF_PATTERN
    surfT = abs( surfN.y ) > 0.97 ? vec3( 1.0, 0.0, 0.0 ) : normalize( vec3( surfN.z, 0.0, - surfN.x ) );
    surfB = cross( surfN, surfT );
  #else
    #ifdef SURF_LEAF
      // Leaves are shaded as part of their crown: their own plane comes from the position.
      vec3 surfA = abs( cross( dFdx( surfP ), dFdy( surfP ) ) );
    #else
      vec3 surfA = abs( surfN );
    #endif
    surfT = surfA.x > surfA.y && surfA.x > surfA.z ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
    surfB = surfA.y >= surfA.x && surfA.y >= surfA.z ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 );
  #endif
  vec2 surfUv = vec2( dot( surfP, surfT ), dot( surfP, surfB ) );
  #ifdef SURF_GRAIN
    // A change of axis takes the texture's mean for a pixel, which does not show on grain.
    vec4 surfS = texture2D( surfMap, surfUv * surfScale );
  #else
    vec3 surfDx = dFdx( surfP );
    vec3 surfDy = dFdy( surfP );
    vec2 surfGx = vec2( dot( surfDx, surfT ), dot( surfDx, surfB ) );
    vec2 surfGy = vec2( dot( surfDy, surfT ), dot( surfDy, surfB ) );
    vec4 surfS = textureGrad( surfMap, surfUv * surfScale, surfGx * surfScale, surfGy * surfScale );
  #endif
  #ifdef SURF_LEAF
    if ( surfS.a < 0.42 ) discard;
  #endif
  diffuseColor.rgb *= mix( 1.0, surfS.r * 1.9922, surfAmount.x );
  #ifdef SURF_PATTERN
    diffuseColor.rgb = mix( diffuseColor.rgb, surfJoint, smoothstep( 0.55, 0.95, surfS.a ) );
  #elif ! defined( SURF_LEAF )
    float surfW = surfAmount.w;
    // Turned against the tile's own axes and gone at a grazing look, where rows of the
    // repeated tile would line up into stripes toward the horizon.
    mat2 surfTurn = mat2( 0.8, 0.6, - 0.6, 0.8 ) * surfW;
    float surfL = texture2D( surfMap, surfTurn * surfUv + 0.37 ).a - 0.5;
    surfL *= smoothstep( 0.08, 0.45, abs( dot( normalize( vViewPosition ), normal ) ) );
    diffuseColor.rgb *= 1.0 + surfL * 2.0 * surfAmount.z * surfJoint;
  #endif
  vec2 surfSlope = ( surfS.gb - 0.50196 ) * 2.0 * surfAmount.y;
  normal = normalize( normal - mat3( viewMatrix ) * ( surfT * surfSlope.x + surfB * surfSlope.y ) );
}
`;

/**
 * The user data field naming what a material adds to its shader (a surface, a
 * state light), so merged meshes tell materials apart by it and copies keep it.
 */
export const OWN_SHADER = 'ownShader';

/** Lays a surface on a standard material. `texture` comes from `surfaceTexture`. */
export function applySurface(
  material: THREE.MeshStandardMaterial,
  look: SurfaceLook,
  texture: THREE.Texture,
): void {
  const spec = LOOKS[look];
  const patterned = PATTERNED.has(look);
  const kind = patterned ? 'PATTERN' : look === 'foliage' ? 'LEAF' : 'GRAIN';
  const stain = spec.stain;
  // Grain: how the slow stains tint each color channel (grass turns yellow where it is dry).
  const joint = patterned
    ? new THREE.Color(spec.joint ?? '#ffffff')
    : look === 'grass'
      ? new THREE.Color(1.6, 0.9, 1.1)
      : new THREE.Color(1, 1, 1);
  material.userData[OWN_SHADER] = look;
  material.onBeforeCompile = (shader) => {
    shader.uniforms['surfMap'] = { value: texture };
    shader.uniforms['surfScale'] = {
      value: new THREE.Vector2(1 / spec.tileM[0], 1 / spec.tileM[1]),
    };
    shader.uniforms['surfAmount'] = {
      value: new THREE.Vector4(
        spec.tone,
        spec.relief,
        stain?.strength ?? 0,
        1 / (stain?.tileM ?? 1),
      ),
    };
    shader.uniforms['surfJoint'] = { value: joint };
    shader.fragmentShader = `#define SURF_${kind}\n${shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${DECLARE}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${APPLY}`)}`;
  };
  material.customProgramCacheKey = () => `surface-${kind}`;
}

/** A copy of a material that keeps its own shader part (`Material.clone` drops it). */
export function cloneMaterial(source: THREE.Material): THREE.Material {
  const copy = source.clone();
  if (source.userData[OWN_SHADER] != null) {
    copy.onBeforeCompile = source.onBeforeCompile.bind(source);
    copy.customProgramCacheKey = source.customProgramCacheKey.bind(source);
  }
  return copy;
}

/**
 * Works out the logarithmic depth of a material at its corners instead of at every
 * pixel. A depth written per pixel stops the GPU from skipping the pixels that
 * something nearer covers, which costs most in a tree crown, leaves behind
 * leaves. Only for models of small triangles (under about 1 m): across a small
 * triangle the two depths differ by millimeters.
 */
export function depthPerVertex(material: THREE.Material): void {
  const own = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    own(shader, renderer);
    if (!renderer.capabilities.logarithmicDepthBuffer) return;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float logDepthBufFC;')
      .replace(
        '#include <logdepthbuf_vertex>',
        `if ( isPerspectiveMatrix( projectionMatrix ) ) {
  gl_Position.z = ( log2( max( 1e-6, 1.0 + gl_Position.w ) ) * logDepthBufFC - 1.0 ) * gl_Position.w;
}`,
      );
    shader.fragmentShader = shader.fragmentShader.replace('#include <logdepthbuf_fragment>', '');
  };
  material.customProgramCacheKey = () => `${key}-vertex-depth`;
}

/**
 * Puts a ground plane behind everything else, whatever its height: it is drawn
 * after the opaque models (give its mesh `renderOrder` 1), and only where none of
 * them covers it, so its pixels are shaded once.
 *
 * The models write a logarithmic depth. The plane keeps the ordinary depth of the
 * projection, which is larger than the logarithmic one at every distance past the
 * near limit, so it lies behind them all; and since it writes no depth per pixel,
 * the GPU can skip the covered ones. A parallel camera has no logarithmic depth:
 * there the plane takes a fixed depth. Never use a fixed depth in perspective:
 * the plane reaches behind the camera, and the GPU then drops blocks of it.
 */
export function drawBehindModels(material: THREE.Material): void {
  const own = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    own(shader, renderer);
    shader.vertexShader = shader.vertexShader.replace(
      '#include <logdepthbuf_vertex>',
      'if ( ! isPerspectiveMatrix( projectionMatrix ) ) gl_Position.z = 0.99999 * gl_Position.w;',
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <logdepthbuf_fragment>', '');
  };
  material.customProgramCacheKey = () => `${key}-behind`;
}

/**
 * The shadow of a tree crown: spots of sun fall through it. The pattern is the
 * same all along each ray of the sun (`sun`, from the site to it), so the gaps of
 * the leaves in front line up with those behind. Spots 0.2 to 0.5 m across over
 * about a fifth of the shade (by eye, no source).
 */
export function leafShadow(sun: readonly [number, number, number]): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  const slant = `vec2( ${(sun[0] / sun[1]).toFixed(5)}, ${(sun[2] / sun[1]).toFixed(5)} )`;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLeafP;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvLeafP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLeafP;')
      .replace(
        'void main() {',
        `void main() {
  vec2 leafQ = vLeafP.xz - vLeafP.y * ${slant};
  float leafGap = sin( leafQ.x * 5.3 + 2.4 * sin( leafQ.y * 1.7 + 1.2 * sin( leafQ.x * 0.7 ) ) ) * sin( leafQ.y * 4.4 - leafQ.x * 1.1 + 2.4 * sin( leafQ.x * 2.1 ) );
  leafGap += 0.35 * sin( leafQ.x * 17.0 + leafQ.y * 4.0 ) * sin( leafQ.y * 15.0 - leafQ.x * 5.0 );
  if ( leafGap > 0.42 ) discard;`,
      );
  };
  material.customProgramCacheKey = () => 'leaf-shadow';
  return material;
}
