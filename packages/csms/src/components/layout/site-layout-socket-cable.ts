// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The driver's own charging cable at a socket pedestal (German and EU AC
// sites): a loose Mode 3 cable from the plug in a Type 2 socket-outlet (a
// socket pedestal, at a lot or a curb, or a socket wall box) to the vehicle
// connector in the car's inlet, one piece at its full length, outside the
// car, its tires and any guard, its spare lying on the ground in front of
// the charger. No hook: the charger keeps no cable. Pure: no three.js.

import { cachedCable } from './site-layout-cable-cache';
import { CABLE_MIN_BEND_RATIO } from './regions/generic/site-layout-model-cable-gland';
import { socketMount } from './regions/eu/site-layout-model-ac-socket-pedestal';
import { plugRoute, type PlugRoute } from './site-layout-cable-rest';
import { catenaryPoints, routeLength } from './site-layout-charger-cables';
import {
  cableBlocked,
  carToStation,
  onBootAxis,
  restHeight,
  type CarToStation,
  type GroundRect,
  type CableBlocked,
  type SurfaceAt,
} from './site-layout-cable-surface';
import { handleCableEntry, holsterPose, type CableEntry } from './site-layout-connectors';
import type { Vec3 } from './site-layout-model-kit';
import type { CablePost } from './site-layout-plugged-route';
import type { CarPort } from './site-layout-cable';
import { curbChargingRoute, type ParallelPlace } from './site-layout-curb-cable';
import { CURB_POST_BACK_M } from './site-layout-grid';

/**
 * The driver's Mode 3 cable, generic: a 32 A three-phase Type 2 to Type 2
 * cable of the 7.5 m class, 7.2 m of cable between its plug and its vehicle
 * connector, 16 mm thick (Mennekes 36247, "Charging Cable Mode 3 Type2 32A
 * 3PH 7,5m", data sheet: overall length 7500 mm, cable length 7200 mm, cable
 * diameter 16 mm; its 4 m sibling 36213 has 3700 mm of cable, 16 mm). The
 * 7.5 m class is drawn: from a pedestal behind the stall head the 3.7 m cable
 * does not reach a port on the car's far side (derived from the stall, the
 * pedestal setback and the port inset).
 */
export const DRIVER_CABLE = { lengthM: 7.2, diameterM: 0.016 } as const;

/**
 * The plug of the driver's cable seated in a socket whose mounting point is
 * `mount` (`socketMount` of the pedestal, `socketWallBoxMount` of a wall
 * box), facing +z: its face into the socket, its grip hanging out and down
 * like a handle in a holster. Where to draw it and where its cable leaves the boot.
 */
export function socketPlugAt(mount: Vec3): {
  at: { x: number; y: number; z: number };
  yaw: number;
  tilt: number;
  entry: CableEntry;
} {
  const [x, y, z] = mount;
  const pose = holsterPose({ x, y, z }, { x: 0, z: 1 });
  return {
    at: pose.handle,
    yaw: pose.handleYaw,
    tilt: pose.handleTilt,
    entry: handleCableEntry(pose.handle, pose.handleYaw, 'type2'),
  };
}

/** The plug in a socket pedestal's port `evse` (`socketMount`). */
export function socketPlug(ports: 1 | 2, evse: number): ReturnType<typeof socketPlugAt> {
  return socketPlugAt(socketMount(ports, evse));
}

/**
 * Where the spare of the driver's cable lies at a socket pedestal: in flat S
 * bends on the ground beside the pedestal on the port's side (the spare stays at the charger,
 * never across the stall), and
 * never in front of a side wall reader's screen (the cable never crosses the payment terminal).
 * The cable drops from the
 * plug in front of the face, runs on the ground to `startX` out from the
 * pedestal's middle, clear of the space in front of a side wall reader
 * (its outer face 0.274 m out, `NARROW_READER.socketWallX` plus the reader's
 * 0.0975 m standoff at the scene scale, and `READER_SCREEN_SPACE_M` in front
 * of it), and lays its legs from that line back along the side, each
 * `pitchM` further out, the outermost within `maxOutM` of the middle (inside
 * the stall's half width less a bend). Each bend is a half circle of half
 * the pitch (2.5 diameters, above the 1.9 diameter bend limit), the legs 5
 * diameters apart center to center (above the one diameter clearance).
 * After the last leg the cable steps `exitM` toward the car. Derived from
 * the 16 mm cable and the 1.0 x 0.9 m pedestal pad.
 */
