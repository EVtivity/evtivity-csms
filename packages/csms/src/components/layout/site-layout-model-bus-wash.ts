// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A drive-through bus wash bay for the site layout designer, generic: a
// masonry building with a high-lift overhead door at each end standing open,
// and inside the automatic wash: the trench drain down the middle, the tire
// guide, the pre-wet arch, four brushes on their swing arms, the rinse arches
// and the drying blowers. Frame: the front door's facade at z = 0 facing +z,
// x from 0 to the bay width, the bay running back to z = -length, y up.

import { ModelParts, boxG, cylG, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addFlatRoof,
  addStorefront,
} from './site-layout-model-building-parts';
import { onWall } from './site-layout-model-wall-openings';
import { BUS_WASH } from '@evtivity/lib/site-layout-design';

export const BUS_WASH_EQUIPMENT_SLOTS = ['steel', 'brush', 'drain', 'nozzle'] as const;
export type BusWashEquipmentSlot = (typeof BUS_WASH_EQUIPMENT_SLOTS)[number];

/** The roof line of the bay: the clear height plus the structure. */
export function busWashRoofM(): number {
  return BUS_WASH.clearM + BUS_WASH.structureM;
}

/** Where the bollards stand outside each door's jambs, in the bay frame. */
export function busWashBollards(widthM: number, lengthM: number): Array<{ x: number; z: number }> {
  const d = Math.min(BUS_WASH.door.widthM, widthM - 1);
  const x0 = widthM / 2 - d / 2 - 0.35;
  const x1 = widthM / 2 + d / 2 + 0.35;
  return [
    { x: x0, z: 0.5 },
    { x: x1, z: 0.5 },
    { x: x0, z: -lengthM - 0.5 },
    { x: x1, z: -lengthM - 0.5 },
  ];
}

/** One end wall with its door opening, the door raised under the roof behind it. */
function endWall(
  p: ModelParts<BuildingSlot>,
  w: number,
  z0: number,
  z1: number,
  inward: number,
): void {
  const b = BUS_WASH;
  const roof = busWashRoofM();
  const d = Math.min(b.door.widthM, w - 1);
  const h = Math.min(b.door.heightM, b.clearM - 0.2);
  const dx0 = w / 2 - d / 2;
  const dx1 = w / 2 + d / 2;
  addBlock(p, 'wall', 0, dx0, 0, roof, z0, z1);
  addBlock(p, 'wall', dx1, w, 0, roof, z0, z1);
  addBlock(p, 'wall', dx0, dx1, h, roof, z0, z1);
  // A painted steel frame round the opening, standing proud of the outer face.
  const out = inward > 0 ? z1 : z0;
  const proud = inward > 0 ? 0.08 : -0.08;
  addBlock(p, 'trim', dx0 - 0.15, dx0, 0, h + 0.15, out, out + proud);
  addBlock(p, 'trim', dx1, dx1 + 0.15, 0, h + 0.15, out, out + proud);
  addBlock(p, 'trim', dx0 - 0.15, dx1 + 0.15, h, h + 0.15, out, out + proud);
  // The high-lift door, open: its sections stand up the wall inside, above the opening.
  const inner = inward > 0 ? z0 : z1;
  const back = inward > 0 ? -0.06 : 0.06;
  addBlock(p, 'door', dx0, dx1, h + 0.05, Math.min(roof - 0.2, h + 1.0), inner, inner + back);
  // The door track along each jamb inside, up to the raised door.
  for (const x of [dx0 - 0.08, dx1]) {
    addBlock(p, 'metal', x, x + 0.08, 0, h + 1.0, inner + back, inner + 2 * back);
  }
  // A light over the opening outside.
  addBlock(p, 'light', w / 2 - 0.2, w / 2 + 0.2, h + 0.35, h + 0.55, out, out + 2 * proud);
}

/** The wash bay building: masonry walls, both end doors open, a flat roof behind a parapet. */
export function createBusWashBuildingKit(widthM: number, lengthM: number): ModelKit<BuildingSlot> {
  const b = BUS_WASH;
  const p = new ModelParts<BuildingSlot>();
  const w = widthM;
  const l = lengthM;
  const t = Math.min(b.wallM, w / 4);
  const roof = busWashRoofM();
  // The concrete floor inside, sloped to the trench drain (drawn flat).
  addBlock(p, 'accent', t, w - t, 0, 0.03, -l + t, -t);
  endWall(p, w, -t, 0, 1);
  endWall(p, w, -l, -l + t, -1);
  addBlock(p, 'wall', 0, t, 0, roof, -l + t, -t);
  addBlock(p, 'wall', w - t, w, 0, roof, -l + t, -t);
  addFlatRoof(p, w, l, roof, roof + b.parapetM);
  // Translucent wall panels high on both long sides, for daylight over the wash.
  const band = Math.max(2, l - 6);
  onWall(
    p,
    (local) => {
      addStorefront(local, {
        x: 3,
        y: b.clearM - 1.4,
        w: band,
        h: 1.0,
        cols: Math.max(1, Math.round(band / 3)),
      });
    },
    [w, 0, 0],
    Math.PI / 2,
  );
  onWall(
    p,
    (local) => {
      addStorefront(local, {
        x: 3,
        y: b.clearM - 1.4,
        w: band,
        h: 1.0,
        cols: Math.max(1, Math.round(band / 3)),
      });
      // A personnel door near the entrance end, to reach the wash without cycling the bus doors.
      addBlock(local, 'trim', band + 1.2, band + 2.25, 0, 2.2, 0, 0.03);
      addBlock(local, 'door', band + 1.27, band + 2.18, 0, 2.13, 0.02, 0.06);
      addBlock(local, 'glass', band + 1.55, band + 1.9, 1.3, 1.9, 0.06, 0.065);
    },
    [0, 0, -l],
    -Math.PI / 2,
  );
  return p.kit();
}

