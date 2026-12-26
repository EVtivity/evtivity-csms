// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The slide gate operator of the depot sliding gate, generic: a concrete pad,
// the steel chassis on it with a hinged cover whose top slopes to the back,
// louvers on the sides, the drive sprocket and two idler wheels on the gate
// side, a padlock hasp and the drive chain that runs along the gate leaf
// between its two end brackets. Frame: y up, the operator's middle on the
// origin, the gate side facing -z.

import {
  ModelParts,
  boxG,
  cylG,
  louversG,
  roundBoxG,
  sideProfileG,
  type ModelKit,
} from './site-layout-model-kit';
import { GATE_OPERATOR } from '@evtivity/lib/site-layout-design';

export const GATE_OPERATOR_SLOTS = ['pad', 'body', 'trim', 'metal', 'chain'] as const;
export type GateOperatorSlot = (typeof GATE_OPERATOR_SLOTS)[number];

/** The operator alone, its middle on the origin, the sprocket face toward -z. */
export function createGateOperatorKit(): ModelKit<GateOperatorSlot> {
  const o = GATE_OPERATOR;
  const p = new ModelParts<GateOperatorSlot>();
  p.add('pad', roundBoxG(o.padM, o.padHeightM, o.padM, 0.02), { at: [0, o.padHeightM / 2, 0] });
  const y0 = o.padHeightM;
  // The chassis base frame, a little wider than the cover.
  p.add('trim', boxG(o.widthM + 0.02, o.baseM, o.depthM + 0.02), {
    at: [0, y0 + o.baseM / 2, 0],
  });
  // The cover: a side profile with its top sloping down to the back, rounded at the front.
  const hd = o.depthM / 2;
  const h = o.heightM - o.baseM;
  const fall = o.topFallM;
  p.add(
    'body',
    sideProfileG(
      [
        [-hd, 0],
        [hd, 0],
        [hd, h - fall],
        [hd - 0.04, h - fall + 0.012],
        [-hd + 0.05, h],
        [-hd + 0.015, h - 0.01],
        [-hd, h - 0.05],
      ],
      o.widthM,
    ),
    { at: [0, y0 + o.baseM, 0] },
  );
  // Louvers low on both sides, the vent of the motor and the controller.
  for (const side of [-1, 1] as const) {
    for (const slat of louversG(o.depthM * 0.5, 0.12, 5, 0.006)) {
      p.add('trim', slat, {
        at: [side * (o.widthM / 2 + 0.003), y0 + o.baseM + 0.12, 0.02],
        rot: [0, (side * Math.PI) / 2, 0],
      });
    }
  }
  // The cover seam and the padlock hasp on the back.
  p.add('trim', boxG(o.widthM + 0.004, 0.008, o.depthM + 0.004), {
    at: [0, y0 + o.baseM + 0.06, 0],
  });
  p.add('metal', boxG(0.05, 0.08, 0.012), { at: [0, y0 + o.baseM + 0.04, hd + 0.008] });
  p.add('metal', cylG(0.018, 0.018, 0.01, 12), {
    at: [0, y0 + o.baseM + 0.02, hd + 0.016],
    rot: [Math.PI / 2, 0, 0],
  });
  // The drive sprocket between two idlers on the gate side, the chain over them.
  const sy = y0 + o.sprocketYM;
  const sz = -hd - 0.03;
  p.add('metal', cylG(o.sprocketM / 2, o.sprocketM / 2, 0.012, 18), {
    at: [0, sy, sz],
    rot: [Math.PI / 2, 0, 0],
  });
  for (const x of [-o.idlerXM, o.idlerXM]) {
    p.add('metal', cylG(o.idlerM / 2, o.idlerM / 2, 0.012, 14), {
      at: [x, sy + o.sprocketM / 2 - o.idlerM / 2, sz],
      rot: [Math.PI / 2, 0, 0],
    });
  }
  p.add('trim', boxG(o.idlerXM * 2 + 0.06, 0.05, 0.03), { at: [0, sy, -hd - 0.012] });
  return p.kit();
}

/**
 * The drive chain along the gate leaf: from `x0` to `x1` at the chain height,
 * `z` its line beside the leaf, with a bracket at each end on the leaf.
 */
export function createGateChainKit(x0: number, x1: number, z: number): ModelKit<GateOperatorSlot> {
  const o = GATE_OPERATOR;
  const p = new ModelParts<GateOperatorSlot>();
  const y = o.padHeightM + o.sprocketYM + o.sprocketM / 2;
  p.add('chain', boxG(x1 - x0, o.chainM, o.chainM * 0.6), { at: [(x0 + x1) / 2, y, z] });
  for (const x of [x0, x1]) {
    p.add('metal', boxG(0.05, 0.08, 0.06), { at: [x, y, z] });
  }
  return p.kit();
}
