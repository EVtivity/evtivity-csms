// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A parking lot lighting pole for the site layout designer: a concrete base,
// a square straight steel shaft on its anchor bolts, an arm and a flat LED area
// luminaire. Frame: y up, on y = 0, the arm toward +z.

import {
  ModelParts,
  boxG,
  cylG,
  latheG,
  roundBoxG,
  sideProfileG,
  type ModelKit,
} from './site-layout-model-kit';

export const LIGHT_POLE_SLOTS = ['concrete', 'steel', 'lens', 'metal', 'dark'] as const;
export type LightPoleSlot = (typeof LIGHT_POLE_SLOTS)[number];

const FT = 0.3048;
const IN = 0.0254;

/**
 * Mounting height 25 ft, between the 20 and 30 ft caps of municipal parking
 * lot lighting codes (Olathe, KS UDO 18.30.135 counts the base in the pole
 * height; IES RP-20 is paywalled, not checked). A 24 in round concrete base,
 * its top 2 ft above the lot (University of Michigan standard detail
 * 26560014). A 4 in square straight steel shaft, the size makers give for 15
 * to 25 ft poles (manufacturer data, typical). Arm and luminaire: no source
 * found; a 3 ft arm and a 26 by 14 by 3 in flat head, flagged in the
 * standards table. Derived: a 3/4 in chamfer on the base, a base plate twice
 * the shaft on four bolts, a hand hole 18 in over it, a grid of LED optics.
 */
export const LIGHT_POLE = {
  mountingM: 25 * FT,
  base: { diameterM: 24 * IN, heightM: 2 * FT, chamferM: 0.75 * IN },
  shaftM: 4 * IN,
  armM: 3 * FT,
  head: { lengthM: 26 * IN, widthM: 14 * IN, heightM: 3 * IN },
} as const;

export function createLightPoleKit(): ModelKit<LightPoleSlot> {
  const l = LIGHT_POLE;
  const p = new ModelParts<LightPoleSlot>();
  const r = l.base.diameterM / 2;
  p.add(
    'concrete',
    latheG(
      [
        [r, 0],
        [r, l.base.heightM - l.base.chamferM],
        [r - l.base.chamferM, l.base.heightM],
        [0, l.base.heightM],
      ],
      28,
    ).toNonIndexed(),
  );
  const shaftH = l.mountingM - l.base.heightM;
  const s = l.shaftM;
  p.add('steel', roundBoxG(s, shaftH, s, 0.01), { at: [0, l.base.heightM + shaftH / 2, 0] });
  // The base plate on its leveling nuts, four anchor bolts, the hand hole cover.
  const y0 = l.base.heightM;
  p.add('steel', roundBoxG(s * 2.4, 0.02, s * 2.4, 0.004), { at: [0, y0 + 0.035, 0] });
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      const at = s * 0.95;
      p.add('metal', cylG(0.0125, 0.0125, 0.09, 8), { at: [x * at, y0 + 0.045, z * at] });
      p.add('metal', cylG(0.024, 0.024, 0.018, 6), { at: [x * at, y0 + 0.054, z * at] });
    }
  }
  p.add('dark', roundBoxG(0.062, 0.13, 0.004, 0.002), { at: [0, y0 + 0.46, -s / 2 - 0.001] });
  p.add('steel', roundBoxG(0.056, 0.124, 0.006, 0.002), { at: [0, y0 + 0.46, -s / 2 - 0.003] });
  p.add('steel', roundBoxG(s + 0.008, 0.014, s + 0.008, 0.004), { at: [0, l.mountingM, 0] });
  // The arm and the luminaire: a thin die cast body, deeper at the driver end, finned on top.
  const y = l.mountingM - s;
  p.add('steel', roundBoxG(s * 0.6, s * 0.6, l.armM, 0.008), { at: [0, y, l.armM / 2] });
  const [z0, z1] = [l.armM, l.armM + l.head.lengthM];
  const h = l.head.heightM;
  p.add(
    'steel',
    sideProfileG(
      [
        [z0, y - h / 2],
        [z1 - 0.02, y - h / 2],
        [z1, y - h / 2 + 0.012],
        [z1, y - h / 2 + 0.022],
        [z0 + 0.24, y - h / 2 + 0.04],
        [z0 + 0.18, y + h / 2],
        [z0, y + h / 2],
      ],
      l.head.widthM,
      0.006,
    ),
  );
  for (let i = -3; i <= 3; i += 1) {
    p.add('steel', boxG(0.006, 0.022, l.head.lengthM - 0.34), {
      at: [i * 0.042, y - h / 2 + 0.036, (z0 + 0.28 + z1) / 2],
    });
  }
  const lens = y - h / 2 - 0.002;
  p.add('dark', boxG(l.head.widthM * 0.86, 0.004, l.head.lengthM * 0.66), {
    at: [0, lens, z1 - l.head.lengthM * 0.38],
  });
  for (let i = 0; i < 4; i += 1) {
    for (let k = 0; k < 6; k += 1) {
      p.add('lens', boxG(0.05, 0.006, 0.05), {
        at: [(i - 1.5) * 0.07, lens - 0.002, z1 - 0.07 - k * 0.07],
      });
    }
  }
  return p.kit();
}
