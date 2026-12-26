// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A parking entry barrier gate for the site layout designer: a sheet steel
// cabinet on its base plate with a sloped hood and a service door, the boom in
// its clamp with red reflective bands and a soft lower edge. Frame: y up, on
// y = 0, the lane along +x.

import {
  ModelParts,
  boxG,
  cylG,
  roundBoxG,
  sideProfileG,
  type ModelKit,
} from './site-layout-model-kit';

export const BARRIER_SLOTS = ['cabinet', 'boom', 'stripe', 'metal', 'dark'] as const;
export type BarrierSlot = (typeof BARRIER_SLOTS)[number];

/**
 * Barrier gate: a cabinet 360 by 300 by 1100 mm and a boom of 100 by 25 mm
 * section, 2.5 to 5.0 m long (ELKA Barrier PARKING UL data sheet, typical).
 * The boom pivots near the cabinet top: no exact height given, derived at
 * 0.1 m under the top; flagged. Derived by eye from barriers of the class:
 * the hood 60 mm high, the door 40 mm inside the edges, the base plate 20 mm
 * proud with four anchor bolts, the clamp 0.2 m along the boom, the rubber
 * edge 20 mm deep under it.
 */
export const BARRIER = {
  cabinet: { widthM: 0.36, depthM: 0.3, heightM: 1.1 },
  boom: { heightM: 0.1, depthM: 0.025 },
  pivotBelowTopM: 0.1,
  hoodM: 0.06,
} as const;

export function createBarrierGateKit(armM: number): ModelKit<BarrierSlot> {
  const b = BARRIER;
  const { widthM: w, depthM: d, heightM: h } = b.cabinet;
  const p = new ModelParts<BarrierSlot>();
  // The base plate with its anchor bolts, a dark plinth, the body and the hood.
  p.add('metal', roundBoxG(w + 0.04, 0.012, d + 0.04, 0.003), { at: [0, 0.006, 0] });
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      p.add('metal', cylG(0.009, 0.009, 0.03, 6), {
        at: [x * (w / 2 + 0.006), 0.02, z * (d / 2 + 0.006)],
      });
    }
  }
  p.add('dark', boxG(w - 0.02, 0.06, d - 0.02), { at: [0, 0.04, 0] });
  const body = h - b.hoodM - 0.07;
  p.add('cabinet', roundBoxG(w, body, d, 0.018), { at: [0, 0.07 + body / 2, 0] });
  p.add(
    'cabinet',
    sideProfileG(
      [
        [-d / 2 - 0.012, 0],
        [d / 2 + 0.012, 0],
        [d / 2 + 0.012, 0.022],
        [0.04, b.hoodM],
        [-0.04, b.hoodM],
        [-d / 2 - 0.012, 0.022],
      ],
      w + 0.024,
      0.006,
    ),
    { at: [0, h - b.hoodM, 0] },
  );
  p.add('dark', boxG(w - 0.012, 0.006, d - 0.012), { at: [0, h - b.hoodM - 0.002, 0] });
  // The service door on the back: its seam, a lock and two hinges.
  const [dw, dh] = [w - 0.08, body - 0.12];
  const dy = 0.07 + body / 2;
  p.add('dark', boxG(dw + 0.008, dh + 0.008, 0.003), { at: [0, dy, -d / 2 - 0.0005] });
  p.add('cabinet', roundBoxG(dw, dh, 0.006, 0.002), { at: [0, dy, -d / 2 - 0.002] });
  p.add('metal', cylG(0.013, 0.013, 0.012, 12), {
    at: [dw / 2 - 0.03, dy + 0.1, -d / 2 - 0.008],
    rot: [Math.PI / 2, 0, 0],
  });
  for (const k of [-1, 1]) {
    p.add('metal', cylG(0.008, 0.008, 0.06, 8), {
      at: [-dw / 2 - 0.006, dy + (k * dh) / 3, -d / 2 - 0.004],
    });
  }
  // The shaft flange and the clamp that holds the boom.
  const y = h - b.pivotBelowTopM;
  const z = d / 2 + b.boom.depthM;
  p.add('metal', cylG(0.055, 0.06, 0.022, 20), {
    at: [0, y, d / 2 + 0.008],
    rot: [Math.PI / 2, 0, 0],
  });
  p.add('dark', roundBoxG(0.24, b.boom.heightM + 0.03, 0.05, 0.008), { at: [0.06, y, z] });
  for (const x of [0, 0.12]) {
    p.add('metal', cylG(0.009, 0.009, 0.058, 6), { at: [x, y, z], rot: [Math.PI / 2, 0, 0] });
  }
  // The boom from the clamp over the lane, capped, a soft edge under it.
  const from = 0.15;
  const end = w / 2 + armM;
  const len = end - from;
  p.add('boom', roundBoxG(len, b.boom.heightM, b.boom.depthM, 0.008), {
    at: [from + len / 2, y, z],
  });
  p.add('dark', roundBoxG(len - 0.1, 0.022, b.boom.depthM * 0.8, 0.006), {
    at: [from + len / 2, y - b.boom.heightM / 2 - 0.009, z],
  });
  // Red bands along the white boom, one every 0.5 m.
  for (let x = w / 2 + 0.25; x < end - 0.05; x += 0.5) {
    p.add('stripe', roundBoxG(0.25, b.boom.heightM + 0.002, b.boom.depthM + 0.002, 0.008), {
      at: [Math.min(x, end - 0.125), y, z],
    });
  }
  return p.kit();
}
