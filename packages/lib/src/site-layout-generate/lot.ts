// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The generated lot of a site: its rows, spots, building and depot yard in meters. Pure.

import { siteDimensions, type SiteRegion } from '../site-region.js';
import {
  ACCESSIBLE_SPACE,
  CHARGER_BEHIND_STALL_HEAD_M,
  STANDARD_DIMENSIONS,
  chargerMountingOf,
  depotLayout,
  depotSlotPlacement,
  layoutFacingOf,
  layoutRowLengths,
  parkingChargerOnIsland,
  parkingChargerZ,
  parkingChargersAtBack,
  parkingHeadStrip,
  parkingRowGap,
  parkingRowZ,
  siteTypeOf,
  type ChargerMounting,
  type DepotLayout,
  type FreePlacement,
  type LayoutBay,
  type LayoutShape,
  type SiteDimensions,
  type SiteType,
} from '../site-layout.js';

/** How far into its spot a station stands, from the front edge, in meters. */
export const BAY_STATION_Z = 0.9;

/** The width of the curb strip around the lot and along a street, in meters. */
export const CURB_M = 0.3;

/** A sidewalk: between the front curb and the building of an office or retail site, and along each side of a street, in meters. */
export const SIDEWALK_M = 2.4;

/** How far behind the curb a curbside charger post stands, on the sidewalk, in meters. */
export const CURB_POST_BACK_M = 0.45;

/** How far from the front end of its parallel spot a curbside charger post stands, in meters. */
export const CURB_POST_IN_M = 0.6;

/**
 * The real dimensions a lot is drawn with: the stall, aisle and parallel
 * stall (`SiteDimensions`) and the accessible charging space, its vehicle
 * width and the marked movement area (access aisle) beside it. Each site
 * region has its own (`lotDimensions` of `regions/index.ts`, from the region
 * profile); without one the lot takes the US values (`US_LOT_DIMENSIONS`).
 */
export interface LotDimensions extends SiteDimensions {
  /** The vehicle space of the accessible charging space, across the row. */
  readonly accessibleWidthM: number;
  /** The marked movement area (access aisle) beside it. */
  readonly accessibleAisleM: number;
  /** Whether AC stalls get wheel stops; without them the car stops at the curb (`RegionProfile.wheelStops`). */
  readonly wheelStops: boolean;
  /** Whether DC dispensers stand behind the stall head line like AC pedestals (`RegionProfile.dcPosition`). */
  readonly dcBehindStallHead: boolean;
}

/**
 * The US lot (`STANDARD_DIMENSIONS`; the accessible space is its two spots,
 * the 60 in access aisle of `ACCESSIBLE_SPACE` and the vehicle space the rest).
 */
export const US_LOT_DIMENSIONS: LotDimensions = {
  ...STANDARD_DIMENSIONS,
  accessibleWidthM: 2 * STANDARD_DIMENSIONS.spotWidthM - ACCESSIBLE_SPACE.aisleWidthM,
  accessibleAisleM: ACCESSIBLE_SPACE.aisleWidthM,
  wheelStops: true,
  dcBehindStallHead: false,
};

/** A German lot: the accessible space of `regions/de/profile.ts`, no wheel stops, DC chargers behind the stall head. */
const GERMAN_LOT = {
  accessibleWidthM: 3.65,
  accessibleAisleM: 1.5,
  wheelStops: false,
  dcBehindStallHead: true,
} as const;

/**
 * The real dimensions a lot of the region is drawn with (`lotOf`): the stall,
 * aisle and parallel stall of `siteDimensions` plus the accessible space, the
 * wheel stops and the DC dispenser position. The other EU countries draw as
 * Germany. The region profiles of the 3D view read these values.
 */
export function lotDimensions(region: SiteRegion): LotDimensions {
  return region === 'us' ? US_LOT_DIMENSIONS : { ...siteDimensions(region), ...GERMAN_LOT };
}

