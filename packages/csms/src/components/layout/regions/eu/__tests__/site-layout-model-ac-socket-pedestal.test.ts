// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  AC_SOCKET_PEDESTAL,
  SOCKET_FLANGE_R_M,
  SOCKET_FRONT_PARTS,
  createAcSocketPedestalKit,
  socketLabelAt,
  socketLensAt,
  socketMount,
  socketPedestalUnitPlate,
  socketPortXs,
  socketRfidPads,
} from '../site-layout-model-ac-socket-pedestal';
import { EN17186_LABEL } from '../site-layout-model-en17186-label';
import { CHARGER_SLOTS, type ChargerSlot } from '../../generic/site-layout-model-charger-parts';
import { HOLSTER_DEPTH_M } from '../../../site-layout-connectors';

function materials(): Record<ChargerSlot, THREE.Material> {
  const m = new THREE.MeshBasicMaterial();
  return Object.fromEntries(CHARGER_SLOTS.map((s) => [s, m])) as unknown as Record<
    ChargerSlot,
    THREE.Material
  >;
}

const a = AC_SOCKET_PEDESTAL;

describe('AC socket pedestal model', () => {
  it('builds the 1460 x 353 x 210 mm class envelope, under 6000 triangles', () => {
    for (const ports of [1, 2] as const) {
      const kit = createAcSocketPedestalKit(ports);
      expect(kit.triangles, String(ports)).toBeLessThan(6000);
      const b = new THREE.Box3().setFromObject(kit.build(materials()));
      expect(b.max.y).toBeCloseTo(a.heightM, 2);
      expect(b.min.y).toBeCloseTo(0, 3);
      // Nothing wider than the body except the cast foot (390 mm).
      expect(b.max.x).toBeLessThanOrEqual(a.foot.widthM / 2 + 1e-6);
      // The socket collars stand proud of the front, nothing else past them.
      expect(b.max.z).toBeCloseTo(a.frontZ + a.collarM, 2);
      expect(b.min.z).toBeGreaterThanOrEqual(-a.foot.depthM / 2 - 1e-6);
    }
  });

  it('has one socket per port, EVSE 1 on the left, inside the body front', () => {
    expect(socketPortXs(1)).toEqual([0]);
    expect(socketPortXs(2)).toEqual([-a.portX, a.portX]);
    for (const x of socketPortXs(2)) {
      expect(Math.abs(x) + SOCKET_FLANGE_R_M).toBeLessThan(a.widthM / 2 - 0.02);
    }
  });

  it('keeps every socket and RFID pad centre within the German 0.85 to 1.05 m reach range', () => {
    for (const ports of [1, 2] as const) {
      for (let evse = 0; evse < ports; evse += 1) {
        const [, y, z] = socketMount(ports, evse);
        expect(y).toBeGreaterThanOrEqual(0.85);
        expect(y).toBeLessThanOrEqual(1.05);
        // The plug seats in the collar as a handle seats in a holster: the mouth at the collar front.
        expect(z + HOLSTER_DEPTH_M).toBeCloseTo(a.frontZ + a.collarM, 6);
      }
      for (const [, y] of socketRfidPads(ports)) {
        expect(y).toBeGreaterThanOrEqual(0.85);
        expect(y).toBeLessThanOrEqual(1.05);
      }
    }
  });

  it('stacks the front parts without overlap: socket, label, pad, lens, unit plate, screen', () => {
    const label = socketLabelAt(2, 0, EN17186_LABEL.heightM);
    const labelBottom = label[1] - EN17186_LABEL.heightM / 2;
    const labelTop = label[1] + EN17186_LABEL.heightM / 2;
    const socketTop = a.socketY + SOCKET_FLANGE_R_M;
    const padBottom = a.padY - SOCKET_FRONT_PARTS.padHalfM;
    const padTop = a.padY + SOCKET_FRONT_PARTS.padHalfM;
    const lensBottom = a.lensY - a.lensR - 0.007;
    const lensTop = a.lensY + a.lensR + 0.007;
    const plate = socketPedestalUnitPlate().at[1];
    const screenBottom = a.screen.y - a.screen.heightM / 2 - 0.02;
    // The label over the socket, where a plug hanging in it leaves it in view.
    // Clear of the charging glow ring on the flange rim (its tube 12 mm, `socketRing`).
    expect(labelBottom).toBeGreaterThan(socketTop - 0.006 + 0.012);
    expect(labelTop).toBeLessThan(padBottom);
    expect(padTop).toBeLessThan(lensBottom);
    expect(lensTop).toBeLessThan(plate - SOCKET_FRONT_PARTS.unitPlateHalfM);
    expect(plate + SOCKET_FRONT_PARTS.unitPlateHalfM).toBeLessThan(screenBottom);
    expect(socketLensAt(2).map((p) => p[0])).toEqual(socketPortXs(2));
  });
});
