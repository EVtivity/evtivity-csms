// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The parking lot geometry of the 3D site layout, without three.js so it can
// be unit tested. Spot (col, row) is grid slot (col, row) of the layout grid
// (@evtivity/lib/site-layout), so both views read and write the same stored
// positions. Lot coordinates are meters anchored at the front left corner of
// spot (0, 0): columns run along x, rows along z, a row is the spot depth plus
// the lane after it (none after the last row). The scene turns the whole lot
// by the facing; everything here is in lot coordinates.
//
// Parking lot rows pair around the lanes like a double-row lot (`chargersAtBack`): row 0
// opens onto the lane after it with its chargers at the front edge of the lot,
// row 1 opens onto the same lane with its chargers at its back edge, and so on
// for rows 2 and 3 around the next lane but one. An odd last row opens onto the
// lane before it, so the outermost rows always have their chargers at the lot
// edges. The lane between two pairs is a through lane with charger backs on
// both sides.
//
// The site type changes the geometry and the surroundings (`Lot.siteType`):
// a parking lot is grass around the lot; an office or retail site has one row
// along a building, past a sidewalk, with its AC chargers as wall boxes on the
// facade (`wallMounted`) or on posts at the spots; a street has a parallel
// parking lane along each curb, with the chargers on posts on the sidewalks;
// a depot is a paved yard of bus bays (row 0) and truck pull-through lanes
// (row 1), each slot's station where `depotSlotPlacement` puts it.

import {
  type DepotLayout,
  freeFootprint,
  freeToSite,
  type FreePlacement,
  type LayoutBay,
  type SiteType,
  CHARGER_BEHIND_STALL_HEAD_M,
  WHEEL_STOP,
} from '@evtivity/lib/site-layout';
import type { StationDisplayState } from '@evtivity/lib/charger-status';
import {
  BAY_STATION_Z,
  CURB_M,
  FACADE_Z,
  SIDEWALK_M,
  bayToWorld,
  buildingBox,
  chargerBehindStallHead,
  chargerOnIsland,
  chargersAtBack,
  type Box,
  type Lot,
  type Point,
} from '@evtivity/lib/site-layout-generate';

// The part the server draws with too (`packages/lib/src/site-layout-generate/lot.ts`).
export {
  BAY_STATION_Z,
  CURB_M,
  SIDEWALK_M,
  CURB_POST_BACK_M,
  CURB_POST_IN_M,
  US_LOT_DIMENSIONS,
  depotStationPlacement,
  lotOf,
  isSpot,
  chargersAtBack,
  rowFrontZ,
  parkingRowGaps,
  chargerOnIsland,
  bayTurn,
  bayToWorld,
  spotRect,
  FACADE_Z,
  BUILDING_DEPTH_M,
  BUILDING_HEIGHT_M,
  BUILDING_RIGHT_M,
  BUILDING_LEFT_M,
  wallMounted,
  chargerBehindStallHead,
  stationBackShift,
  buildingBox,
  type LotDimensions,
  type Lot,
  type Point,
  type RowGap,
  type Box,
} from '@evtivity/lib/site-layout-generate';
/** The painted gap at the front and back of each spot line, in meters. */
export const BAY_LINE_GAP = 0.7;
/** A US stall line, 4 in (common US practice, no source); a region's own: `RegionProfile.lineWidthM`. */
export const STALL_LINE_M = 0.1;

/**
 * The camera never comes nearer than this, in meters (1 m, close enough to read a connector
 * face, an EVSE plate and
 * an RFID pad; it was 3 m from 2026-11-02). The eye height floor
 * (`MIN_CAMERA_HEIGHT`) still holds, so the camera comes this close only to
 * a point at about charger height (zoom at the pointer, `zoomTowardPoint`).
 */
export const MIN_DISTANCE = 1;

/**
 * The camera's near clipping plane at a view distance, in meters: a fifth of
 * the distance, from 0.1 to 0.5 m, so a model 1 m away is never cut while
 * the depth buffer keeps its precision far away (the far plane follows the
 * zoom-out limit). Derived.
 */
export function cameraNearM(distance: number): number {
  if (!Number.isFinite(distance)) return 0.5;
  return Math.min(0.5, Math.max(0.1, distance * 0.2));
}
/** The zoom-out limit is at least this, in meters. */
export const MAX_DISTANCE_MIN = 160;
/** Grass the camera may pan over around everything on the site, in meters. */
export const PAN_MARGIN = 30;

/** How far behind the charger the load management link ends, in meters. */
export const STATION_BACK_OFFSET = 0.45;

/**
 * How far in front of the facade line a wall sign's back sits, in meters: on
 * the outer face of the facade (its ground floor cladding and the window
 * strip stand up to 0.1 m proud of `FACADE_Z`), so the sign is on the wall,
 * not inside it.
 */
export const FACADE_SIGN_STANDOFF_M = 0.11;

/** How far the ground floor's stone base stands proud of `FACADE_Z` (0.06 m, up to 3.2 m high). */
export const FACADE_BASE_PROUD_M = 0.06;

/**
 * How far behind its spot point a wall box hangs on the facade, in the
 * station's own z (negative: toward the building): its back on the face of the
 * ground floor's stone base, so the box, its J hook and the cable turns on
 * it stand in front of the wall, never inside it.
 */
export function wallBoxOffset(): number {
  return FACADE_Z + FACADE_BASE_PROUD_M - BAY_STATION_Z;
}

/** The front edge of an AC pedestal's concrete pad (1.0 by 0.9 m, centered on the charger), in the station's own z. */
export const AC_PAD_FRONT_Z = 0.45;

/** Whether a station's charger stands behind a curb at the head of its spot: on an island, or behind the lot edge or a sidewalk curb (`chargerBehindStallHead`). */
export function chargerAtCurb(bay: LayoutBay, lot: Lot, kind: 'ac' | 'dc', wall: boolean): boolean {
  return chargerOnIsland(bay, lot) || chargerBehindStallHead(bay, lot, kind, wall);
}

