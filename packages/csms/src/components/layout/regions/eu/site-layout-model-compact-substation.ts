// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The compact substation (Kompaktstation) of a German or other EU site: the
// walk-in concrete station that takes the medium voltage connection and
// supplies the site at 230/400 V (IEC 60038 Table 1), generic and typical of
// the 630 kVA class built to IEC 62271-202 (VDE 0670-202). It replaces the
// US pad-mounted transformer on German and EU sites (no 480 V level and no
// step-down transformer in Europe; research doc, "Verified values",
// Kompaktstation row). Concrete walls on a plinth, a flat roof with a drip
// edge, on the long front the operating door and the louvred transformer
// double door, vent louvres low on each end wall, hinges and handles, a
// nameplate and an ISO 7010 W012 electricity warning sign on each door.
//
// Frame: the doors face +z, x along the long side, standing on y = 0 (the
// bottom of the concrete apron), centered on the apron. The apron keeps the
// scene's transformer pad (2.9 by 2.5 m, `PAD_MOUNT_TRANSFORMER.pad`), so the
// equipment placement, its bollards and its cable runs stay as they are.

import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  sideProfileG,
  type ModelKit,
  type Pt,
} from '../../site-layout-model-kit';
import { PAD_MOUNT_TRANSFORMER, type TransformerSlot } from '../us/site-layout-model-transformer';

/**
 * The station, the walk-in 630 kVA class: 2.40 m long, 2.10 m wide and 2.51
 * m above ground (Scheidt BZ(K) 210-240, walk-in, at most 630 kVA, 2.10 x
 * 2.40 m outside, 2.51 m above ground, Scheidt catalogue 2024, primary;
 * ZPUE MRw-b2(pp) 20/630 main body 2.15 m high, primary). Derived: the roof
 * slab 0.12 m with a 0.05 m drip edge overhang, a 0.25 m plinth band, the
 * operating door 0.90 x 2.00 m and the transformer double door 1.20 x 2.00
 * m on the long front, both 0.10 m in from the corners.
 */
export const COMPACT_SUBSTATION = {
  lengthM: 2.4,
  widthM: 2.1,
  heightM: 2.51,
  roofM: 0.12,
  overhangM: 0.05,
  plinthM: 0.25,
  door: { widthM: 0.9, heightM: 2, fromCornerM: 0.1 },
  transformerDoor: { widthM: 1.2, heightM: 2, fromCornerM: 0.1 },
  /** The ISO 7010 W012 sign: a 0.20 m triangle on each door at 1.60 m (derived). */
  sign: { sideM: 0.2, y: 1.6 },
} as const;

/** The pad (apron) under the station: the scene's transformer pad. */
export const COMPACT_SUBSTATION_PAD = PAD_MOUNT_TRANSFORMER.pad;

/** An equilateral triangle of side `s`, point up, centered on its centroid. */
function triangle(s: number): Pt[] {
  const h = (s * Math.sqrt(3)) / 2;
  return [
    [-s / 2, -h / 3],
    [s / 2, -h / 3],
    [0, (2 * h) / 3],
  ];
}

/** The ISO 7010 W012 sign: a yellow triangle, its black border and lightning bolt, facing +z. */
function addElectricitySign(
  p: ModelParts<TransformerSlot>,
  x: number,
  y: number,
  z: number,
  side: number,
): void {
  p.add('sign', frontProfileG(triangle(side), 0.003), { at: [x, y, z + 0.0015] });
  // The border: the outer triangle with the inner one cut out.
  const inner = triangle(side * 0.82).reverse();
  p.add('ink', frontProfileG(triangle(side), 0.001, 0, [inner]), { at: [x, y, z + 0.0035] });
  // The bolt: a zigzag from the top to an arrow head at the bottom.
  const u = side / 10;
  const bolt: Pt[] = [
    [0.5 * u, 2.6 * u],
    [-0.9 * u, 0.2 * u],
    [0.1 * u, 0.2 * u],
    [-0.6 * u, -1.4 * u],
    [-1.1 * u, -1.2 * u],
    [-0.7 * u, -2.2 * u],
    [0.3 * u, -1.0 * u],
    [-0.2 * u, -1.0 * u],
    [1.0 * u, 0.8 * u],
    [0.0 * u, 0.8 * u],
    [1.2 * u, 2.6 * u],
  ];
  p.add('ink', frontProfileG(bolt, 0.001), { at: [x, y, z + 0.0035] });
}

