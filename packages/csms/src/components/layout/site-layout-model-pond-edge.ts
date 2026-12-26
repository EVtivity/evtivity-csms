// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The edge of a garden pond for the site layout designer, generic: rounded
// rocks set along the water's edge and clumps of reeds on the shallow bench.
// The water itself is a textured surface the builder draws. Floor meters, y up.

import * as THREE from 'three';
import { leafMass } from './site-layout-model-tree';
import { ModelParts, cylG, type ModelKit } from './site-layout-model-kit';

export const POND_EDGE_SLOTS = ['rock', 'reed'] as const;
export type PondEdgeSlot = (typeof POND_EDGE_SLOTS)[number];

interface P2 {
  x: number;
  z: number;
}

/** A repeatable value in [0, 1) for item `i`, part `k`. */
function hash(i: number, k: number): number {
  const s = Math.sin(i * 91.7 + k * 271.3) * 43758.5453;
  return s - Math.floor(s);
}

/** A weathered stone: a ball pushed in and out, its broad faces kept flat. */
function boulder(i: number, r: number): THREE.BufferGeometry {
  const g = leafMass(i * 2.7, 1, 0.24);
  g.scale(r, r, r);
  g.computeVertexNormals();
  return g;
}

export function createPondEdgeKit(
  rocks: readonly P2[],
  reeds: readonly P2[],
): ModelKit<PondEdgeSlot> {
  const p = new ModelParts<PondEdgeSlot>();
  rocks.forEach((r, i) => {
    const size = 0.24 + 0.3 * hash(i, 0) ** 1.6;
    p.add('rock', boulder(i, size / 2), {
      at: [r.x + (hash(i, 5) - 0.5) * 0.12, size * 0.16, r.z + (hash(i, 6) - 0.5) * 0.12],
      rot: [hash(i, 1) * 3, hash(i, 2) * 3, hash(i, 3) * 3],
      scale: [1, 0.6, 0.85],
    });
  });
  reeds.forEach((c, i) => {
    // A clump: a dozen leaves, 0.8 to 1.4 m, leaning out from the middle.
    for (let k = 0; k < 12; k += 1) {
      const a = (k / 12) * Math.PI * 2 + hash(i, k);
      const h = 0.8 + 0.6 * hash(i, k + 13);
      const lean = 0.12 + 0.18 * hash(i, k + 29);
      p.add('reed', cylG(0.004, 0.014, h, 4), {
        at: [c.x + Math.cos(a) * 0.08, h / 2, c.z + Math.sin(a) * 0.08],
        rot: [Math.sin(a) * lean, 0, -Math.cos(a) * lean],
      });
    }
  });
  return p.kit();
}
