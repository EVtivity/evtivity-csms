// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Parts shared by the building type models (houses, stores, the warehouse,
// the apartment block): gable and flat roofs, punched windows, doors, porch
// posts and railings. Every model is built in its facade frame: x along the
// facade from 0 to its length, the facade at z = 0 facing +z, the building
// behind it to z = -depth, y up from grade. Sizes without a source here
// (trim, rooftop units, push bars, stoops) are derived, as the standards table
// row "Building parts" lists.

import { ModelParts, boxG, cylG, frontProfileG, sideProfileG } from './site-layout-model-kit';
import type { Pt } from './site-layout-model-kit';
import { rectHole, rectPts } from './regions/generic/site-layout-model-facade-parts';

export const BUILDING_SLOTS = [
  /** The main wall finish: siding, stucco, block or metal cladding. */
  'wall',
  /** The second finish: the foundation, a brick base, a second unit color. */
  'accent',
  /** Roof covering: shingles, membrane, standing seam. */
  'roof',
  /** Painted trim: fascia boards, corner boards, sills, belt boards. */
  'trim',
  /** Window and storefront frames. */
  'frame',
  /** Glazing (lit at night). */
  'glass',
  /** Door leaves and garage doors. */
  'door',
  /** Steel: gutters, coping, railings, roll-up doors, rooftop units, bollards. */
  'metal',
  /** The store sign band, in the operator's brand color. */
  'fascia',
  /** Light fittings (emissive). */
  'light',
] as const;
export type BuildingSlot = (typeof BUILDING_SLOTS)[number];
export type BuildingParts = ModelParts<BuildingSlot>;

const IN = 0.0254;

/**
 * Residential window and door trim: a 3-1/2 in casing (the common 1x4
 * board, actual 3-1/2 in) standing 1 in proud of the wall, a 2 in sill
 * nosing; frames 2 in wide (vinyl and wood double hung units of the class).
 */
export const HOUSE_TRIM = {
  casingM: 3.5 * IN,
  proudM: 1 * IN,
  sillM: 2 * IN,
  frameM: 2 * IN,
} as const;

/** A box from (x0, y0, z0) to (x1, y1, z1). */
export function addBlock(
  p: BuildingParts,
  slot: BuildingSlot,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): void {
  p.add(slot, boxG(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0)), {
    at: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2],
  });
}

/**
 * A base band (foundation, bulkhead, curb) from x0 to x1 under a building
 * `depthM` deep and `heightM` high, standing `outM` proud of the walls, left
 * open at the front across each gap (a door that reaches the ground).
 */
export function addPlinth(
  p: BuildingParts,
  slot: BuildingSlot,
  x0: number,
  x1: number,
  depthM: number,
  heightM: number,
  outM: number,
  gaps: readonly (readonly [number, number])[] = [],
): void {
  addBlock(p, slot, x0 - outM, x1 + outM, 0, heightM, -depthM - outM, -outM);
  let from = x0 - outM;
  for (const [g0, g1] of [...gaps].sort((a, b) => a[0] - b[0])) {
    if (g0 > from) addBlock(p, slot, from, g0, 0, heightM, -outM, outM);
    from = Math.max(from, g1);
  }
  if (x1 + outM > from) addBlock(p, slot, from, x1 + outM, 0, heightM, -outM, outM);
}

export interface GableRoof {
  x0: number;
  x1: number;
  /** The wall lines across the span (the back and the front wall faces). */
  zBack: number;
  zFront: number;
  /** The top of the walls (the plate line). */
  eaveY: number;
  /** Rise over run, 0.5 for a 6 in 12 roof. */
  pitch: number;
  /** Eave and rake overhang. */
  overhangM: number;
}

/**
 * A gable roof with its ridge along x: the two gable end triangles in the
 * wall finish, two roof slabs over the overhangs, the ridge cap, fascia
 * boards along both eaves and a gutter on each. Returns the ridge height.
 */
