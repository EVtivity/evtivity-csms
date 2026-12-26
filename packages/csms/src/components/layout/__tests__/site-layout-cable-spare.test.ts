// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A plugged charging cable lays only the length its port needs; the spare hangs
// in turns on the charger's hook, never as a long loop across the stall, the
// sidewalk or the grass; no route runs past the cable's cited length. Every charger type, every
// car body and port.

import { describe, expect, it } from 'vitest';
import { CAR_PORTS, carPortInStation, parksBackedIn, routeLength } from '../site-layout-cable';
import { CAR_PROFILES, sceneCar, type CarBodyType, type SceneCar } from '../site-layout-car';
import { acSpareHook, spareCable } from '../site-layout-cable-spare';
import { plugRoute } from '../site-layout-cable-rest';
import { acGlandOut } from '../site-layout-charger-cables';
import {
  bodyRect,
  cableBlocked,
  carToStation,
  curbsideSurface,
  tireFootprints,
} from '../site-layout-cable-surface';
import { drawnSelfClearance } from '../site-layout-cable-curve';
import { AC_CABLE_M, DC_CABLE_M } from '../site-layout-charger-cables';
import { chargerCableDiameterM, handleCableEntry, plugYaw } from '../site-layout-connectors';
import {
  CURB_POST_CABLE_M,
  curbChargingCable,
  curbPortOf,
  parallelPlace,
  parallelPort,
} from '../site-layout-curb-cable';
import { DC_CAR_FRONT_M, DC_CAR_TAIL_M } from '../site-layout-dc-bollards';
import { carNoseAtStop, carTailAtStop, wallBoxOffset } from '../site-layout-grid';
import { WALL_BOX_BOTTOM_M } from '../site-layout-marker';
import { withNearestHolster, withNearestSatelliteHolsters } from '../site-layout-nearest-holster';
import { standPlugCable } from '../site-layout-plugged-route';
import type { SceneStation } from '../site-layout-scene-types';
import { WALL_BOX_CABLE_M, wallBoxChargingCable } from '../site-layout-wall-box-cable';
import type { Vec3 } from '../site-layout-model-kit';

const BODIES = Object.keys(CAR_PROFILES) as CarBodyType[];
const paving = (): number => 0;
const acSpareHookFor = () => acSpareHook(0, -1, 0.0125, paving);

/**
 * How much longer the laid cable may be than the way the port needs from the
 * gland: the cable leaves from its turns' foot on the hook, not from the
 * gland. Derived: an AC pedestal or curb post hook stands under its gland
 * (the foot at most 0.6 m further along the way), a wall box hook 0.46 m
 * beside the box (0.8 m).
 */
const FOOT_OFFSET_M = 0.6;
const WALL_FOOT_OFFSET_M = 0.8;

/**
 * A spare at least this long always goes onto the hook (one turn of the
 * longest hook takes about 1.2 m, `spareCable`); a shorter one may lie along
 * the way, no more than itself.
 */
const HOOK_SPARE_M = 1.5;

/** The spare goes onto the hook: turns when it is long, the laid part no longer than the way. */
function expectSpareAtCharger(
  cable: { turns: number; laidM: number; neededM: number },
  lengthM: number,
  footM: number,
  label: string,
): void {
  if (lengthM - cable.neededM >= HOOK_SPARE_M) expect(cable.turns, label).toBeGreaterThanOrEqual(1);
  expect(cable.laidM, label).toBeLessThan(
    cable.neededM + (cable.turns >= 1 ? footM : HOOK_SPARE_M),
  );
}