export const READER_SCREEN_SPACE_M = 0.5;
export const SOCKET_SPARE = {
  startX: 0.274 + READER_SCREEN_SPACE_M + 0.026,
  maxOutM: 1.25,
  /** The run to the spare stays in front of a side wall reader: its 0.099 m half width at the scene scale, the cable's radius and 13 mm. */
  minFirstZ: 0.12,
  /** The longest leg: back to 0.6 m behind the pedestal's middle, short of a back to back row's charger on a 2.4 m island. */
  maxLegM: 0.75,
  minLegM: 0.06,
  pitchM: 5 * DRIVER_CABLE.diameterM,
  exitM: 0.15,
} as const;

/**
 * Where one charger's spare legs lie, the cable touching down at `firstZ`
 * under the plug: the first leg's line `x0`, the legs
 * stepping out on `side` up to `maxOutX` from the middle, each from `firstZ`
 * `legDir` (-1 back toward the charger's back, 1 out from a wall) for up to
 * `maxLegM`.
 */
/** The cable touches down this far in front of where it leaves the plug's boot (it hangs, never straight). */
export const TOUCH_AHEAD_M = 0.04;

/**
 * And this far toward its spare (3 cable diameters), so it hangs aside of
 * the plug's middle yet in front of the face: a two-port pedestal's drop
 * stays inside its 0.1765 m half width, never in front of a side wall reader.
 */
export const TOUCH_ASIDE_M = 3 * DRIVER_CABLE.diameterM;
/**
 * A nose port's connector straight in front of the plug (within this much
 * across): the cable touches down this far aside, so the two hanging cables
 * stay apart. Derived: a handle's grip is about 0.05 m across, the cable
 * hangs in a lean of about 0.2 m over its drop.
 */
export const NOSE_ASIDE_M = 0.3;

export interface SocketSpareFrame {
  x0: number;
  side: -1 | 1;
  maxOutX: number;
  firstZ: number;
  legDir: -1 | 1;
  maxLegM: number;
}

/**
 * The spare of a socket wall box's port: on the sidewalk, its legs running
 * out from the wall from just off it (`offWallM`) up to `maxLegM` (less than
 * half the 2.4 m sidewalk), beside the box on the port's side from `x0`: a
 * one-port box's on its right (its readers stand on its left,
 * `NARROW_READER`) out to `maxOutOneM` (inside its stall's 1.3 m half
 * width), a two-port box's out to `maxOutTwoM`, short of the space in front
 * of its readers (0.854 m out, 0.099 m half wide). Derived.
 */
export const WALL_SPARE = {
  x0: 0.3,
  maxOutOneM: 1.2,
  maxOutTwoM: 0.7,
  offWallM: 0.06,
  maxLegM: 1,
} as const;

/**
 * The spare frame of a socket wall box's port on `side`, the wall's face at
 * `wallZ`; `offWallM` how far off the wall the cable touches down (in front
 * of a German wall box's cane rail, `CANE_RAIL.frontM`, when there is one).
 */
export function wallSpareFrame(
  wallZ: number,
  ports: 1 | 2,
  side: -1 | 1,
  offWallM: number = WALL_SPARE.offWallM,
): SocketSpareFrame {
  const w = WALL_SPARE;
  return {
    x0: side * w.x0,
    side,
    maxOutX: ports === 2 ? w.maxOutTwoM : w.maxOutOneM,
    firstZ: wallZ + offWallM,
    legDir: 1,
    maxLegM: w.maxLegM,
  };
}

/**
 * The spare frame of a socket pedestal's port on `side` (`SOCKET_SPARE`):
 * the legs begin on the line `firstZ` the cable touches down on in front of
 * the face, so the way on to the car starts in front of that run and never
 * crosses it.
 */
