// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  READER_INTERFACE_ABOVE_MOUNT_M,
  WALL_READER,
  readerMount,
  wallBoxOffset,
  type ReaderMountPoint,
} from '../site-layout-grid';
import { US_PROFILE } from '../regions/us/profile';
import { DE_PROFILE } from '../regions/de/profile';
import { EU_PROFILE } from '../regions/eu/profile';
import { DC_DISPENSER, dcRfidPad } from '../regions/generic/site-layout-model-dc-dispenser';
import { RFID_PAD } from '../regions/generic/site-layout-model-rfid-pad';
import {
  AC_SOCKET_PEDESTAL,
  socketRfidPads,
} from '../regions/eu/site-layout-model-ac-socket-pedestal';
import { EVSE_PLATE } from '../regions/generic/site-layout-model-evse-plate';
import {
  EICHRECHT_DISPLAY,
  socketEichrechtAt,
} from '../regions/de/site-layout-model-eichrecht-display';
import {
  READER_SCENE_SCALE,
  READER_SLOTS,
  type ReaderSlot,
} from '../regions/generic/site-layout-model-reader-parts';
import { createScreenReaderKit } from '../regions/generic/site-layout-model-reader-screen';
import { createContactlessReaderKit } from '../regions/generic/site-layout-model-reader-contactless';
import { AC_WALL_BOX, wallBoxWidth } from '../regions/generic/site-layout-model-wall-box';
import { WALL_BOX_BOTTOM_M } from '../site-layout-marker';
import { WALL_BOX_HOOK, wallBoxHookX } from '../site-layout-wall-box-cable';
import { DUAL_WALL_SIGN, WALL_SIGN } from '../site-layout-signs';
import { SURFACE_M } from '../site-layout-cable-surface';
import { catenaryPoints } from '../site-layout-charger-cables';
import { DRIVER_CABLE, TOUCH_AHEAD_M, socketPlug } from '../site-layout-socket-cable';

/** A reader model at `at` in the charger frame, at the scene scale, as the scene places it. */
function readerBox(screen: boolean, at: ReaderMountPoint): THREE.Box3 {
  const m = new THREE.MeshBasicMaterial();
  const mats = Object.fromEntries(READER_SLOTS.map((k) => [k, m])) as unknown as Record<
    ReaderSlot,
    THREE.Material
  >;
  const g = (screen ? createScreenReaderKit() : createContactlessReaderKit()).build(mats);
  g.position.set(at.x, at.y, at.z);
  g.rotation.y = at.turnY;
  g.scale.setScalar(READER_SCENE_SCALE);
  g.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(g);
}

const US = US_PROFILE.readerReachM;
const SIDEWALK = SURFACE_M.sidewalk;
// The DC dispenser's dark front fascia, inset 35 mm from each side (`createDcDispenserKit`).
const FASCIA_HALF = (DC_DISPENSER.widthM - 0.07) / 2;

