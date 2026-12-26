// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  EICHRECHT_DISPLAY,
  EICHRECHT_READING,
  EICHRECHT_SLOTS,
  PUBLIC_KEY_LABEL,
  createEichrechtDisplayKit,
  createPublicKeyLabelKit,
  dcEichrechtAt,
  publicKeyCells,
  busDispenserEichrechtAt,
  mcsDispenserEichrechtAt,
  pantographEichrechtAt,
  satelliteEichrechtAt,
  socketEichrechtAt,
  wallBoxEichrechtAt,
  type EichrechtSlot,
} from '../site-layout-model-eichrecht-display';
import {
  SATELLITE_RFID_PAD,
  SPLIT_SATELLITE,
} from '../../generic/site-layout-model-split-satellite';
import { wallBoxWidth } from '../../generic/site-layout-model-wall-box';
import {
  MCS_DISPENSER,
  MCS_DISPENSER_HOLSTER,
  MCS_DISPENSER_RFID,
} from '../../generic/site-layout-model-mcs-dispenser';
import {
  BUS_DISPENSER,
  BUS_DISPENSER_HOLSTERS,
  BUS_DISPENSER_RFID,
} from '../../generic/site-layout-model-bus-dispenser';
import {
  PANTOGRAPH_POLE,
  PANTOGRAPH_POLE_RFID,
} from '../../generic/site-layout-model-pantograph-pole';
import { DC_DISPENSER, dcRfidPad } from '../../generic/site-layout-model-dc-dispenser';
import { RFID_PAD } from '../../generic/site-layout-model-rfid-pad';
import {
  EVSE_PLATE,
  SATELLITE_EVSE_PLATE,
  busDispenserEvsePlate,
} from '../../generic/site-layout-model-evse-plate';
import { AC_SOCKET_PEDESTAL, socketEvsePlate } from '../../eu/site-layout-model-ac-socket-pedestal';
import {
  PRICE_DISPLAY,
  dcPriceDisplayAt,
  satellitePriceDisplayAt,
} from '../../eu/site-layout-model-price-display';
import { DE_PROFILE } from '../profile';

const mats = Object.fromEntries(
  EICHRECHT_SLOTS.map((k) => [k, new THREE.MeshBasicMaterial()]),
) as unknown as Record<EichrechtSlot, THREE.Material>;

function tris(g: THREE.Object3D): number {
  let n = 0;
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const geo = o.geometry as THREE.BufferGeometry;
      n += (geo.index?.count ?? geo.getAttribute('position').count) / 3;
    }
  });
  return n;
}

/** A part's footprint on its host face (x across it, y up), centred at `at`. */
function rect(cx: number, cy: number, w: number, h: number): [number, number, number, number] {
  return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
}
function apart(a: number[], b: number[]): boolean {
  const [ax0 = 0, ay0 = 0, ax1 = 0, ay1 = 0] = a;
  const [bx0 = 0, by0 = 0, bx1 = 0, by1 = 0] = b;
  return ax1 <= bx0 || bx1 <= ax0 || ay1 <= by0 || by1 <= ay0;
}