export interface Lot {
  siteType: SiteType;
  /** The real dimensions the lot is drawn with (its site region's). */
  dims: LotDimensions;
  /** Spots in each row (`layoutRowLengths`): a street has the left curb (row 0) and the right curb (row 1). */
  rowLengths: readonly number[];
  /** Spots in the longest row. */
  cols: number;
  /** Rows of spots. */
  rows: number;
  /** Spot width along the rows (a parallel spot: its length along the curb), in meters. */
  spotW: number;
  /** Spot depth across the rows (a parallel spot: the parking lane), in meters. */
  spotD: number;
  /** The drive aisle after a row (a street: its travel lanes), in meters. */
  lane: number;
  /** Spot depth plus lane: the distance between two rows. */
  pitch: number;
  /** The paved area: the lot, the row and its aisle, or the street from curb to curb. */
  width: number;
  depth: number;
  /** The facing as a rotation about the vertical axis, in radians (clockwise from above). */
  facing: number;
  /** Office or retail: wall boxes on the facade or posts at the spots. */
  mounting: ChargerMounting;
  /** Depot: the yard, its bays, lanes and roads (null on the other site types). */
  depot: DepotLayout | null;
}

/** The layout shape of a depot lot (its bus bays and truck lanes are its row lengths). */
function depotShape(lot: Lot): LayoutShape {
  return {
    siteType: 'depot',
    spotsPerRow: 1,
    rows: 1,
    facingDeg: 0,
    busBays: lot.rowLengths[0] ?? 0,
    truckLanes: lot.rowLengths[1] ?? 0,
  };
}

/** Where the station of a depot slot stands and its spot type (`depotSlotPlacement`). */
export function depotStationPlacement(bay: LayoutBay, lot: Lot): FreePlacement {
  return depotSlotPlacement(bay, depotShape(lot));
}

/**
 * The geometry of a site's layout in real dimensions (`dims`, the site
 * region's; the US `STANDARD_DIMENSIONS` by default): a parking lot of `rows`
 * rows with a drive aisle between each two; an office or retail site's one
 * row along the building, with the drive aisle in front of it; a street of
 * two parallel parking lanes (the left and right curb) around two travel
 * lanes. The stored positions stay slots, so every region draws the same
 * saved layout.
 */
export function lotOf(
  settings: LayoutShape & { mounting?: ChargerMounting | undefined },
  dims: LotDimensions = US_LOT_DIMENSIONS,
): Lot {
  const d = dims;
  const siteType = siteTypeOf(settings);
  const rowLengths = layoutRowLengths(settings);
  const cols = Math.max(1, ...rowLengths);
  const facing = -(layoutFacingOf(settings) * Math.PI) / 180;
  const mounting = chargerMountingOf(settings);
  if (siteType === 'depot') {
    const depot = depotLayout(settings);
    return {
      siteType,
      dims,
      rowLengths,
      cols,
      rows: rowLengths.length,
      spotW: d.spotWidthM,
      spotD: d.spotDepthM,
      lane: d.laneWidthM,
      pitch: d.spotDepthM + d.laneWidthM,
      width: depot.yard.maxX - depot.yard.minX,
      depth: depot.yard.maxZ - depot.yard.minZ,
      facing,
      mounting,
      depot,
    };
  }
  if (siteType === 'curbside') {
    const spotD = d.parallelSpotWidthM;
    const lane = 2 * d.travelLaneM;
    return {
      siteType,
      dims,
      rowLengths,
      cols,
      rows: rowLengths.length,
      spotW: d.parallelSpotLengthM,
      spotD,
      lane,
      pitch: spotD + lane,
      width: cols * d.parallelSpotLengthM,
      depth: 2 * spotD + lane,
      facing,
      mounting,
      depot: null,
    };
  }
  const rows = rowLengths.length;
  return {
    siteType,
    dims,
    rowLengths,
    cols,
    rows,
    spotW: d.spotWidthM,
    spotD: d.spotDepthM,
    lane: d.laneWidthM,
    pitch: d.spotDepthM + d.laneWidthM,
    width: cols * d.spotWidthM,
    // An office or retail row has its drive aisle in front of it.
    depth:
      siteType === 'office_retail'
        ? d.spotDepthM + d.laneWidthM
        : parkingRowZ(rows - 1, rows, d) + d.spotDepthM,
    facing,
    mounting,
    depot: null,
  };
}

export interface Point {
  x: number;
  z: number;
}

/** Whether a slot is a spot of the layout. */
export function isSpot(bay: LayoutBay, lot: Lot): boolean {
  return bay.row >= 0 && bay.col >= 0 && bay.col < (lot.rowLengths[bay.row] ?? 0);
}

/**
 * Whether the chargers of a row stand at its back edge (larger z) and face
 * the lane before it, instead of standing at its front edge and facing the
 * lane after it. A parking lot pairs its rows around the lanes: every odd
 * row, and an odd last row, is turned. A street turns its right curb (row
 * 1). An office or retail row and a row outside the layout (a station on the
 * grass) are not.
 */
