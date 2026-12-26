// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The driver's loose cable at a German or EU socket pedestal: from the plug in
// its socket to the vehicle connector in the car's inlet, one piece at its
// cited length, clear of the car, its tires and itself, its spare at the charger.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lotDimensions } from '../regions';
import { CAR_PORTS, carPortInStation, parksBackedIn } from '../site-layout-cable';
import { drawnSelfClearance } from '../site-layout-cable-curve';
import {
  bodyRect,
  cableBlocked,
  carToStation,
  curbsideSurface,
  tireFootprints,
} from '../site-layout-cable-surface';
import { CAR_PROFILES } from '../site-layout-car';
import { routeLength } from '../site-layout-charger-cables';
import { handleCableEntry, plugYaw } from '../site-layout-connectors';
import { carFrontAtCurb } from '../site-layout-grid';
import {
  DRIVER_CABLE,
  READER_SCREEN_SPACE_M,
  SOCKET_SPARE,
  TOUCH_ASIDE_M,
  NOSE_ASIDE_M,
  curbSocketCable,
  socketChargingCable,
  socketPlug,
} from '../site-layout-socket-cable';
import {
  TRAVEL_LANE_Z,
  curbPairPortOf,
  curbPortOf,
  parallelPlace,
  parallelPort,
} from '../site-layout-curb-cable';
import { AC_SOCKET_PEDESTAL } from '../regions/eu/site-layout-model-ac-socket-pedestal';
import type { Vec3 } from '../site-layout-model-kit';
import { readerMount } from '../site-layout-grid';
import { DE_PROFILE } from '../regions/de/profile';
import { createScreenReaderKit } from '../regions/generic/site-layout-model-reader-screen';
import {
  READER_SCENE_SCALE,
  READER_SLOTS,
  type ReaderSlot,
} from '../regions/generic/site-layout-model-reader-parts';

const HEAD_Z = carFrontAtCurb('curb');
// The island or curb strip behind the stall head, the stall paving in front of it.
const surface = (_x: number, z: number): number => (z < HEAD_Z ? 0.14 : 0.012);
const W = lotDimensions('de').spotWidthM;

function cableTo(port: (typeof CAR_PORTS)[number], ports: 1 | 2, evse: number) {
  const profile = CAR_PROFILES.sedan;
  const carX = ports === 2 ? (evse === 0 ? -W / 2 : W / 2) : 0;
  const at = carPortInStation(profile, port, { x: carX, z: HEAD_Z });
  const nose = port === 'front_center';
  const entry = handleCableEntry(at, plugYaw(at, carX, nose), 'type2');
  const car = {
    minX: carX - profile.width / 2,
    maxX: carX + profile.width / 2,
    minZ: HEAD_Z,
    maxZ: HEAD_Z + profile.length,
  };
  const backedIn = parksBackedIn(port);
  const bounds =
    ports === 2 ? (evse === 0 ? { minX: -W, maxX: 0 } : { minX: 0, maxX: W }) : undefined;
  const route = socketChargingCable({
    ports,
    evse,
    plug: { lead: entry.lead, end: entry.end },
    car,
    backedIn,
    bodyHeightM: profile.height,
    tires: (toCar) => tireFootprints(profile, toCar),
    nosePort: nose,
    surface,
    ...(bounds != null ? { bounds } : {}),
  });
  const blocked = cableBlocked({
    body: car,
    bodyHeightM: profile.height,
    tires: tireFootprints(profile, carToStation({ x: carX, z: HEAD_Z }, profile.length, backedIn)),
    posts: [],
    radiusM: DRIVER_CABLE.diameterM / 2,
  });
  return { route, entry, blocked, bounds };
}