describe('Eichrecht display model', () => {
  it('is a 90 x 60 mm module with its LCD inside the bezel, and a 45 mm key label', () => {
    const d = new THREE.Box3().setFromObject(createEichrechtDisplayKit().build(mats));
    expect(d.max.x - d.min.x).toBeCloseTo(EICHRECHT_DISPLAY.widthM, 4);
    expect(d.max.y - d.min.y).toBeCloseTo(EICHRECHT_DISPLAY.heightM, 4);
    expect(d.min.z).toBeCloseTo(0, 6);
    expect(EICHRECHT_DISPLAY.lcd.widthM).toBeLessThan(EICHRECHT_DISPLAY.widthM);
    const l = new THREE.Box3().setFromObject(createPublicKeyLabelKit().build(mats));
    expect(l.max.x - l.min.x).toBeCloseTo(PUBLIC_KEY_LABEL.sizeM, 6);
    expect(tris(createEichrechtDisplayKit().build(mats))).toBeLessThan(400);
  });

  it('shows the billing register with its unit (PTB-A 50.7 3.1.1)', () => {
    expect(EICHRECHT_READING.unit).toBe('kWh');
    expect(EICHRECHT_READING.value).toMatch(/^\d+\.\d$/);
  });

  it('draws a fixed DataMatrix-like code with its L finder', () => {
    const a = publicKeyCells();
    expect(publicKeyCells()).toEqual(a);
    expect(a.every((row) => row[0] === true)).toBe(true);
    expect(a[a.length - 1]?.every(Boolean)).toBe(true);
    expect(a[0]?.filter(Boolean).length).toBe(8);
  });

  it('mounts per EVSE on the DC front, clear of the pad, the price plate and the screen glow', () => {
    expect(dcEichrechtAt(1)).toHaveLength(1);
    const two = dcEichrechtAt(2);
    expect(two.map((m) => Math.sign(m.display[0]))).toEqual([-1, 1]);
    const pad = dcRfidPad(DE_PROFILE.readerReachM);
    const padHalf = RFID_PAD.windowM / 2 + RFID_PAD.bezelM;
    const padRect = rect(0, pad[1], 2 * padHalf, 2 * padHalf);
    const price = dcPriceDisplayAt();
    const priceRect = rect(0, price[1], PRICE_DISPLAY.widthM, PRICE_DISPLAY.heightM);
    const s = DC_DISPENSER.screen;
    const glow = rect(0, s.y, s.widthM + 0.12, s.heightM + 0.12);
    const fascia = (DC_DISPENSER.widthM - 0.07) / 2;
    for (const m of two) {
      const d = EICHRECHT_DISPLAY;
      const disp = rect(m.display[0], m.display[1], d.widthM, d.heightM);
      const key = rect(m.label[0], m.label[1], PUBLIC_KEY_LABEL.sizeM, PUBLIC_KEY_LABEL.sizeM);
      for (const part of [disp, key]) {
        for (const other of [padRect, priceRect, glow]) expect(apart(part, other)).toBe(true);
        expect(Math.abs(part[0])).toBeLessThan(fascia);
        expect(Math.abs(part[2])).toBeLessThan(fascia);
      }
      expect(apart(disp, key)).toBe(true);
      expect(m.display[2]).toBeCloseTo(DC_DISPENSER.frontZ + 0.01, 6);
    }
  });

  it('mounts per port on the socket pedestal side wall, over the EVSE plate, under the top', () => {
    const a = AC_SOCKET_PEDESTAL;
    expect(socketEichrechtAt(1).map((m) => Math.sign(m.display[0]))).toEqual([1]);
    const two = socketEichrechtAt(2);
    expect(two.map((m) => Math.sign(m.display[0]))).toEqual([-1, 1]);
    for (const [i, m] of two.entries()) {
      const plate = socketEvsePlate(i === 0 ? -1 : 1);
      expect(m.turnY).toBeCloseTo(plate.turnY, 9);
      expect(Math.abs(m.display[0])).toBeCloseTo(a.widthM / 2, 9);
      // Along the wall: z is the horizontal axis of the wall face.
      const d = EICHRECHT_DISPLAY;
      const disp = rect(m.display[2], m.display[1], d.widthM, d.heightM);
      const key = rect(m.label[2], m.label[1], PUBLIC_KEY_LABEL.sizeM, PUBLIC_KEY_LABEL.sizeM);
      const plateRect = rect(plate.at[2], plate.at[1], EVSE_PLATE.widthM, EVSE_PLATE.heightM);
      for (const part of [disp, key]) {
        expect(apart(part, plateRect)).toBe(true);
        // Inside the wall clear of its 0.03 m rounded edges and under the front top edge (1.41 m).
        expect(part[0]).toBeGreaterThan(-a.depthM / 2 + 0.03);
        expect(part[2]).toBeLessThan(a.frontZ - 0.03);
        expect(part[3]).toBeLessThan(a.heightM - 0.05);
      }
      expect(apart(disp, key)).toBe(true);
    }
  });

  const d = EICHRECHT_DISPLAY;
  const parts = (m: { display: readonly number[]; label: readonly number[] }) => [
    rect(m.display[0] ?? 0, m.display[1] ?? 0, d.widthM, d.heightM),
    rect(m.label[0] ?? 0, m.label[1] ?? 0, PUBLIC_KEY_LABEL.sizeM, PUBLIC_KEY_LABEL.sizeM),
  ];

  it('mounts on a split satellite front between the RFID pad and the screen glow, clear of the price plate', () => {
    const [m] = satelliteEichrechtAt();
    expect(m).toBeDefined();
    if (m == null) return;
    const s = SPLIT_SATELLITE;
    const padTop = SATELLITE_RFID_PAD[1] + RFID_PAD.windowM / 2 + RFID_PAD.bezelM;
    const price = satellitePriceDisplayAt();
    const priceRect = rect(price[0], price[1], PRICE_DISPLAY.widthM, PRICE_DISPLAY.heightM);
    const [disp, key] = parts(m);
    expect(apart(disp ?? [], key ?? [])).toBe(true);
    for (const part of [disp, key]) {
      if (part == null) continue;
      expect(part[1]).toBeGreaterThan(padTop);
      // The lower glow bar under the screen (1.21 m, 0.02 m high).
      expect(part[3]).toBeLessThan(1.2);
      expect(part[0]).toBeGreaterThan(-s.plate.widthM / 2);
      expect(part[2]).toBeLessThan(s.plate.widthM / 2);
      expect(apart(part, priceRect)).toBe(true);
    }
    // The price plate on the front plate, under the EVSE plate.
    expect(priceRect[0]).toBeGreaterThanOrEqual(-s.plate.widthM / 2);
    expect(priceRect[3]).toBeLessThan(SATELLITE_EVSE_PLATE.at[1] - EVSE_PLATE.heightM / 2);
    expect(priceRect[1]).toBeGreaterThan(s.plate.bottomM);
  });

  it('mounts beside a wall box on the facade, clear of the box, the hooks and the readers', () => {
    const floor = 0.12;
    for (const ports of [1, 2] as const) {
      const mounts = wallBoxEichrechtAt(ports, floor, 0.5);
      expect(mounts).toHaveLength(ports);
      // A one-port box's on its right (its readers stand on its left).
      if (ports === 1) expect(mounts[0]?.display[0]).toBeGreaterThan(0);
      for (const m of mounts) {
        expect(m.display[2]).toBe(0.5);
        const [disp, key] = parts(m);
        expect(apart(disp ?? [], key ?? [])).toBe(true);
        for (const part of [disp, key]) {
          if (part == null) continue;
          // Out of the box and its 10 mm plate margin, inside its J hook.
          expect(Math.min(Math.abs(part[0]), Math.abs(part[2]))).toBeGreaterThan(
            wallBoxWidth(ports) / 2 + 0.01,
          );
          expect(Math.max(Math.abs(part[0]), Math.abs(part[2]))).toBeLessThan(
            ports === 2 ? 0.435 - 0.01 : 0.31 - 0.01,
          );
        }
        // The display at 1.30 m above the sidewalk, over the eye height of CIAG footnote 12.
        expect(m.display[1] - floor).toBeCloseTo(1.3, 9);
      }
    }
  });

  it('mounts on the depot chargers clear of their pads, holsters, plates and screens', () => {
    const pad = (at: readonly number[]) =>
      rect(
        at[0] ?? 0,
        at[1] ?? 0,
        RFID_PAD.windowM + 2 * RFID_PAD.bezelM,
        RFID_PAD.windowM + 2 * RFID_PAD.bezelM,
      );
    // Every part on the face of its charger's 8 mm front plate, not sunk in it.
    expect(mcsDispenserEichrechtAt()[0]?.label[2]).toBeGreaterThanOrEqual(
      MCS_DISPENSER.depthM / 2 + 0.008,
    );
    expect(busDispenserEichrechtAt(1)[0]?.label[2]).toBeGreaterThanOrEqual(
      BUS_DISPENSER.depthM / 2 + 0.008,
    );
    expect(pantographEichrechtAt(1, 0)[0]?.label[2]).toBeGreaterThanOrEqual(
      PANTOGRAPH_POLE.poleM / 2 + PANTOGRAPH_POLE.module.depthM + 0.008,
    );
    // The megawatt dispenser: the holster plate (0.2 x 0.26 m) and the stop and pad column.
    const [mcs] = mcsDispenserEichrechtAt();
    for (const part of mcs != null ? parts(mcs) : []) {
      expect(apart(part, rect(MCS_DISPENSER_HOLSTER[0], MCS_DISPENSER_HOLSTER[1], 0.2, 0.26))).toBe(
        true,
      );
      expect(apart(part, pad(MCS_DISPENSER_RFID))).toBe(true);
      expect(part[3]).toBeLessThan(MCS_DISPENSER.screen.yM - MCS_DISPENSER.screen.heightM / 2);
    }
    // The bus dispenser: per outlet, clear of the pad, holster plates and outlet plates.
    for (const evses of [1, 2]) {
      const mounts = busDispenserEichrechtAt(evses);
      expect(mounts).toHaveLength(evses);
      for (const [i, m] of mounts.entries()) {
        for (const part of parts(m)) {
          expect(apart(part, pad(BUS_DISPENSER_RFID))).toBe(true);
          for (const h of BUS_DISPENSER_HOLSTERS)
            expect(apart(part, rect(h[0], h[1], 0.16, 0.22))).toBe(true);
          const plate = busDispenserEvsePlate(i).at;
          expect(apart(part, rect(plate[0], plate[1], EVSE_PLATE.widthM, EVSE_PLATE.heightM))).toBe(
            true,
          );
          expect(part[3]).toBeLessThan(BUS_DISPENSER.screen.yM - BUS_DISPENSER.screen.heightM / 2);
        }
      }
    }
    // The pantograph control module: opposite the pad, under the screen, above the louvers.
    for (const evses of [1, 2]) {
      const mounts = pantographEichrechtAt(evses, 0);
      expect(mounts).toHaveLength(evses);
      const P = PANTOGRAPH_POLE;
      for (const m of mounts) {
        for (const part of parts(m)) {
          expect(apart(part, pad([PANTOGRAPH_POLE_RFID.x, PANTOGRAPH_POLE_RFID.y]))).toBe(true);
          expect(part[3]).toBeLessThan(P.module.screen.yM - P.module.screen.heightM / 2);
          expect(part[1]).toBeGreaterThan(0.84);
          expect(Math.abs(part[0])).toBeLessThan(P.module.widthM / 2);
        }
      }
      if (evses === 2) expect(apart(parts(mounts[0]!)[0]!, parts(mounts[1]!)[0]!)).toBe(true);
    }
  });
});
