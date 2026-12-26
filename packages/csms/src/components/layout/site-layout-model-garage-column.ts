// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A garage column for the site layout designer, one storey high, sized to its
// footprint (24 by 24 in by default, `GARAGE_GRID.columnM`). Frame: y up, on
// y = 0, centered.

import { GARAGE_RAMP } from '@evtivity/lib/site-layout-design';
import { ModelParts, planPrismG, type ModelKit, type Pt } from './site-layout-model-kit';

export const GARAGE_COLUMN_SLOTS = ['concrete', 'stripe'] as const;
export type GarageColumnSlot = (typeof GARAGE_COLUMN_SLOTS)[number];

/**
 * One storey (`GARAGE_RAMP.storeyRiseM`). A painted safety band at bumper
 * height: no source, flagged in the standards table. The corners carry the
 * 3/4 in chamfer strip of exposed formed corners (ACI 301-20 Sections 2.2.1.6
 * and 2.3.1.2, read in an ICC inspector study guide, not in the text).
 */
export const GARAGE_COLUMN = {
  storeyM: GARAGE_RAMP.storeyRiseM,
  stripe: { fromM: 0.3, heightM: 0.6 },
  chamferM: 0.75 * 0.0254,
} as const;

/** A `w` by `d` footprint with its corners cut by `c`, `out` meters larger all round. */
export function chamferedPlan(w: number, d: number, c: number, out = 0): Pt[] {
  const [x, z] = [w / 2 + out, d / 2 + out];
  // Clockwise seen from above in [x, z] is counter clockwise for `planPrismG` (z turned).
  return [
    [-x + c, z],
    [x - c, z],
    [x, z - c],
    [x, -z + c],
    [x - c, -z],
    [-x + c, -z],
    [-x, -z + c],
    [-x, z - c],
  ];
}

/** A column `w` by `d`, one storey high, with its safety stripe. */
export function createGarageColumnKit(w: number, d: number): ModelKit<GarageColumnSlot> {
  const c = GARAGE_COLUMN;
  const cut = Math.min(c.chamferM, w / 4, d / 4);
  const p = new ModelParts<GarageColumnSlot>();
  p.add('concrete', planPrismG(chamferedPlan(w, d, cut), c.storeyM));
  // Yellow bands with the bare concrete between them, so the stripe reads from afar.
  const bands = 3;
  const h = c.stripe.heightM / (2 * bands - 1);
  for (let i = 0; i < bands; i += 1) {
    p.add('stripe', planPrismG(chamferedPlan(w, d, cut, 0.002), h), {
      at: [0, c.stripe.fromM + 2 * i * h, 0],
    });
  }
  return p.kit();
}
