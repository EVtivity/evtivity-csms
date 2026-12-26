// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The stair core and the elevator core of a garage level for the site layout
// designer, one storey high and sized to their footprint. Frame: y up, on y = 0, centered, the door toward +z.

import { GARAGE_RAMP } from '@evtivity/lib/site-layout-design';
import {
  ModelParts,
  boxG,
  frontProfileG,
  polyTubeG,
  roundBoxG,
  type ModelKit,
  type Vec3,
} from './site-layout-model-kit';
import { rectHole, rectPts } from './regions/generic/site-layout-model-facade-parts';

export const GARAGE_CORE_SLOTS = ['concrete', 'glass', 'frame', 'door', 'metal', 'dark'] as const;
export type GarageCoreSlot = (typeof GARAGE_CORE_SLOTS)[number];

const IN = 0.0254;

/**
 * One storey (`GARAGE_RAMP.storeyRiseM`, 10 ft). A stair core glazed for
 * security: "glass at stairs and elevator lobbies" (NIJ, Crime Prevention
 * Through Environmental Design: Parking Facilities, 1996), with a door of 32 in
 * clear (IBC 2021 Section 1010.1.1). An elevator core of concrete with a
 * 3 ft 6 in door (Otis Gen3 hoistway dimensional data, 3,500 lb car, 2025).
 * Walls 10 in (`WALL_M`). Stairs of 7 in risers and 11 in treads (IBC 2021
 * Section 1011.5.2, `STAIR_CORE`), handrails 34 to 38 in over the nosings
 * (Section 1014.2). The call buttons at 42 in, inside the 15 to 48 in reach range
 * (2010 ADA Standards 308).
 * Derived: storefront mullions 2 by 4 in, the door frame 2 in wide.
 */
export const GARAGE_CORE = {
  storeyM: GARAGE_RAMP.storeyRiseM,
  wallM: 10 * IN,
  stairDoorM: 32 * IN,
  elevatorDoorM: 42 * IN,
  doorHeightM: 80 * IN,
  riserM: 7 * IN,
  treadM: 11 * IN,
  handrailM: 36 * IN,
  callButtonM: 42 * IN,
  mullionM: 2 * IN,
} as const;

/** A glazed wall `w` wide from x = -w/2, its mullions about 1.2 m apart, facing +z at z = 0. */
function glazedWall(w: number, h: number): ModelParts<GarageCoreSlot> {
  const p = new ModelParts<GarageCoreSlot>();
  const m = GARAGE_CORE.mullionM;
  const n = Math.max(1, Math.round(w / 1.2));
  const holes = [];
  const pitch = (w - m) / n;
  const rail = Math.min(h * 0.33, 1);
  for (let i = 0; i < n; i += 1) {
    const x0 = -w / 2 + m + i * pitch;
    const x1 = -w / 2 + (i + 1) * pitch;
    holes.push(rectHole(x0, m, x1, rail), rectHole(x0, rail + m, x1, h - m));
  }
  p.add('metal', frontProfileG(rectPts(-w / 2, 0, w / 2, h), 0.1, 0, holes));
  p.add('glass', boxG(w - 2 * m, h - 2 * m, 0.012), { at: [0, h / 2, 0] });
  return p;
}