/**
 * What a wheel stop is set back from: the stall head line at a curb (an AC
 * pedestal stands behind it: on an island, behind the curb strip of a lot
 * edge, on an office or retail sidewalk, on the apron behind a custom site's
 * car spot, on a charger strip), or the front of the stall at a building (a
 * wall box hangs on the facade behind the sidewalk). No AC pedestal stands in
 * its stall.
 */
export type WheelStopMount = 'curb' | 'wall';

/** What decides a station's stall head and wheel stops (`stallHeadMount`, `wheelStopMount`). */
export interface StallHeadInput {
  siteType: SiteType;
  kind: 'ac' | 'dc';
  wall: boolean;
  onSpot: boolean;
  /** A custom site station with bus bays or truck lanes. */
  largeSpot: boolean;
  /** The lot's region puts DC dispensers behind the stall head (`LotDimensions.dcBehindStallHead`). */
  dcBehindStallHead?: boolean | undefined;
}

/**
 * Where the stall head of a station's spots is measured from, or null where
 * the station has no such stall: AC stations in a spot of a parking lot or an
 * office or retail row and the car spots of an AC station on a custom site,
 * and DC dispensers there too where the region stands them behind the stall
 * head. Other DC chargers keep their bollards; parallel spots along a curb and
 * depot bays and lanes have none; a station off the layout (on the grass) has
 * no spot.
 */
export function stallHeadMount(input: StallHeadInput): WheelStopMount | null {
  if (input.largeSpot) return null;
  if (input.kind === 'dc' && input.dcBehindStallHead !== true) return null;
  switch (input.siteType) {
    case 'custom':
      return 'curb';
    case 'parking_lot':
    case 'office_retail':
      if (!input.onSpot) return null;
      return input.wall ? 'wall' : 'curb';
    default:
      return null;
  }
}

/**
 * Whether a station's spots get wheel stops, and measured from what
 * (`WHEEL_STOP`): the AC stalls of `stallHeadMount` in a region with wheel
 * stops (`LotDimensions.wheelStops`, the US). DC chargers never get one
 * (wheel stops and bollards are not combined); Germany and the EU have none,
 * the curb stops the car (`carFrontAtCurb`).
 */
export function wheelStopMount(
  input: StallHeadInput & { wheelStops?: boolean | undefined },
): WheelStopMount | null {
  if (input.wheelStops === false || input.kind !== 'ac') return null;
  return stallHeadMount(input);
}

/**
 * The stall head line of a station's spot (where the stall begins, toward
 * the charger), in the station's own z: `CHARGER_BEHIND_STALL_HEAD_M` in
 * front of a pedestal behind its curb, else the front edge of the spot,
 * BAY_STATION_Z before the spot point (a wall box).
 */
export function stallHeadZ(mount: WheelStopMount): number {
  return mount === 'curb' ? CHARGER_BEHIND_STALL_HEAD_M : -BAY_STATION_Z;
}

/**
 * The near face of the wheel stop (toward the charger), in the station's own
 * z: `WHEEL_STOP.fromStallHeadM` from the stall head line.
 */
export function wheelStopNearZ(mount: WheelStopMount): number {
  return stallHeadZ(mount) + WHEEL_STOP.fromStallHeadM;
}

/** The middle of the wheel stop along the spot, in the station's own z. */
export function wheelStopCenterZ(mount: WheelStopMount): number {
  return wheelStopNearZ(mount) + WHEEL_STOP.depthM / 2;
}

/**
 * How far past the wheel stop's far face a front axle stands when its tire
 * rests against the stop's top edge (a tire of radius `wheelRadius` touches a
 * step of the stop's height that far ahead of its axle).
 */
export function tireTouchAhead(wheelRadius: number): number {
  const h = Math.min(WHEEL_STOP.heightM, wheelRadius);
  return Math.sqrt(wheelRadius ** 2 - (wheelRadius - h) ** 2);
}

/**
 * Where the nose of a car parked against the wheel stop stands, in the
 * station's own z: its front tires at the stop, its body `frontAxle` meters
 * ahead of the axle.
 */
export function carNoseAtStop(
  mount: WheelStopMount,
  profile: { frontAxle: number; wheelRadius: number },
): number {
  return (
    wheelStopNearZ(mount) +
    WHEEL_STOP.depthM +
    tireTouchAhead(profile.wheelRadius) -
    profile.frontAxle
  );
}

/**
 * Where the tail of a car backed in against the wheel stop stands, in the
 * station's own z: its rear tires at the stop, its body `length - rearAxle`
 * meters behind the axle (a car whose charge port is at the rear backs in).
 */
export function carTailAtStop(
  mount: WheelStopMount,
  profile: { length: number; rearAxle: number; wheelRadius: number },
): number {
  return (
    wheelStopNearZ(mount) +
    WHEEL_STOP.depthM +
    tireTouchAhead(profile.wheelRadius) -
    (profile.length - profile.rearAxle)
  );
}

/**
 * Where the end toward the charger of a car parked at a curb without a wheel
 * stop stands, in the station's own z: at the stall head line, the curb, nose
 * in or backed in. EAR 23 (FGSV 283, 2023) 3.4.2 counts the 0.70 m overhang
 * strip in the 5.20 m stall and makes the curb the stop, so the car's body
 * overhangs that strip up to the curb and never reaches past the stall
 * (derived: the body ends at the stall head line, the chargers, guards and
 * sign posts stand behind it).
 */
export function carFrontAtCurb(mount: WheelStopMount): number {
  return stallHeadZ(mount);
}

/**
 * The back of a station in a spot (where its load management link ends), in
 * lot coordinates: behind the charger on the curb side of its row, the
 * charger `backShift` behind its spot point (`stationBackShift`).
 */
export function stationBackPoint(bay: LayoutBay, lot: Lot, backShift = 0): Point {
  const p = bayToWorld(bay, lot);
  const sign = chargersAtBack(bay.row, lot) ? 1 : -1;
  return { x: p.x, z: p.z + sign * (STATION_BACK_OFFSET + backShift) };
}

/**
 * The points the framing takes in for the building: the facade line and a
 * strip behind it, not the whole building, so Fit to View stays on the row
 * with the building as its backdrop.
 */
export function buildingFramePoints(lot: Lot): Point[] {
  const b = buildingBox(lot);
  return [
    { x: b.minX + 2, z: FACADE_Z - 1 },
    { x: b.maxX - 2, z: FACADE_Z - 1 },
  ];
}

