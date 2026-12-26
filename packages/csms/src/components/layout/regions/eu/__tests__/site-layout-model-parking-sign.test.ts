// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EU_PROFILE } from '../profile';
import {
  PARKING_SIGN_SLOTS,
  PLATE_1050_32,
  createParkingSignKit,
  parkingSignPanels,
  plateTextLayout,
  zeichen314Letter,
  type ParkingSignSlot,
} from '../site-layout-model-parking-sign';

function materials(): Record<ParkingSignSlot, THREE.Material> {
  return Object.fromEntries(
    PARKING_SIGN_SLOTS.map((s) => [s, new THREE.MeshBasicMaterial()]),
  ) as unknown as Record<ParkingSignSlot, THREE.Material>;
}

const LOT = {
  sign: EU_PROFILE.signs.lot.sign,
  plate: EU_PROFILE.signs.lot.plate ?? { widthM: 0, heightM: 0 },
  plateBottomM: EU_PROFILE.signs.bottomM,
  postWidthM: EU_PROFILE.signs.post.widthM,
  onWall: false,
};

describe('European parking sign (E-12.1 with H-05.1)', () => {
  it('stands on a 60.3 mm post up to the sign top, the plate bottom at 2.00 m, under 1500 triangles', () => {
    const kit = createParkingSignKit(LOT);
    expect(kit.triangles).toBeLessThan(1500);
    for (const s of PARKING_SIGN_SLOTS) expect(kit.slotTriangles[s] ?? 0).toBeGreaterThan(0);
    const g = kit.build(materials());
    const post = new THREE.Box3().setFromObject(g.getObjectByName('post')!);
    expect(post.min.y).toBeCloseTo(0, 3);
    // Sign top: 2.00 + 0.315 + 0.42 m, the cap 12 mm over it.
    expect(post.max.y).toBeCloseTo(2.735 + 0.012, 3);
    expect(post.max.x - post.min.x).toBeCloseTo(0.0603 * 1.04, 3);
    const panels = parkingSignPanels(LOT);
    expect(panels.plate.centerY - panels.plate.heightM / 2).toBeCloseTo(2);
    // The sign directly over the plate (StVO § 39 Abs. 3).
    expect(panels.sign.centerY - panels.sign.heightM / 2).toBeCloseTo(
      panels.plate.centerY + panels.plate.heightM / 2,
    );
    // The faces in front of the blanks, the blanks in front of the post.
    const back = new THREE.Box3().setFromObject(g.getObjectByName('back')!);
    expect(back.max.z).toBeLessThan(panels.sign.faceZ);
    expect(back.min.x).toBeCloseTo(-0.21, 3);
  });

  it('hangs the blanks flat on a wall with no post', () => {
    const kit = createParkingSignKit({ ...LOT, onWall: true });
    const g = kit.build(materials());
    expect(g.getObjectByName('post')).toBeUndefined();
    const back = new THREE.Box3().setFromObject(g.getObjectByName('back')!);
    expect(back.min.z).toBeCloseTo(0, 4);
  });

  it('draws the P of the official drawing: centered, 49 percent wide and 70 percent high', () => {
    const { outer } = zeichen314Letter();
    const xs = outer.flatMap((seg) => seg.filter((_, i) => i % 2 === 0));
    const ys = outer.flatMap((seg) => seg.filter((_, i) => i % 2 === 1));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.492, 2);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.699, 2);
    expect((Math.max(...ys) + Math.min(...ys)) / 2).toBeCloseTo(0.5, 1);
  });

  it('lays out three lines at the drawing baselines and fits more lines in the same band', () => {
    const three = plateTextLayout(3);
    const p = PLATE_1050_32;
    three.baselines.forEach((b, i) => {
      expect(b).toBeCloseTo(p.firstBaselineShare + i * p.pitchShare, 3);
    });
    expect(three.ascender).toBeCloseTo(p.ascenderShare, 4);
    const four = plateTextLayout(4);
    expect(four.ascender).toBeLessThan(three.ascender);
    expect(four.baselines[0]! - four.ascender).toBeGreaterThanOrEqual(
      three.baselines[0]! - three.ascender - 1e-9,
    );
    expect(four.baselines[3]!).toBeLessThan(1 - p.borderInnerShare);
    const one = plateTextLayout(1);
    expect(one.baselines[0]!).toBeGreaterThan(0.4);
    expect(one.baselines[0]!).toBeLessThan(0.7);
  });
});
