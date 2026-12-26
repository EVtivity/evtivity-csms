// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The plugged cable of a standing charger (DC dispenser, split satellite, AC
// pedestal) to the car in its stall, without three.js: the route the cable
// needs from its gland outside the car, its tires and the guards, its spare
// length in turns on the charger's hook.

import { CABLE_MIN_BEND_RATIO } from './regions/generic/site-layout-model-cable-gland';
import { plugRoute } from './site-layout-cable-rest';
import type { Point3 } from './site-layout-cable';
import { cachedCable } from './site-layout-cable-cache';
import {
  acSpareHook,
  dcSpareHook,
  satelliteSpareHook,
  spareCable,
  type SpareCable,
  type SpareHook,
} from './site-layout-cable-spare';
import {
  cableBlocked,
  carToStation,
  type CarToStation,
  type GroundRect,
  type SurfaceAt,
} from './site-layout-cable-surface';
import { AC_CABLE_M, DC_CABLE_M } from './site-layout-charger-cables';
import { chargerCableDiameterM, type ConnectorKind } from './site-layout-connectors';
import { DC_BOLLARD } from './site-layout-dc-bollards';
import { guardPartPosts, type DcGuardPart } from './site-layout-dc-guards';
import { EQUIPMENT_BOLLARD } from './site-layout-links';
import type { Vec3 } from './site-layout-model-kit';

/** A post the cable keeps clear of (a bollard, a guard leg), in the station frame. */
export interface CablePost {
  x: number;
  z: number;
  radiusM: number;
  heightM: number;
}

/**
 * The plugged cable of `lengthM` from its hook (`hook`) to the handle in the
 * car's port (`plug`): the car `car` (backed in or nose in), clear of its
 * body, its tires and `posts`, inside `bounds` (a stall of a charger that
 * serves two). Laid once for the same inputs (`cachedCable`).
 */
export function plugToCar(o: {
  hook: SpareHook;
  lengthM: number;
  plug: { lead: Vec3; end: Vec3 };
  car: GroundRect;
  backedIn: boolean;
  bodyHeightM: number;
  tires: (toCar: CarToStation) => Parameters<typeof cableBlocked>[0]['tires'];
  posts: readonly CablePost[];
  nosePort: boolean;
  surface: SurfaceAt;
  cableDiameterM: number;
  bounds?: { minX: number; maxX: number };
  neededOnly?: boolean;
}): SpareCable {
  const d = o.cableDiameterM;
  const toCar = carToStation(
    { x: (o.car.minX + o.car.maxX) / 2, z: o.car.minZ },
    o.car.maxZ - o.car.minZ,
    o.backedIn,
  );
  const blocked = cableBlocked({
    body: o.car,
    bodyHeightM: o.bodyHeightM,
    tires: o.tires(toCar),
    posts: [...o.posts],
    radiusM: d / 2,
  });
  const { hook, lengthM: cableM, plug, car, nosePort, bounds } = o;
  const neededOnly = o.neededOnly === true;
  return cachedCable(
    'plug-to-car',
    { hook, cableM, plug, car, nosePort, bounds, neededOnly, d },
    [blocked, o.surface],
    () =>
      spareCable({
        ...hook,
        lengthM: cableM,
        ...(neededOnly ? { neededOnly: true } : {}),
        route: (from, lengthM, span) =>
          plugRoute({
            blocked,
            from,
            plug,
            car,
            nosePort,
            surface: o.surface,
            radiusM: d / 2,
            bendM: CABLE_MIN_BEND_RATIO * d,
            ...(lengthM != null ? { lengthM, groundOnly: span !== true } : {}),
            ...(bounds != null ? { bounds } : {}),
          }),
      }),
  );
}

/** The holster and length options of a plugged cable at a standing charger. */
export interface StandPlug {
  side?: -1 | 1;
  backM?: number;
  /** A split system satellite's x across the station: the cable leaves that satellite. */
  satelliteX?: number;
  /** An AC pedestal's gland x under the head (`acGlandX`). */
  glandX?: number;
  /** The x range the cable keeps to (its stall on a charger that serves two). */
  bounds?: { minX: number; maxX: number };
  lengthM?: number;
  guards?: readonly DcGuardPart[];
}

/**
 * The plugged cable of a DC dispenser, a split satellite or an AC pedestal to
 * the handle in the port at `at` (`entry`), the car's end toward the charger
 * at `frontZ`, `offsetX` across: from the plugged connector's holster side
 * (`plug.side`, else the port's side) and hook, at the class length (DC
 * 3.6 m, AC 5.79 m) unless `plug.lengthM`, clear of the stall bollards or
 * `plug.guards`.
 */
export function standPlugCable(o: {
  kind: 'dc' | 'ac';
  connector: ConnectorKind;
  at: Point3;
  entry: { lead: Vec3; end: Vec3 };
  nose: boolean;
  offsetX: number;
  frontZ: number;
  vehicle: { width: number; length: number; height: number };
  tires: (toCar: CarToStation) => Parameters<typeof cableBlocked>[0]['tires'];
  backedIn: boolean;
  plug: StandPlug;
  surface: SurfaceAt;
  /** Only the length the route needs, to compare holsters (`withNearestHolster`). */
  neededOnly?: boolean;
}): SpareCable {
  const dc = o.kind === 'dc';
  const side = o.plug.side ?? (o.at.x > 0.001 ? 1 : -1);
  const d = chargerCableDiameterM(o.connector, !dc);
  const hook =
    o.plug.satelliteX != null
      ? satelliteSpareHook(o.plug.satelliteX, side, o.connector, o.surface)
      : dc
        ? dcSpareHook(side, o.plug.backM ?? 0, o.connector, o.surface)
        : acSpareHook(o.plug.glandX ?? 0, side, d, o.surface);
  return plugToCar({
    hook,
    lengthM: o.plug.lengthM ?? (dc ? DC_CABLE_M : AC_CABLE_M),
    plug: o.entry,
    car: {
      minX: o.offsetX - o.vehicle.width / 2,
      maxX: o.offsetX + o.vehicle.width / 2,
      minZ: o.frontZ,
      maxZ: o.frontZ + o.vehicle.length,
    },
    backedIn: o.backedIn,
    bodyHeightM: o.vehicle.height,
    tires: o.tires,
    posts:
      o.plug.guards != null
        ? o.plug.guards.flatMap(guardPartPosts)
        : dc
          ? [-DC_BOLLARD.x, DC_BOLLARD.x].map((x) => ({
              x,
              z: DC_BOLLARD.z,
              radiusM: EQUIPMENT_BOLLARD.radiusM,
              heightM: EQUIPMENT_BOLLARD.heightM,
            }))
          : [],
    nosePort: o.nose,
    surface: o.surface,
    cableDiameterM: d,
    ...(o.plug.bounds != null ? { bounds: o.plug.bounds } : {}),
    ...(o.neededOnly === true ? { neededOnly: true } : {}),
  });
}
