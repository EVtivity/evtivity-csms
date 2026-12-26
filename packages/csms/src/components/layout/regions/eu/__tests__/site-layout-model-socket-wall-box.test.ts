// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  WALL_BOX_SLOTS,
  createAcWallBoxKit,
  wallBoxRingReaders,
  wallBoxWidth,
  type WallBoxSlot,
} from '../../generic/site-layout-model-wall-box';
import {
  createSocketWallBoxKit,
  socketWallBoxBottomM,
  socketWallBoxLabelAt,
  socketWallBoxMount,
  socketWallBoxSocketAt,
} from '../site-layout-model-socket-wall-box';
import { TYPE2_SOCKET } from '../site-layout-model-type2-socket';
import { EN17186_LABEL } from '../site-layout-model-en17186-label';
import { DE_PROFILE } from '../../de/profile';
import { SURFACE_M } from '../../../site-layout-cable-surface';
import { HOLSTER_DEPTH_M } from '../../../site-layout-connectors';

function materials(): Record<WallBoxSlot, THREE.Material> {
  return Object.fromEntries(
    WALL_BOX_SLOTS.map((s) => [s, new THREE.MeshBasicMaterial()]),
  ) as unknown as Record<WallBoxSlot, THREE.Material>;
}

const REACH = DE_PROFILE.readerReachM;
const WALK = SURFACE_M.sidewalk;

describe('socket wall box model (German and EU sites)', () => {
  for (const ports of [1, 2] as const) {
    const bottom = socketWallBoxBottomM(ports, REACH, WALK);

    it(`${String(ports)} port(s): the wall box body with a socket per port, no cable gland, under 5000 triangles`, () => {
      const kit = createSocketWallBoxKit(bottom, ports);
      expect(kit.triangles).toBeLessThan(5000);
      const g = kit.build(materials());
      const box = new THREE.Box3().setFromObject(g);
      expect(box.max.x).toBeLessThanOrEqual(wallBoxWidth(ports) / 2 + 0.011);
      // No gland under the box: nothing of the rubber slot hangs below the box bottom.
      const rubber = new THREE.Box3().setFromObject(g.getObjectByName('rubber') as THREE.Object3D);
      expect(rubber.min.y).toBeGreaterThan(bottom);
      const tethered = new THREE.Box3().setFromObject(
        createAcWallBoxKit(bottom, 0.0125, ports)
          .build(materials())
          .getObjectByName('rubber') as THREE.Object3D,
      );
      expect(tethered.min.y).toBeLessThan(bottom);
    });

    it(`${String(ports)} port(s): every socket and ring reader centre inside 0.85 to 1.05 m above the sidewalk`, () => {
      for (let evse = 0; evse < ports; evse += 1) {
        const at = socketWallBoxSocketAt(bottom, ports, evse);
        expect(at.y - WALK, String(evse)).toBeGreaterThanOrEqual(REACH.min);
        expect(at.y - WALK, String(evse)).toBeLessThanOrEqual(REACH.max);
      }
      for (const reader of wallBoxRingReaders(bottom, ports)) {
        expect(reader.disc.at[1] - WALK).toBeGreaterThanOrEqual(REACH.min);
        expect(reader.disc.at[1] - WALK).toBeLessThanOrEqual(REACH.max);
      }
    });

    it(`${String(ports)} port(s): the plug seats in the collar, the label beside the flange inside the body`, () => {
      for (let evse = 0; evse < ports; evse += 1) {
        const at = socketWallBoxSocketAt(bottom, ports, evse);
        const mount = socketWallBoxMount(bottom, ports, evse);
        // The collar mouth stands a holster depth in front of the mount.
        expect(mount[2] + HOLSTER_DEPTH_M).toBeCloseTo(at.baseZ + TYPE2_SOCKET.collarM, 9);
        const label = socketWallBoxLabelAt(bottom, ports, evse, EN17186_LABEL.widthM);
        const gap = Math.abs(label.at[0] - at.x) - EN17186_LABEL.widthM / 2;
        expect(gap).toBeGreaterThanOrEqual(TYPE2_SOCKET.flangeRM);
        expect(Math.abs(label.at[0]) + EN17186_LABEL.widthM / 2).toBeLessThan(
          wallBoxWidth(ports) / 2,
        );
      }
      if (ports === 2) {
        // EVSE 1 on the left.
        expect(socketWallBoxSocketAt(bottom, 2, 0).x).toBeLessThan(0);
        expect(socketWallBoxSocketAt(bottom, 2, 1).x).toBeGreaterThan(0);
      }
    });
  }
});
