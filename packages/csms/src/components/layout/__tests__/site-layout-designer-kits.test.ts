// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ELEVATOR_CORE,
  GARAGE_GRID,
  GARAGE_RAMP,
  SPEED_BUMP,
  STAIR_CORE,
} from '@evtivity/lib/site-layout-design';
import { BARRIER, createBarrierGateKit } from '../site-layout-model-barrier';
import { createClearanceBarKit } from '../site-layout-model-clearance-bar';
import { createGarageColumnKit } from '../site-layout-model-garage-column';
import { GARAGE_CORE, createGarageCoreKit } from '../site-layout-model-garage-core';
import type { ModelKit } from '../site-layout-model-kit';
import { LIGHT_POLE, createLightPoleKit } from '../site-layout-model-light-pole';
import { createShrubBedKit } from '../site-layout-model-shrub';
import {
  SITE_WORKS,
  blockParts,
  curbParts,
  panelFenceParts,
  picketFenceParts,
  rampParts,
  speedBumpParts,
  walkwayParts,
  wallParts,
} from '../site-layout-model-site-works';
import {
  TREE,
  TREE_VARIANTS,
  createFarTreeKit,
  createTreeKit,
  createTreeShadowKit,
  treeVariantOf,
} from '../site-layout-model-tree';

function boxOf(kit: ModelKit<string>): THREE.Box3 {
  const box = new THREE.Box3();
  for (const g of kit.geometries) {
    g.computeBoundingBox();
    if (g.boundingBox != null) box.union(g.boundingBox);
  }
  return box;
}
const sizeOf = (kit: ModelKit<string>) => boxOf(kit).getSize(new THREE.Vector3());