/** The two flights of a stair core with the landing between them and their handrails. */
function addStairs(p: ModelParts<GarageCoreSlot>, w: number, d: number): void {
  const c = GARAGE_CORE;
  const inner = { w: w - 2 * 0.12, d: d - 2 * 0.12 };
  const flights = 2;
  const risers = Math.round(c.storeyM / c.riserM / flights);
  const riser = c.storeyM / flights / risers;
  const run = (risers - 1) * c.treadM;
  const landing = Math.max(0.5, (inner.d - run) / 2);
  const width = inner.w / 2 - 0.05;
  if (width < 0.4 || run > inner.d) return;
  const zFront = inner.d / 2 - landing;
  for (let f = 0; f < flights; f += 1) {
    const x = (f === 0 ? -1 : 1) * (inner.w / 4 + 0.01);
    const dir = f === 0 ? -1 : 1;
    const z0 = f === 0 ? zFront : zFront - run;
    const y0 = (f * c.storeyM) / 2;
    for (let i = 1; i < risers; i += 1) {
      p.add('frame', boxG(width, 0.05, c.treadM + 0.02), {
        at: [x, y0 + i * riser - 0.025, z0 + dir * (i - 0.5) * c.treadM],
      });
      p.add('dark', boxG(width, 0.004, 0.04), {
        at: [x, y0 + i * riser + 0.002, z0 + dir * ((i - 1) * c.treadM + 0.03)],
      });
    }
    const slope = Math.atan2(riser, c.treadM);
    const len = Math.hypot(run, (risers - 1) * riser);
    for (const side of [-1, 1]) {
      // The steel stringer and the handrail over it.
      const sx = x + side * (width / 2 + 0.012);
      const mid: Vec3 = [sx, y0 + ((risers - 1) * riser) / 2 + 0.02, z0 + (dir * run) / 2];
      p.add('metal', boxG(0.02, 0.2, len * 0.9), { at: mid, rot: [-dir * slope, 0, 0] });
      // The upper flight's rail ends under the head slab of this storey.
      const rise = (risers - 1) * riser;
      const head = c.storeyM - c.wallM - 0.03;
      const end = Math.min(1, (head - y0 - riser - c.handrailM) / rise);
      const rail: Vec3[] = [
        [sx, y0 + riser + c.handrailM, z0],
        [sx, y0 + riser + c.handrailM + end * rise, z0 + dir * end * run],
      ];
      if (end > 0.05) p.add('metal', polyTubeG(rail, 0.02, 6));
      for (const k of [0.08, 0.5, 0.92]) {
        if (k > end) continue;
        const y = y0 + riser + k * rise;
        p.add('metal', boxG(0.024, c.handrailM, 0.024), {
          at: [sx, y + c.handrailM / 2, z0 + dir * k * run],
        });
      }
    }
  }
  // The landing halfway up, at the back.
  p.add('frame', boxG(inner.w, 0.12, landing), {
    at: [0, c.storeyM / 2 - 0.06, -inner.d / 2 + landing / 2],
  });
}

function stairCore(w: number, d: number): ModelKit<GarageCoreSlot> {
  const c = GARAGE_CORE;
  const p = new ModelParts<GarageCoreSlot>();
  const h = c.storeyM;
  const slab = c.wallM;
  const post = c.wallM;
  const clear = h - slab;
  // The concrete frame: four chamfered posts, the head slab and a curb under the glass.
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      p.add('concrete', roundBoxG(post, clear, post, 0.019), {
        at: [x * (w / 2 - post / 2), clear / 2, z * (d / 2 - post / 2)],
      });
    }
  }
  p.add('concrete', roundBoxG(w, slab, d, 0.019), { at: [0, h - slab / 2, 0] });
  p.add('concrete', boxG(w - 0.05, 0.02, d - 0.05), { at: [0, 0.01, 0] });
  const curb = 0.15;
  const back = w - 2 * post;
  const side = d - 2 * post;
  const face = 0.09;
  p.add('concrete', boxG(back, curb, 0.14), { at: [0, curb / 2, -d / 2 + face] });
  p.addAll(glazedWall(back, clear - curb), { at: [0, curb, -d / 2 + face] });
  for (const x of [-1, 1]) {
    p.add('concrete', boxG(0.14, curb, side), { at: [x * (w / 2 - face), curb / 2, 0] });
    p.addAll(glazedWall(side, clear - curb), {
      at: [x * (w / 2 - face), curb, 0],
      rot: [0, Math.PI / 2, 0],
    });
  }
  // The front: the door in its frame, glass beside and over it.
  const z = d / 2 - face;
  const door = Math.min(c.stairDoorM, back - 0.3);
  const f = c.mullionM;
  const lite = (back - door) / 2 - f;
  for (const x of [-1, 1]) {
    if (lite > 0.1) {
      p.addAll(glazedWall(lite, clear), { at: [x * (door / 2 + f + lite / 2), 0, z] });
    }
  }
  const over = clear - c.doorHeightM - f;
  p.add(
    'metal',
    frontProfileG(rectPts(-door / 2 - f, 0, door / 2 + f, clear), 0.12, 0, [
      rectHole(-door / 2, 0.001, door / 2, c.doorHeightM),
      rectHole(-door / 2, c.doorHeightM + f, door / 2, clear - f),
    ]),
    { at: [0, 0, z] },
  );
  if (over > 0.1) {
    p.add('glass', boxG(door, over - f, 0.012), {
      at: [0, c.doorHeightM + f + (over - f) / 2, z],
    });
  }
  // The leaf: a steel door with a tall vision panel, a pull and a kick plate.
  p.add(
    'door',
    frontProfileG(
      rectPts(-door / 2 + 0.005, 0.01, door / 2 - 0.005, c.doorHeightM - 0.005),
      0.045,
      0.002,
      [rectHole(-door / 2 + 0.15, 0.9, door / 2 - 0.15, c.doorHeightM - 0.2)],
    ),
    { at: [0, 0, z] },
  );
  p.add('glass', boxG(door - 0.28, c.doorHeightM - 1.08, 0.01), {
    at: [0, 0.9 + (c.doorHeightM - 1.1) / 2, z],
  });
  p.add('metal', roundBoxG(0.025, 0.3, 0.05, 0.01), { at: [door / 2 - 0.08, 1.02, z + 0.05] });
  p.add('metal', boxG(door - 0.05, 0.25, 0.003), { at: [0, 0.16, z + 0.024] });
  addStairs(p, w, d);
  return p.kit();
}

