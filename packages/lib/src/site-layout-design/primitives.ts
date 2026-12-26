// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the Plan view draws for each element, in site meters: plain shapes
// with a style role the view maps to its theme colors. Pure, no DOM.

import { rectCorners, type Point, type PolylineGeometry } from './geometry.js';
import type { DesignElement, ElementKind } from './kinds.js';

export type PlanRole =
  | 'paving'
  | 'space'
  | 'accessible'
  | 'island'
  | 'planting'
  | 'structure'
  | 'marking'
  | 'restricted'
  | 'furniture'
  | 'sign'
  | 'label';

export type PlanPrimitive =
  | { type: 'polygon'; points: Point[]; role: PlanRole }
  | { type: 'polyline'; points: Point[]; widthM: number; role: PlanRole }
  | { type: 'circle'; center: Point; radiusM: number; role: PlanRole }
  | { type: 'text'; at: Point; text: string; sizeM: number; role: PlanRole };

/** The radius a point element draws with in the Plan view, in meters. */
export const POINT_MARK_RADIUS_M = 0.3;
/** The size of a space number and a label in the Plan view, in meters. */
export const PLAN_TEXT_M = 0.8;

/** The Plan view style of each kind. */
export const PLAN_ROLES: Readonly<Record<ElementKind, PlanRole>> = {
  parking_space: 'space',
  accessible_space: 'accessible',
  parking_row: 'space',
  pull_through_bay: 'space',
  bus_bay: 'space',
  truck_lane: 'space',
  paved_area: 'paving',
  depot_yard: 'paving',
  curb_island: 'island',
  planting_area: 'planting',
  planting_bed: 'planting',
  pond: 'planting',
  restricted_area: 'restricted',
  building: 'structure',
  ramp: 'structure',
  lane: 'paving',
  walkway: 'paving',
  street: 'paving',
  wall: 'structure',
  fence: 'structure',
  curb: 'island',
  speed_bump: 'marking',
  stop_line: 'marking',
  pedestrian_crossing: 'marking',
  loading_zone: 'marking',
  charging_canopy: 'structure',
  pillar: 'structure',
  gatehouse: 'structure',
  bus_wash_bay: 'structure',
  maintenance_building: 'structure',
  obstacle: 'structure',
  stair_core: 'structure',
  elevator_core: 'structure',
  bollard: 'furniture',
  wheel_stop: 'furniture',
  height_clearance_bar: 'furniture',
  sliding_gate: 'structure',
  entry_barrier: 'furniture',
  lighting_pole: 'furniture',
  tree: 'planting',
  bench: 'furniture',
  direction_arrow: 'marking',
  ev_sign: 'sign',
  wall_sign: 'sign',
  road_sign: 'sign',
  label: 'label',
};

/** The center line of a polyline: its points. */
function line(g: PolylineGeometry, role: PlanRole): PlanPrimitive {
  return { type: 'polyline', points: g.points.map((p) => ({ ...p })), widthM: g.widthM, role };
}

/** An arrow 3 m long pointing along `angleDeg` from `at` (the scene's lane arrow). */
function arrow(at: Point, angleDeg: number): Point[] {
  const t = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const shape: Array<[number, number]> = [
    [-1.5, -0.15],
    [0.5, -0.15],
    [0.5, -0.5],
    [1.5, 0],
    [0.5, 0.5],
    [0.5, 0.15],
    [-1.5, 0.15],
  ];
  return shape.map(([x, z]) => ({ x: at.x + x * cos - z * sin, z: at.z + x * sin + z * cos }));
}

/** The Plan view shapes of one element, in meters. */
export function planPrimitives(element: DesignElement): PlanPrimitive[] {
  switch (element.geometry.type) {
    case 'rect': {
      const out: PlanPrimitive[] = [
        { type: 'polygon', points: rectCorners(element.geometry), role: PLAN_ROLES[element.kind] },
      ];
      if ('spaceNumber' in element && element.spaceNumber != null) {
        out.push({
          type: 'text',
          at: element.geometry.center,
          text: element.spaceNumber,
          sizeM: PLAN_TEXT_M,
          role: 'label',
        });
      }
      return out;
    }
    case 'polygon':
      return [
        {
          type: 'polygon',
          points: element.geometry.points.map((p) => ({ ...p })),
          role: PLAN_ROLES[element.kind],
        },
      ];
    case 'polyline':
      return [line(element.geometry, PLAN_ROLES[element.kind])];
    case 'point': {
      const { at, angleDeg } = element.geometry;
      if (element.kind === 'direction_arrow') {
        return [{ type: 'polygon', points: arrow(at, angleDeg), role: 'marking' }];
      }
      if (element.kind === 'label') {
        return [{ type: 'text', at, text: element.text, sizeM: PLAN_TEXT_M, role: 'label' }];
      }
      return [
        {
          type: 'circle',
          center: at,
          radiusM: POINT_MARK_RADIUS_M,
          role: PLAN_ROLES[element.kind],
        },
      ];
    }
  }
}
