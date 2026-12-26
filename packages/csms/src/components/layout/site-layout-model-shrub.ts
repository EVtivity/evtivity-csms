// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The low shrubs of a garden bed for the site layout designer, generic: each
// a mound of overlapping leaf masses, a flowering one with clusters of bloom
// over it. A bed's shrubs merge into one kit. Frame: floor meters, y up.

import * as THREE from 'three';
import { ModelParts, type ModelKit, type Vec3 } from './site-layout-model-kit';
import { leafMass, leafSprays, rand01 } from './site-layout-model-tree';
import { PLANTING_BED } from '@evtivity/lib/site-layout-design';

export const SHRUB_SLOTS = ['leaves', 'shade', 'bloom', 'mulch'] as const;
export type ShrubSlot = (typeof SHRUB_SLOTS)[number];

export interface ShrubPlace {
  x: number;
  z: number;
  /** Ground level under the shrub (the bed surface). */
  y: number;
  bloom: boolean;
}

function addShrub(p: ModelParts<ShrubSlot>, s: ShrubPlace, i: number): void {
  const b = PLANTING_BED;
  const r = b.shrubSpreadM / 2;
  const h = b.shrubHeightM * (0.85 + 0.3 * rand01(i, 0));
  // Five leaf masses: one in the middle, four leaning out, flattened into a mound.
  const masses: Array<[number, number, number, number]> = [[0, h * 0.5, 0, r * 0.7]];
  for (let k = 0; k < 4; k += 1) {
    const a = (k / 4) * Math.PI * 2 + rand01(i, k + 1) * 0.8;
    masses.push([Math.cos(a) * r * 0.42, h * 0.36, Math.sin(a) * r * 0.42, r * 0.5]);
  }
  const flat = (h / (2 * r)) * 1.1;
  masses.forEach(([x, y, z, rad], k) => {
    const at: Vec3 = [s.x + x, s.y + y, s.z + z];
    const size = rad * 0.86;
    p.add('shade', leafMass(i + k, 1, 0.12), {
      at,
      scale: [size * 0.8, size * 0.8 * flat, size * 0.8],
    });
    p.add('leaves', leafSprays(i * 3.7 + k, 20, 0.5), { at, scale: [size, size * flat, size] });
  });
  // The ring of mulch kept clear round the plant (`PLANTING_BED`: mulch only under plants).
  p.add('mulch', new THREE.CircleGeometry(b.shrubSpreadM * 0.55, 14).rotateX(-Math.PI / 2), {
    at: [s.x, s.y + 0.075, s.z],
  });
  if (!s.bloom) return;
  // Flower heads: small clusters over the leaves.
  for (let k = 0; k < 16; k += 1) {
    const a = k * 2.39996 + rand01(i, 9);
    const rr = r * (0.15 + 0.7 * Math.sqrt((k + 0.5) / 16));
    p.add('bloom', new THREE.IcosahedronGeometry(0.028 + 0.016 * rand01(i, k + 40), 0), {
      at: [
        s.x + Math.cos(a) * rr,
        s.y + h * (1.02 - 0.42 * (rr / r) ** 2 + 0.05 * rand01(i, k + 30)),
        s.z + Math.sin(a) * rr,
      ],
      scale: [1.4, 0.8, 1.4],
    });
  }
}

export function createShrubBedKit(places: readonly ShrubPlace[]): ModelKit<ShrubSlot> {
  const p = new ModelParts<ShrubSlot>();
  places.forEach((s, i) => {
    addShrub(p, s, i);
  });
  return p.kit();
}