function standCase(kind: 'dc' | 'ac', body: CarBodyType, port: (typeof CAR_PORTS)[number]) {
  const profile = CAR_PROFILES[body];
  const backed = parksBackedIn(port);
  const frontZ =
    kind === 'dc'
      ? backed
        ? DC_CAR_TAIL_M
        : DC_CAR_FRONT_M
      : backed
        ? carTailAtStop('curb', profile)
        : carNoseAtStop('curb', profile);
  const at = carPortInStation(profile, port, { x: 0, z: frontZ });
  const nose = port === 'front_center';
  const connector = kind === 'dc' ? 'ccs1' : 'type1';
  const entry = handleCableEntry(at, plugYaw(at, 0, nose), connector);
  return standPlugCable({
    kind,
    connector,
    at,
    entry: { lead: entry.lead, end: entry.end },
    nose,
    offsetX: 0,
    frontZ,
    vehicle: profile,
    tires: (toCar) => tireFootprints(profile, toCar),
    backedIn: backed,
    plug: { side: at.x > 0.001 ? 1 : -1 },
    surface: paving,
  });
}

describe('the spare length of a plugged cable stays at the charger', { timeout: 30_000 }, () => {
  it('hangs an AC pedestal cable spare in turns on its hook, laying only the way to the port', () => {
    for (const body of BODIES) {
      for (const port of CAR_PORTS) {
        const label = `${body} ${port}`;
        const cable = standCase('ac', body, port);
        expect(cable.reaches, label).toBe(true);
        expect(Math.abs(routeLength(cable.points) - AC_CABLE_M) / AC_CABLE_M, label).toBeLessThan(
          0.01,
        );
        expectSpareAtCharger(cable, AC_CABLE_M, FOOT_OFFSET_M, label);
        const d = chargerCableDiameterM('type1', true);
        expect(drawnSelfClearance(cable.points, d), label).toBeGreaterThanOrEqual(d);
      }
    }
  });

  it('keeps every DC dispenser cable within its 3.6 m, every body and port', () => {
    for (const body of BODIES) {
      for (const port of CAR_PORTS) {
        const label = `${body} ${port}`;
        const cable = standCase('dc', body, port);
        // On the ground or, where the ground way is longer, spanning through the air.
        expect(cable.reaches, label).toBe(true);
        expect(Math.abs(routeLength(cable.points) - DC_CABLE_M) / DC_CABLE_M, label).toBeLessThan(
          0.01,
        );
      }
    }
  });

  it('hangs a wall box cable spare in turns on its hook beside the box', () => {
    const wallZ = wallBoxOffset();
    const d = 0.0125;
    for (const body of BODIES) {
      const profile = CAR_PROFILES[body];
      for (const port of CAR_PORTS) {
        const backed = parksBackedIn(port);
        const frontZ = backed ? carTailAtStop('wall', profile) : carNoseAtStop('wall', profile);
        const at = carPortInStation(profile, port, { x: 0, z: frontZ });
        const nose = port === 'front_center';
        const plug = handleCableEntry(at, plugYaw(at, 0, nose), 'type1');
        const toCar = carToStation({ x: 0, z: frontZ }, profile.length, backed);
        const car = bodyRect(profile, toCar);
        const run = wallBoxChargingCable({
          wallZ,
          boxBottomM: WALL_BOX_BOTTOM_M,
          cableDiameterM: d,
          plug: { lead: plug.lead, end: plug.end },
          car,
          nosePort: nose,
          surface: paving,
          blocked: cableBlocked({
            body: car,
            bodyHeightM: profile.height,
            tires: tireFootprints(profile, toCar),
            posts: [],
            radiusM: d / 2,
          }),
        });
        const label = `${body} ${port}`;
        expect(run.reaches, label).toBe(true);
        expect(
          Math.abs(routeLength(run.points) - WALL_BOX_CABLE_M) / WALL_BOX_CABLE_M,
          label,
        ).toBeLessThan(0.01);
        expectSpareAtCharger(run, WALL_BOX_CABLE_M, WALL_FOOT_OFFSET_M, label);
      }
    }
  });

  it('hangs a curb post cable spare on its hook, the rest beside the post, its 5.79 m kept', () => {
    const surface = curbsideSurface();
    const d = 0.0125;
    for (const body of BODIES) {
      const profile = CAR_PROFILES[body];
      for (const port of new Set(CAR_PORTS.map(curbPortOf))) {
        const place = parallelPlace(profile, port);
        const pp = parallelPort(profile, port, place);
        const entry = handleCableEntry(pp.at, pp.yaw, 'type1');
        const run = curbChargingCable({
          dc: false,
          connector: 'type1',
          glandX: 0,
          side: -1,
          plug: { lead: entry.lead, end: entry.end },
          port,
          place,
          surface,
          hookSurface: surface,
          cableDiameterM: d,
        });
        const label = `${body} ${port}`;
        expect(
          Math.abs(routeLength(run.points) - CURB_POST_CABLE_M) / CURB_POST_CABLE_M,
          label,
        ).toBeLessThan(0.01);
        expectSpareAtCharger(run, CURB_POST_CABLE_M, FOOT_OFFSET_M, label);
        expect(drawnSelfClearance(run.points, d), label).toBeGreaterThanOrEqual(d);
      }
    }
  });
});

