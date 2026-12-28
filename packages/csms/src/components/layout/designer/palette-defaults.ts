// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the palette places: its tiles grouped by tab, and each kind's
// standard size and fields, from the cited standards (`model/standards.ts`)
// and today's layout. Lines and areas drop with a default size the handles
// then reshape.

import type { TFunction } from 'i18next';
import { US_LOT_DIMENSIONS, type LotDimensions } from '../site-layout-grid';
import {
  BUILDING_STYLES,
  ROAD_SIGN_FACES,
  BUILDING_FOOTPRINTS,
  CLEAR_HEIGHT,
  DEPOT_FENCE,
  ELEVATOR_CORE,
  GARAGE_GRID,
  BUS_WASH,
  GATEHOUSE,
  MAINTENANCE_BAY,
  gatehouseFootprint,
  GARAGE_RAMP,
  MARKINGS,
  PLANTING_BED,
  SLIDE_GATE,
  SPEED_BUMP,
  STAFF_PARKING,
  STAIR_CORE,
  TRUCK_BAY,
  WALKWAY_M,
  WALL_M,
  type Point,
  type DesignElement,
  type ElementKind,
  type BuildingStyle,
} from '@evtivity/lib/site-layout-design';

/** A bus bay of the depot drawing: 4.3 m wide (the depot's bay pitch) by 13.2 m (its bay lines). */
const BUS_BAY = { widthM: 4.3, depthM: 13.2 };
const FT = 0.3048;
/** An entrance reaches from the lot to the street behind a sidewalk. */
const ENTRANCE_M = 12;

export const PALETTE_TABS = [
  'spaces',
  'ground',
  'structures',
  'depot',
  'landscape',
  'furniture',
  'signs',
] as const;
export type PaletteTab = (typeof PALETTE_TABS)[number];

/** One palette tile: a kind, and for a road sign its face, for a building its type, for a set piece its variant. */
export interface PaletteTile {
  key: string;
  kind: ElementKind;
  face?: (typeof ROAD_SIGN_FACES)[number];
  style?: BuildingStyle;
  /** A depot or landscaping variant of a kind, named by `layoutDesigner.tileVariants.<variant>`. */
  variant?: 'staff_parking_row' | 'chain_link_fence' | 'entrance';
}

const tile = (kind: ElementKind): PaletteTile => ({ key: kind, kind });

const CHAIN_LINK: PaletteTile = {
  key: 'fence:chain_link',
  kind: 'fence',
  variant: 'chain_link_fence',
};
/** A lane across the edge of the lot: the curb opens where it crosses (`openedCurb`). */
const ENTRANCE: PaletteTile = { key: 'lane:entrance', kind: 'lane', variant: 'entrance' };

export const PALETTE: Readonly<Record<PaletteTab, readonly PaletteTile[]>> = {
  spaces: [
    'parking_space',
    'parking_row',
    'accessible_space',
    'pull_through_bay',
    'bus_bay',
    'truck_lane',
    'loading_zone',
  ].map((k) => tile(k as ElementKind)),
  ground: [
    ENTRANCE,
    ...[
      'paved_area',
      'depot_yard',
      'curb_island',
      'planting_area',
      'restricted_area',
      'street',
      'lane',
      'walkway',
      'pedestrian_crossing',
      'speed_bump',
      'stop_line',
      'direction_arrow',
    ].map((k) => tile(k as ElementKind)),
  ],
  structures: [
    ...BUILDING_STYLES.map((style) => ({
      key: `building:${style}`,
      kind: 'building' as const,
      style,
    })),
    ...['wall', 'fence'].map((k) => tile(k as ElementKind)),
    CHAIN_LINK,
    ...['curb', 'pillar', 'ramp', 'stair_core', 'elevator_core', 'charging_canopy', 'obstacle'].map(
      (k) => tile(k as ElementKind),
    ),
  ],
  depot: [
    ...['gatehouse', 'bus_wash_bay', 'maintenance_building'].map((k) => tile(k as ElementKind)),
    { key: 'parking_row:staff', kind: 'parking_row', variant: 'staff_parking_row' },
    CHAIN_LINK,
    tile('sliding_gate'),
  ],
  landscape: ['tree', 'fence', 'planting_area', 'planting_bed', 'pond', 'bench'].map((k) =>
    tile(k as ElementKind),
  ),
  furniture: [
    'bollard',
    'wheel_stop',
    'height_clearance_bar',
    'entry_barrier',
    'lighting_pole',
  ].map((k) => tile(k as ElementKind)),
  signs: [
    tile('ev_sign'),
    tile('wall_sign'),
    ...ROAD_SIGN_FACES.map((face) => ({
      key: `road_sign:${face}`,
      kind: 'road_sign' as const,
      face,
    })),
    tile('label'),
  ],
};

