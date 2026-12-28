// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The element kinds a designed floor holds (the drawn layout, not the assets:
// stations, units, chargers, transformers and energy assets are placed
// equipment). One stored shape per kind, and one row of facts per kind: its
// geometry type, its layer and whether the palette places it with a fixed shape.

import { z } from 'zod';
import {
  pointGeometry,
  polygonGeometry,
  polylineGeometry,
  rectGeometry,
  type GeometryType,
} from './geometry.js';

/** Stall angles to the aisle with published space and aisle sizes (standards table). */
export const STALL_ANGLES = [90, 60, 45, 30] as const;
export type StallAngle = (typeof STALL_ANGLES)[number];

/** Road sign faces, built as models in Step 2 (MUTCD citations in the standards table). */
export const ROAD_SIGN_FACES = ['entrance', 'exit', 'height_limit', 'one_way', 'reserved'] as const;

/** The building types the palette offers; a building without one draws as before. */
export const BUILDING_STYLES = [
  'office',
  'retail_store',
  'convenience_store',
  'warehouse',
  'apartment_block',
  'ranch_house',
  'two_story_house',
  'garage_house',
  'townhouse_row',
] as const;
export type BuildingStyle = (typeof BUILDING_STYLES)[number];

export const LAYERS = [
  'ground',
  'spaces',
  'markings',
  'structures',
  'furniture',
  'signs',
  'planting',
  'labels',
] as const;
export type Layer = (typeof LAYERS)[number];

/** The most characters of a label and of an item's name. */
export const LABEL_TEXT_MAX = 80;
/** The most characters of the number of a space. */
export const SPACE_NUMBER_MAX = 12;
/** The most characters of a sign's text. */
export const SIGN_TEXT_MAX = 40;

const elementId = z.string().min(1).max(64);
const label = z.string().trim().min(1).max(LABEL_TEXT_MAX);
const spaceNumber = z.string().trim().min(1).max(SPACE_NUMBER_MAX);
const heightM = z.number().positive().max(100);
const stallAngle = z.literal(STALL_ANGLES);

/** Surface materials a wall, floor or structure can wear (its texture and roughness). */
export const SURFACE_MATERIALS = [
  'concrete',
  'brick',
  'stone',
  'stucco',
  'wood',
  'metal',
  'asphalt',
] as const;
export type SurfaceMaterial = (typeof SURFACE_MATERIALS)[number];

/** A surface's own look: its material and a color tint (#rrggbb); absent, the kind's own look. */
const appearance = z.strictObject({
  material: z.enum(SURFACE_MATERIALS).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/)
    .optional(),
});
export type Appearance = z.infer<typeof appearance>;

/** The kinds whose material and color the operator can pick (walls, floors, structures). */
export const SURFACE_KINDS: ReadonlySet<string> = new Set([
  'paved_area',
  'depot_yard',
  'curb_island',
  'ramp',
  'wall',
  'fence',
  'obstacle',
  'pillar',
  'stair_core',
  'elevator_core',
]);

const base = {
  id: elementId,
  v: z.number().int().positive(),
  label: label.optional(),
  appearance: appearance.optional(),
};

function element<K extends string, G extends z.ZodType, F extends z.ZodRawShape>(
  kind: K,
  geometry: G,
  fields: F,
) {
  return z.strictObject({ ...base, kind: z.literal(kind), geometry, ...fields });
}