/**
 * The paved and built ground of the site type, in lot coordinates: the lot,
 * the row with its aisle and sidewalk, or the street with both sidewalks.
 */
export function layoutGroundBox(lot: Lot): Box {
  switch (lot.siteType) {
    case 'office_retail':
      return { minX: 0, maxX: lot.width, minZ: FACADE_Z, maxZ: lot.depth };
    case 'curbside':
      return {
        minX: 0,
        maxX: lot.width,
        minZ: -(CURB_M + SIDEWALK_M),
        maxZ: lot.depth + CURB_M + SIDEWALK_M,
      };
    case 'depot':
      return lot.depot != null ? { ...lot.depot.yard } : { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
    default:
      return { minX: 0, maxX: lot.width, minZ: 0, maxZ: lot.depth };
  }
}

/**
 * The ground a depot's cable runs keep to: the box around its bays, the bus
 * head strip, its truck lanes and their islands, not the whole yard. The
 * equipment of each charger group then stands at the end of its own rows
 * (the bus heads, the truck lane ends) and its circuits run along those row
 * ends, never around the drive lane and the truck roads.
 */
export function depotLinkGround(depot: DepotLayout): Box {
  const rects = [
    ...depot.bays,
    ...depot.lanes,
    ...depot.islands,
    ...(depot.busHead != null ? [depot.busHead] : []),
  ];
  if (rects.length === 0) return { ...depot.yard };
  return {
    minX: Math.min(...rects.map((r) => r.minX)),
    maxX: Math.max(...rects.map((r) => r.maxX)),
    minZ: Math.min(...rects.map((r) => r.minZ)),
    maxZ: Math.max(...rects.map((r) => r.maxZ)),
  };
}

/**
 * The glow of a charging station's front at `timeS` seconds: a gentle pulse
 * of the emissive strip and its halo, or a steady glow when `timeS` is null
 * (reduced motion).
 */
export function chargingGlowLevel(timeS: number | null): { intensity: number; halo: number } {
  if (timeS == null) return { intensity: 1, halo: 0.3 };
  const wave = 0.5 + 0.5 * Math.sin(timeS * 2.4);
  return { intensity: 0.52 + 0.48 * wave, halo: 0.14 + 0.26 * wave };
}

/**
 * The status light of a faulted station: a quick on and off blink (about one
 * a second), or steady and bright without motion (`null`, prefers-reduced-motion).
 */
export function faultLightLevel(timeS: number | null): number {
  if (timeS == null) return 1;
  const wave = Math.max(0, Math.sin(timeS * 6.3));
  return Math.min(1, 0.1 + 1.6 * wave);
}

/**
 * The overhead badges (state markers and driver avatars) are world-size
 * within a clamp: `worldM` across in the scene,
 * so they shrink with the site as the camera moves away, never larger on
 * screen than their full size up close (`markerPx`, `avatarPx`, the sizes
 * they had before) and never smaller than a readable minimum (`minMarkerPx`,
 * `minAvatarPx`). The world size and the minimums are no source: about a
 * third of a 2.7 m stall, and the 14 to 16 px the owner named.
 */
export const OVERHEAD_BADGE = {
  worldM: 0.9,
  markerPx: 24,
  avatarPx: 28,
  minMarkerPx: 14,
  minAvatarPx: 16,
  /** The smallest hover and click area of a badge on screen (WCAG 2.2 SC 2.5.8, Target Size (Minimum): 24 by 24 CSS px). */
  minHitPx: 24,
} as const;

/**
 * The hit area of an overhead badge drawn at `fullPx` and shown at `scale`,
 * in the badge's own (unscaled) px: never less than `OVERHEAD_BADGE.minHitPx`
 * on screen, so a badge scaled down far away still takes a 24 px hover and
 * click.
 */
export function overheadHitPx(scale: number, fullPx: number): number {
  if (!(scale > 0)) return fullPx;
  return Math.max(fullPx, OVERHEAD_BADGE.minHitPx / scale);
}

/**
 * The on-screen pixels per world meter at `distance` meters from a
 * perspective camera with vertical field of view `fovDeg` over a stage
 * `stageHeightPx` high.
 */
export function pixelsPerMeter(distance: number, fovDeg: number, stageHeightPx: number): number {
  if (!(distance > 0) || !(stageHeightPx > 0)) return Infinity;
  return stageHeightPx / 2 / (Math.tan(((fovDeg / 2) * Math.PI) / 180) * distance);
}

/**
 * The scale of an overhead badge drawn at `fullPx` (its size up close) where
 * a world meter takes `pxPerMeter` pixels: the badge's world size in pixels
 * over its full size, at most 1 and at least `minPx / fullPx`.
 */
export function overheadBadgeScale(pxPerMeter: number, fullPx: number, minPx: number): number {
  const world = (OVERHEAD_BADGE.worldM * pxPerMeter) / fullPx;
  const floor = Math.min(1, minPx / fullPx);
  if (!Number.isFinite(world)) return 1;
  return Math.min(1, Math.max(floor, world));
}

/**
 * The share of state markers that may overlap another before the view counts
 * as crowded (no source: two back-to-back pedestals on an island overlap at
 * any normal zoom; when a quarter or more of the markers do, the site is
 * zoomed out too far for avatars).
 */
export const CROWDED_MARKER_SHARE = 0.25;

/**
 * Whether the state markers crowd each other: at least CROWDED_MARKER_SHARE
 * of them overlap another on screen. The view then draws only the state
 * markers and drops the driver avatars, so a zoomed-out site stays clean.
 */
export function overheadBadgesCrowded(
  rects: ReadonlyArray<{ left: number; top: number; right: number; bottom: number }>,
): boolean {
  if (rects.length < 2) return false;
  const sorted = rects
    .map((rect, index) => ({ rect, index }))
    .sort((p, q) => p.rect.left - q.rect.left);
  const overlapping = new Set<number>();
  sorted.forEach((a, i) => {
    for (const b of sorted.slice(i + 1)) {
      if (b.rect.left >= a.rect.right) break;
      if (a.rect.top < b.rect.bottom && b.rect.top < a.rect.bottom) {
        overlapping.add(a.index);
        overlapping.add(b.index);
      }
    }
  });
  return overlapping.size > 0 && overlapping.size >= CROWDED_MARKER_SHARE * rects.length;
}

/** From this many stations, far station labels hide (a large site stays readable and fast). */
export const LABEL_CULL_FROM = 40;

/**
 * Whether a station label shows at `distance` meters from the camera: always
 * on a site of fewer than LABEL_CULL_FROM stations, else only within 1.4
 * times the distance to the point the camera looks at (at least 40 m).
 */
export function stationLabelInRange(
  distance: number,
  viewDistance: number,
  stationCount: number,
): boolean {
  if (stationCount < LABEL_CULL_FROM) return true;
  return distance <= Math.max(40, viewDistance * 1.4);
}

/** The ground of the site type plus every point outside it (stations on the grass, transformers), with a small border. */
export function sceneBox(lot: Lot, points: readonly Point[]): Box {
  let { minX, maxX, minZ, maxZ } = layoutGroundBox(lot);
  for (const p of points) {
    minX = Math.min(minX, p.x - 2);
    maxX = Math.max(maxX, p.x + 2);
    minZ = Math.min(minZ, p.z - 2);
    maxZ = Math.max(maxZ, p.z + 4);
  }
  return { minX, maxX, minZ, maxZ };
}

/** A box turned by `angle` about the lot origin: the box around the turned corners. */
export function rotateBox(box: Box, angle: number): Box {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const xs: number[] = [];
  const zs: number[] = [];
  for (const x of [box.minX, box.maxX]) {
    for (const z of [box.minZ, box.maxZ]) {
      // three.js rotation about y: x' = x cos + z sin, z' = -x sin + z cos.
      xs.push(x * c + z * s);
      zs.push(-x * s + z * c);
    }
  }
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

function frameDistance(box: Box, aspect: number): number {
  const w = box.maxX - box.minX + 4;
  const d = box.maxZ - box.minZ + 4;
  const vHalf = ((CAMERA_FOV / 2) * Math.PI) / 180;
  const hHalf = Math.atan(Math.tan(vHalf) * aspect);
  // The camera looks down at about 35 degrees, so the depth shows foreshortened;
  // the near edge comes closer to the camera, hence the margin.
  const forWidth = w / 2 / Math.tan(hHalf);
  const forDepth = (d * 0.62) / 2 / Math.tan(vHalf);
  return Math.max(forWidth, forDepth) * 1.18 + 4;
}

/** How far the camera stands for the 2D plan view to show a whole box from straight above. */
export function planFrameDistance(box: Box, aspect: number): number {
  const w = box.maxX - box.minX + 4;
  const d = box.maxZ - box.minZ + 4;
  return (Math.max(w / aspect, d) / 2 / Math.tan(((CAMERA_FOV / 2) * Math.PI) / 180)) * 1.05;
}

/**
 * The camera framing of Fit to View for a box (world coordinates, after the
 * facing): where the camera looks and how far it stands.
 */
export function fitFrame(
  box: Box,
  aspect: number,
): { target: { x: number; y: number; z: number }; distance: number } {
  return {
    target: { x: (box.minX + box.maxX) / 2, y: 0.5, z: (box.minZ + box.maxZ) / 2 + 0.6 },
    distance: frameDistance(box, aspect),
  };
}

/**
 * Where the front camera stands, per unit of distance: straight in front of
 * the chargers at about eye height for a person across the lot (about 11.5
 * degrees above the ground, within `MAX_POLAR_ANGLE`).
 */
export const FRONT_CAMERA_OFFSET = { x: 0, y: 0.2, z: 0.98 } as const;
/** The front camera looks at charger height, not the ground. */
export const FRONT_TARGET_Y = 1.1;
/** The front camera stands closer than Fit to View: the lot fills the width of the stage. */
export const FRONT_DISTANCE_SCALE = 0.75;
/** Where the overview camera stands, per unit of distance: higher, from the front right. */
export const OVERVIEW_CAMERA_OFFSET = { x: 0.22, y: 0.62, z: 0.86 } as const;

/**
 * Fit to View in front of the lot (the dashboard widget, `FRONT_CAMERA_OFFSET`)
 * or from above it (`OVERVIEW_CAMERA_OFFSET`, the overview of an office or
 * retail site, so the building stays behind the lot): the site framed before
 * the facing turns it, then camera and target turned with it, so the camera
 * faces the chargers whatever the facing. `box` is the site box in lot
 * coordinates (sceneBox, not turned).
 */
export function frontCamera(
  box: Box,
  facing: number,
  aspect: number,
  offset: { x: number; y: number; z: number } = FRONT_CAMERA_OFFSET,
): { target: { x: number; y: number; z: number }; position: { x: number; y: number; z: number } } {
  const { target: framed, distance: framedDistance } = fitFrame(box, aspect);
  const front = offset === FRONT_CAMERA_OFFSET;
  const target = front ? { ...framed, y: FRONT_TARGET_Y } : framed;
  // Seen from eye height the depth takes little height, so the lot can come closer.
  const distance = front ? framedDistance * FRONT_DISTANCE_SCALE : framedDistance;
  const c = Math.cos(facing);
  const s = Math.sin(facing);
  // three.js rotation about y: x' = x cos + z sin, z' = -x sin + z cos.
  const turn = (x: number, z: number): { x: number; z: number } => ({
    x: x * c + z * s,
    z: -x * s + z * c,
  });
  const t = turn(target.x, target.z);
  const p = turn(target.x + distance * offset.x, target.z - 0.6 + distance * offset.z);
  return {
    target: { x: t.x, y: target.y, z: t.z },
    position: { x: p.x, y: target.y + distance * offset.y, z: p.z },
  };
}

/** The zoom-out limit: at least MAX_DISTANCE_MIN, and three times the Fit to View distance of a tall stage. */
export function maxZoomDistance(box: Box): number {
  return Math.max(MAX_DISTANCE_MIN, frameDistance(box, 0.5) * 3);
}

/** Fog measured from the camera: clear around the target, gone well before the ground ends. */
export function fogRange(cameraDistance: number): { near: number; far: number } {
  return { near: cameraDistance * 1.6, far: cameraDistance * 4.5 };
}

/** Vertical field of view of the camera, in degrees. */
export const CAMERA_FOV = 35;

/**
 * The lowest the camera may orbit, as the polar angle from straight down, in
 * radians: 88 degrees, just above horizontal, so the camera can tilt down to
 * an eye-level view across the lot (the Layout tab, full screen and the
 * dashboard card alike). The top of the view then shows the haze above the
 * horizon (the fog and the background are the same color, so the ground
 * fades into it). MIN_CAMERA_HEIGHT keeps the camera above the ground.
 */
export const MAX_POLAR_ANGLE = (88 * Math.PI) / 180;

/** The lowest the camera may stand above the ground, in meters: eye height. */
export const MIN_CAMERA_HEIGHT = 1.6;

/**
 * The camera height after an orbit, zoom or pan: never below eye height, so a
 * low orbit or a zoom close to the ground never goes under the paving.
 */
export function clampCameraHeight(y: number): number {
  return Number.isFinite(y) ? Math.max(MIN_CAMERA_HEIGHT, y) : MIN_CAMERA_HEIGHT;
}

/** Where the camera may look: the site box plus PAN_MARGIN of grass. */
export function panBox(box: Box): Box {
  return {
    minX: box.minX - PAN_MARGIN,
    maxX: box.maxX + PAN_MARGIN,
    minZ: box.minZ - PAN_MARGIN,
    maxZ: box.maxZ + PAN_MARGIN,
  };
}

export function clampTarget(x: number, z: number, pan: Box): Point {
  return {
    x: Math.min(pan.maxX, Math.max(pan.minX, x)),
    z: Math.min(pan.maxZ, Math.max(pan.minZ, z)),
  };
}

/**
 * The grass ground: wherever the camera looks inside `pan`, it reaches past
 * the fog at the zoom-out limit of `frame`, so it fills the view to every edge.
 */
export function groundBox(frame: Box, pan: Box): Box {
  const distance = maxZoomDistance(frame);
  const reach = distance + fogRange(distance).far + 50;
  return {
    minX: pan.minX - reach,
    maxX: pan.maxX + reach,
    minZ: pan.minZ - reach,
    maxZ: pan.maxZ + reach,
  };
}

/** What stands in a station's spot besides the charger: physical things only. */
export type StationProp = 'car' | 'cone' | null;

/**
 * The prop of a spot: a car on a cable while charging or while any connector
 * is plugged in (a fault, a suspended or finished session: the car stays until
 * it is unplugged), else a traffic cone in maintenance (crews put cones out),
 * nothing otherwise. A reservation has no physical sign: it shows as a
 * virtual sign (`virtualSignOf`).
 */
export function stationProp(state: StationDisplayState, pluggedIn = false): StationProp {
  if (pluggedIn) return 'car';
  switch (state) {
    case 'charging':
    case 'ev_connected':
      return 'car';
    case 'maintenance':
      return 'cone';
    default:
      return null;
  }
}

/**
 * A virtual status sign: a translucent overlay floating over the spot, not a
 * physical sign (physical signs follow the MUTCD), for a station reserved now
 * or in an active maintenance window.
 */
export type VirtualSign = 'reserved' | 'maintenance';

/** How opaque a virtual sign is drawn (translucent, so it reads as an overlay; the legend swatch too). */
export const VIRTUAL_SIGN_OPACITY = 0.58;

/** The virtual sign of a station state, or null. */
export function virtualSignOf(state: StationDisplayState): VirtualSign | null {
  return state === 'reserved' || state === 'maintenance' ? state : null;
}

/**
 * The size of a logo on a back panel: as large as fits inside the panel less
 * the padding on every side, keeping the logo's aspect (never stretched).
 */
export function logoFit(
  panel: { width: number; height: number },
  image: { width: number; height: number },
  padding: number,
): { width: number; height: number } {
  const w = Math.max(0, panel.width - 2 * padding);
  const h = Math.max(0, panel.height - 2 * padding);
  if (image.width <= 0 || image.height <= 0 || w === 0 || h === 0) return { width: 0, height: 0 };
  const scale = Math.min(w / image.width, h / image.height);
  return { width: image.width * scale, height: image.height * scale };
}

/** Every charger model the 3D view builds: the standard DC dispenser, AC pedestal and wall box, and the large models of depots and custom sites. */
export type ChargerLogoModel =
  | 'dc'
  | 'satellite'
  | 'ac'
  | 'ac_socket'
  | 'truck_mcs'
  | 'bus_dispenser'
  | 'pantograph_down'
  | 'pantograph_up';

/**
 * Where a charger model carries the company logo, as manufacturers brand
 * their units: on the back of a dispenser, pedestal or cabinet (the face
 * without the screen, connectors or card reader; a dual-port AC pedestal has
 * both ports on its front), and on the front of a wall box below its face
 * plate (its back is on the wall). A plain plate of `width` by `height` m,
 * centered at `x`, `y` and `z`: in the station frame for `dc`, `ac` and
 * `wall` (`wall`: from the wall box offset), from the cabinet center for the
 * large models (the truck MCS dispenser of each lane, the bus dispenser, the
 * pantograph control module, beside the steel pole that stands behind it).
 * `facing` is the side the logo shows on (-1 back, +1 front): the front for a
 * wall box and the pantograph control module (both backs are covered).
 */
export interface LogoPanelSpec {
  width: number;
  height: number;
  x: number;
  y: number;
  z: number;
  facing: -1 | 1;
  /** A side face: the panel turned this far about y (radians) around the model center the scene passes. */
  turn?: number;
}

export const CHARGER_LOGO_PANELS: Readonly<Record<ChargerLogoModel, LogoPanelSpec>> = {
  // Every plate stands on the flat part of its face with at least 2 cm left on
  // each side (they once ran onto the rounded edges).
  // The DC dispenser back (DC_DISPENSER: 732 mm wide, its flat back 692 mm
  // between the 20 mm rounded edges): a plate in its upper part, inside the
  // back door seam.
  dc: { width: 0.52, height: 0.4, x: 0, y: 1.6, z: -0.382, facing: -1 },
  // The slim dispenser of a split system (`SPLIT_SATELLITE`): the logo area of its back,
  // above the service door, in its own frame.
  satellite: { width: 0.18, height: 0.24, x: 0, y: 1.1, z: -0.16, facing: -1 },
  // The pedestal head's flat back (CHARGER_LOGO_FACES.ac, the head 346 mm
  // wide): 0.2 of its 0.287 m flat width, so the plate never reaches the rounded corners.
  ac: { width: 0.2, height: 0.24, x: 0, y: 1.3, z: -0.1285, facing: -1 },
  // The socket pedestal's flat back (CHARGER_LOGO_FACES.ac_socket, 353 mm wide):
  // the AC plate in its upper part, under the rounded top.
  ac_socket: { width: 0.2, height: 0.24, x: 0, y: 1.2, z: -0.111, facing: -1 },
  // The MCS dispenser back (0.62 m flat), upper part, clear of the island bollards.
  truck_mcs: { width: 0.52, height: 0.4, x: 0, y: 1.8, z: -0.22, facing: -1 },
  // The bus dispenser back beside its cable mast (x -0.09 to 0.09 m), inside the 0.74 m flat face.
  bus_dispenser: { width: 0.26, height: 0.26, x: 0.22, y: 1.6, z: -0.36, facing: -1 },
  // The pantograph control module: its front keeps only the
  // screen, card reader and status light, so the plate goes on its side facing the bay
  // entrance (-x, the gate end of the yard), in the module's own frame (`PANTOGRAPH_POLE_LOGO`, a test keeps the two equal).
  pantograph_down: {
    width: 0.37,
    height: 0.37,
    x: 0,
    y: 1.45,
    z: 0.506,
    facing: 1,
    turn: -Math.PI / 2,
  },
  pantograph_up: {
    width: 0.37,
    height: 0.37,
    x: 0,
    y: 1.45,
    z: 0.506,
    facing: 1,
    turn: -Math.PI / 2,
  },
};

/**
 * The face each charger model's logo panel stands on, as the scene builds the
 * model (`site-layout-scene.ts`): `width` across the whole face (rounded
 * corners and the 15 mm bevel included), `flatWidth` its flat part, `minY`
 * to `maxY` its height, `z` its plane, in the frame of CHARGER_LOGO_PANELS.
 * The AC pedestal head is `AC_PEDESTAL.head` (site-layout-model-ac-pedestal.ts) from 0.9 m;
 * the DC dispenser body `DC_DISPENSER` (site-layout-model-dc-dispenser.ts) from 0.08 m;
 * the large models' cabinets `cabinet()` (corner 0.08) from 0.12 m; a wall
 * box's logo plate hangs on the wall under the box. A test keeps every panel
 * inside its face.
 */
export const CHARGER_LOGO_FACES: Readonly<
  Record<
    ChargerLogoModel,
    { width: number; flatWidth: number; minY: number; maxY: number; z: number }
  >
> = {
  dc: { width: 0.732, flatWidth: 0.692, minY: 0.08, maxY: 2.03, z: -0.374 },
  // `SPLIT_SATELLITE`: 0.04 m rounded edges, the logo area above the door (its lock ends at 0.83 m), under the cap.
  satellite: { width: 0.3, flatWidth: 0.22, minY: 0.91, maxY: 1.67, z: -0.154 },
  ac: { width: 0.346, flatWidth: 0.286, minY: 0.9, maxY: 1.47, z: -0.1225 },
  // The socket pedestal body (`AC_SOCKET_PEDESTAL`, 0.03 m rounded edges) from its foot to its back top.
  ac_socket: { width: 0.353, flatWidth: 0.293, minY: 0.04, maxY: 1.43, z: -0.105 },
  truck_mcs: { width: 0.81, flatWidth: 0.62, minY: 0.105, maxY: 2.335, z: -0.225 },
  bus_dispenser: { width: 0.93, flatWidth: 0.74, minY: 0.105, maxY: 2.435, z: -0.365 },
  // The side of the control module (`PANTOGRAPH_POLE.module`: 0.477 m deep, its
  // 0.03 m rounded edges leave 0.417 m flat; up to 2.05 m) above its louvers (to 0.84 m).
  pantograph_down: { width: 0.477, flatWidth: 0.417, minY: 0.86, maxY: 2.02, z: 0.5 },
  pantograph_up: { width: 0.477, flatWidth: 0.417, minY: 0.86, maxY: 2.02, z: 0.5 },
};

// Custom sites: no lot, street or building. Every station stands at its free
// position (@evtivity/lib/site-layout FreePlacement) with its own spots on a
// paved apron; the framing takes in the spots of every station.

/** The box around a set of points, with a border (null without points). */
export function pointsBox(points: readonly Point[], border = 2): Box | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  return { minX: minX - border, maxX: maxX + border, minZ: minZ - border, maxZ: maxZ + border };
}

/** The ground of a custom site: the spots of every station and every point outside them. */
export function customSceneBox(
  stations: ReadonlyArray<{ placement: FreePlacement; spots: number }>,
  points: readonly Point[],
): Box {
  const corners = stations.flatMap((s) => freeFootprint(s.placement, s.spots));
  return pointsBox([...corners, ...points]) ?? { minX: -10, maxX: 10, minZ: -10, maxZ: 10 };
}

/** The back of a station at a free position (where its load management link ends). */
export function freeBackPoint(p: FreePlacement): Point {
  return freeToSite(p, 0, -STATION_BACK_OFFSET);
}

/** How near two stations' points must be on an axis to draw an alignment guide, in meters. */
export const GUIDE_TOLERANCE_M = 0.05;

export interface AlignmentGuide {
  /** `x`: the stations share an x (a line along z); `z`: they share a z. */
  axis: 'x' | 'z';
  from: Point;
  to: Point;
}

/**
 * The alignment guides of a station being moved: a line to each other
 * station whose charger point shares its x or its z (within
 * GUIDE_TOLERANCE_M), at most one per axis (the nearest).
 */
export function alignmentGuides(moving: Point, others: readonly Point[]): AlignmentGuide[] {
  const guides: AlignmentGuide[] = [];
  for (const axis of ['x', 'z'] as const) {
    let best: Point | null = null;
    let bestDistance = Infinity;
    for (const o of others) {
      if (Math.abs(o[axis] - moving[axis]) > GUIDE_TOLERANCE_M) continue;
      const d = Math.hypot(o.x - moving.x, o.z - moving.z);
      if (d > 0.01 && d < bestDistance) {
        best = o;
        bestDistance = d;
      }
    }
    if (best != null) guides.push({ axis, from: best, to: moving });
  }
  return guides;
}

/**
 * Fit to View on a narrow stage (a phone) for a wide site: the window of
 * `windowM` meters along the site's long axis that holds the most stations,
 * over the full depth, so the stations stay readable; the full site is one
 * zoom (or a second Fit to View) away. Returns `box` unchanged on a wide
 * stage, a site that is not wide, or one already narrower than the window.
 */
export const NARROW_STAGE_PX = 640;
export const DENSE_WINDOW_M = 24;
export function denseFrameBox(
  box: Box,
  stations: readonly Point[],
  stageWidthPx: number,
  windowM: number = DENSE_WINDOW_M,
): Box {
  if (stageWidthPx >= NARROW_STAGE_PX || stations.length === 0) return box;
  const width = box.maxX - box.minX;
  const depth = box.maxZ - box.minZ;
  const alongX = width >= depth;
  const long = alongX ? width : depth;
  if (long <= windowM * 1.25 || long < (alongX ? depth : width) * 1.5) return box;
  const coord = (p: Point): number => (alongX ? p.x : p.z);
  const sorted = [...stations].map(coord).sort((a, b) => a - b);
  let bestStart = sorted[0] ?? 0;
  let bestCount = 0;
  let j = 0;
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i] ?? 0;
    while (j < sorted.length && (sorted[j] ?? 0) <= start + windowM) j++;
    if (j - i > bestCount) {
      bestCount = j - i;
      bestStart = start;
    }
  }
  // Center the window on the stations it holds.
  const inWindow = sorted.filter((v) => v >= bestStart && v <= bestStart + windowM);
  const mid = ((inWindow[0] ?? bestStart) + (inWindow.at(-1) ?? bestStart)) / 2;
  const lo = Math.max(alongX ? box.minX : box.minZ, mid - windowM / 2);
  const hi = Math.min(alongX ? box.maxX : box.maxZ, lo + windowM);
  return alongX ? { ...box, minX: lo, maxX: hi } : { ...box, minZ: lo, maxZ: hi };
}

