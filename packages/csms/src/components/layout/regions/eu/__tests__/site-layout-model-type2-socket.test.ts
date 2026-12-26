// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ModelParts } from '../../../site-layout-model-kit';
import { HOLSTER_DEPTH_M } from '../../../site-layout-connectors';
import { TYPE2_SOCKET, addType2Socket, type2SocketMount } from '../site-layout-model-type2-socket';

type Slot = 'trim' | 'rubber' | 'metal';

describe('Type 2 socket-outlet part', () => {
  const p = new ModelParts<Slot>();
  addType2Socket(p, { trim: 'trim', rubber: 'rubber', metal: 'metal' }, 0.1, 0.9, 0.2);
  const kit = p.kit();
  const m = new THREE.MeshBasicMaterial();
  const g = kit.build({ trim: m, rubber: m, metal: m });
  const box = new THREE.Box3().setFromObject(g);

  it('stands its flange on the plane in front of the base and its collar mouth collarM out, under 2000 triangles', () => {
    expect(kit.triangles).toBeLessThan(2000);
    expect(box.max.z).toBeCloseTo(0.2 + TYPE2_SOCKET.collarM, 3);
    expect(box.max.x - 0.1).toBeCloseTo(TYPE2_SOCKET.flangeRM, 3);
    expect(box.max.y - 0.9).toBeCloseTo(TYPE2_SOCKET.flangeRM, 3);
  });

  it('seats a plug a holster depth inside the collar mouth', () => {
    const mount = type2SocketMount(0.1, 0.9, 0.2);
    expect(mount[0]).toBe(0.1);
    expect(mount[1]).toBe(0.9);
    expect(mount[2] + HOLSTER_DEPTH_M).toBeCloseTo(0.2 + TYPE2_SOCKET.collarM, 9);
  });
});