export function paletteTileOf(key: string): PaletteTile | null {
  for (const tab of PALETTE_TABS) {
    const found = PALETTE[tab].find((t) => t.key === key);
    if (found != null) return found;
  }
  return null;
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;
const pt = (x: number, z: number): Point => ({ x: r3(x), z: r3(z) });

function rect(at: Point, widthM: number, depthM: number) {
  return {
    type: 'rect' as const,
    center: pt(at.x, at.z),
    widthM: r3(widthM),
    depthM: r3(depthM),
    angleDeg: 0,
  };
}

function square(at: Point, widthM: number, depthM: number) {
  const hw = widthM / 2;
  const hd = depthM / 2;
  return {
    type: 'polygon' as const,
    points: [
      pt(at.x - hw, at.z - hd),
      pt(at.x + hw, at.z - hd),
      pt(at.x + hw, at.z + hd),
      pt(at.x - hw, at.z + hd),
    ],
  };
}

/** An oval outline of eight points, `w` by `d` meters (a pond drops as one). */
function oval(at: Point, w: number, d: number) {
  return {
    type: 'polygon' as const,
    points: Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return pt(at.x + (Math.cos(a) * w) / 2, at.z + (Math.sin(a) * d) / 2);
    }),
  };
}

function line(at: Point, lengthM: number, widthM: number) {
  return {
    type: 'polyline' as const,
    points: [pt(at.x - lengthM / 2, at.z), pt(at.x + lengthM / 2, at.z)],
    widthM: r3(widthM),
  };
}

const point = (at: Point) => ({ type: 'point' as const, at: pt(at.x, at.z), angleDeg: 0 });

/** A new element of a palette tile centered at floor point `at`, with its standard or default size. */
export function paletteElement(
  t: PaletteTile,
  at: Point,
  id: string,
  labelText: string,
  /** The text a new wall sign carries (in the viewer's language). */
  wallSignText = 'EV CHARGING',
  /**
   * The real dimensions of the site's region (`lotDimensions`): a new stall,
   * row, accessible space and aisle take its sizes (US 2.6 x 5.5 m stalls and
   * a 7.3 m aisle, Germany and the EU 2.65 x 5.20 m and 6.00 m).
   */
  dims: LotDimensions = US_LOT_DIMENSIONS,
): DesignElement {
  const base = { id, kind: t.kind, v: 1 as const };
  const spot = { w: dims.spotWidthM, d: dims.spotDepthM };
  const rampLength = GARAGE_RAMP.storeyRiseM / GARAGE_RAMP.maxSlope + 2 * GARAGE_RAMP.transitionM;
  const g = ((): Record<string, unknown> => {
    switch (t.kind) {
      case 'parking_space':
        return { geometry: rect(at, spot.w, spot.d), stallAngle: 90 };
      case 'parking_row':
        if (t.variant === 'staff_parking_row') {
          return {
            geometry: rect(
              at,
              STAFF_PARKING.spaces * STAFF_PARKING.stallWidthM,
              STAFF_PARKING.stallDepthM,
            ),
            stallAngle: 90,
            spaces: STAFF_PARKING.spaces,
            use: 'staff',
          };
        }
        return {
          geometry: rect(at, 10 * spot.w, spot.d),
          stallAngle: 90,
          spaces: 10,
        };
      case 'accessible_space':
        return {
          geometry: rect(at, dims.accessibleWidthM + dims.accessibleAisleM, spot.d),
          aisleSide: 'right',
        };
      case 'pull_through_bay':
      case 'truck_lane':
        return { geometry: rect(at, TRUCK_BAY.widthM, TRUCK_BAY.lengthM) };
      case 'bus_bay':
        return { geometry: rect(at, BUS_BAY.widthM, BUS_BAY.depthM) };
      case 'loading_zone':
        // A 12 by 35 ft loading space (derived: a box truck's 9.9 m length and its doors).
        return { geometry: rect(at, 12 * FT, 35 * FT) };
      case 'paved_area':
        return { geometry: square(at, 20, 15) };
      case 'depot_yard':
        return { geometry: square(at, 40, 30) };
      case 'curb_island':
        // An 8 ft island along a row of four spaces.
        return { geometry: square(at, 4 * spot.w, 8 * FT) };
      case 'planting_area':
        return { geometry: square(at, 6, 6) };
      case 'planting_bed':
        // A bed of two shrub rows (derived from `PLANTING_BED`: 2 ft inset each side, 4 ft rows).
        return { geometry: square(at, 8, 2 * PLANTING_BED.insetM + 2 * PLANTING_BED.shrubPitchM) };
      case 'pond':
        return { geometry: oval(at, 9, 6) };
      case 'restricted_area':
        return { geometry: square(at, 6, 4) };
      case 'building': {
        const style = t.style ?? 'office';
        const f = BUILDING_FOOTPRINTS[style];
        return {
          geometry: square(at, f.lengthM, f.depthM),
          heightM: r3(f.heightM),
          facadeEdge: 2,
          style,
        };
      }
      case 'street':
        return { geometry: line(at, 40, 9) };
      case 'lane':
        if (t.variant === 'entrance') {
          return {
            geometry: {
              type: 'polyline' as const,
              points: [pt(at.x, at.z - ENTRANCE_M / 2), pt(at.x, at.z + ENTRANCE_M / 2)],
              widthM: r3(dims.laneWidthM),
            },
            oneWay: false,
          };
        }
        return { geometry: line(at, 20, dims.laneWidthM), oneWay: false };
      case 'walkway':
        return { geometry: line(at, 10, WALKWAY_M) };
      case 'wall':
        return { geometry: line(at, 10, WALL_M), heightM: 2.4 };
      case 'fence':
        if (t.variant === 'chain_link_fence') {
          return {
            geometry: line(at, 30, DEPOT_FENCE.terminalPostM),
            heightM: r3(DEPOT_FENCE.fabricM + DEPOT_FENCE.wireM),
            style: 'chain_link',
          };
        }
        // A 6 ft fence.
        return { geometry: line(at, 10, 0.05), heightM: 6 * FT };
      case 'curb':
        // A 6 in curb.
        return { geometry: line(at, 10, 6 * 0.0254) };
      case 'speed_bump':
        return { geometry: line(at, dims.laneWidthM, SPEED_BUMP.lengthM) };
      case 'stop_line':
        return { geometry: line(at, 3.5, MARKINGS.stopLineM) };
      case 'pedestrian_crossing':
        return { geometry: rect(at, MARKINGS.crosswalkM, dims.laneWidthM) };
      case 'ramp':
        return {
          geometry: rect(at, GARAGE_RAMP.laneOneWayM, rampLength),
          riseM: GARAGE_RAMP.storeyRiseM,
        };
      case 'charging_canopy':
        return { geometry: rect(at, 4 * spot.w, spot.d) };
      case 'obstacle':
        return { geometry: rect(at, 1, 1) };
      case 'pillar':
        return { geometry: rect(at, GARAGE_GRID.columnM, GARAGE_GRID.columnM) };
      case 'bus_wash_bay':
        return { geometry: rect(at, BUS_WASH.widthM, BUS_WASH.lengthM) };
      case 'maintenance_building':
        return {
          geometry: rect(
            at,
            2 * MAINTENANCE_BAY.endBayM +
              (MAINTENANCE_BAY.defaultBays - 2) * MAINTENANCE_BAY.centerBayM,
            MAINTENANCE_BAY.lengthM,
          ),
        };
      case 'gatehouse': {
        const f = gatehouseFootprint();
        return { geometry: rect(at, f.widthM, f.lengthM), armM: GATEHOUSE.laneM };
      }
      case 'stair_core':
        return { geometry: rect(at, STAIR_CORE.widthM, STAIR_CORE.depthM) };
      case 'elevator_core':
        return { geometry: rect(at, ELEVATOR_CORE.widthM, ELEVATOR_CORE.depthM) };
      case 'height_clearance_bar':
        // It spans the two one-way ramp lanes it guards.
        return {
          geometry: point(at),
          clearanceM: CLEAR_HEIGHT.carM,
          spanM: 2 * GARAGE_RAMP.laneOneWayM,
        };
      case 'sliding_gate':
        return { geometry: point(at), openingM: r3(SLIDE_GATE.openingM) };
      case 'entry_barrier':
        // The arm closes one one-way lane.
        return { geometry: point(at), armM: GARAGE_RAMP.laneOneWayM };
      case 'road_sign':
        return { geometry: point(at), face: t.face ?? 'one_way' };
      case 'label':
        return { geometry: point(at), text: labelText };
      case 'wall_sign':
        return { geometry: point(at), text: wallSignText };
      case 'bench':
      case 'bollard':
      case 'wheel_stop':
      case 'lighting_pole':
      case 'tree':
      case 'ev_sign':
      case 'direction_arrow':
        return { geometry: point(at) };
    }
  })();
  return { ...base, ...g } as DesignElement;
}