/** The charger screens a message shows on: size in meters and the canvas it is drawn on. */
export const SCREEN_MESSAGE = {
  dc: { width: 0.42, height: 0.32, canvas: { width: 512, height: 390 } },
  // The 7 in 16:9 screen of the all-in-one DC dispenser (ABB Terra 184), its active area.
  dc7in: { width: 0.155, height: 0.087, canvas: { width: 512, height: 288 } },
  ac: { width: 0.13, height: 0.082, canvas: { width: 256, height: 162 } },
  // The 60 by 34 mm display of the AC wall box (`AC_WALL_BOX.display`).
  wallbox: { width: 0.06, height: 0.034, canvas: { width: 256, height: 145 } },
  // The 5.7 in 4:3 display of the AC pedestal (ChargePoint CT4021).
  ac57in: { width: 0.116, height: 0.087, canvas: { width: 256, height: 192 } },
  // The 95 by 54 mm display of a card reader with a screen (`SCREEN_READER.screen`)
  // at the scene scale of the reader models (`READER_SCENE_SCALE`, 1.5).
  reader: { width: 0.1425, height: 0.081, canvas: { width: 256, height: 146 } },
} as const;

/** How far above its mount point the reader's card interface sits (the model scaled 1.5), in meters. */
export const READER_INTERFACE_ABOVE_MOUNT_M = 0.045;