function elevatorCore(w: number, d: number): ModelKit<GarageCoreSlot> {
  const c = GARAGE_CORE;
  const p = new ModelParts<GarageCoreSlot>();
  const h = c.storeyM;
  const t = c.wallM;
  const door = Math.min(c.elevatorDoorM, w - 0.4);
  const f = c.mullionM;
  // The shaft walls in one piece round the door opening, chamfered like cast concrete.
  p.add(
    'concrete',
    frontProfileG(rectPts(-w / 2, 0, w / 2, h), t, 0, [
      rectHole(-door / 2 - f, 0.001, door / 2 + f, c.doorHeightM + f),
    ]),
    { at: [0, 0, d / 2 - t / 2] },
  );
  p.add('concrete', roundBoxG(w, h, d - t, 0.012), { at: [0, h / 2, -t / 2] });
  // The reveal joints of the form lifts.
  for (const y of [h / 3, (2 * h) / 3]) {
    if (y > c.doorHeightM + 0.1)
      p.add('dark', boxG(w + 0.002, 0.012, d + 0.002), { at: [0, y, 0] });
    else {
      p.add('dark', boxG(w + 0.002, 0.012, d - 0.02), { at: [0, y, -0.012] });
      for (const x of [-1, 1]) {
        const len = (w - door) / 2 - f - 0.03;
        p.add('dark', boxG(len, 0.012, 0.004), {
          at: [x * (w / 2 - len / 2), y, d / 2],
        });
      }
    }
  }
  // The steel door: its frame, two side opening panels and the sill.
  const z = d / 2;
  p.add(
    'metal',
    frontProfileG(rectPts(-door / 2 - f, 0, door / 2 + f, c.doorHeightM + f), 0.16, 0.002, [
      rectHole(-door / 2, 0.001, door / 2, c.doorHeightM),
    ]),
    { at: [0, 0, z - 0.07] },
  );
  for (const [i, x] of [-1, 1].entries()) {
    p.add('door', boxG(door / 2 - 0.004, c.doorHeightM, 0.03), {
      at: [(x * door) / 4, c.doorHeightM / 2, z - 0.1 - i * 0.012],
    });
  }
  p.add('metal', boxG(door, 0.012, 0.14), { at: [0, 0.006, z - 0.08] });
  // The call station beside the door, the position display over it.
  const beside = door / 2 + f + 0.16;
  if (beside + 0.06 < w / 2) {
    p.add('metal', roundBoxG(0.1, 0.28, 0.012, 0.006), { at: [beside, c.callButtonM, z + 0.005] });
    for (const dy of [-0.045, 0.045]) {
      p.add('dark', roundBoxG(0.032, 0.032, 0.008, 0.004), {
        at: [beside, c.callButtonM + dy, z + 0.013],
      });
    }
  }
  p.add('metal', roundBoxG(0.34, 0.12, 0.016, 0.006), { at: [0, c.doorHeightM + 0.22, z + 0.007] });
  p.add('dark', boxG(0.26, 0.07, 0.004), { at: [0, c.doorHeightM + 0.22, z + 0.017] });
  return p.kit();
}

/** The core `w` by `d` with its door on the +z side; `glazed` for a stair core. */
export function createGarageCoreKit(
  w: number,
  d: number,
  glazed: boolean,
): ModelKit<GarageCoreSlot> {
  return glazed ? stairCore(w, d) : elevatorCore(w, d);
}