export function pedestalSpareFrame(side: -1 | 1, firstZ: number): SocketSpareFrame {
  const s = SOCKET_SPARE;
  return {
    x0: side * s.startX,
    side,
    maxOutX: s.maxOutM,
    firstZ,
    legDir: -1,
    maxLegM: s.maxLegM,
  };
}

/** How many legs fit across the frame (even, at least none). */
function legsThatFit(frame: SocketSpareFrame): number {
  const room = frame.maxOutX - Math.abs(frame.x0) - SOCKET_SPARE.pitchM / 2;
  return Math.max(0, Math.floor(room / SOCKET_SPARE.pitchM) + 1);
}

/** The S bends of `legs` legs of `legM` in `frame`, on the surface. */
function spareBends(
  frame: SocketSpareFrame,
  legs: number,
  legM: number,
  surface: SurfaceAt,
  r: number,
): Vec3[] {
  const s = SOCKET_SPARE;
  const half = s.pitchM / 2;
  const pts: Array<readonly [number, number]> = [];
  const far = frame.firstZ + frame.legDir * legM;
  for (let k = 0; k < legs; k += 1) {
    const x = frame.x0 + frame.side * k * s.pitchM;
    const [from, to] = k % 2 === 0 ? [frame.firstZ, far] : [far, frame.firstZ];
    const steps = Math.max(1, Math.ceil(legM / 0.05));
    for (let i = k === 0 ? 0 : 1; i <= steps; i += 1)
      pts.push([x, from + ((to - from) * i) / steps]);
    if (k === legs - 1) break;
    // The half circle to the next leg, bulging past this leg's end.
    const out = (k % 2 === 0 ? 1 : -1) * frame.legDir;
    for (let i = 1; i < 6; i += 1) {
      const t = (Math.PI * i) / 6;
      pts.push([x + frame.side * half * (1 - Math.cos(t)), to + out * half * Math.sin(t)]);
    }
  }
  return pts.map(([x, z]) => [x, restHeight(surface, x, z, r), z] as const);
}

/**
 * The driver's cable from the plug `entry` to the car, one piece at
 * `lengthM`: straight down from the plug to the ground in front of the
 * charger, along the ground to its spare (`frame`), the spare in S bends,
 * then the way `route` takes to the port (`route(from)` only what the port
 * needs, `route(from, length)` the whole length). The legs are solved so the
 * drawn cable has its length; a spare the bends cannot take lies along the
 * way (`route` with the length).
 */
function socketDriverCable(o: {
  entry: CableEntry;
  frame: SocketSpareFrame;
  surface: SurfaceAt;
  lengthM: number;
  /** How far toward its spare the cable touches down (`TOUCH_ASIDE_M` by default). */
  asideM?: number;
  route: (from: readonly Vec3[], lengthM?: number) => PlugRoute;
}): PlugRoute {
  const r = DRIVER_CABLE.diameterM / 2;
  const sp = SOCKET_SPARE;
  const lead = o.entry.lead;
  const f = o.frame;
  // It touches down a little toward its spare, clear of a cable rising to a nose port in front of the plug.
  // Never onto the first leg's line: a pitch short of it, so the legs never lie under the drop.
  const aside = Math.min(o.asideM ?? TOUCH_ASIDE_M, Math.abs(f.x0 - lead[0]) - sp.pitchM);
  const touchX = lead[0] + f.side * Math.max(0, aside);
  const touchAt: Vec3 = [touchX, restHeight(o.surface, touchX, f.firstZ, r), f.firstZ];
  const drop = catenaryPoints(lead, touchAt, touchAt[1], 12);
  const built = (legs: number, legM: number): Vec3[] => {
    const bends = spareBends(f, legs, legM, o.surface, r);
    const first = bends[0] ?? [f.x0, 0, f.firstZ];
    const last = bends[bends.length - 1] ?? first;
    const toSpare = line(touchAt, first, o.surface, r);
    // On toward the car (+z), past the last leg's end.
    const exitZ = last[2] + sp.exitM;
    const exit: Vec3 = [last[0], restHeight(o.surface, last[0], exitZ, r), exitZ];
    return distinct(
      o.route([o.entry.end, ...drop, ...toSpare.slice(1), ...bends.slice(1), exit]).points,
    );
  };
  const most = legsThatFit(f);
  // The last leg ends on the car's side: back where the first began when the legs run
  // back from the face (even counts), at their far end when they run out from a wall (odd).
  for (let legs = f.legDir < 0 ? 2 : 1; legs <= most; legs += 2) {
    const shortest = routeLength(built(legs, sp.minLegM));
    if (shortest > o.lengthM) break;
    const longest = routeLength(built(legs, f.maxLegM));
    if (longest < o.lengthM) continue;
    // Bisection to a tenth of a millimetre of leg (the drawn length grows with the legs).
    let lo: number = sp.minLegM;
    let hi: number = f.maxLegM;
    for (let step = 0; step < 14; step += 1) {
      const mid = (lo + hi) / 2;
      if (routeLength(built(legs, mid)) < o.lengthM) lo = mid;
      else hi = mid;
    }
    const legM = (lo + hi) / 2;
    const points = built(legs, legM);
    if (Math.abs(routeLength(points) - o.lengthM) <= 0.005 * o.lengthM) {
      return { points, reaches: true };
    }
  }
  // Too little spare for two legs, or more than the legs take: along the way.
  return o.route([o.entry.end, ...drop], o.lengthM);
}