export function addGableRoof(p: BuildingParts, r: GableRoof): number {
  const half = (r.zFront - r.zBack) / 2;
  const zc = (r.zFront + r.zBack) / 2;
  const rise = half * r.pitch;
  const length = r.x1 - r.x0;
  const xc = (r.x0 + r.x1) / 2;
  // The gable wall infill between the wall plate and the roof.
  p.add(
    'wall',
    sideProfileG(
      [
        [-half, 0],
        [half, 0],
        [0, rise],
      ],
      length,
    ),
    { at: [xc, r.eaveY, zc] },
  );
  const slope = Math.atan(r.pitch);
  const run = half + r.overhangM;
  const slabLen = run / Math.cos(slope);
  const slabT = 0.12;
  const slabW = length + 2 * r.overhangM;
  const ridgeY = r.eaveY + rise;
  for (const side of [1, -1]) {
    // The slab's top runs from the ridge down past the wall by the overhang.
    const midZ = zc + (side * run) / 2;
    const midY = ridgeY - (run * r.pitch) / 2 + slabT / 2 / Math.cos(slope);
    p.add('roof', boxG(slabW, slabT, slabLen), {
      at: [xc, midY, midZ],
      rot: [side * slope, 0, 0],
    });
    // Fascia board and gutter at the eave edge.
    const edgeZ = zc + side * run;
    const edgeY = ridgeY - run * r.pitch;
    addBlock(
      p,
      'trim',
      r.x0 - r.overhangM,
      r.x1 + r.overhangM,
      edgeY - 0.2,
      edgeY + 0.02,
      edgeZ - 0.025,
      edgeZ + 0.025,
    );
    p.add('metal', cylG(0.06, 0.06, slabW, 8), {
      at: [xc, edgeY - 0.12, edgeZ + side * 0.08],
      rot: [0, 0, Math.PI / 2],
    });
  }
  p.add('roof', boxG(slabW, 0.08, 0.3), { at: [xc, ridgeY + 0.06, zc] });
  // Rake boards along the gable ends.
  for (const x of [r.x0 - r.overhangM, r.x1 + r.overhangM]) {
    for (const side of [1, -1]) {
      p.add('trim', boxG(0.05, 0.2, slabLen), {
        at: [x, ridgeY - (run * r.pitch) / 2, zc + (side * run) / 2],
        rot: [side * slope, 0, 0],
      });
    }
  }
  return ridgeY;
}

/**
 * A flat (low slope) roof behind a parapet: the membrane at `roofY`, the
 * parapet walls up to `topY` and a metal coping cap on them.
 */
export function addFlatRoof(
  p: BuildingParts,
  length: number,
  depth: number,
  roofY: number,
  topY: number,
  wall: BuildingSlot = 'wall',
): void {
  const t = 0.25;
  // The membrane stands 3 cm over the wall top so the two faces never share a plane.
  addBlock(p, 'roof', t, length - t, roofY - 0.1, roofY + 0.03, -depth + t, -t);
  addBlock(p, wall, 0, length, roofY - 0.1, topY, -t, 0);
  addBlock(p, wall, 0, length, roofY - 0.1, topY, -depth, -depth + t);
  addBlock(p, wall, 0, t, roofY - 0.1, topY, -depth + t, -t);
  addBlock(p, wall, length - t, length, roofY - 0.1, topY, -depth + t, -t);
  const c = 0.04;
  addBlock(p, 'metal', -c, length + c, topY, topY + 0.06, -t - c, c);
  addBlock(p, 'metal', -c, length + c, topY, topY + 0.06, -depth - c, -depth + t + c);
  addBlock(p, 'metal', -c, t + c, topY, topY + 0.06, -depth + t, -t);
  addBlock(p, 'metal', length - t - c, length + c, topY, topY + 0.06, -depth + t, -t);
}

/**
 * A packaged rooftop unit (heating and cooling) of the light commercial
 * class: about 2.2 by 1.4 m on plan and 1.2 m high, a fan guard on top.
 */
export function addRooftopUnit(p: BuildingParts, x: number, z: number, roofY: number): void {
  addBlock(p, 'metal', x - 1.1, x + 1.1, roofY, roofY + 1.2, z - 0.7, z + 0.7);
  p.add('trim', cylG(0.42, 0.42, 0.06, 16), { at: [x + 0.5, roofY + 1.23, z] });
  for (let i = 0; i < 6; i += 1) {
    addBlock(
      p,
      'trim',
      x - 1.0,
      x - 0.2,
      roofY + 0.3 + i * 0.12,
      roofY + 0.33 + i * 0.12,
      z + 0.7,
      z + 0.72,
    );
  }
}

