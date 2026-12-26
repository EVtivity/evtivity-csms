// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Draws a building of a chosen type (a house, a store, the warehouse, the
// apartment block) on its outline: the type's model is built in the frame
// of the facade edge, as long as that edge and as deep as the outline
// behind it, in the theme's materials.

import * as THREE from 'three';
import type { ModelKit } from '../site-layout-model-kit';
import type { BuildingSlot } from '../site-layout-model-building-parts';
import { createRanchHouseKit } from '../site-layout-model-house-ranch';
import { createTwoStoryHouseKit } from '../site-layout-model-house-two-story';
import { createGarageHouseKit } from '../site-layout-model-house-garage';
import { createTownhouseRowKit } from '../site-layout-model-townhouse-row';
import { createRetailStoreKit } from '../site-layout-model-retail-store';
import { createConvenienceStoreKit } from '../site-layout-model-convenience-store';
import { createWarehouseKit } from '../site-layout-model-warehouse';
import { createApartmentBlockKit } from '../site-layout-model-apartment-block';
import { SCENE_COLORS } from '../site-layout-colors';
import type { Palette } from '../site-layout-scene-types';
import type { BuilderScene } from './builders';
import type { Point, BuildingStyle } from '@evtivity/lib/site-layout-design';

type DrawnStyle = Exclude<BuildingStyle, 'office'>;

const KITS: Record<DrawnStyle, (lengthM: number, depthM: number) => ModelKit<BuildingSlot>> = {
  ranch_house: createRanchHouseKit,
  two_story_house: createTwoStoryHouseKit,
  garage_house: createGarageHouseKit,
  townhouse_row: createTownhouseRowKit,
  retail_store: createRetailStoreKit,
  convenience_store: createConvenienceStoreKit,
  warehouse: createWarehouseKit,
  apartment_block: createApartmentBlockKit,
};

const HOUSES: ReadonlySet<BuildingStyle> = new Set([
  'ranch_house',
  'two_story_house',
  'garage_house',
  'townhouse_row',
]);

/** The facade frame of an outline: its origin, its direction along the facade, length and depth. */
export interface FacadeFrame {
  origin: Point;
  dir: { x: number; z: number };
  lengthM: number;
  depthM: number;
}

/**
 * The frame of the facade edge (the longest edge when none is set): x along
 * the edge from its end point, z out of the building, the depth the
 * furthest point behind it.
 */
export function facadeFrame(
  points: readonly Point[],
  facadeEdge: number | undefined,
): FacadeFrame | null {
  const n = points.length;
  if (n < 3) return null;
  let edge = facadeEdge;
  if (edge == null || edge >= n) {
    edge = 0;
    let best = -1;
    for (let i = 0; i < n; i += 1) {
      const p = points[i];
      const q = points[(i + 1) % n];
      if (p == null || q == null) continue;
      const len = Math.hypot(p.x - q.x, p.z - q.z);
      if (len > best) {
        best = len;
        edge = i;
      }
    }
  }
  const a = points[edge];
  const b = points[(edge + 1) % n];
  if (a == null || b == null) return null;
  const lengthM = Math.hypot(a.x - b.x, a.z - b.z);
  if (lengthM < 0.5) return null;
  // A clockwise outline (a vertex dragged across it) turns the facade the other way.
  let twice = 0;
  points.forEach((p, i) => {
    const q = points[(i + 1) % n];
    if (q != null) twice += p.x * q.z - q.x * p.z;
  });
  const flip = twice < 0 ? -1 : 1;
  const sx = flip > 0 ? b : a;
  const ex = flip > 0 ? a : b;
  const dir = { x: (ex.x - sx.x) / lengthM, z: (ex.z - sx.z) / lengthM };
  const normal = { x: -dir.z, z: dir.x };
  const depthM = Math.max(
    1,
    ...points.map((p) => -((p.x - sx.x) * normal.x + (p.z - sx.z) * normal.z)),
  );
  return { origin: sx, dir, lengthM, depthM };
}

