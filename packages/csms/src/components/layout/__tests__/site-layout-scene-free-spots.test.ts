// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The custom site rotation handle and the alignment guides of the 3D site
// scene: where the handle stands and how it is grabbed, and the dashed guide
// strips laid along each alignment.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { installFreeSpots } from '../site-layout-scene-free-spots';
import { installKit } from '../site-layout-scene-kit';

type Ctx = Parameters<typeof installFreeSpots>[0] & Parameters<typeof installKit>[0];

function scene(): Ctx {
  const scn = {
    theme: { primary: '#2563eb' },
    guideGroup: new THREE.Group(),
    layout: { lot: { depot: null } },
  } as unknown as Ctx;
  installKit(scn);
  installFreeSpots(scn);
  return scn;
}

describe('arrowGeometry', () => {
  it('builds one 3 m lane arrow pointing +x and shares it', () => {
    const scn = scene();
    const a = scn.arrowGeometry();
    expect(scn.arrowGeometry()).toBe(a);
    a.computeBoundingBox();
    expect(a.boundingBox?.min.x).toBeCloseTo(-1.5);
    expect(a.boundingBox?.max.x).toBeCloseTo(1.5);
    expect(a.boundingBox?.max.y).toBeCloseTo(0.5);
  });
});
