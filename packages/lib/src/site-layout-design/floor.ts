// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One designed floor: its drawn elements, the equipment placed on it (assets:
// stations, transformers, batteries, solar canopies; never resized) and which
// space holds each EVSE. Coordinates are lot meters, the frame the 3D site is
// built in before the site's facing turns it (`facingDeg`).

import type { Point } from './geometry.js';
import type { DesignElement } from './kinds.js';
import type { Calibration } from './calibration.js';

/** The most characters of a floor's name. */
export const FLOOR_NAME_MAX = 80;

export type EquipmentKind = 'station' | 'transformer' | 'battery' | 'solar_canopy' | 'panel';

export interface PlacedEquipment {
  /** Unique on the floor: `<kind>:<refId>`. */
  id: string;
  kind: EquipmentKind;
  /** The station view id (a unit charger's own id), transformer or energy asset id. */
  refId: string;
  at: Point;
  angleDeg: number;
  /** Stations, units and EVSEs are managed in their own tabs: never moved here. */
  readOnly: boolean;
  /** Kept on the floor but not drawn on this site type (the generated layout hides it too). */
  hidden: boolean;
}

/** The space an EVSE parks its vehicle in. */
export interface EvseSpace {
  /** The station view id (a unit charger's own id). */
  stationId: string;
  evseId: number;
  spaceId: string;
}

/** Items joined to select and move as one (item ids: `el:<element>`, `eq:<equipment>`). */
export interface ItemGroup {
  id: string;
  itemIds: string[];
}

/** The imported plan of a floor: its image in the browser draft and how it lies on the floor. */
export interface FloorPlan {
  imageKey: string;
  widthPx: number;
  heightPx: number;
  calibration: Calibration | null;
  opacity: number;
  locked: boolean;
}

export interface DesignFloor {
  id: string;
  name: string;
  /** 0 the ground, -1 the first level below, 1 the first above. */
  level: number;
  facingDeg: number;
  elements: DesignElement[];
  equipment: PlacedEquipment[];
  evseSpaces: EvseSpace[];
  plan: FloorPlan | null;
  /** Groups of items that select and move as one. */
  groups?: ItemGroup[] | undefined;
  /** Item ids locked in place: never moved, resized, turned or deleted until unlocked. */
  pinned?: string[] | undefined;
}

export type ReportCode =
  | 'station_off_lot'
  | 'evse_without_space'
  | 'station_without_position'
  | 'shape_refused';

/** Something the converter could not represent; shown to the operator, never dropped silently. */
export interface ReportItem {
  code: ReportCode;
  refId: string;
  detail: string;
}

export interface Conversion {
  floors: DesignFloor[];
  report: ReportItem[];
}

/** The separator of a unit charger's view id: `<station id>#u<n>` for the second unit on. */
export const UNIT_VIEW_ID_SEPARATOR = '#u';

/** The station a view id names: the id itself, or the station of a unit charger's view id. */
export function stationIdOfViewId(viewId: string): string {
  const at = viewId.indexOf(UNIT_VIEW_ID_SEPARATOR);
  return at < 0 ? viewId : viewId.slice(0, at);
}