/** The station on its apron (see the file comment for the frame). Uses the transformer's material slots. */
export function createCompactSubstationKit(): ModelKit<TransformerSlot> {
  const c = COMPACT_SUBSTATION;
  const pad = COMPACT_SUBSTATION_PAD;
  const p = new ModelParts<TransformerSlot>();
  const y0 = pad.heightM;
  // The apron, its top edges chamfered.
  const pd = pad.depthM / 2;
  p.add(
    'concrete',
    sideProfileG(
      [
        [-pd, 0],
        [pd, 0],
        [pd, y0 - 0.02],
        [pd - 0.02, y0],
        [-pd + 0.02, y0],
        [-pd, y0 - 0.02],
      ],
      pad.widthM,
    ),
  );
  const top = c.heightM - c.roofM;
  const hl = c.lengthM / 2;
  const hw = c.widthM / 2;
  // The walls, from the apron to the roof slab, and the plinth band at their foot.
  p.add('concrete', boxG(c.lengthM, top - y0, c.widthM), { at: [0, (top + y0) / 2, 0] });
  p.add('seam', boxG(c.lengthM + 0.01, c.plinthM, c.widthM + 0.01), {
    at: [0, y0 + c.plinthM / 2, 0],
  });
  // The roof slab with its drip edge overhang, and the drip groove under it.
  p.add('concrete', boxG(c.lengthM + 2 * c.overhangM, c.roofM, c.widthM + 2 * c.overhangM), {
    at: [0, top + c.roofM / 2, 0],
  });
  p.add('seam', boxG(c.lengthM + 2 * c.overhangM - 0.04, 0.01, c.widthM + 2 * c.overhangM - 0.04), {
    at: [0, top - 0.005, 0],
  });
  const front = hw;
  // The operating door (left) and the transformer double door (right), steel, in frames.
  const doors = [
    {
      x: -hl + c.door.fromCornerM + c.door.widthM / 2,
      w: c.door.widthM,
      leaves: 1,
      louvres: false,
    },
    {
      x: hl - c.transformerDoor.fromCornerM - c.transformerDoor.widthM / 2,
      w: c.transformerDoor.widthM,
      leaves: 2,
      louvres: true,
    },
  ];
  const doorB = y0 + 0.05;
  for (const d of doors) {
    const h = c.door.heightM;
    const y = doorB + h / 2;
    p.add('seam', boxG(d.w + 0.06, h + 0.03, 0.012), { at: [d.x, y + 0.015, front + 0.006] });
    const leafW = d.w / d.leaves;
    for (let k = 0; k < d.leaves; k += 1) {
      const lx = d.x - d.w / 2 + leafW * (k + 0.5);
      p.add('body', boxG(leafW - 0.012, h - 0.012, 0.02), { at: [lx, y, front + 0.016] });
      // Three hinges on the leaf's outer edge.
      const edge = d.leaves === 1 ? -1 : k === 0 ? -1 : 1;
      for (const f of [0.12, 0.5, 0.88]) {
        p.add('metal', cylG(0.014, 0.014, 0.1, 8), {
          at: [lx + edge * (leafW / 2 - 0.012), doorB + f * h, front + 0.03],
        });
      }
      // Ventilation louvres over most of each transformer door leaf.
      if (d.louvres) {
        for (let i = 0; i < 14; i += 1) {
          p.add('fin', boxG(leafW - 0.16, 0.018, 0.02), {
            at: [lx, doorB + 0.25 + i * 0.07, front + 0.03],
            rot: [-0.5, 0, 0],
          });
        }
      }
    }
    // The handle and lock at the closing edge.
    const hx = d.leaves === 1 ? d.x + d.w / 2 - 0.1 : d.x;
    p.add('metal', boxG(0.03, 0.2, 0.02), { at: [hx, doorB + 1.05, front + 0.036] });
    p.add('metal', cylG(0.012, 0.012, 0.02, 10), {
      at: [hx, doorB + 0.92, front + 0.036],
      rot: [Math.PI / 2, 0, 0],
    });
    addElectricitySign(p, d.x, c.sign.y, front + 0.026, c.sign.sideM);
  }
  // The nameplate over the operating door, under the roof slab.
  const nx = doors[0]?.x ?? 0;
  const ny = (doorB + c.door.heightM + 0.03 + top) / 2;
  p.add('plate', boxG(0.24, 0.12, 0.004), { at: [nx, ny, front + 0.002] });
  for (let i = 0; i < 3; i += 1) {
    p.add('ink', boxG(0.18 - (i % 2) * 0.05, 0.01, 0.002), {
      at: [nx - (i % 2) * 0.025, ny + 0.03 - i * 0.03, front + 0.005],
    });
  }
  // Vent louvres low on each end wall (the transformer cools through them).
  for (const side of [-1, 1]) {
    for (let i = 0; i < 6; i += 1) {
      p.add('fin', boxG(0.02, 0.018, 0.9), {
        at: [side * (hl + 0.01), y0 + c.plinthM + 0.1 + i * 0.07, 0],
        rot: [0, 0, side * 0.5],
      });
    }
  }
  return p.kit();
}