describe('designer model kits', () => {
  it('keeps the size and the triangle budget of each fixed model', () => {
    const cases: Array<[string, ModelKit<string>, readonly [number, number, number], number]> = [
      [
        'column',
        createGarageColumnKit(GARAGE_GRID.columnM, GARAGE_GRID.columnM),
        [0.61, GARAGE_RAMP.storeyRiseM, 0.61],
        200,
      ],
      [
        'stairs',
        createGarageCoreKit(STAIR_CORE.widthM, STAIR_CORE.depthM, true),
        [STAIR_CORE.widthM, GARAGE_CORE.storeyM, STAIR_CORE.depthM],
        2000,
      ],
      [
        'elevator',
        createGarageCoreKit(ELEVATOR_CORE.widthM, ELEVATOR_CORE.depthM, false),
        [ELEVATOR_CORE.widthM, GARAGE_CORE.storeyM, ELEVATOR_CORE.depthM],
        800,
      ],
      [
        'light pole',
        createLightPoleKit(),
        [
          LIGHT_POLE.base.diameterM,
          LIGHT_POLE.mountingM,
          0.305 + LIGHT_POLE.armM + LIGHT_POLE.head.lengthM,
        ],
        1300,
      ],
    ];
    for (const [name, kit, [w, h, d], budget] of cases) {
      const s = sizeOf(kit);
      expect(Math.abs(s.x - w), name).toBeLessThan(0.03);
      expect(Math.abs(s.y - h), name).toBeLessThan(0.03);
      expect(Math.abs(s.z - d), name).toBeLessThan(0.03);
      expect(boxOf(kit).min.y, name).toBeGreaterThan(-0.002);
      expect(kit.triangles, name).toBeLessThan(budget);
    }
  });

  it('closes the lane with the barrier boom at its height', () => {
    const kit = createBarrierGateKit(4);
    const box = boxOf(kit);
    expect(box.max.x).toBeCloseTo(BARRIER.cabinet.widthM / 2 + 4, 2);
    expect(box.max.y).toBeCloseTo(BARRIER.cabinet.heightM, 2);
    expect(kit.triangles).toBeLessThan(1500);
    expect(createClearanceBarKit(2.134, 6).triangles).toBeLessThan(1500);
  });

  it.each([0, 1, 2])(
    'grows tree %i to its height inside its crown spread, leaves over 6 ft',
    (variant) => {
      const kit = createTreeKit(variant);
      const box = boxOf(kit);
      const s = box.getSize(new THREE.Vector3());
      expect(Math.abs(s.y - TREE.heightM)).toBeLessThan(0.5);
      for (const v of [s.x, s.z]) {
        expect(v).toBeGreaterThan(TREE.crownM * 0.9);
        expect(v).toBeLessThan(TREE.crownM * 1.12);
      }
      const leaves = kit
        .build({
          bark: new THREE.MeshBasicMaterial(),
          leaves: new THREE.MeshBasicMaterial(),
          shade: new THREE.MeshBasicMaterial(),
        })
        .children.find((c) => c.name === 'leaves') as THREE.Mesh;
      leaves.geometry.computeBoundingBox();
      expect(leaves.geometry.boundingBox?.min.y).toBeGreaterThan(TREE.clearTrunkM);
      // A lot of trees: 100 stay under 0.8 million triangles.
      expect(kit.triangles).toBeLessThan(8000);
    },
  );

  it.each([0, 1, 2])(
    'keeps the simple form of tree %i the size of the close one, and light',
    (v) => {
      const near = sizeOf(createTreeKit(v));
      const far = createFarTreeKit(v);
      const size = sizeOf(far);
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(Math.abs(size[axis] - near[axis])).toBeLessThan(near[axis] * 0.08);
      }
      // A lot of 50 trees draws the simple form: its triangles, and those of its shadow, are bounded.
      expect(far.triangles).toBeLessThan(4500);
      expect(createTreeShadowKit(v).triangles).toBeLessThan(600);
    },
  );

  it('gives a tree the same one of its shapes on every build, and mixes them', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `el_${String(i)}`);
    expect(ids.map(treeVariantOf)).toEqual(ids.map(treeVariantOf));
    expect(new Set(ids.map(treeVariantOf)).size).toBe(TREE_VARIANTS);
  });

  it('draws the same shrubs every time, within budget', () => {
    const places = [{ x: 0, z: 0, y: 0.05, bloom: true }];
    const a = createShrubBedKit(places);
    expect(a.triangles).toBe(createShrubBedKit(places).triangles);
    expect(a.triangles).toBeLessThan(1400);
  });

  it('keeps every line work in its drawn length, height and width', () => {
    for (const [name, parts, h, w] of [
      ['curb', curbParts(10, 0.15, 0.1524), 0.15, 0.1524],
      ['walkway', walkwayParts(10, 0.12, 1.2), 0.12, 1.2],
      ['bump', speedBumpParts(7.3, SPEED_BUMP.lengthM), SPEED_BUMP.heightM, SPEED_BUMP.lengthM],
    ] as const) {
      const s = sizeOf(parts.kit());
      expect(s.x, name).toBeCloseTo(name === 'bump' ? 7.3 : 10, 3);
      expect(Math.abs(s.y - h), name).toBeLessThan(0.005);
      expect(Math.abs(s.z - w), name).toBeLessThan(0.006);
    }
    const wall = sizeOf(wallParts(10, 2.4, 0.254).kit());
    expect(wall.y).toBeCloseTo(2.4, 5);
    expect(wall.z).toBeCloseTo(0.254 + 2 * SITE_WORKS.coping.overM, 5);
  });

  it('spaces the fence pickets under 4 in apart and stays cheap', () => {
    const fence = picketFenceParts(10, 1.8288).kit();
    expect(fence.triangles).toBeLessThan(1200);
    expect(SITE_WORKS.fence.gapM).toBeLessThan(4 * 0.0254);
    expect(sizeOf(panelFenceParts(10, 1.8288, 0.05).kit()).y).toBeCloseTo(1.8288, 3);
  });

  it('puts the ramp on its rise, high toward -z, with piers down to the ground', () => {
    const kit = rampParts(3, 36, 3.048).kit();
    const box = boxOf(kit);
    expect(box.min.y).toBeGreaterThan(-0.13);
    expect(box.max.y).toBeCloseTo(3.048 + 0.125 + SITE_WORKS.ramp.barrierM, 1);
    let highZ = 0;
    let top = -Infinity;
    for (const g of kit.geometries) {
      const pos = g.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) {
        if (pos.getY(i) > top) {
          top = pos.getY(i);
          highZ = pos.getZ(i);
        }
      }
    }
    expect(highZ).toBeLessThan(-17);
    // A ramp down has no piers in the ground.
    expect(boxOf(rampParts(3, 36, -3.048).kit()).min.y).toBeGreaterThan(-3.3);
  });

  it('keeps an obstacle in its footprint', () => {
    const s = sizeOf(blockParts(1, 1, 0.93).kit());
    expect(s.x).toBeCloseTo(1, 2);
    expect(s.z).toBeCloseTo(1, 1);
    expect(s.y).toBeCloseTo(0.93, 2);
  });
});