/** The stored shape of each kind at its current version. No defaults: absence is data. */
export const ELEMENT_SCHEMAS = {
  parking_space: element('parking_space', rectGeometry, {
    stallAngle,
    spaceNumber: spaceNumber.optional(),
  }),
  accessible_space: element('accessible_space', rectGeometry, {
    aisleSide: z.enum(['left', 'right']),
    spaceNumber: spaceNumber.optional(),
  }),
  parking_row: element('parking_row', rectGeometry, {
    stallAngle,
    spaces: z.number().int().min(1).max(200),
    /** A staff row: a wheel stop in each stall and a STAFF PARKING sign at its end. */
    use: z.enum(['staff']).optional(),
  }),
  pull_through_bay: element('pull_through_bay', rectGeometry, {}),
  bus_bay: element('bus_bay', rectGeometry, {}),
  truck_lane: element('truck_lane', rectGeometry, {}),
  paved_area: element('paved_area', polygonGeometry, {}),
  depot_yard: element('depot_yard', polygonGeometry, {}),
  curb_island: element('curb_island', polygonGeometry, {}),
  planting_area: element('planting_area', polygonGeometry, {}),
  /** A garden bed: ground cover and low shrubs inside steel edging. */
  planting_bed: element('planting_bed', polygonGeometry, {}),
  /** A garden pond: water with a shallow planted bench, rocks along its edge. */
  pond: element('pond', polygonGeometry, {}),
  restricted_area: element('restricted_area', polygonGeometry, {}),
  building: element('building', polygonGeometry, {
    heightM,
    /** The outline edge with the facade: from the point of this index to the next. */
    facadeEdge: z.number().int().min(0).optional(),
    style: z.enum(BUILDING_STYLES).optional(),
  }),
  ramp: element('ramp', rectGeometry, {
    /** The rise from the low end (own -z) to the high end, in meters. */
    riseM: z.number().min(-20).max(20),
    toFloorId: elementId.optional(),
  }),
  lane: element('lane', polylineGeometry, { oneWay: z.boolean() }),
  walkway: element('walkway', polylineGeometry, {}),
  street: element('street', polylineGeometry, {}),
  wall: element('wall', polylineGeometry, { heightM }),
  fence: element('fence', polylineGeometry, {
    heightM,
    /** A chain link security fence (the depot fence); absent, the plain fence. */
    style: z.enum(['chain_link']).optional(),
  }),
  curb: element('curb', polylineGeometry, {}),
  speed_bump: element('speed_bump', polylineGeometry, {}),
  stop_line: element('stop_line', polylineGeometry, {}),
  pedestrian_crossing: element('pedestrian_crossing', rectGeometry, {}),
  loading_zone: element('loading_zone', rectGeometry, {}),
  charging_canopy: element('charging_canopy', rectGeometry, {}),
  pillar: element('pillar', rectGeometry, {}),
  /** A drive-through bus wash building with its automatic wash inside. */
  bus_wash_bay: element('bus_wash_bay', rectGeometry, {}),
  /** A bus maintenance building of drive-through bays, one door pair per bay. */
  maintenance_building: element('maintenance_building', rectGeometry, {}),
  /** A guard booth on its curbed island with the entry barrier at the front nose. */
  gatehouse: element('gatehouse', rectGeometry, {
    armM: z.number().positive().max(12),
  }),
  obstacle: element('obstacle', rectGeometry, {}),
  stair_core: element('stair_core', rectGeometry, {}),
  elevator_core: element('elevator_core', rectGeometry, {}),
  bollard: element('bollard', pointGeometry, {}),
  wheel_stop: element('wheel_stop', pointGeometry, {}),
  height_clearance_bar: element('height_clearance_bar', pointGeometry, {
    clearanceM: z.number().positive().max(10),
    spanM: z.number().positive().max(30),
  }),
  /** A cantilever slide gate closed across an opening of the depot fence. */
  sliding_gate: element('sliding_gate', pointGeometry, {
    openingM: z.number().positive().max(15),
  }),
  entry_barrier: element('entry_barrier', pointGeometry, {
    armM: z.number().positive().max(12),
  }),
  lighting_pole: element('lighting_pole', pointGeometry, {}),
  tree: element('tree', pointGeometry, {}),
  bench: element('bench', pointGeometry, {}),
  direction_arrow: element('direction_arrow', pointGeometry, {}),
  ev_sign: element('ev_sign', pointGeometry, {}),
  /** A sign plate fixed on a wall face, its own text on it. */
  wall_sign: element('wall_sign', pointGeometry, {
    text: label,
    /** The plate's bottom above the ground, in meters (lower on a wall too short for 7 ft). */
    mountM: z.number().min(0).max(30).optional(),
  }),
  road_sign: element('road_sign', pointGeometry, {
    face: z.enum(ROAD_SIGN_FACES),
    /** The operator's own legend (absent: the face's standard legend). */
    text: z.string().trim().min(1).max(SIGN_TEXT_MAX).optional(),
  }),
  label: element('label', pointGeometry, { text: label }),
};

