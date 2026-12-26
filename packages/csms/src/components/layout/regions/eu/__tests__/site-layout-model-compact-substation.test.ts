// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  COMPACT_SUBSTATION,
  COMPACT_SUBSTATION_PAD,
  createCompactSubstationKit,
} from '../site-layout-model-compact-substation';
import { TRANSFORMER_SLOTS, type TransformerSlot } from '../../us/site-layout-model-transformer';

function materials(): Record<TransformerSlot, THREE.Material> {
  return Object.fromEntries(
    TRANSFORMER_SLOTS.map((s) => [s, new THREE.MeshBasicMaterial()]),
  ) as unknown as Record<TransformerSlot, THREE.Material>;
}

describe('compact substation (Kompaktstation)', () => {
  const kit = createCompactSubstationKit();
  const g = kit.build(materials());

  it('is the walk-in 630 kVA envelope, 2.40 x 2.10 x 2.51 m, on the transformer pad, under 7000 triangles', () => {
    expect(kit.triangles).toBeLessThan(7000);
    const all = new THREE.Box3().setFromObject(g);
    expect(all.min.y).toBeCloseTo(0, 6);
    expect(all.max.y).toBeCloseTo(COMPACT_SUBSTATION.heightM, 6);
    // The apron keeps the pad: placement, bollards and cable runs stay.
    expect(all.max.x - all.min.x).toBeCloseTo(COMPACT_SUBSTATION_PAD.widthM, 6);
    expect(all.max.z - all.min.z).toBeCloseTo(COMPACT_SUBSTATION_PAD.depthM, 6);
    // The walls: 2.40 m long, 2.10 m wide (the plinth band and roof overhang aside).
    const c = COMPACT_SUBSTATION;
    expect(c.lengthM).toBe(2.4);
    expect(c.widthM).toBe(2.1);
    expect(c.heightM).toBe(2.51);
    const body = new THREE.Box3().setFromObject(g.getObjectByName('body') as THREE.Object3D);
    expect(body.min.x).toBeGreaterThan(-c.lengthM / 2);
    expect(body.max.x).toBeLessThan(c.lengthM / 2);
    expect(body.min.z).toBeGreaterThanOrEqual(c.widthM / 2 - 1e-6);
  });

  it('uses every material slot: doors, louvres, hinges, nameplate and the W012 signs', () => {
    for (const s of TRANSFORMER_SLOTS) expect(kit.slotTriangles[s] ?? 0, s).toBeGreaterThan(0);
    // The doors and their signs on the long front, under the roof slab.
    const doors = new THREE.Box3().setFromObject(g.getObjectByName('body') as THREE.Object3D);
    expect(doors.max.y).toBeLessThan(COMPACT_SUBSTATION.heightM - COMPACT_SUBSTATION.roofM);
    const sign = new THREE.Box3().setFromObject(g.getObjectByName('sign') as THREE.Object3D);
    expect(sign.min.z).toBeGreaterThan(COMPACT_SUBSTATION.widthM / 2);
  });
});