export interface WindowSpec {
  /** Left edge and sill height of the opening. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The wall face the window stands on (default the facade, z = 0). */
  face?: number;
  /** On a side wall (`face` is its x) or the back wall (`face` is its z). */
  side?: 'left' | 'right' | 'back';
  /** A meeting rail across the middle (double hung). */
  rail?: boolean;
}

/**
 * A punched residential window: the casing round the opening, the frame
 * with a meeting rail, the glass set back and a sill with a nosing.
 */
export function addHouseWindow(p: BuildingParts, s: WindowSpec): void {
  const t = HOUSE_TRIM;
  const local = new ModelParts<BuildingSlot>();
  const c = t.casingM;
  local.add(
    'trim',
    frontProfileG(rectPts(-c, -c, s.w + c, s.h + c), t.proudM, 0, [rectHole(0, 0, s.w, s.h)]),
    { at: [0, 0, t.proudM / 2] },
  );
  const f = t.frameM;
  // Walls are not cut: the frame and glass stand just proud of the wall face, inside the casing.
  local.add(
    'frame',
    frontProfileG(rectPts(0, 0, s.w, s.h), 0.015, 0, [rectHole(f, f, s.w - f, s.h - f)]),
    {
      at: [0, 0, 0.0125],
    },
  );
  if (s.rail !== false)
    addBlockTo(local, 'frame', f, s.w - f, s.h / 2 - f / 2, s.h / 2 + f / 2, 0.005, 0.022);
  addBlockTo(local, 'glass', f, s.w - f, f, s.h - f, 0.001, 0.004);
  addBlockTo(local, 'trim', -c - t.sillM, s.w + c + t.sillM, -c - 0.04, -c, 0, t.proudM + t.sillM);
  placeOnWall(p, local, s);
}

/**
 * A storefront window or entrance: aluminum framing with `cols` lites and an
 * optional transom rail at `railY` above the sill, the glass behind it.
 */
export function addStorefront(
  p: BuildingParts,
  s: WindowSpec & { cols: number; railY?: number; door?: boolean },
): void {
  const local = new ModelParts<BuildingSlot>();
  const f = 0.0508;
  const holes: Pt[][] = [];
  const n = Math.max(1, Math.round(s.cols));
  const pitch = (s.w - f) / n;
  const rails = s.railY != null ? [0, s.railY, s.h] : [0, s.h];
  for (let i = 0; i < n; i += 1) {
    for (let r = 0; r < rails.length - 1; r += 1) {
      const lx0 = f + i * pitch;
      const lx1 = (i + 1) * pitch;
      const ly0 = (rails[r] ?? 0) + (r === 0 ? f : f / 2);
      const ly1 = (rails[r + 1] ?? s.h) - (r === rails.length - 2 ? f : f / 2);
      holes.push(rectHole(lx0, ly0, lx1, ly1));
    }
  }
  // Walls are not cut: the framing stands 0.1 m proud, the glass 4 mm in front of the wall face.
  local.add('frame', frontProfileG(rectPts(0, 0, s.w, s.h), 0.1, 0.002, holes), {
    at: [0, 0, 0.05],
  });
  addBlockTo(local, 'glass', f, s.w - f, f, s.h - f, 0.004, 0.01);
  if (s.door === true) {
    // Push bars across each leaf of the pair, at 0.965 m (the storefront door class).
    for (const x0 of [f, s.w / 2]) {
      local.add('metal', cylG(0.016, 0.016, s.w / 2 - f - 0.2, 8), {
        at: [x0 + (s.w / 2 - f) / 2, 0.965, 0.14],
        rot: [0, 0, Math.PI / 2],
      });
    }
    addBlockTo(local, 'frame', s.w / 2 - f / 2, s.w / 2 + f / 2, f, s.railY ?? s.h, 0, 0.1);
  }
  placeOnWall(p, local, s);
}

/**
 * A residential entry door: casing, a six panel leaf (the stile and rail
 * door of the class, panels raised 6 mm), a lever, a threshold and a stoop.
 */
