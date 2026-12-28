// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The light on the cable runs: a battery or canopy that gives nothing has a dim
// line without a moving light, whatever the live load of the panels is.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { installLinks } from '../site-layout-scene-links';

type Ctx = Parameters<typeof installLinks>[0];

function scene(): Ctx {
  const scn = {
    flowTexture: () => new THREE.Texture(),
    flowTextures: [],
    linkFlow: new Map(),
    linkMeshes: new Map(),
    track: (x: unknown) => x,
  } as unknown as Ctx;
  installLinks(scn);
  return scn;
}
const RUN = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(5, 0, 0)];

describe('the light on a battery or solar run', () => {
  it('stands still and dim while the asset gives nothing', () => {
    const scn = scene();
    scn.buildLink(RUN, 'panel', 'panel:p', 'panel:p');
    scn.buildLink(RUN, 'supply', 'supply:on', 'supply:on', false);
    expect(scn.flowTextures).toHaveLength(2);
    scn.buildLink(RUN, 'supply', 'supply:off', 'supply:off', true);
    // The frame loop moves only the lights of `flowTextures`.
    expect(scn.flowTextures).toHaveLength(2);
    const off = scn.linkMeshes.get('supply:off');
    const on = scn.linkMeshes.get('supply:on');
    if (off == null || on == null) throw new Error('no run');
    expect(off.core.material.opacity).toBeLessThan(on.core.material.opacity / 2);
    // A live update of the loads, which name no supply run, leaves it so.
    scn.styleLink(off, null);
    expect(off.core.material.opacity).toBeCloseTo(0.2);
    expect(off.halo.material.opacity).toBeCloseTo(0.03);
  });
});