/**
 * The reach range a reader's interface keeps, in meters above the surface in
 * front of it (`RegionProfile.readerReachM`: US 15 to 48 in, Germany and the
 * EU 0.85 to 1.05 m at the element centre).
 */
export interface ReaderReach {
  min: number;
  max: number;
}

/** Where a reader mounts on its charger and which way it faces: turned `turnY` about y from +z. */
export interface ReaderMountPoint {
  x: number;
  y: number;
  z: number;
  turnY: number;
}

/**
 * A card reader of an AC wall box mounts on the facade above the box,
 * clear of the J hooks and cable turns beside it
 * (`WALL_BOX_HOOK`: from 0.31 m right of a one-port box's center, from
 * 0.435 m either side of a two-port box) and of its signs (a one-port box's
 * beside it at x -0.75, a two-port box's over it from 1.5 m,
 * `DUAL_WALL_SIGN`). Derived: the bracket at 1.14 m puts the reader's bottom
 * (0.021 m under the mount at the scene scale) 0.03 m over the box's
 * mounting plate top (0.68 + 0.4 + 0.01 m = 1.09 m) and its card interface
 * 1.185 m up, within the 48 in (1.219 m) high reach of the 2010 ADA
 * Standards 308.2 and 308.3; it stands 0.0975 m off the wall at the scene
 * scale (bracket standoff 0.025 m plus the 0.04 m screen reader, times 1.5),
 * within the 4 in of 307.2. A connector's reader on a two-port box sits over
 * its own dock (`AC_WALL_BOX.dual.dockX`, 0.125 m); a second station-wide
 * reader one reader width (0.198 m scaled) plus a 0.022 m gap to the left.
 */