export function chargersAtBack(row: number, lot: Lot): boolean {
  if (lot.siteType === 'curbside') return row === 1;
  if (lot.siteType === 'office_retail' || lot.siteType === 'depot') return false;
  return parkingChargersAtBack(row, lot.rows);
}

/**
 * The front edge of a row across the rows, in lot meters: a parking lot's
 * rows with an aisle between rows facing each other and a center island
 * between rows back to back (`parkingRowZ`); the other types one pitch apart.
 */
export function rowFrontZ(row: number, lot: Lot): number {
  return lot.siteType === 'parking_lot' ? parkingRowZ(row, lot.rows, lot.dims) : lot.pitch * row;
}

/** A stretch between two rows of a parking lot: a drive aisle or a curbed center island. */
export interface RowGap {
  kind: 'aisle' | 'island';
  /** Its front and back edge across the rows, in lot meters. */
  minZ: number;
  maxZ: number;
}

/**
 * The aisles and islands between the rows of a parking lot (none on the other
 * site types). A charger strip at the head of a row (`parkingHeadStrip`) is an
 * island of its own before the aisle.
 */
export function parkingRowGaps(lot: Lot): RowGap[] {
  if (lot.siteType !== 'parking_lot') return [];
  const gaps: RowGap[] = [];
  for (let r = 0; r + 1 < lot.rows; r++) {
    let minZ = parkingRowZ(r, lot.rows, lot.dims) + lot.spotD;
    if (parkingHeadStrip(r, lot.rows)) {
      const strip = lot.dims.islandWidthM;
      gaps.push({ kind: 'island', minZ, maxZ: minZ + strip });
      minZ += strip;
    }
    gaps.push({
      kind: parkingRowGap(r, lot.rows),
      minZ,
      maxZ: parkingRowZ(r + 1, lot.rows, lot.dims),
    });
  }
  return gaps;
}

/** Whether the chargers of a row stand on a parking lot's center island. */
export function chargerOnIsland(bay: LayoutBay, lot: Lot): boolean {
  return (
    lot.siteType === 'parking_lot' && isSpot(bay, lot) && parkingChargerOnIsland(bay.row, lot.rows)
  );
}

/**
 * The turn of a station in a spot about the vertical axis, in radians: 0 when
 * its front (screen, connectors, the bay with its car) faces +z, a half turn
 * for a row whose chargers stand at its back edge.
 */
export function bayTurn(bay: LayoutBay, lot: Lot): number {
  return chargersAtBack(bay.row, lot) ? Math.PI : 0;
}

/**
 * Where a station in a spot stands, in lot coordinates. A parking lot or an
 * office or retail row: at the curb side of its row. A street: on the
 * sidewalk behind the curb, near the front end of its parallel spot (the left
 * curb faces +z, the right curb is turned). A slot outside the layout stands
 * on the grass past it.
 */
export function bayToWorld(bay: LayoutBay, lot: Lot): Point {
  if (lot.siteType === 'depot') {
    const p = depotStationPlacement(bay, lot);
    return { x: p.x, z: p.z };
  }
  if (lot.siteType === 'curbside') {
    if (bay.row === 0)
      return { x: lot.spotW * bay.col + CURB_POST_IN_M, z: -(CURB_M + CURB_POST_BACK_M) };
    if (bay.row === 1) {
      return {
        x: lot.spotW * (bay.col + 1) - CURB_POST_IN_M,
        z: lot.depth + CURB_M + CURB_POST_BACK_M,
      };
    }
    return {
      x: lot.spotW * (bay.col + 0.5),
      z: lot.depth + CURB_M + SIDEWALK_M + 3 + (bay.row - 2) * 4,
    };
  }
  const x = lot.spotW * (bay.col + 0.5);
  // A parking lot charger stands on the center island of rows back to back.
  if (lot.siteType === 'parking_lot') {
    return { x, z: parkingChargerZ(bay.row, lot.rows, lot.dims) };
  }
  const intoRow = chargersAtBack(bay.row, lot) ? lot.spotD - BAY_STATION_Z : BAY_STATION_Z;
  return { x, z: lot.pitch * bay.row + intoRow };
}

