// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A height clearance bar (headache bar) at a garage entrance for the site
// layout designer: a striped bar hung on chains from a frame over the lanes.
// Frame: y up, on y = 0, the lanes across z.

import { ModelParts, boxG, cylG, type ModelKit } from './site-layout-model-kit';

export const CLEARANCE_BAR_SLOTS = ['steel', 'boom', 'stripe'] as const;
export type ClearanceBarSlot = (typeof CLEARANCE_BAR_SLOTS)[number];

/**
 * Set at the posted clearance (`clearanceM`), outside and above the entrance
 * (UCCS Division 34 Transportation, 2017: clearance "posted on a headache bar
 * outside and above each entrance"). Bar, chain and frame sizes: no source,
 * flagged in the standards table.
 */
export const CLEARANCE_BAR = { diameterM: 0.1, chainM: 0.3, postM: 0.15 } as const;

export function createClearanceBarKit(
  clearanceM: number,
  spanM: number,
): ModelKit<ClearanceBarSlot> {
  const b = CLEARANCE_BAR;
  const p = new ModelParts<ClearanceBarSlot>();
  const top = clearanceM + b.diameterM + b.chainM;
  for (const z of [-spanM / 2 - b.postM, spanM / 2 + b.postM]) {
    p.add('steel', boxG(b.postM, top + b.postM, b.postM), { at: [0, (top + b.postM) / 2, z] });
  }
  p.add('steel', boxG(b.postM, b.postM, spanM + 3 * b.postM), { at: [0, top + b.postM / 2, 0] });
  for (const z of [-spanM / 3, spanM / 3]) {
    p.add('steel', cylG(0.006, 0.006, b.chainM, 6), {
      at: [0, clearanceM + b.diameterM + b.chainM / 2, z],
    });
  }
  p.add('boom', cylG(b.diameterM / 2, b.diameterM / 2, spanM, 16), {
    at: [0, clearanceM + b.diameterM / 2, 0],
    rot: [Math.PI / 2, 0, 0],
  });
  for (let z = -spanM / 2 + 0.25; z < spanM / 2; z += 0.6) {
    p.add('stripe', cylG(b.diameterM / 2 + 0.002, b.diameterM / 2 + 0.002, 0.3, 16), {
      at: [0, clearanceM + b.diameterM / 2, z],
      rot: [Math.PI / 2, 0, 0],
    });
  }
  return p.kit();
}