describe('card reader mount', () => {
  it('keeps every card interface within the 15 to 48 in reach range', () => {
    expect(US.min).toBeCloseTo(0.381, 3);
    expect(US.max).toBeCloseTo(1.219, 3);
    for (const kind of ['dc', 'ac'] as const) {
      for (const wall of [false, true]) {
        for (const side of [-1, 0, 1] as const) {
          const at = readerMount(kind, wall, side, 0, 0.12, 2, 1, US);
          const interfaceY = at.y + READER_INTERFACE_ABOVE_MOUNT_M;
          expect(interfaceY, `${kind} ${String(wall)} ${String(side)}`).toBeGreaterThanOrEqual(
            US.min,
          );
          expect(interfaceY).toBeLessThanOrEqual(US.max);
        }
      }
    }
  });

  it('mounts on the front of a DC dispenser under its connector side, and beside an AC wall box', () => {
    expect(readerMount('dc', false, -1, 0, 0, 1, 1, US)).toEqual({
      x: -0.17,
      y: 0.92,
      z: 0.35,
      turnY: 0,
    });
    expect(readerMount('dc', false, 0, 0, 0, 1, 1, US)).toEqual({
      x: -0,
      y: 0.72,
      z: 0.35,
      turnY: 0,
    });
    // A second station-wide reader stands beside the first.
    expect(readerMount('dc', false, 0, 1, 0, 1, 1, US).x).toBeCloseTo(-0.16);
    // On the facade above the box: the reader model stands off it on its own bracket.
    expect(readerMount('ac', true, 0, 0, 0.12, 1, 1, US, SIDEWALK)).toEqual({
      x: -0,
      y: 1.14,
      z: 0.12,
      turnY: 0,
    });
    expect(readerMount('ac', true, 1, 0, 0.12, 2, 1, US, SIDEWALK)).toEqual({
      x: 0.125,
      y: 1.14,
      z: 0.12,
      turnY: 0,
    });
    // On the pedestal column front, the second EVSE's above the first's.
    expect(readerMount('ac', false, 1, 0, 0, 1, 1, US)).toEqual({
      x: 0,
      y: 0.94,
      z: 0.09,
      turnY: 0,
    });
    expect(readerMount('ac', false, -1, 0, 0, 1, 1, US).y).toBeLessThan(
      readerMount('ac', false, 1, 0, 0, 1, 1, US).y,
    );
  });

  it('mounts a wall box reader above the box, clear of the coils and signs, its interface in reach', () => {
    const w = wallBoxOffset();
    const boxTop = WALL_BOX_BOTTOM_M + AC_WALL_BOX.heightM + AC_WALL_BOX.plate.marginM;
    for (const ports of [1, 2] as const) {
      for (const side of [-1, 0, 1] as const) {
        for (const index of [0, 1]) {
          for (const screen of [true, false]) {
            const label = `${String(ports)} ${String(side)} ${String(index)} ${String(screen)}`;
            const at = readerMount(
              'ac',
              true,
              side,
              index,
              w,
              ports,
              side === 0 ? 2 : 1,
              US,
              SIDEWALK,
            );
            const box = readerBox(screen, at);
            // Above the sidewalk the box hangs over (ADA heights count from the walking surface).
            const interfaceY = at.y + READER_INTERFACE_ABOVE_MOUNT_M - SURFACE_M.sidewalk;
            expect(interfaceY, label).toBeGreaterThanOrEqual(US.min);
            expect(interfaceY, label).toBeLessThanOrEqual(US.max);
            // Above the box, its mounting plate included.
            expect(box.min.y, label).toBeGreaterThan(boxTop + 0.01);
            // Within the 4 in protrusion limit of 2010 ADA 307.2 off the wall.
            expect(box.max.z - w, label).toBeLessThanOrEqual(4 * 0.0254);
            // Clear of the hook and its turns on each side (the turns' inner edge).
            for (const hookSide of ports === 2 ? ([-1, 1] as const) : ([1] as const)) {
              const hookX = wallBoxHookX({ ports, side: hookSide });
              const inner = Math.abs(hookX) - WALL_BOX_HOOK.bottomRadiusM;
              if (hookSide === 1) expect(box.max.x, label).toBeLessThan(inner);
              else expect(box.min.x, label).toBeGreaterThan(-inner);
            }
            // Under the signs over a two-port box, clear of the one-port box's sign beside it.
            if (ports === 2) expect(box.max.y, label).toBeLessThan(DUAL_WALL_SIGN.bottomM);
            else expect(box.min.x, label).toBeGreaterThan(WALL_SIGN.x + 0.23);
          }
        }
      }
    }
    expect(WALL_READER.mountY).toBeGreaterThan(boxTop);
    expect(wallBoxWidth(2) / 2).toBeGreaterThan(WALL_READER.pitchM);
  });
});

function overlaps(a: THREE.Box3, b: THREE.Box3): boolean {
  return a.intersectsBox(b);
}

/** The reader sets a station can carry: one per connector side, a station-wide one, two station-wide. */
const READER_SETS: ReadonlyArray<ReadonlyArray<-1 | 0 | 1>> = [[-1, 1], [0], [0, 0], [-1], [1]];

