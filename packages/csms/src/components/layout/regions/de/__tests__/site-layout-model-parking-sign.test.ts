// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DE_PROFILE } from '../profile';
import {
  PARKING_SIGN_SLOTS,
  PLATE_1050_32,
  type ParkingSignSlot,
} from '../../eu/site-layout-model-parking-sign';
import {
  ZUSATZZEICHEN_1050_32,
  createGermanParkingSignKit,
} from '../site-layout-model-parking-sign';

function materials(): Record<ParkingSignSlot, THREE.Material> {
  return Object.fromEntries(
    PARKING_SIGN_SLOTS.map((s) => [s, new THREE.MeshBasicMaterial()]),
  ) as unknown as Record<ParkingSignSlot, THREE.Material>;
}

describe('German charging sign (Zeichen 314 with plate 1050-32)', () => {
  it('carries the official German text of plate 1050-32 in its three drawing lines', () => {
    expect(ZUSATZZEICHEN_1050_32.lines.join(' ')).toBe('Elektrofahrzeuge während des Ladevorgangs');
    // Line widths measured off the drawing, the first the widest.
    expect(ZUSATZZEICHEN_1050_32.widthShares[0]).toBeCloseTo(PLATE_1050_32.maxLineWidthShare, 6);
    for (const w of ZUSATZZEICHEN_1050_32.widthShares) {
      expect(w).toBeLessThanOrEqual(PLATE_1050_32.maxLineWidthShare);
      expect(w).toBeGreaterThan(0.5);
    }
  });

  it('is 4:3 like the drawing, sized 315 by 420 mm on a lot and 450 by 600 mm on a street', () => {
    expect(PLATE_1050_32.aspect).toBeCloseTo(4 / 3, 2);
    for (const face of [DE_PROFILE.signs.lot, DE_PROFILE.signs.street]) {
      expect(face.plate!.widthM / face.plate!.heightM).toBeCloseTo(4 / 3, 6);
      expect(face.sign.widthM).toBe(face.plate!.widthM);
    }
  });

  it('builds the street size under 1500 triangles, its sign top at 2.00 + 0.45 + 0.60 m', () => {
    const face = DE_PROFILE.signs.street;
    const kit = createGermanParkingSignKit({
      sign: face.sign,
      plate: face.plate!,
      plateBottomM: DE_PROFILE.signs.bottomM,
      postWidthM: DE_PROFILE.signs.post.widthM,
      onWall: false,
    });
    expect(kit.triangles).toBeLessThan(1500);
    const g = kit.build(materials());
    const back = new THREE.Box3().setFromObject(g.getObjectByName('back')!);
    expect(back.max.y).toBeCloseTo(3.05, 3);
    expect(back.min.y).toBeLessThanOrEqual(2 + 1e-6);
    expect(back.max.x - back.min.x).toBeCloseTo(0.6, 3);
  });
});