export type ElementKind = keyof typeof ELEMENT_SCHEMAS;
export const ELEMENT_KINDS = Object.keys(ELEMENT_SCHEMAS) as ElementKind[];
export type ElementOf<K extends ElementKind> = z.infer<(typeof ELEMENT_SCHEMAS)[K]>;
export type DesignElement = { [K in ElementKind]: ElementOf<K> }[ElementKind];

export interface KindFacts {
  geometry: GeometryType;
  layer: Layer;
  /** Placed from the palette at a clicked point with its standard shape. */
  fixedShape: boolean;
}

const facts = (geometry: GeometryType, layer: Layer, fixedShape: boolean): KindFacts => ({
  geometry,
  layer,
  fixedShape,
});

/** The kind table. */
export const KINDS: Readonly<Record<ElementKind, KindFacts>> = {
  parking_space: facts('rect', 'spaces', true),
  accessible_space: facts('rect', 'spaces', true),
  parking_row: facts('rect', 'spaces', false),
  pull_through_bay: facts('rect', 'spaces', true),
  bus_bay: facts('rect', 'spaces', true),
  truck_lane: facts('rect', 'spaces', true),
  paved_area: facts('polygon', 'ground', false),
  depot_yard: facts('polygon', 'ground', false),
  curb_island: facts('polygon', 'ground', false),
  planting_area: facts('polygon', 'planting', false),
  planting_bed: facts('polygon', 'planting', false),
  pond: facts('polygon', 'planting', false),
  restricted_area: facts('polygon', 'markings', false),
  building: facts('polygon', 'structures', false),
  ramp: facts('rect', 'structures', false),
  lane: facts('polyline', 'ground', false),
  walkway: facts('polyline', 'ground', false),
  street: facts('polyline', 'ground', false),
  wall: facts('polyline', 'structures', false),
  fence: facts('polyline', 'structures', false),
  curb: facts('polyline', 'ground', false),
  speed_bump: facts('polyline', 'markings', false),
  stop_line: facts('polyline', 'markings', false),
  pedestrian_crossing: facts('rect', 'markings', false),
  loading_zone: facts('rect', 'markings', false),
  charging_canopy: facts('rect', 'structures', false),
  pillar: facts('rect', 'structures', true),
  bus_wash_bay: facts('rect', 'structures', false),
  maintenance_building: facts('rect', 'structures', false),
  gatehouse: facts('rect', 'structures', true),
  obstacle: facts('rect', 'structures', false),
  stair_core: facts('rect', 'structures', true),
  elevator_core: facts('rect', 'structures', true),
  bollard: facts('point', 'furniture', true),
  wheel_stop: facts('point', 'furniture', true),
  height_clearance_bar: facts('point', 'furniture', true),
  sliding_gate: facts('point', 'structures', true),
  entry_barrier: facts('point', 'furniture', true),
  lighting_pole: facts('point', 'furniture', true),
  tree: facts('point', 'planting', true),
  bench: facts('point', 'furniture', true),
  direction_arrow: facts('point', 'markings', true),
  ev_sign: facts('point', 'signs', true),
  wall_sign: facts('point', 'signs', true),
  road_sign: facts('point', 'signs', true),
  label: facts('point', 'labels', true),
};

export function isElementKind(value: unknown): value is ElementKind {
  return typeof value === 'string' && Object.hasOwn(ELEMENT_SCHEMAS, value);
}