describe('spareCable', () => {
  // A straight way from the anchor's last point to a port `wayM` along +x: the needed length.
  const straight =
    (wayM: number) =>
    (from: readonly Vec3[], lengthM?: number): { points: Vec3[]; reaches: boolean } => {
      const start = from[from.length - 1] ?? [0, 0, 0];
      const end: Vec3 = [start[0] + wayM, start[1], start[2] + 1];
      const pts: Vec3[] = [...from, end];
      if (lengthM == null) return { points: pts, reaches: true };
      // The whole length: the rest as a detour.
      const extra = Math.max(0, lengthM - routeLength(pts));
      return {
        points: [...from, [start[0], start[1], start[2] + extra / 2], end],
        reaches: true,
      };
    };

  it('lays a cable whose way is longer than the cable as far as it reaches, marked as not reaching', () => {
    const hook = acSpareHookFor();
    const cable = spareCable({ ...hook, lengthM: 2, route: straight(5) });
    expect(cable.neededM).toBeGreaterThan(2);
    expect(cable.turns).toBe(0);
  });

  it('takes the spare onto the hook when it holds a turn, the laid part no longer than the way', () => {
    const hook = acSpareHookFor();
    const cable = spareCable({ ...hook, lengthM: AC_CABLE_M, route: straight(1.5) });
    expect(cable.turns).toBeGreaterThanOrEqual(1);
    expect(Math.abs(routeLength(cable.points) - AC_CABLE_M)).toBeLessThan(0.01 * AC_CABLE_M);
    expect(cable.laidM).toBeLessThan(cable.neededM + FOOT_OFFSET_M);
  });
});

