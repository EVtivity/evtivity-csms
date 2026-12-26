// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SOLAR_CARPORT, carportFrame } from '../../../site-layout-solar';
import { carportSteelParts } from '../site-layout-model-solar-frame';

describe('solar carport steel', () => {
  it('stands on the base plates, fills the canopy and stays one cheap mesh', () => {
    const frame = carportFrame(0, 26, 5.5, [4, 13, 22]);
    const kit = carportSteelParts(frame).kit();
    expect(kit.geometries).toHaveLength(1);
    expect(kit.triangles).toBeLessThan(1500);
    const box = new THREE.Box3();
    for (const g of kit.geometries) {
      g.computeBoundingBox();
      if (g.boundingBox != null) box.union(g.boundingBox);
    }
    expect(box.min.y).toBeCloseTo(frame.pierTopY + SOLAR_CARPORT.basePlateThickM, 3);
    expect(box.min.x).toBeCloseTo(0, 3);
    expect(box.max.x).toBeCloseTo(26, 3);
    expect(box.max.z).toBeLessThan(5.5 + 0.02);
    // The highest steel is under the modules.
    expect(box.max.y).toBeLessThan(frame.moduleBottomAt(5.5) + 0.01);
  });

  it('keeps the clearance under the lowest member', () => {
    const frame = carportFrame(0, 10.4, 5.5, [2, 8]);
    const lowest = Math.min(
      frame.columnTopY,
      ...frame.purlins.map((q) => q.bottomY),
      frame.girderBottomAt(0),
      frame.girderBottomAt(5.5),
    );
    expect(lowest).toBeGreaterThanOrEqual(SOLAR_CARPORT.lowEdgeClearanceM - 1e-6);
  });
});