export const WALL_READER = { mountY: 1.14, portX: 0.125, pitchM: 0.22 } as const;

/**
 * The reader layout of a reach range too narrow for the US positions
 * (Germany and the EU: 0.85 to 1.05 m at the element centre, CIAG
 * Leitfaden barrierefreie Ladeinfrastruktur 1.0 5.1.1.1; DIN SPEC 91504 850
 * to 1050 mm in the 2025 Commission guideline, Table 3). Derived from the
 * screen reader at the scene scale (132 x 88 mm times 1.5: 0.099 m half
 * wide, its body 0.066 m above and below its interface, the chip slot lip
 * 0.012 m under it):
 * - DC dispenser: every reader in one row, its interface `dcAboveMinM` over
 *   the low end (0.87 m), `dcPitchM` apart (one reader width plus 0.017 m),
 *   connector readers at their side, under the RFID pad that moves to 0.01
 *   m under the high end (`dcRfidPad`), its bottom 0.048 m over the row.
 * - Wall box: beside the box at the middle of the range above the sidewalk
 *   (the box's front leaves no room above it within reach): left of a
 *   one-port box (its coil hangs right), `wallGapM` clear of the box's
 *   mounting plate (half wide 0.125 m); outside the cable turns of a
 *   two-port box (hook 0.585 m out, turns 0.15 m round it), each connector's
 *   on its side.
 * - Socket pedestal: on a side wall, centered in its depth (0.21 m, the
 *   reader 0.198 m across), its interface at the middle of the range: the
 *   front holds the sockets, their labels, the RFID pads, the lenses and the
 *   screen. A connector's reader on its port's side, station-wide readers
 *   right then left.
 */
