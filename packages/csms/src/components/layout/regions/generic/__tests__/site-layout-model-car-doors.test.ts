// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CAR_BODY_TYPES, CAR_PROFILES, type CarBodyType } from '../../../site-layout-car';
import { CAR_BODY, createCarBody, halfWidthAt } from '../site-layout-model-car-body';
import {
  bPillarAt,
  bodyTopAt,
  carBodyDetails,
  carDoorLayout,
  carGreenhouse,
  type CarDoorDetailInput,
} from '../site-layout-model-car-doors';
import { CAR_PORT_INSET_M } from '../../../site-layout-cable';

function input(bodyType: CarBodyType): CarDoorDetailInput {
  const profile = CAR_PROFILES[bodyType];
  return { bodyType, profile, bPillarU: bPillarAt(profile) };
}

const edge = (bodyType: CarBodyType) => () => CAR_PROFILES[bodyType].width * 0.42;

describe('car door details', () => {
  it('reads the body top along the profile', () => {
    const p = CAR_PROFILES.sedan;
    expect(bodyTopAt(p, 2.6)).toBeCloseTo(0.97, 2);
    expect(bodyTopAt(p, 2.1)).toBeGreaterThan(0.94);
  });

  it('puts the shut lines between the wheel arches, in order, on both sides', () => {
    for (const bodyType of CAR_BODY_TYPES) {
      const p = CAR_PROFILES[bodyType];
      const sides = carDoorLayout(input(bodyType));
      expect(sides.map((s) => s.side).sort()).toEqual([-1, 1]);
      for (const s of sides) {
        expect(s.seams).toEqual([...s.seams].sort((a, b) => a - b));
        expect(Math.min(...s.seams), bodyType).toBeGreaterThan(p.frontAxle + p.wheelRadius);
        expect(Math.max(...s.seams), bodyType).toBeLessThan(p.rearAxle - p.wheelRadius + 0.01);
      }
    }
  });

  it('gives the van a sliding door and its track on the right only', () => {
    const [left, right] = carDoorLayout(input('van'));
    expect(left?.track).toBeUndefined();
    expect(right?.track).toBeDefined();
    expect(right?.seams).toHaveLength(3);
  });

  it('frames the side windows inside the greenhouse, apart from each other', () => {
    for (const bodyType of CAR_BODY_TYPES) {
      const p = CAR_PROFILES[bodyType];
      const g = carGreenhouse(bodyType, p, edge(bodyType));
      const top = Math.max(...p.glass.map((q) => q[1]));
      expect(g.windows.length, bodyType).toBeGreaterThanOrEqual(2);
      expect(g.pillars).toHaveLength(g.windows.length - 1);
      let end = p.glass[0]?.[0] ?? 0;
      for (const w of g.windows) {
        const us = w.map((q) => q[0]);
        expect(Math.min(...us), bodyType).toBeGreaterThan(end);
        end = Math.max(...us);
        // Counter clockwise, so the opening is a hole of the right side's frame.
        const area = w.reduce((a, q, i) => {
          const r = w[(i + 1) % w.length] ?? q;
          return a + q[0] * r[1] - r[0] * q[1];
        }, 0);
        expect(area, bodyType).toBeGreaterThan(0.02);
        for (const q of w) expect(q[1]).toBeLessThan(top);
      }
      expect(end).toBeLessThan(p.glass[p.glass.length - 1]?.[0] ?? 0);
    }
  });
});

describe('car body', () => {
  it('has its full width at every charge port, narrower at the nose and the tail', () => {
    for (const bodyType of CAR_BODY_TYPES) {
      const p = CAR_PROFILES[bodyType];
      expect(CAR_BODY.nose.lengthM).toBeLessThanOrEqual(CAR_PORT_INSET_M);
      expect(CAR_BODY.tail.lengthM).toBeLessThanOrEqual(CAR_PORT_INSET_M);
      expect(halfWidthAt(p, CAR_PORT_INSET_M)).toBeCloseTo(p.width / 2, 6);
      expect(halfWidthAt(p, p.length - CAR_PORT_INSET_M)).toBeCloseTo(p.width / 2, 6);
      expect(halfWidthAt(p, 0)).toBeCloseTo((p.width / 2) * p.noseWidth, 6);
      expect(p.noseWidth).toBeLessThan(0.9);
    }
  });

  it('is symmetric, inside the real size of its type and closed at both ends', () => {
    for (const bodyType of CAR_BODY_TYPES) {
      const p = CAR_PROFILES[bodyType];
      const parts = createCarBody(
        p,
        bodyType,
        carGreenhouse(bodyType, p, edge(bodyType)),
        carBodyDetails(input(bodyType)),
      );
      const box = new THREE.Box3();
      for (const { geometry } of parts) {
        geometry.computeBoundingBox();
        if (geometry.boundingBox != null) box.union(geometry.boundingBox);
        const normal = geometry.getAttribute('normal');
        for (let i = 0; i < normal.count; i += 1) {
          expect(Number.isFinite(normal.getX(i))).toBe(true);
        }
      }
      expect(box.min.x, bodyType).toBeCloseTo(-box.max.x, 3);
      expect(box.max.x).toBeLessThan(p.width / 2 + 0.02);
      expect(box.min.z).toBeGreaterThan(-0.02);
      expect(box.max.z).toBeLessThan(p.length + 0.02);
      const slots = parts.map((q) => q.slot).sort();
      expect(slots.filter((s) => s !== 'rim')).toEqual([
        'headlight',
        'paint',
        'taillight',
        'tire',
        'trim',
        'window',
      ]);
      // A ray along the middle of the car hits the painted nose, not the inside.
      const paint = parts.find((q) => q.slot === 'paint');
      const mesh = new THREE.Mesh(paint?.geometry, new THREE.MeshBasicMaterial());
      for (const [z, dir] of [
        [-1, 1],
        [p.length + 1, -1],
      ] as const) {
        const ray = new THREE.Raycaster(
          new THREE.Vector3(0.05, p.bottom + 0.27, z),
          new THREE.Vector3(0, 0, dir),
        );
        expect(ray.intersectObject(mesh)[0]?.distance ?? Infinity, bodyType).toBeLessThan(1.2);
      }
    }
  });
});