/** The automatic wash inside the bay, in the same frame. */
export function createBusWashEquipmentKit(
  widthM: number,
  lengthM: number,
): ModelKit<BusWashEquipmentSlot> {
  const b = BUS_WASH;
  const p = new ModelParts<BusWashEquipmentSlot>();
  const w = widthM;
  const l = lengthM;
  const t = Math.min(b.wallM, w / 4);
  // The trench drain down the middle, under its grate.
  p.add('drain', boxG(0.35, 0.01, l - 2 * t - 0.4), { at: [w / 2, 0.035, -l / 2] });
  for (let z = -t - 0.4; z > -l + t + 0.4; z -= 0.25) {
    p.add('steel', boxG(0.33, 0.012, 0.03), { at: [w / 2, 0.042, z] });
  }
  // The tire guide along the left wheels: two low steel rails.
  const guideX = w / 2 - 1.1;
  for (const x of [guideX - 0.32, guideX + 0.32]) {
    p.add('steel', boxG(0.08, 0.12, l - 6), { at: [x, 0.09, -l / 2] });
  }
  const left = t + 0.35;
  const right = w - t - 0.35;
  const top = b.brush.heightM + 0.5;
  // An arch: two posts at the side walls and a beam over the bay, with spray bars down each post.
  const arch = (z: number, nozzles: boolean): void => {
    for (const x of [left, right]) {
      p.add('steel', boxG(0.15, top, 0.15), { at: [x, top / 2, z] });
    }
    p.add('steel', boxG(right - left + 0.15, 0.18, 0.18), { at: [w / 2, top, z] });
    if (!nozzles) return;
    for (const x of [left + 0.12, right - 0.12]) {
      p.add('nozzle', cylG(0.03, 0.03, top - 0.4, 8), { at: [x, top / 2, z + 0.12] });
    }
    p.add('nozzle', cylG(0.03, 0.03, right - left - 0.2, 8), {
      at: [w / 2, top - 0.15, z + 0.12],
      rot: [0, 0, Math.PI / 2],
    });
  };
  const z0 = -t - b.archInM;
  // The pre-wet arch at the entrance.
  arch(z0, true);
  // Four brushes on swing arms from posts at the walls, two a side.
  const lastBrushZ = z0 - b.archPitchM - 2.2;
  const brushZ = [z0 - b.archPitchM, lastBrushZ];
  for (const z of brushZ) {
    for (const [post, sign] of [
      [left, 1],
      [right, -1],
    ] as const) {
      p.add('steel', boxG(0.18, top, 0.18), { at: [post, top / 2, z] });
      const bx = post + sign * (0.15 + b.brush.radiusM + 0.15);
      p.add('steel', boxG(Math.abs(bx - post) + 0.1, 0.12, 0.12), {
        at: [(post + bx) / 2, top - 0.3, z],
      });
      p.add('steel', cylG(0.05, 0.05, top - b.brush.heightM - 0.1, 10), {
        at: [bx, (top - 0.3 + b.brush.heightM + 0.15) / 2, z],
      });
      // The brush: a soft lathe of cloth strips round its core, its ends rounded.
      p.add('brush', cylG(b.brush.radiusM, b.brush.radiusM, b.brush.heightM - 0.35, 20), {
        at: [bx, 0.15 + (b.brush.heightM - 0.35) / 2 + 0.05, z],
      });
      p.add('brush', cylG(b.brush.radiusM * 0.8, b.brush.radiusM, 0.1, 20), {
        at: [bx, b.brush.heightM - 0.1, z],
      });
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        p.add('nozzle', boxG(0.02, b.brush.heightM - 0.5, 0.02), {
          at: [
            bx + Math.cos(a) * b.brush.radiusM,
            b.brush.heightM / 2,
            z + Math.sin(a) * b.brush.radiusM,
          ],
        });
      }
    }
  }
  // The post rinse and final rinse arches, then the drying blowers.
  const rinse = lastBrushZ - b.archPitchM;
  arch(rinse, true);
  arch(rinse - 1.5, true);
  const dry = Math.max(-l + t + b.archInM, rinse - 1.5 - b.archPitchM);
  arch(dry, false);
  for (const x of [left + 0.45, w / 2, right - 0.45]) {
    const y = x === w / 2 ? top - 0.45 : top - 1.4;
    p.add('steel', boxG(0.7, 0.55, 0.6), { at: [x, y, dry] });
    p.add('drain', boxG(0.45, 0.1, 0.45), { at: [x, y - 0.3, dry] });
  }
  return p.kit();
}
