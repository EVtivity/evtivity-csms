// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A cantilever slide gate for the depot fence of the site layout designer,
// generic: a latch post and two roller posts, the welded pipe gate frame
// with its uprights and diagonal truss rods, the counterbalance tail that
// carries the gate past the roller posts, two rollers on each roller post
// and three strands of barbed wire on vertical brackets. The fabric over the
// opening part is a textured plane the builder draws (`slideGateFabric`).
// Frame: y up, the opening centered on the origin along x, the gate closed
// across it, standing on the +z side of the posts.

import { ModelParts, boxG, cylG, type ModelKit } from './site-layout-model-kit';
import {
  DEPOT_FENCE,
  SLIDE_GATE,
  slideGateCounterbalanceM,
} from '@evtivity/lib/site-layout-design';

export const SLIDE_GATE_SLOTS = ['post', 'frame', 'wire', 'roller'] as const;
export type SlideGateSlot = (typeof SLIDE_GATE_SLOTS)[number];

/** The gate leaf's plane: z of its centre line, the leaf from x0 to x1. */
export function slideGateLeaf(openingM: number): { z: number; x0: number; x1: number } {
  const g = SLIDE_GATE;
  const z = g.rollerPostM / 2 + g.frameM / 2 + 0.03;
  return {
    z,
    x0: -openingM / 2 + g.latchPostM / 2,
    x1: openingM / 2 + slideGateCounterbalanceM(openingM),
  };
}

/** The fabric over the opening part of the gate (the opening plus 6 in), for the builder's textured plane. */
export function slideGateFabric(openingM: number): {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z: number;
} {
  const l = slideGateLeaf(openingM);
  const g = SLIDE_GATE;
  return {
    x0: l.x0 + g.frameM / 2,
    x1: openingM / 2 + g.fabricPastM,
    y0: g.bottomM + g.frameM,
    y1: DEPOT_FENCE.fabricM - g.frameM,
    z: l.z,
  };
}

export function createSlideGateKit(openingM: number): ModelKit<SlideGateSlot> {
  const g = SLIDE_GATE;
  const f = DEPOT_FENCE;
  const p = new ModelParts<SlideGateSlot>();
  const top = f.fabricM;
  const l = slideGateLeaf(openingM);
  const cb = slideGateCounterbalanceM(openingM);
  // The posts: the latch post at the far side, the roller posts at the opening edge and near the tail.
  const latchX = -openingM / 2;
  const rollerXs = [openingM / 2, openingM / 2 + cb - g.secondPostInM];
  const postH = top + f.wireM;
  p.add('post', cylG(g.latchPostM / 2, g.latchPostM / 2, top + 0.1, 16), {
    at: [latchX, (top + 0.1) / 2, 0],
  });
  p.add('post', cylG(g.latchPostM * 0.6, g.latchPostM * 0.6, 0.05, 16), {
    at: [latchX, top + 0.12, 0],
  });
  for (const x of rollerXs) {
    p.add('post', cylG(g.rollerPostM / 2, g.rollerPostM / 2, postH, 16), { at: [x, postH / 2, 0] });
    p.add('post', cylG(g.rollerPostM * 0.6, g.rollerPostM * 0.6, 0.06, 16), {
      at: [x, postH + 0.03, 0],
    });
  }
  // The catch on the latch post that the gate's leading upright rides into.
  p.add('frame', boxG(0.08, 0.3, 0.16), { at: [latchX + g.latchPostM / 2 + 0.02, 1.0, l.z / 2] });
  // The frame: top and bottom rails over the whole leaf.
  const r = g.frameM / 2;
  const yb = g.bottomM + r;
  const yt = top - r;
  const along = (y: number): void => {
    p.add('frame', cylG(r, r, l.x1 - l.x0, 10), {
      at: [(l.x0 + l.x1) / 2, y, l.z],
      rot: [0, 0, Math.PI / 2],
    });
  };
  along(yb);
  along(yt);
  // A middle rail on the counterbalance tail, which carries no fabric.
  p.add('frame', cylG(r, r, l.x1 - openingM / 2, 10), {
    at: [(openingM / 2 + l.x1) / 2, (yb + yt) / 2, l.z],
    rot: [0, 0, Math.PI / 2],
  });
  // Uprights at most `uprightPitchM` apart, and a diagonal truss rod in every panel.
  const n = Math.max(1, Math.ceil((l.x1 - l.x0) / g.uprightPitchM));
  const step = (l.x1 - l.x0) / n;
  for (let i = 0; i <= n; i += 1) {
    const x = l.x0 + i * step;
    p.add('frame', cylG(r, r, yt - yb, 10), { at: [x, (yb + yt) / 2, l.z] });
    // A vertical bracket over each upright for the barbed wire.
    p.add('frame', cylG(0.012, 0.012, f.wireM, 6), { at: [x, top + f.wireM / 2, l.z] });
    if (i < n) {
      const dx = step;
      const dy = yt - yb;
      const len = Math.hypot(dx, dy);
      p.add('frame', cylG(g.trussRodM / 2, g.trussRodM / 2, len, 6), {
        at: [x + dx / 2, (yb + yt) / 2, l.z],
        rot: [0, 0, -Math.atan2(dx, dy)],
      });
    }
  }
  // Three strands of barbed wire along the gate.
  for (let k = 1; k <= 3; k += 1) {
    p.add('wire', cylG(0.002, 0.002, l.x1 - l.x0, 4, true), {
      at: [(l.x0 + l.x1) / 2, top + (k / 3) * f.wireM, l.z],
      rot: [0, 0, Math.PI / 2],
    });
  }
  // Two rollers on each roller post, over the bottom rail and under the top rail: a bracket and a wheel.
  for (const x of rollerXs) {
    for (const [y, sign] of [
      [yb, 1],
      [yt, -1],
    ] as const) {
      p.add('roller', boxG(0.16, 0.12, l.z + r), { at: [x, y + sign * (r + 0.06), (l.z + r) / 2] });
      p.add('roller', cylG(0.05, 0.05, 0.06, 14), {
        at: [x, y + sign * (r + 0.05), l.z],
        rot: [0, 0, Math.PI / 2],
      });
    }
  }
  return p.kit();
}