/** A straight run on the surface from `a` to `b`, a point every 5 cm. */
function line(a: Vec3, b: Vec3, surface: SurfaceAt, r: number): Vec3[] {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 0.05));
  return Array.from({ length: n + 1 }, (_, i) => {
    const x = a[0] + ((b[0] - a[0]) * i) / n;
    const z = a[2] + ((b[2] - a[2]) * i) / n;
    return [x, restHeight(surface, x, z, r), z] as const;
  });
}

/** The spare's side: the port's own stall on a two-port charger, else toward the port. */
function spareSide(ports: 1 | 2, evse: number, portX: number, plugX: number): -1 | 1 {
  if (ports === 2) return evse === 0 ? -1 : 1;
  return Math.abs(portX - plugX) < 0.05 || portX > plugX ? 1 : -1;
}

/**
 * The cable from the plug in socket `evse` of a socket pedestal to the
 * vehicle connector in the car's port (`plug`, its way out of the boot), the
 * car `car` in the station frame: the spare at the pedestal
 * (`socketDriverCable`, beside the pedestal), then the way the car's port needs, outside the car
 * and its tires (`plugRoute`), up into the vehicle connector; kept inside
 * `bounds` (the port's stall on a two-port pedestal). `reaches` is false
 * when even the whole cable falls short.
 */
export function socketChargingCable(o: {
  ports: 1 | 2;
  evse: number;
  plug: { lead: Vec3; end: Vec3 };
  car: GroundRect;
  backedIn: boolean;
  bodyHeightM: number;
  tires: (toCar: CarToStation) => Parameters<typeof cableBlocked>[0]['tires'];
  nosePort: boolean;
  surface: SurfaceAt;
  posts?: readonly CablePost[];
  bounds?: { minX: number; maxX: number };
  lengthM?: number;
  /** Where the socket mounts when it is not a pedestal's (`socketMount`): a wall box's. */
  mount?: Vec3;
  /** The spare frame when it is not a pedestal's (`pedestalSpareFrame`): a wall box's. */
  frame?: SocketSpareFrame;
}): PlugRoute {
  const d = DRIVER_CABLE.diameterM;
  const entry = socketPlugAt(o.mount ?? socketMount(o.ports, o.evse)).entry;
  const blocked = blockedOf(o);
  const spare: Omit<Parameters<typeof socketDriverCable>[0], 'route' | 'surface'> = {
    entry,
    frame:
      o.frame ??
      pedestalSpareFrame(
        spareSide(o.ports, o.evse, o.plug.lead[0], entry.lead[0]),
        // Behind the line the way to the car takes (`plugRoute`: 0.3 m before the
        // car's near end, or under a nose port's connector), so it never crosses this run.
        // Never back into the space in front of a side wall reader (`SOCKET_SPARE.minFirstZ`).
        Math.max(
          SOCKET_SPARE.minFirstZ,
          Math.min(entry.lead[2] + TOUCH_AHEAD_M, plugRouteCornerZ(o) - SOCKET_SPARE.pitchM),
        ),
      ),
    lengthM: o.lengthM ?? DRIVER_CABLE.lengthM,
    ...(o.nosePort && Math.abs(o.plug.lead[0] - entry.lead[0]) < NOSE_ASIDE_M
      ? { asideM: NOSE_ASIDE_M }
      : {}),
  };
  const { plug, car, nosePort, bounds, surface } = o;
  return cachedCable('socket', { spare, plug, car, nosePort, bounds, d }, [blocked, surface], () =>
    socketDriverCable({
      ...spare,
      surface,
      route: (from, withLength) =>
        plugRoute({
          from,
          plug,
          car,
          nosePort,
          surface,
          radiusM: d / 2,
          bendM: CABLE_MIN_BEND_RATIO * d,
          ...(withLength != null ? { lengthM: withLength, blocked } : {}),
          ...(bounds != null ? { bounds } : {}),
        }),
    }),
  );
}