export const NARROW_READER = {
  readerHalfWidthM: 0.099,
  dcAboveMinM: 0.02,
  dcPitchM: 0.215,
  wallGapM: 0.02,
  wallOnePortX: 0.125 + 0.02 + 0.099,
  wallTwoPortX: 0.585 + 0.15 + 0.02 + 0.099,
  socketWallX: 0.353 / 2,
} as const;

/** Where the DC dispenser's US readers put their interfaces (connector and station-wide). */
const DC_US_INTERFACES = [0.92, 0.72].map((y) => y + READER_INTERFACE_ABOVE_MOUNT_M);

function within(reach: ReaderReach, y: number): boolean {
  return y >= reach.min - 1e-9 && y <= reach.max + 1e-9;
}

/**
 * Where a card reader mounts on its charger, in the charger's own frame: the
 * point on the host surface its bracket stands on (the reader models stand
 * off it themselves) and its turn. On the front of a DC dispenser
 * (integrated, as dispensers of the class offer it), a connector's reader
 * under its side of the screen and a station-wide one in the middle below;
 * on the front of an AC pedestal's column (0.233 m wide, so its readers
 * stack, the first EVSE's below the second's); on the facade above an AC
 * wall box (`WALL_READER`); on a side wall of a socket pedestal. Every card
 * interface stays within `reach` (the region profile's `readerReachM`,
 * measured from `floorM`, the sidewalk in front of a wall box): where the
 * US positions leave it, `NARROW_READER`. A tethered AC pedestal keeps its
 * US positions (no German or EU site draws one off the curb).
 */