/** The ground of a spot, in lot coordinates: a perpendicular spot of a row, or a parallel spot of a parking lane. */
export function spotRect(bay: LayoutBay, lot: Lot): Box {
  if (lot.depot != null) {
    const r = bay.row === 0 ? lot.depot.bays[bay.col] : lot.depot.lanes[bay.col];
    if (r != null) return { ...r };
  }
  const minX = lot.spotW * bay.col;
  const minZ =
    lot.siteType === 'curbside'
      ? bay.row === 0
        ? 0
        : lot.depth - lot.spotD
      : rowFrontZ(bay.row, lot);
  return { minX, maxX: minX + lot.spotW, minZ, maxZ: minZ + lot.spotD };
}

/** The building front (facade) of an office or retail site, in lot z: past the curb and sidewalk. */
export const FACADE_Z = -(CURB_M + SIDEWALK_M);

/** Depth and height of the building, in meters. */
export const BUILDING_DEPTH_M = 16;

export const BUILDING_HEIGHT_M = 8;

/** Building past the right end of the row (the entrance stands there), in meters. */
export const BUILDING_RIGHT_M = 9;

/** Building past the left end of the row, in meters. */
export const BUILDING_LEFT_M = 6;

/**
 * Whether a station is a wall box on the building facade: an AC charger in
 * the row of an office or retail site that mounts its chargers on the wall.
 * DC chargers, stall posts, stations off the row and every other site type
 * stand at the curb.
 */
export function wallMounted(bay: LayoutBay, lot: Lot, kind: 'ac' | 'dc'): boolean {
  return (
    lot.siteType === 'office_retail' &&
    lot.mounting === 'wall' &&
    kind === 'ac' &&
    bay.row === 0 &&
    isSpot(bay, lot)
  );
}

/**
 * Whether a station that would stand in the head of its spot stands behind
 * the stall head line instead (`CHARGER_BEHIND_STALL_HEAD_M`): an AC pedestal
 * in a spot of a parking lot row whose charger edge is the lot edge (a Lot
 * Edge row, the first and last row of Islands), behind the curb strip, or of
 * an office or retail row with stall mounting, on the sidewalk (ChargePoint
 * CPF50 site design guide: the station "against the curb between spaces").
 * The stall keeps its full depth and its wheel stop the 2 ft setback from the
 * stall head (`WHEEL_STOP`). A DC dispenser does the same where the lot's
 * region puts it behind the stall head (`LotDimensions.dcBehindStallHead`,
 * Germany and the EU), else it keeps its place in the head of its spot,
 * behind its bollards; a wall box hangs on the facade; an island charger
 * already stands behind its curb, and so does a charger of the next to last
 * row of an odd lot, on the charger strip at its head (`parkingHeadStrip`).
 */
export function chargerBehindStallHead(
  bay: LayoutBay,
  lot: Lot,
  kind: 'ac' | 'dc',
  wall: boolean,
): boolean {
  if (wall || !isSpot(bay, lot)) return false;
  if (kind === 'dc' && !lot.dims.dcBehindStallHead) return false;
  if (lot.siteType === 'office_retail') return true;
  if (lot.siteType !== 'parking_lot' || chargerOnIsland(bay, lot)) return false;
  const front = rowFrontZ(bay.row, lot);
  const head = chargersAtBack(bay.row, lot) ? front + lot.spotD : front;
  return head <= 1e-6 || head >= lot.depth - 1e-6;
}

/**
 * How far behind its spot point (`bayToWorld`) a station stands, in its own
 * z (toward its curb): from `BAY_STATION_Z` into the spot to
 * `CHARGER_BEHIND_STALL_HEAD_M` behind the stall head for a station behind
 * the head (`chargerBehindStallHead`), else 0.
 */
export function stationBackShift(
  bay: LayoutBay,
  lot: Lot,
  kind: 'ac' | 'dc',
  wall: boolean,
): number {
  return chargerBehindStallHead(bay, lot, kind, wall)
    ? BAY_STATION_Z + CHARGER_BEHIND_STALL_HEAD_M
    : 0;
}

/**
 * The building of an office or retail site, in lot coordinates: along the
 * front edge of the row past the sidewalk, wider than the row on both sides
 * (the entrance is on the right part).
 */
export function buildingBox(lot: Lot): Box {
  return {
    minX: -BUILDING_LEFT_M,
    maxX: lot.width + BUILDING_RIGHT_M,
    minZ: FACADE_Z - BUILDING_DEPTH_M,
    maxZ: FACADE_Z,
  };
}

export interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
