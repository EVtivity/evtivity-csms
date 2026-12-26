// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  BOW_GUARD,
  BOW_GUARD_LEG_X,
  BOW_GUARD_SLOTS,
  createBowGuardKit,
  type BowGuardSlot,
} from '../site-layout-model-bow-guard';

function materials(): Record<BowGuardSlot, THREE.Material> {
  return Object.fromEntries(
    BOW_GUARD_SLOTS.map((s) => [s, new THREE.MeshBasicMaterial()]),
  ) as unknown as Record<BowGuardSlot, THREE.Material>;
}

describe('U-bow guard', () => {
  it('is 1.00 m wide and 1.15 m high on a 76 mm tube, under 3000 triangles', () => {
    const kit = createBowGuardKit();
    expect(kit.triangles).toBeLessThan(3000);
    const b = new THREE.Box3().setFromObject(kit.build(materials()));
    expect(b.min.y).toBeCloseTo(0, 3);
    expect(b.max.y).toBeCloseTo(BOW_GUARD.heightM, 2);
    // The footing collars are wider than the tube, so the width is measured above them.
    expect(BOW_GUARD_LEG_X * 2 + BOW_GUARD.tubeDiameterM).toBeCloseTo(BOW_GUARD.widthM, 6);
    expect(b.max.x - b.min.x).toBeLessThanOrEqual(BOW_GUARD.widthM + 2 * 0.04);
    expect(b.max.z - b.min.z).toBeLessThan(2 * BOW_GUARD.footing.radiusM + 1e-6);
  });

  it('stands over the CIAG 0.90 m minimum with black bands in its upper third', () => {
    expect(BOW_GUARD.heightM).toBeGreaterThanOrEqual(0.9);
    const kit = createBowGuardKit();
    for (const s of BOW_GUARD_SLOTS) expect(kit.slotTriangles[s] ?? 0).toBeGreaterThan(0);
    const g = kit.build(materials());
    const stripe = g.children.find((c) => c.name === 'stripe');
    expect(stripe).toBeDefined();
    const sb = new THREE.Box3().setFromObject(stripe!);
    expect(sb.min.y).toBeGreaterThanOrEqual((BOW_GUARD.heightM * 2) / 3 - 0.01);
    expect(BOW_GUARD.stripeM).toBeCloseTo(0.08);
  });
});