export function readerMount(
  kind: 'dc' | 'ac' | 'ac-socket',
  wall: boolean,
  side: -1 | 0 | 1,
  index: number,
  wallOffset: number,
  wallPorts: 1 | 2,
  count: number,
  reach: ReaderReach,
  floorM = 0,
): ReaderMountPoint {
  const n = NARROW_READER;
  const mid = (reach.min + reach.max) / 2 - READER_INTERFACE_ABOVE_MOUNT_M;
  if (kind === 'dc') {
    // The DC dispenser front fascia: 10 mm proud of the 0.34 m front (`DC_DISPENSER`).
    if (DC_US_INTERFACES.every((y) => within(reach, y))) {
      return {
        x: side === 0 ? -index * 0.16 : side * 0.17,
        y: side === 0 ? 0.72 : 0.92,
        z: 0.35,
        turnY: 0,
      };
    }
    const x = side !== 0 ? side * n.dcPitchM : (index - (count - 1) / 2) * n.dcPitchM;
    return {
      x,
      y: reach.min + n.dcAboveMinM - READER_INTERFACE_ABOVE_MOUNT_M,
      z: 0.35,
      turnY: 0,
    };
  }
  if (kind === 'ac-socket') {
    const wallSide = side !== 0 ? side : index % 2 === 0 ? 1 : -1;
    return { x: wallSide * n.socketWallX, y: mid, z: 0, turnY: (wallSide * Math.PI) / 2 };
  }
  if (wall) {
    if (within(reach, WALL_READER.mountY + READER_INTERFACE_ABOVE_MOUNT_M - floorM)) {
      // Over the box: a connector's reader over its own dock of a two-port box;
      // station-wide readers centered over a two-port box (its coils on both
      // sides), from the middle to the left over a one-port box (its coil right).
      const x =
        side !== 0 && wallPorts === 2
          ? side * WALL_READER.portX
          : wallPorts === 2
            ? (index - (count - 1) / 2) * WALL_READER.pitchM
            : -index * WALL_READER.pitchM;
      return { x, y: WALL_READER.mountY, z: wallOffset, turnY: 0 };
    }
    // Beside the box (`NARROW_READER`).
    const x =
      wallPorts === 1
        ? -n.wallOnePortX - index * WALL_READER.pitchM
        : side !== 0
          ? side * n.wallTwoPortX
          : (index % 2 === 0 ? 1 : -1) *
            (n.wallTwoPortX + Math.floor(index / 2) * WALL_READER.pitchM);
    return { x, y: floorM + mid, z: wallOffset, turnY: 0 };
  }
  // The AC pedestal column front (`AC_PEDESTAL.post`: 0.18 m deep).
  return {
    x: side === 0 ? -index * 0.16 : 0,
    y: side === -1 ? 0.62 : side === 1 ? 0.94 : 0.78,
    z: 0.09,
    turnY: 0,
  };
}

/** One holstered cable of a dispenser: the side it hangs on (-1 left, 1 right) and how far back from the front holsters, in meters. */
export interface DispenserHolster {
  side: -1 | 1;
  backM: number;
}

/**
 * The holsters of a dispenser with `cables` connectors (one holstered cable
 * per connector; a multi-standard dispenser such as the ABB Terra 54 CJG has
 * CCS, CHAdeMO and an AC Type 2 cable): left, right, then a second pair 0.25
 * m behind them at the same height (`HOLSTER_PITCH_M`), at most four. At least one.
 */
export function dispenserHolsters(cables: number): DispenserHolster[] {
  const n = Math.max(1, Math.min(4, Math.round(cables)));
  return Array.from({ length: n }, (_, k) => ({
    side: k % 2 === 0 ? -1 : 1,
    backM: k >= 2 ? 0.25 : 0,
  }));
}
