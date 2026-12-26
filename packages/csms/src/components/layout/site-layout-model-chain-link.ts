// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The framework of a chain link security fence for the site layout designer,
// generic: terminal posts at the ends and corners, line posts between them,
// the top rail and bottom tension wire, an extension arm on every post and
// three strands of barbed wire over the fabric. The fabric itself is a
// textured plane per run, drawn by the builder. Floor coordinates, y up.

import { ModelParts, cylG, type ModelKit } from './site-layout-model-kit';
import { DEPOT_FENCE } from '@evtivity/lib/site-layout-design';

export const CHAIN_LINK_SLOTS = ['post', 'wire'] as const;
export type ChainLinkSlot = (typeof CHAIN_LINK_SLOTS)[number];

interface P2 {
  x: number;
  z: number;
}

/** A round bar from a to b (3D points). */
function bar(
  p: ModelParts<ChainLinkSlot>,
  slot: ChainLinkSlot,
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  r: number,
): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return;
  const g = cylG(r, r, len, 8, true);
  // Tilt the y-axis cylinder onto the bar: first about z (pitch), then about y (heading).
  const pitch = Math.acos(Math.max(-1, Math.min(1, dy / len)));
  const heading = Math.atan2(-dz, dx);
  p.add(slot, g, {
    at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    rot: [0, heading, -pitch],
  });
}

/** The posts along one run, terminal posts at both ends and line posts at most `DEPOT_FENCE.postPitchM` apart. */
export function chainLinkPosts(a: P2, b: P2): P2[] {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const n = Math.max(1, Math.ceil(len / DEPOT_FENCE.postPitchM - 1e-6));
  return Array.from({ length: n + 1 }, (_, i) => ({
    x: a.x + ((b.x - a.x) * i) / n,
    z: a.z + ((b.z - a.z) * i) / n,
  }));
}

export function createChainLinkFenceKit(points: readonly P2[]): ModelKit<ChainLinkSlot> {
  const f = DEPOT_FENCE;
  const p = new ModelParts<ChainLinkSlot>();
  const top = f.fabricM;
  for (let s = 1; s < points.length; s += 1) {
    const a = points[s - 1];
    const b = points[s];
    if (a == null || b == null) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.05) continue;
    const ux = (b.x - a.x) / len;
    const uz = (b.z - a.z) / len;
    // The arms lean out over the outside (the left of the run's direction).
    const ox = uz;
    const oz = -ux;
    const posts = chainLinkPosts(a, b);
    posts.forEach((q, i) => {
      if (i === 0 && s > 1) return;
      const terminal = i === 0 || i === posts.length - 1;
      const r = (terminal ? f.terminalPostM : f.linePostM) / 2;
      p.add('post', cylG(r, r, top + 0.05, 12), { at: [q.x, (top + 0.05) / 2, q.z] });
      p.add('post', cylG(r * 1.15, r * 1.15, 0.06, 12), { at: [q.x, top + 0.05, q.z] });
      // The extension arm: up and out at 45 degrees to the top strand.
      const reach = f.wireM;
      bar(p, 'post', [q.x, top, q.z], [q.x + ox * reach, top + reach, q.z + oz * reach], 0.012);
    });
    // The top rail and the bottom tension wire.
    bar(p, 'post', [a.x, top - 0.03, a.z], [b.x, top - 0.03, b.z], f.topRailM / 2);
    bar(p, 'wire', [a.x, f.clearM, a.z], [b.x, f.clearM, b.z], 0.0025);
    // Three strands of barbed wire along the arms.
    for (let k = 1; k <= 3; k += 1) {
      const t = (k / 3) * f.wireM;
      bar(
        p,
        'wire',
        [a.x + ox * t, top + t, a.z + oz * t],
        [b.x + ox * t, top + t, b.z + oz * t],
        0.002,
      );
    }
  }
  return p.kit();
}