export function addHouseDoor(
  p: BuildingParts,
  x: number,
  w: number,
  h: number,
  face = 0,
  stoopY = 0,
): void {
  const local = new ModelParts<BuildingSlot>();
  const c = HOUSE_TRIM.casingM;
  local.add(
    'trim',
    frontProfileG(rectPts(-c, 0, w + c, h + c), HOUSE_TRIM.proudM, 0, [rectHole(0, 0.001, w, h)]),
    { at: [0, 0, HOUSE_TRIM.proudM / 2] },
  );
  addBlockTo(local, 'door', 0, w, 0, h, 0.002, 0.02);
  const stile = 0.12;
  const pw = (w - 3 * stile) / 2;
  const rows = [0.15, 0.95, 1.45];
  const heights = [0.7, 0.4, h - 1.45 - 0.15];
  rows.forEach((y, i) => {
    for (const col of [0, 1]) {
      const px = stile + col * (pw + stile);
      addBlockTo(local, 'door', px, px + pw, y, y + (heights[i] ?? 0.4), 0.02, 0.026);
    }
  });
  local.add('metal', cylG(0.025, 0.025, 0.05, 10), {
    at: [w - 0.08, 0.92, 0.045],
    rot: [Math.PI / 2, 0, 0],
  });
  addBlockTo(local, 'metal', w - 0.15, w - 0.06, 0.9, 0.94, 0.06, 0.07);
  // A porch light beside the door.
  addBlockTo(local, 'light', w + c + 0.08, w + c + 0.22, 1.75, 2.0, 0.02, 0.14);
  placeOnWall(p, local, { x, y: stoopY, w, h, face });
  // The stoop: a concrete landing 0.9 m deep in front of the door.
  if (stoopY > 0) addBlock(p, 'accent', x - 0.3, x + w + 0.3, 0, stoopY, face, face + 0.9);
}

/**
 * A sectional overhead garage door: the panel with its horizontal section
 * joints and embossed panels, a row of lites in the top section, the jamb
 * and header trim.
 */
export function addSectionalDoor(
  p: BuildingParts,
  x: number,
  w: number,
  h: number,
  face = 0,
  sections = 4,
): void {
  const local = new ModelParts<BuildingSlot>();
  const c = HOUSE_TRIM.casingM * 1.5;
  local.add(
    'trim',
    frontProfileG(rectPts(-c, 0, w + c, h + c), HOUSE_TRIM.proudM, 0, [rectHole(0, 0.001, w, h)]),
    { at: [0, 0, HOUSE_TRIM.proudM / 2] },
  );
  addBlockTo(local, 'door', 0, w, 0, h, 0.002, 0.02);
  const sh = h / sections;
  for (let i = 1; i < sections; i += 1) {
    addBlockTo(local, 'trim', 0, w, i * sh - 0.01, i * sh + 0.01, 0.02, 0.024);
  }
  // Embossed panels: about 0.8 m wide across each section.
  const cols = Math.max(2, Math.round(w / 0.8));
  const pw = w / cols;
  for (let i = 0; i < sections - 1; i += 1) {
    for (let j = 0; j < cols; j += 1) {
      addBlockTo(
        local,
        'door',
        j * pw + 0.08,
        (j + 1) * pw - 0.08,
        i * sh + 0.09,
        (i + 1) * sh - 0.09,
        0.02,
        0.03,
      );
    }
  }
  for (let j = 0; j < cols; j += 1) {
    addBlockTo(
      local,
      'glass',
      j * pw + 0.1,
      (j + 1) * pw - 0.1,
      h - sh + 0.12,
      h - 0.12,
      0.02,
      0.026,
    );
  }
  placeOnWall(p, local, { x, y: 0, w, h, face });
}

/**
 * A rolling steel service door: the curtain of interlocking slats, the guides
 * either side, the hood over the coil at the head, a bottom bar.
 */
