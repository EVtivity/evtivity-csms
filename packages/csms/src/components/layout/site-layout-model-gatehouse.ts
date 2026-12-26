// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A depot gatehouse for the site layout designer, generic: a prefabricated
// guard booth (steel panel walls on a welded base, a flat insulated roof with
// its gutter, fixed end windows, a slider toward the lane, a half glass door
// and the counter inside) on a curbed concrete island. The barrier and the
// bollards are the scene's own models, placed by the builder.
// Frame: y up from grade, the island centered on the origin, its length along
// z (the travel direction, the front nose at -z), the lane on the +x side.

import type * as THREE from 'three';
import { ModelParts, boxG, planPrismG, type ModelKit, type Pt } from './site-layout-model-kit';
import { type BuildingSlot, addBlock, addStorefront } from './site-layout-model-building-parts';
import { onWall } from './site-layout-model-wall-openings';
import { GATEHOUSE, gatehouseFootprint } from '@evtivity/lib/site-layout-design';

/** A rounded rectangle on plan ([x, z] points), its corners `r` round. */
function roundedRect(w: number, l: number, r: number, steps = 6): Pt[] {
  const pts: Pt[] = [];
  const corners: Array<[number, number, number]> = [
    [w / 2 - r, l / 2 - r, 0],
    [-w / 2 + r, l / 2 - r, Math.PI / 2],
    [-w / 2 + r, -l / 2 + r, Math.PI],
    [w / 2 - r, -l / 2 + r, (3 * Math.PI) / 2],
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + (i / steps) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]);
    }
  }
  return pts;
}

/** Where the barrier cabinet stands on the island (its center), in the gatehouse frame. */
export function gatehouseBarrierAt(): { x: number; y: number; z: number } {
  const f = gatehouseFootprint();
  return { x: f.widthM / 2 - 0.3, y: GATEHOUSE.island.curbM, z: -f.lengthM / 2 + 0.55 };
}

/** The bollard points on the island noses, in the gatehouse frame. */
export function gatehouseBollards(): Array<{ x: number; z: number }> {
  const f = gatehouseFootprint();
  return [
    { x: -0.1, z: -f.lengthM / 2 + 0.35 },
    { x: 0, z: f.lengthM / 2 - 0.3 },
  ];
}

export function createGatehouseKit(): ModelKit<BuildingSlot> {
  const g = GATEHOUSE;
  const f = gatehouseFootprint();
  const p = new ModelParts<BuildingSlot>();
  const curb = g.island.curbM;
  // The island: a curbed concrete slab with rounded noses.
  p.add('accent', planPrismG(roundedRect(f.widthM, f.lengthM, 0.3), curb, 0.01));
  // The booth's box: x0..x1 across, z0..z1 along the island.
  const x0 = -f.boothWidthM / 2;
  const x1 = f.boothWidthM / 2;
  const z0 = -f.lengthM / 2 + g.island.frontM;
  const z1 = z0 + f.boothLengthM;
  const y0 = curb;
  const yBase = y0 + g.baseM;
  const yTop = yBase + g.interior.heightM;
  const w = g.wallM;
  // The welded steel base under the walls.
  addBlock(p, 'metal', x0, x1, y0, yBase, z0, z1);
  // Four panel walls.
  addBlock(p, 'wall', x0, x1, yBase, yTop, z0, z0 + w);
  addBlock(p, 'wall', x0, x1, yBase, yTop, z1 - w, z1);
  addBlock(p, 'wall', x0, x0 + w, yBase, yTop, z0 + w, z1 - w);
  addBlock(p, 'wall', x1 - w, x1, yBase, yTop, z0 + w, z1 - w);
  // Corner trims over the panel joints.
  for (const cx of [x0, x1]) {
    for (const cz of [z0, z1]) {
      p.add('trim', boxG(0.06, g.interior.heightM, 0.06), {
        at: [cx, yBase + g.interior.heightM / 2, cz],
      });
    }
  }
  // The roof: a 3 in panel over the walls with its overhang, the gutter along the back.
  const o = g.overhangM;
  addBlock(p, 'roof', x0 - o, x1 + o, yTop, yTop + g.roofM, z0 - o, z1 + o);
  addBlock(
    p,
    'trim',
    x0 - o - 0.01,
    x1 + o + 0.01,
    yTop - 0.02,
    yTop + g.roofM + 0.02,
    z0 - o - 0.03,
    z0 - o,
  );
  addBlock(p, 'metal', x0 - o, x1 + o, yTop - 0.04, yTop + 0.06, z1 + o, z1 + o + 0.1);
  // A downspout at the back corner.
  addBlock(p, 'metal', x1 + o - 0.1, x1 + o - 0.02, y0, yTop, z1 + o + 0.02, z1 + o + 0.1);
  const sill = g.sillM - g.baseM;
  const head = g.headM - g.baseM;
  const winH = head - sill;
  // Fixed windows in both end walls, a slider toward the lane (+x).
  const endW = f.boothWidthM - 0.5;
  onWall(
    p,
    (l) => {
      addStorefront(l, { x: 0.25, y: sill, w: endW, h: winH, cols: 1 });
    },
    [x1, yBase, z0],
    Math.PI,
  );
  onWall(
    p,
    (l) => {
      addStorefront(l, { x: 0.25, y: sill, w: endW, h: winH, cols: 1 });
    },
    [x0, yBase, z1],
    0,
  );
  // The slider: two lites, the left one sliding behind the right.
  onWall(
    p,
    (l) => {
      addStorefront(l, { x: 0.35, y: sill, w: f.boothLengthM - 0.7, h: winH, cols: 2 });
      addBlock(l, 'metal', 0.35, f.boothLengthM - 0.35, sill - 0.06, sill, 0, 0.16);
    },
    [x1, yBase, z1],
    Math.PI / 2,
  );
  // The half glass door toward the island's far side (-x), a light over it.
  const door = g.door;
  const dx = (f.boothLengthM - door.widthM) / 2;
  onWall(
    p,
    (l) => {
      addBlock(l, 'trim', dx - 0.05, dx + door.widthM + 0.05, 0, door.heightM + 0.05, 0, 0.03);
      addBlock(l, 'door', dx, dx + door.widthM, 0, door.heightM, 0.02, 0.06);
      addBlock(
        l,
        'glass',
        dx + 0.12,
        dx + door.widthM - 0.12,
        door.heightM / 2,
        door.heightM - 0.12,
        0.06,
        0.065,
      );
      addBlock(l, 'metal', dx + door.widthM - 0.16, dx + door.widthM - 0.06, 0.95, 0.99, 0.06, 0.1);
      addBlock(
        l,
        'light',
        dx + door.widthM / 2 - 0.12,
        dx + door.widthM / 2 + 0.12,
        door.heightM + 0.15,
        door.heightM + 0.35,
        0,
        0.12,
      );
    },
    [x0, yBase, z0],
    -Math.PI / 2,
  );
  // The full width counter inside under the lane window.
  addBlock(p, 'trim', x1 - w - 0.55, x1 - w, yBase + sill - 0.04, yBase + sill, z0 + w, z1 - w);
  addBlock(
    p,
    'accent',
    x1 - w - 0.5,
    x1 - w,
    yBase,
    yBase + sill - 0.04,
    z0 + w + 0.1,
    z0 + w + 0.6,
  );
  return p.kit();
}

/** The materials of a gatehouse in the scene's paint. */
export type GatehouseMaterials = Readonly<Record<BuildingSlot, THREE.Material>>;
