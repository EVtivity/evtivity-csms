// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CANE_RAIL,
  CANE_RAIL_MAX_BOTTOM_M,
  CANE_RAIL_SLOTS,
  caneRailArmXs,
  createCaneRailKit,
  type CaneRailSlot,
} from '../site-layout-model-cane-rail';
import { AC_WALL_BOX, wallBoxWidth } from '../../generic/site-layout-model-wall-box';

const mats = Object.fromEntries(
  CANE_RAIL_SLOTS.map((k) => [k, new THREE.MeshBasicMaterial()]),
) as unknown as Record<CaneRailSlot, THREE.Material>;

describe('cane rail model (DIN 18040-1 4.5.4, Bild 10)', () => {
  for (const ports of [1, 2] as const) {
    const length = wallBoxWidth(ports) + 2 * AC_WALL_BOX.plate.marginM;
    const kit = createCaneRailKit(length);
    const g = kit.build(mats);
    const box = new THREE.Box3().setFromObject(g);

    it(`${String(ports)} port(s): under the box's width, its bottom at most 0.15 m over the floor, its front at the box's leading edge`, () => {
      expect(kit.triangles).toBeLessThan(1500);
      expect(box.min.y).toBeGreaterThan(0);
      expect(box.min.y).toBeLessThanOrEqual(CANE_RAIL_MAX_BOTTOM_M);
      expect(box.max.x - box.min.x).toBeCloseTo(length, 6);
      expect(box.min.z).toBeCloseTo(0, 6);
      // The box's leading edge: its 125 mm body on its 6 mm plate.
      expect(box.max.z).toBeCloseTo(AC_WALL_BOX.depthM + AC_WALL_BOX.plate.thicknessM, 6);
      expect(box.max.z).toBeCloseTo(CANE_RAIL.frontM, 6);
    });

    it(`${String(ports)} port(s): clear of the supply conduit running down the wall`, () => {
      const c = AC_WALL_BOX.conduit;
      const x = ports === 2 ? AC_WALL_BOX.dual.conduitX : c.x;
      // The conduit: its centre one radius plus a strap off the wall (`createAcWallBoxKit`).
      const z = c.radiusM + 0.003;
      // The arms stand beside it, the tube in front of it.
      for (const armX of caneRailArmXs(length)) {
        expect(Math.abs(armX - x)).toBeGreaterThan(CANE_RAIL.armM / 2 + c.radiusM);
      }
      expect(CANE_RAIL.frontM - CANE_RAIL.tubeDiameterM).toBeGreaterThan(z + c.radiusM);
      const pos = new THREE.Vector3();
      g.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const at = (o.geometry as THREE.BufferGeometry).getAttribute('position');
        for (let i = 0; i < at.count; i += 1) {
          pos.fromBufferAttribute(at, i);
          expect(Math.hypot(pos.x - x, pos.z - z)).toBeGreaterThan(c.radiusM);
        }
      });
    });
  }
});