/**
 * The longest side a building type is drawn for. Ribs, windows and units
 * grow with the outline, so a larger one draws as the plain building.
 */
export const MAX_STYLED_SIDE_M = 300;

/** Builds the model of a building type on its outline into `group`; false when it is too large. */
export function buildStyledBuilding(
  scn: BuilderScene,
  style: DrawnStyle,
  points: readonly Point[],
  facadeEdge: number | undefined,
  palette: Palette,
  group: THREE.Group,
): boolean {
  const frame = facadeFrame(points, facadeEdge);
  if (frame == null) return true;
  if (frame.lengthM > MAX_STYLED_SIDE_M || frame.depthM > MAX_STYLED_SIDE_M) return false;
  const length = Math.round(frame.lengthM * 100) / 100;
  const depth = Math.round(frame.depthM * 100) / 100;
  const kit = scn.modelKit(`building:${style}:${String(length)}:${String(depth)}`, () =>
    KITS[style](length, depth),
  );
  const model = scn.modelOf(kit, `building:${style}`, materialsOf(scn, style, palette));
  model.position.set(frame.origin.x, 0, frame.origin.z);
  model.rotation.y = -Math.atan2(frame.dir.z, frame.dir.x);
  group.add(model);
  return true;
}

function materialsOf(
  scn: BuilderScene,
  style: DrawnStyle,
  palette: Palette,
): Record<BuildingSlot, THREE.Material> {
  const house = HOUSES.has(style);
  const wallColor =
    style === 'warehouse'
      ? palette.metalCladding
      : style === 'apartment_block' || style === 'convenience_store'
        ? palette.building
        : house
          ? palette.siding
          : palette.building;
  const accentColor =
    style === 'apartment_block'
      ? palette.brick
      : style === 'townhouse_row'
        ? palette.sidingAlt
        : style === 'warehouse' || house
          ? palette.concrete
          : palette.buildingBase;
  return {
    wall: scn.M(wallColor, {
      roughness: style === 'warehouse' ? 0.5 : 0.85,
      metalness: style === 'warehouse' ? 0.3 : 0,
      surface: style === 'warehouse' ? 'ribs' : house ? 'siding' : 'stucco',
    }),
    accent: scn.M(accentColor, {
      roughness: 0.9,
      metalness: 0,
      surface:
        style === 'apartment_block'
          ? 'brick'
          : style === 'townhouse_row'
            ? 'siding'
            : style === 'warehouse' || house
              ? 'concrete'
              : 'stone',
    }),
    roof: scn.M(house ? palette.roofShingle : palette.roofMembrane, {
      roughness: 0.95,
      metalness: 0,
      surface: house ? 'shingle' : 'membrane',
    }),
    trim: scn.M(house ? SCENE_COLORS.light.paint : palette.buildingTrim, { roughness: 0.6 }),
    frame: scn.M(house ? SCENE_COLORS.light.paint : palette.buildingTrim, {
      roughness: 0.5,
      metalness: house ? 0 : 0.3,
    }),
    glass: scn.M(palette.window, {
      roughness: 0.05,
      metalness: 0.25,
      surface: 'rooms',
      emissive: scn.theme.dark ? SCENE_COLORS.windowLight : '#000000',
      emissiveIntensity: scn.theme.dark ? 0.35 : 0,
    }),
    door: scn.M(
      style === 'warehouse' ? palette.rollDoor : house ? palette.houseDoor : palette.buildingTrim,
      {
        roughness: 0.6,
        metalness: style === 'warehouse' ? 0.4 : 0,
      },
    ),
    metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.45, metalness: 0.45 }),
    fascia: scn.M(scn.theme.primary, { roughness: 0.4 }),
    light: scn.M(SCENE_COLORS.headlight, {
      emissive: SCENE_COLORS.headlight,
      emissiveIntensity: scn.theme.dark ? 1 : 0.2,
    }),
  };
}
