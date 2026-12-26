// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where a station's sign posts stand, clear of what stands on the ground
// around them: the charger's pad and guards and the solar carport piers. Pure.

import { freeSpotRects, type SiteType } from '@evtivity/lib/site-layout';
import { dcGuardParts, guardPartFootprint, type DcGuardKind } from './site-layout-dc-guards';
import type { Point } from './site-layout-grid';
import { chargerPadSize } from './site-layout-ground';
import {
  clearSignPostX,
  stallSignPostXs,
  type PostObstacle,
  type StationSigns,
} from './site-layout-signs';
import type { PierCircle } from './site-layout-solar';

/** A station's pose on its site: its point in lot meters and its turn about y (three.js). */
export interface StationPose {
  point: Point;
  turn: number;
}

/** A carport pier in a station's own frame (the inverse of the station's pose). */
export function pierInStation(p: PierCircle, pose: StationPose): PostObstacle {
  const dx = p.x - pose.point.x;
  const dz = p.z - pose.point.z;
  const c = Math.cos(pose.turn);
  const s = Math.sin(pose.turn);
  return { kind: 'circle', x: dx * c - dz * s, z: dx * s + dz * c, radiusM: p.radiusM };
}

/** A point of a station's own frame in lot meters. */
export function stationPointToLot(pose: StationPose, x: number, z: number): Point {
  const c = Math.cos(pose.turn);
  const s = Math.sin(pose.turn);
  return { x: pose.point.x + x * c + z * s, z: pose.point.z - x * s + z * c };
}

/**
 * What a standard charger stands on and beside, in its own frame: its
 * concrete pad (`chargerPadSize`) and a DC charger's guards (`dcGuardParts`).
 * A wall box and a large depot charger have neither.
 */
export function chargerGroundObstacles(o: {
  kind: 'ac' | 'dc';
  wall: boolean;
  large: boolean;
  dispensers?: readonly number[] | undefined;
  dcBehindStallHead: boolean;
  guard: DcGuardKind;
}): PostObstacle[] {
  if (o.wall || o.large) return [];
  const p = chargerPadSize(o.kind, o.dcBehindStallHead);
  const pad: PostObstacle = {
    kind: 'rect',
    minX: -p.w / 2,
    maxX: p.w / 2,
    minZ: -p.d / 2,
    maxZ: p.d / 2,
  };
  if (o.kind !== 'dc') return [pad];
  const guards = dcGuardParts(o.dispensers, o.dcBehindStallHead ? o.guard : null);
  return [pad, ...guards.map((g): PostObstacle => ({ kind: 'rect', ...guardPartFootprint(g) }))];
}

/**
 * The x of each sign post of a station, in its own frame: one per stall at
 * the stall line farther from its charger (`stallSignPostXs`), or the one
 * post of its sign mount, each moved clear of `obstacles` (`clearSignPostX`).
 */
export function stationSignPostXs(o: {
  mount: StationSigns;
  siteType: SiteType;
  spotWidthM: number;
  /** A custom site's car spots; null on a grid site. */
  freeSpots: number | null;
  /** The stalls of a charger serving several (`SceneStation.stalls`); undefined for one stall. */
  stalls?: ReadonlyArray<{ x: number; width: number }> | undefined;
  /** A split system: a satellite in each stall. */
  dispenserPerStall: boolean;
  obstacles: readonly PostObstacle[];
}): number[] {
  const perStall = o.stalls != null && o.siteType !== 'curbside';
  const wanted =
    perStall && o.stalls != null ? stallSignPostXs(o.stalls, o.dispenserPerStall) : [o.mount.x];
  if (o.mount.onWall) return wanted;
  const first = o.freeSpots != null ? freeSpotRects(o.freeSpots, 'car')[0] : undefined;
  const ownStall =
    first != null
      ? { x: (first.minX + first.maxX) / 2, width: first.maxX - first.minX }
      : o.siteType === 'curbside'
        ? null
        : { x: 0, width: o.spotWidthM };
  return wanted.map((x, i) =>
    clearSignPostX(x, o.mount.z, (perStall ? o.stalls?.[i] : undefined) ?? ownStall, o.obstacles),
  );
}
