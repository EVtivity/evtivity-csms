// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A site bench for the site layout designer, generic: two cast metal end
// frames (leg, seat bearer, back upright and armrest in one outline) carrying
// wooden seat and back slats. Frame: y up on y = 0, the seat along x, the
// sitter facing +z.

import { ModelParts, boxG, sideProfileG, type ModelKit, type Pt } from './site-layout-model-kit';
import { BENCH } from '@evtivity/lib/site-layout-design';

export const BENCH_SLOTS = ['frame', 'wood'] as const;
export type BenchSlot = (typeof BENCH_SLOTS)[number];

export function createBenchKit(): ModelKit<BenchSlot> {
  const b = BENCH;
  const p = new ModelParts<BenchSlot>();
  const d = b.seatDepthM;
  const seat = b.seatHeightM;
  const backZ = -d / 2 - b.backGapM;
  const backTop = seat + b.backToM;
  // The end frame outline in [z, y], counter clockwise seen from +x: a front
  // leg, the seat bearer, the raked back upright and a rear leg.
  const t = 0.04;
  const frame: Pt[] = [
    [d / 2 - 0.02, 0],
    [d / 2 + 0.03, 0],
    [d / 2 + 0.01, seat - 0.05],
    [d / 2 + 0.03, seat - 0.02],
    [backZ + t, seat - 0.02],
    [backZ + t - 0.02, backTop],
    [backZ - 0.01, backTop],
    [backZ + 0.005, seat - 0.06],
    [backZ - 0.05, 0],
    [backZ, 0],
    [backZ + 0.05, seat - 0.12],
    [d / 2 - 0.04, seat - 0.08],
  ];
  for (const x of [-b.lengthM / 2 + 0.12, b.lengthM / 2 - 0.12]) {
    p.add('frame', sideProfileG(frame, 0.035, 0.004), { at: [x, 0, 0] });
    // An armrest over each end frame.
    p.add('frame', boxG(0.05, 0.03, d * 0.75), { at: [x, seat + 0.24, 0] });
    p.add('frame', boxG(0.035, 0.24, 0.035), { at: [x, seat + 0.12, d / 2 - 0.1] });
  }
  // Seat slats across the depth, the top flush with the seat height.
  const n = Math.floor(d / (b.slatM + 0.012));
  const gap = (d - n * b.slatM) / Math.max(1, n - 1);
  for (let i = 0; i < n; i += 1) {
    const z = d / 2 - b.slatM / 2 - i * (b.slatM + gap);
    p.add('wood', boxG(b.lengthM, 0.03, b.slatM), { at: [0, seat - 0.015, z] });
  }
  // Back slats from 2 in to 19 in over the seat, leaning with the upright.
  const lean = Math.atan2(0.02, backTop - seat);
  for (let y = seat + b.backFromM + b.slatM / 2; y < backTop - b.slatM / 2; y += b.slatM + 0.04) {
    p.add('wood', boxG(b.lengthM, b.slatM, 0.025), {
      at: [0, y, backZ + t + 0.015 - (y - seat) * Math.tan(lean)],
      rot: [-lean, 0, 0],
    });
  }
  return p.kit();
}