export function addRollUpDoor(p: BuildingParts, x: number, w: number, h: number, face = 0): void {
  const local = new ModelParts<BuildingSlot>();
  addBlockTo(local, 'door', 0, w, 0, h, 0.005, 0.04);
  const slat = 0.16;
  for (let y = slat; y < h - 0.05; y += slat) {
    addBlockTo(local, 'door', 0, w, y - 0.012, y + 0.012, 0.04, 0.05);
  }
  addBlockTo(local, 'metal', 0, w, 0, 0.08, 0.04, 0.07);
  for (const gx of [-0.1, w]) addBlockTo(local, 'metal', gx, gx + 0.1, 0, h + 0.1, 0, 0.12);
  // The hood: the coil box over the opening, about 0.55 m deep and high.
  local.add('metal', boxG(w + 0.3, 0.55, 0.5), { at: [w / 2, h + 0.35, 0.25] });
  addBlockTo(local, 'light', w / 2 - 0.15, w / 2 + 0.15, h + 0.75, h + 0.95, 0, 0.18);
  placeOnWall(p, local, { x, y: 0, w, h, face });
}

/** A porch post (a 6 by 6 in column with a base and a cap) from y0 to y1. */
export function addPost(p: BuildingParts, x: number, z: number, y0: number, y1: number): void {
  const s = 6 * IN;
  addBlock(p, 'trim', x - s / 2, x + s / 2, y0, y1, z - s / 2, z + s / 2);
  addBlock(p, 'trim', x - s * 0.75, x + s * 0.75, y0, y0 + 0.2, z - s * 0.75, z + s * 0.75);
  addBlock(p, 'trim', x - s * 0.7, x + s * 0.7, y1 - 0.12, y1, z - s * 0.7, z + s * 0.7);
}

/**
 * A railing from (x0, z0) to (x1, z1) at `y`: a top rail at 42 in (IBC
 * 1015.3 guard height), a bottom rail and 4 in spaced balusters (IBC 1015.4).
 */
export function addRailing(
  p: BuildingParts,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  y: number,
  slot: BuildingSlot = 'metal',
): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  if (len < 0.05) return;
  const ang = -Math.atan2(z1 - z0, x1 - x0);
  const mx = (x0 + x1) / 2;
  const mz = (z0 + z1) / 2;
  const top = 42 * IN;
  p.add(slot, boxG(len, 0.05, 0.06), { at: [mx, y + top, mz], rot: [0, ang, 0] });
  p.add(slot, boxG(len, 0.04, 0.04), { at: [mx, y + 0.1, mz], rot: [0, ang, 0] });
  // Clear gaps under 4 in, so a 4 in sphere cannot pass (IBC 1015.4).
  const n = Math.max(1, Math.ceil(len / (3.75 * IN + 0.02)));
  for (let i = 0; i <= n; i += 1) {
    const f = i / n;
    p.add(slot, boxG(0.02, top - 0.1, 0.02), {
      at: [x0 + (x1 - x0) * f, y + 0.1 + (top - 0.1) / 2, z0 + (z1 - z0) * f],
    });
  }
}

/**
 * The left edges of openings `w` wide spread evenly over [from, to], as many
 * as fit at no less than `pitch` center to center (none when even one does not fit).
 */
export function spread(from: number, to: number, w: number, pitch: number): number[] {
  const room = to - from;
  if (room < w) return [];
  const n = Math.max(1, Math.floor((room - w) / pitch) + 1);
  const step = n > 1 ? (room - w) / (n - 1) : 0;
  return Array.from({ length: n }, (_, i) => (n > 1 ? from + i * step : from + (room - w) / 2));
}

function addBlockTo(
  p: BuildingParts,
  slot: BuildingSlot,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
): void {
  addBlock(p, slot, x0, x1, y0, y1, z0, z1);
}

/**
 * Moves a part built with its opening at (0..w, 0..h) on z = 0 onto its
 * wall: the facade at x, or a side wall turned a quarter (the wall at
 * x = face, facing -x on the left and +x on the right), `s.x` then being the
 * distance back from the facade to the opening's nearer edge.
 */
function placeOnWall(p: BuildingParts, local: BuildingParts, s: WindowSpec): void {
  const face = s.face ?? 0;
  if (s.side === 'left') {
    p.addAll(local, { at: [face, s.y, -s.x - s.w], rot: [0, -Math.PI / 2, 0] });
  } else if (s.side === 'right') {
    p.addAll(local, { at: [face, s.y, -s.x], rot: [0, Math.PI / 2, 0] });
  } else if (s.side === 'back') {
    p.addAll(local, { at: [s.x + s.w, s.y, face], rot: [0, Math.PI, 0] });
  } else {
    p.addAll(local, { at: [s.x, s.y, face] });
  }
}