const near = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('the driver cable at a socket pedestal', () => {
  for (const ports of [1, 2] as const) {
    for (let evse = 0; evse < ports; evse += 1) {
      for (const port of CAR_PORTS) {
        it(`${String(ports)} port(s), EVSE ${String(evse + 1)}, ${port}: socket to inlet at its length, clear of the car`, () => {
          const { route, entry, blocked, bounds } = cableTo(port, ports, evse);
          const pts = route.points;
          expect(route.reaches).toBe(true);
          // One piece from the plug in the socket to the vehicle connector in the inlet.
          const plug = socketPlug(ports, evse).entry;
          expect(near(pts[0] ?? [0, 0, 0], plug.end)).toBeLessThan(1e-6);
          expect(near(pts[pts.length - 1] ?? [0, 0, 0], entry.end)).toBeLessThan(1e-6);
          const lead = plug.lead;
          // Its cited length, never past it.
          expect(Math.abs(routeLength(pts) - DRIVER_CABLE.lengthM)).toBeLessThan(
            0.005 * DRIVER_CABLE.lengthM,
          );
          // Outside the car body and its tires (the way into the inlet excepted).
          expect(pts.slice(0, -3).filter((p) => blocked(p))).toEqual([]);
          // Never through itself.
          expect(drawnSelfClearance(pts, DRIVER_CABLE.diameterM)).toBeGreaterThanOrEqual(
            DRIVER_CABLE.diameterM,
          );
          // A two-port pedestal's cable keeps to its own stall.
          if (bounds != null) {
            for (const p of pts.slice(1)) {
              expect(p[0]).toBeGreaterThanOrEqual(bounds.minX - 1e-6);
              expect(p[0]).toBeLessThanOrEqual(bounds.maxX + 1e-6);
            }
          }
          // The spare lies at the charger: behind the stall head, beside the pedestal.
          const behind = pts.filter((p) => p[2] < HEAD_Z && p[1] < 0.3);
          expect(routeLength(behind)).toBeGreaterThan(1);
          for (const p of behind) expect(Math.abs(p[0])).toBeLessThan(W);
          for (const p of pts)
            expect(p[2]).toBeGreaterThan(
              SOCKET_SPARE.minFirstZ - SOCKET_SPARE.maxLegM - SOCKET_SPARE.pitchM,
            );
          // It leaves the plug straight down in front of the face, never round a side wall.
          const drop = pts.slice(
            1,
            pts.findIndex((p) => p[1] < 0.2),
          );
          for (const p of drop) {
            expect(Math.abs(p[0] - lead[0])).toBeLessThanOrEqual(
              (port === 'front_center' && ports === 1 ? NOSE_ASIDE_M : TOUCH_ASIDE_M) + 1e-6,
            );
            expect(p[2]).toBeGreaterThan(AC_SOCKET_PEDESTAL.frontZ);
          }
        });
      }
    }
  }
});

/**
 * The space in front of a side wall reader's screen: the reader model as the
 * scene places it (`readerMount`), reaching `READER_SCREEN_SPACE_M` further
 * out from the wall and down to the ground, where a cable would hang across
 * the screen or lie at the driver's feet.
 */
function screenSpace(side: -1 | 1, index: number, count: number): THREE.Box3 {
  const m = new THREE.MeshBasicMaterial();
  const mats = Object.fromEntries(READER_SLOTS.map((k) => [k, m])) as unknown as Record<
    ReaderSlot,
    THREE.Material
  >;
  const at = readerMount('ac-socket', false, side, index, 0, 1, count, DE_PROFILE.readerReachM);
  const g = createScreenReaderKit().build(mats);
  g.position.set(at.x, at.y, at.z);
  g.rotation.y = at.turnY;
  g.scale.setScalar(READER_SCENE_SCALE);
  g.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(g);
  if (at.x > 0) box.max.x += READER_SCREEN_SPACE_M;
  else box.min.x -= READER_SCREEN_SPACE_M;
  box.min.y = 0;
  return box.expandByScalar(DRIVER_CABLE.diameterM / 2);
}