/**
 * The driver's cable from a socket pedestal at a curb (German and EU
 * streets: the street posts are the same socket pedestals, `AC_SOCKET_PEDESTAL`)
 * to the parallel car's curb side port: the spare on the sidewalk between the
 * pedestal's side, then over the sidewalk and the curb top
 * (`curbChargingRoute`, never on the street side of the car).
 */
export function curbSocketCable(o: {
  ports: 1 | 2;
  evse: number;
  plug: { lead: Vec3; end: Vec3 };
  port: CarPort;
  place: ParallelPlace;
  surface: SurfaceAt;
}): PlugRoute {
  const entry = socketPlug(o.ports, o.evse).entry;
  const spare = {
    entry,
    // On the sidewalk, short of the curb.
    frame: pedestalSpareFrame(
      spareSide(o.ports, o.evse, o.plug.lead[0], entry.lead[0]),
      Math.min(entry.lead[2] + TOUCH_AHEAD_M, CURB_POST_BACK_M - 0.05),
    ),
    lengthM: DRIVER_CABLE.lengthM,
  };
  const { plug, port, place, surface } = o;
  return cachedCable('curb-socket', { spare, plug, port, place }, [surface], () =>
    socketDriverCable({
      ...spare,
      surface,
      route: (from, withLength) => ({
        points: curbChargingRoute({
          from,
          plug,
          port,
          place,
          surface,
          cableDiameterM: DRIVER_CABLE.diameterM,
          ...(withLength != null ? { lengthM: withLength } : {}),
        }),
        reaches: true,
      }),
    }),
  );
}

/** The z of the corner `plugRoute` turns at toward the port (its `corner`). */
function plugRouteCornerZ(o: {
  plug: { lead: Vec3; end: Vec3 };
  car: GroundRect;
  nosePort: boolean;
}): number {
  if (!o.nosePort) return o.car.minZ - 0.3;
  return Math.min(onBootAxis(o.plug.lead, o.plug.end, 0.06)[2] - 0.15, o.car.minZ - 0.2);
}

/** The points without repeats (a drop of no height adds the same point again). */
function distinct(points: readonly Vec3[]): Vec3[] {
  return points.filter((p, i) => {
    const q = points[i - 1];
    return q == null || Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > 1e-4;
  });
}

function blockedOf(o: {
  car: GroundRect;
  backedIn: boolean;
  bodyHeightM: number;
  tires: (toCar: CarToStation) => Parameters<typeof cableBlocked>[0]['tires'];
  posts?: readonly CablePost[];
}): CableBlocked {
  const toCar = carToStation(
    { x: (o.car.minX + o.car.maxX) / 2, z: o.car.minZ },
    o.car.maxZ - o.car.minZ,
    o.backedIn,
  );
  return cableBlocked({
    body: o.car,
    bodyHeightM: o.bodyHeightM,
    tires: o.tires(toCar),
    posts: [...(o.posts ?? [])],
    radiusM: DRIVER_CABLE.diameterM / 2,
  });
}