describe('the holster nearest the car port (one-EVSE DC dispenser)', () => {
  const station = (connector: number): SceneStation => ({
    id: 'dc',
    bay: { col: 0, row: 0 },
    lightColor: '#22c55e',
    lit: true,
    pulsing: false,
    glow: false,
    wall: false,
    prop: 'car',
    terminals: [],
    blinking: false,
    kind: 'dc',
    cables: [2],
    evseConnectors: [2],
    connectorKinds: [['ccs1', 'chademo']],
    pluggedSlot: { evse: 0, connector },
  });
  const frontZ = (look: SceneCar): number =>
    look.port === 'rear_left' || look.port === 'rear_right' ? DC_CAR_TAIL_M : DC_CAR_FRONT_M;

  it('moves the plugged CCS into the holster on the port side, the CHAdeMO into its own', () => {
    // A front right port is on the right of a nose-in car: the right holster (connector 2).
    const moved = withNearestHolster(station(0), {
      car: { ...sceneCar(null), port: 'front_right' },
      frontZ,
      surface: paving,
    });
    expect(moved.pluggedSlot).toEqual({ evse: 0, connector: 1 });
    expect(moved.connectorKinds).toEqual([['chademo', 'ccs1']]);
  });

  it('keeps the holster when it is the nearest, and decides the same on every call', () => {
    const left = { ...sceneCar(null), port: 'front_left' as const };
    const kept = withNearestHolster(station(0), { car: left, frontZ, surface: paving });
    expect(kept.pluggedSlot).toEqual({ evse: 0, connector: 0 });
    expect(kept.connectorKinds).toEqual([['ccs1', 'chademo']]);
    const right = { ...sceneCar(null), port: 'front_right' as const };
    const once = withNearestHolster(station(0), { car: right, frontZ, surface: paving });
    const again = withNearestHolster(station(0), { car: right, frontZ, surface: paving });
    expect(again).toEqual(once);
  });

  it('leaves AC chargers and two-EVSE dispensers as they are', () => {
    const ac = { ...station(0), kind: 'ac' as const };
    expect(withNearestHolster(ac, { car: sceneCar(null), frontZ, surface: paving })).toBe(ac);
    const two = { ...station(0), evseConnectors: [1, 1] };
    expect(withNearestHolster(two, { car: sceneCar(null), frontZ, surface: paving })).toBe(two);
  });

  it('hangs a split satellite holster on the side of its car port', () => {
    const stalls = [
      { x: -1.3, width: 2.6 },
      { x: 1.3, width: 2.6 },
    ];
    const split: SceneStation = {
      ...station(0),
      evseConnectors: undefined,
      cables: [1, 1],
      connectorKinds: [['ccs1'], ['ccs1']],
      dispensers: stalls.map((st) => st.x),
      stalls,
      stallCars: [
        { ...sceneCar(null), port: 'front_right' },
        { ...sceneCar(null), port: 'front_left' },
      ],
      stallPlugged: [0, 0],
    };
    const sided = withNearestSatelliteHolsters(split, { frontZ, surface: paving });
    expect(sided.satelliteSides).toEqual([1, null]);
  });
});

describe('a short spare left on the ground', () => {
  it('lies in gentle bends along the way, never one bow bulging off it', () => {
    // An AC pedestal cable to a far side port: the spare the hook could not take.
    const profile = CAR_PROFILES.sedan;
    const frontZ = carNoseAtStop('curb', profile);
    const at = carPortInStation(profile, 'front_right', { x: 0, z: frontZ });
    const entry = handleCableEntry(at, plugYaw(at, 0, false), 'type1');
    const d = 0.0125;
    const base = {
      from: acGlandOut(0, d),
      plug: { lead: entry.lead, end: entry.end },
      car: { minX: -profile.width / 2, maxX: profile.width / 2, minZ: frontZ, maxZ: frontZ + 5 },
      nosePort: false,
      surface: paving,
      radiusM: d / 2,
      bendM: 6 * d,
    };
    const needed = routeLength(plugRoute(base).points);
    const lengthM = needed + 0.6;
    const offWay = (points: readonly Vec3[]): number => {
      const ground = points.filter((p) => p[1] < 0.05);
      const a = ground[0];
      const b = ground[ground.length - 1];
      if (a == null || b == null) return 0;
      const len = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      return Math.max(
        ...ground.map(
          (p) => Math.abs((p[0] - a[0]) * (b[2] - a[2]) - (p[2] - a[2]) * (b[0] - a[0])) / len,
        ),
      );
    };
    const gentle = plugRoute({ ...base, lengthM, groundOnly: true });
    expect(Math.abs(routeLength(gentle.points) - lengthM) / lengthM).toBeLessThan(0.01);
    // One bow of the same length (the span refused) bulges 0.73 m off the way; the bends half a meter.
    const bowed = plugRoute({ ...base, lengthM, groundOnly: false, blocked: () => true });
    expect(offWay(gentle.points)).toBeLessThan(0.6);
    expect(offWay(gentle.points)).toBeLessThan(0.8 * offWay(bowed.points));
  });
});