describe('card reader mount in Germany and the EU (0.85 to 1.05 m, CIAG 1.0 5.1.1.1)', () => {
  it('reads the reach range of both profiles', () => {
    expect(DE_PROFILE.readerReachM).toEqual({ min: 0.85, max: 1.05 });
    expect(EU_PROFILE.readerReachM).toEqual(DE_PROFILE.readerReachM);
  });

  for (const [name, reach] of [
    ['de', DE_PROFILE.readerReachM],
    ['eu', EU_PROFILE.readerReachM],
  ] as const) {
    it(`${name}: DC readers in one row in reach under the RFID pad, clear of it and of each other`, () => {
      const pad = dcRfidPad(reach);
      expect(pad[1]).toBeGreaterThanOrEqual(reach.min);
      expect(pad[1]).toBeLessThanOrEqual(reach.max);
      const half = RFID_PAD.windowM / 2 + RFID_PAD.bezelM;
      const padBox = new THREE.Box3(
        new THREE.Vector3(-half, pad[1] - half, DC_DISPENSER.frontZ),
        new THREE.Vector3(half, pad[1] + half, DC_DISPENSER.frontZ + 0.05),
      );
      for (const set of READER_SETS) {
        const count = set.filter((sd) => sd === 0).length;
        const boxes = set.map((side, i) => {
          const at = readerMount('dc', false, side, i, 0, 1, count, reach);
          const label = `${set.join(',')} ${String(i)}`;
          const interfaceY = at.y + READER_INTERFACE_ABOVE_MOUNT_M;
          expect(interfaceY, label).toBeGreaterThanOrEqual(reach.min);
          expect(interfaceY, label).toBeLessThanOrEqual(reach.max);
          const box = readerBox(true, at);
          expect(overlaps(box, padBox), label).toBe(false);
          // On the fascia, inside the dispenser's width.
          expect(Math.abs(box.min.x), label).toBeLessThan(FASCIA_HALF);
          expect(Math.abs(box.max.x), label).toBeLessThan(FASCIA_HALF);
          return box;
        });
        for (let a = 0; a < boxes.length; a += 1) {
          for (let b = a + 1; b < boxes.length; b += 1) {
            expect(overlaps(boxes[a] as THREE.Box3, boxes[b] as THREE.Box3), set.join(',')).toBe(
              false,
            );
          }
        }
      }
    });

    it(`${name}: wall box readers beside the box in reach above the sidewalk, clear of the box and the turns`, () => {
      const w = wallBoxOffset();
      for (const ports of [1, 2] as const) {
        for (const set of READER_SETS) {
          const count = set.filter((sd) => sd === 0).length;
          const boxes = set.map((side, i) => {
            const label = `${String(ports)} ${set.join(',')} ${String(i)}`;
            const at = readerMount('ac', true, side, i, w, ports, count, reach, SIDEWALK);
            const interfaceY = at.y + READER_INTERFACE_ABOVE_MOUNT_M - SIDEWALK;
            expect(interfaceY, label).toBeGreaterThanOrEqual(reach.min);
            expect(interfaceY, label).toBeLessThanOrEqual(reach.max);
            const box = readerBox(true, at);
            // Beside the box and its mounting plate.
            const boxHalf = wallBoxWidth(ports) / 2 + AC_WALL_BOX.plate.marginM;
            expect(box.max.x < -boxHalf || box.min.x > boxHalf, label).toBe(true);
            // Outside the hook's turns on each side that has one.
            for (const hookSide of ports === 2 ? ([-1, 1] as const) : ([1] as const)) {
              const hookX = wallBoxHookX({ ports, side: hookSide });
              const inner = Math.abs(hookX) - WALL_BOX_HOOK.bottomRadiusM;
              const outer = Math.abs(hookX) + WALL_BOX_HOOK.bottomRadiusM;
              const lo = hookSide === 1 ? inner : -outer;
              const hi = hookSide === 1 ? outer : -inner;
              expect(box.max.x < lo || box.min.x > hi, label).toBe(true);
            }
            // Under a one-port box's sign beside it.
            if (ports === 1) expect(box.max.y, label).toBeLessThan(WALL_SIGN.bottomM);
            expect(box.max.z - w, label).toBeLessThanOrEqual(4 * 0.0254);
            return box;
          });
          for (let a = 0; a < boxes.length; a += 1) {
            for (let b = a + 1; b < boxes.length; b += 1) {
              expect(overlaps(boxes[a] as THREE.Box3, boxes[b] as THREE.Box3)).toBe(false);
            }
          }
        }
      }
    });

    it(`${name}: socket pedestal readers on a side wall in reach, clear of the front, plates and Eichrecht display`, () => {
      const a = AC_SOCKET_PEDESTAL;
      for (const screen of [true, false]) {
        for (const set of [[-1, 1], [0], [0, 0], [-1], [1]] as const) {
          const count = set.filter((sd) => sd === 0).length;
          set.forEach((side, i) => {
            const label = `${String(screen)} ${set.join(',')} ${String(i)}`;
            const at = readerMount('ac-socket', false, side, i, 0, 1, count, reach);
            const interfaceY = at.y + READER_INTERFACE_ABOVE_MOUNT_M;
            expect(interfaceY, label).toBeGreaterThanOrEqual(reach.min);
            expect(interfaceY, label).toBeLessThanOrEqual(reach.max);
            const box = readerBox(screen, at);
            const wall = Math.sign(at.x);
            // On the side wall, standing out of it, within the pedestal's depth.
            expect(wall, label).not.toBe(0);
            if (wall > 0) expect(box.min.x, label).toBeGreaterThanOrEqual(a.widthM / 2 - 1e-6);
            else expect(box.max.x, label).toBeLessThanOrEqual(-a.widthM / 2 + 1e-6);
            expect(box.max.z, label).toBeLessThan(a.frontZ);
            expect(box.min.z, label).toBeGreaterThan(-a.depthM / 2);
            // Under the EVSE plate (1.2 m) and the Eichrecht display on that wall.
            expect(box.max.y, label).toBeLessThan(1.2 - EVSE_PLATE.heightM / 2);
            const eich = socketEichrechtAt(2)[0];
            expect(box.max.y, label).toBeLessThan(
              (eich?.display[1] ?? 0) - EICHRECHT_DISPLAY.heightM / 2,
            );
          });
        }
      }
      // The driver's cable drops from its plug to the spare at the foot clear of the side readers.
      for (const evse of [0, 1]) {
        const side = evse === 0 ? -1 : 1;
        const lead = socketPlug(2, evse).entry.lead;
        const first = [lead[0], 0, lead[2] + TOUCH_AHEAD_M] as const;
        const reader = readerBox(true, readerMount('ac-socket', false, side, 0, 0, 1, 0, reach));
        reader.expandByScalar(DRIVER_CABLE.diameterM / 2);
        for (const p of catenaryPoints(lead, first, 0, 40)) {
          expect(reader.containsPoint(new THREE.Vector3(p[0], p[1], p[2])), String(evse)).toBe(
            false,
          );
        }
      }
      // The pads stay on the front, inside the range.
      for (const pad of socketRfidPads(2)) {
        expect(pad[1]).toBeGreaterThanOrEqual(reach.min);
        expect(pad[1]).toBeLessThanOrEqual(reach.max);
      }
      // Each connector's reader on its port's side, station-wide ones right then left.
      expect(readerMount('ac-socket', false, -1, 0, 0, 1, 1, reach).x).toBeLessThan(0);
      expect(readerMount('ac-socket', false, 1, 0, 0, 1, 1, reach).x).toBeGreaterThan(0);
      expect(readerMount('ac-socket', false, 0, 0, 0, 1, 2, reach).x).toBeGreaterThan(0);
      expect(readerMount('ac-socket', false, 0, 1, 0, 1, 2, reach).x).toBeLessThan(0);
    });
  }

  it('keeps the US positions where the range holds them (the US pad at 1.14 m)', () => {
    expect(dcRfidPad(US)[1]).toBe(DC_DISPENSER.rfid.y);
    expect(readerMount('dc', false, 0, 0, 0, 1, 1, US).y).toBe(0.72);
  });
});