describe('the driver cable clears the socket pedestal readers', () => {
  // Every reader a pedestal can carry: a connector's on its port's side, station-wide ones right then left.
  const readers = [
    screenSpace(-1, 0, 0),
    screenSpace(1, 0, 0),
    screenSpace(0 as -1 | 1, 0, 2),
    screenSpace(0 as -1 | 1, 1, 2),
  ];
  for (const ports of [1, 2] as const) {
    for (let evse = 0; evse < ports; evse += 1) {
      for (const port of CAR_PORTS) {
        it(`${String(ports)} port(s), EVSE ${String(evse + 1)}, ${port}: never in front of a reader screen`, () => {
          const { route } = cableTo(port, ports, evse);
          for (const [i, box] of readers.entries()) {
            const inside = route.points.filter((p) =>
              box.containsPoint(new THREE.Vector3(p[0], p[1], p[2])),
            );
            expect(inside, `reader ${String(i)}`).toEqual([]);
          }
        });
      }
    }
  }
});

describe('the driver cable at a socket pedestal on a curb', () => {
  const street = curbsideSurface();
  const R = DRIVER_CABLE.diameterM / 2;
  // A one-port pedestal's own spot, and each spot of a two-port pedestal (`curbPairPortOf`).
  const cases = [
    ...[...new Set(CAR_PORTS.map(curbPortOf))].map((port) => ({
      ports: 1 as const,
      evse: 0,
      port,
    })),
    ...CAR_PORTS.flatMap((own) =>
      (['left', 'right'] as const).map((spot, evse) => ({
        ports: 2 as const,
        evse,
        port: curbPairPortOf(own, spot),
        spot,
      })),
    ),
  ];
  for (const body of ['sedan', 'pickup_truck'] as const) {
    for (const c of cases) {
      const label = `${body} ${String(c.ports)} port(s) EVSE ${String(c.evse + 1)} ${c.port}`;
      it(`${label}: socket to the curb side inlet at its length, on the sidewalk and curb top, clear of the readers`, () => {
        const profile = CAR_PROFILES[body];
        const spot = 'spot' in c ? c.spot : undefined;
        const place = parallelPlace(profile, c.port, spot, lotDimensions('de').parallelSpotLengthM);
        const pp = parallelPort(profile, c.port, place);
        const entry = handleCableEntry(pp.at, pp.yaw, 'type2');
        const route = curbSocketCable({
          ports: c.ports,
          evse: c.evse,
          plug: { lead: entry.lead, end: entry.end },
          port: c.port,
          place,
          surface: street,
        });
        const pts = route.points;
        expect(near(pts[0] ?? [0, 0, 0], socketPlug(c.ports, c.evse).entry.end)).toBeLessThan(1e-6);
        expect(near(pts[pts.length - 1] ?? [0, 0, 0], entry.end)).toBeLessThan(1e-6);
        expect(Math.abs(routeLength(pts) - DRIVER_CABLE.lengthM)).toBeLessThan(
          0.005 * DRIVER_CABLE.lengthM,
        );
        // Never past the curb side of the car (the boot is the last three points).
        const rect = bodyRect(profile, place.toStation);
        for (const p of pts.slice(0, -3)) {
          expect(p[2] + R).toBeLessThan(TRAVEL_LANE_Z);
          expect(p[0] >= rect.minX - 0.1 && p[0] <= rect.maxX && p[2] > rect.minZ - R).toBe(false);
        }
        expect(drawnSelfClearance(pts, DRIVER_CABLE.diameterM)).toBeGreaterThanOrEqual(
          DRIVER_CABLE.diameterM,
        );
        for (const box of [
          screenSpace(-1, 0, 0),
          screenSpace(1, 0, 0),
          screenSpace(0 as -1 | 1, 0, 2),
          screenSpace(0 as -1 | 1, 1, 2),
        ]) {
          expect(pts.filter((p) => box.containsPoint(new THREE.Vector3(...p)))).toEqual([]);
        }
      });
    }
  }
});