/** The name of a tile. */
export function tileName(tile: PaletteTile, t: TFunction): string {
  if (tile.face != null) return t(`layoutDesigner.signFaces.${tile.face}`);
  if (tile.style != null) return t(`layoutDesigner.buildingStyles.${tile.style}`);
  if (tile.variant != null) return t(`layoutDesigner.tileVariants.${tile.variant}`);
  return t(`layoutDesigner.kinds.${tile.kind}`);
}

/** What tells the tiles of one kind apart on a drawn element: its sign face, its style or its use. */
function marksOf(e: DesignElement): string {
  const { face, style, use } = e as { face?: string; style?: string; use?: string };
  return [e.kind, face, style, use].join('|');
}

/** The tile of each set of marks. The plain tile wins over a variant with the same marks: an entrance is drawn as any lane. */
const TILE_BY_MARKS: ReadonlyMap<string, PaletteTile> = new Map(
  Object.values(PALETTE)
    .flat()
    .sort((a, b) => Number(a.variant == null) - Number(b.variant == null))
    .map((tile) => [marksOf(paletteElement(tile, { x: 0, z: 0 }, 'tile', '')), tile]),
);

/** The tile an element is drawn from, null for one no tile draws. */
export function tileOfElement(e: DesignElement): PaletteTile | null {
  return TILE_BY_MARKS.get(marksOf(e)) ?? null;
}
