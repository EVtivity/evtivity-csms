// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Turns a site as the Layout tab generates it today (layout settings, the
// layout reply's stations, the power equipment) into one editable floor:
// every stall its own space, the aisles, islands, building, street and depot
// yard as drawn elements, and every station, transformer and energy asset as
// placed equipment at the position and turn it is drawn at. Pure: placement
// comes from `sitePlacement`, the shapes from the same grid functions the
// scene draws with. What cannot be represented goes into the report.

import { type LayoutStation } from './station.js';
import {
  FREE_LAYOUT,
  freeSolarPlacement,
  freeSpotRects,
  freeSpotTypeOf,
  freeSpotsExtent,
  freeToSite,
  type FreePlacement,
  type LayoutBay,
  type LayoutRect,
  type PlacedLayoutSettings,
} from '../site-layout.js';
import {
  BUILDING_HEIGHT_M,
  CURB_M,
  FACADE_Z,
  US_LOT_DIMENSIONS,
  bayToWorld,
  bayTurn,
  buildingBox,
  isSpot,
  parkingRowGaps,
  spotRect,
  type Box,
  type Lot,
  type LotDimensions,
} from './lot.js';
import {
  placedPoseOf,
  sitePlacement,
  type AccessibleHolders,
  visibleEnergyAssetsOf,
  visibleTransformersOf,
} from './placement.js';
import {
  normalizeDeg,
  type Conversion,
  type DesignElement,
  type DesignFloor,
  type EvseSpace,
  type PlacedEquipment,
  type Point,
  type ReportItem,
} from '../site-layout-design/index.js';
import { accessibleSpaceBoxes } from './stalls.js';
import { freeCarStalls, type FreeStationPlace } from './free-places.js';

/** How far a street runs past its first and last spot in the drawing, in meters. */
export const STREET_RUN_OUT_M = 30;

const round = (v: number): number => Math.round(v * 1000) / 1000;

const pt = (x: number, z: number): Point => ({ x: round(x), z: round(z) });

function rectOf(box: Box | LayoutRect, angleDeg = 0) {
  return {
    type: 'rect' as const,
    center: pt((box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2),
    widthM: round(box.maxX - box.minX),
    depthM: round(box.maxZ - box.minZ),
    angleDeg,
  };
}

function polygonOf(box: Box | LayoutRect) {
  return {
    type: 'polygon' as const,
    points: [
      pt(box.minX, box.minZ),
      pt(box.maxX, box.minZ),
      pt(box.maxX, box.maxZ),
      pt(box.minX, box.maxZ),
    ],
  };
}

/** A line along x through the middle of a box, as wide as the box is deep. */
function lineAlongX(box: Box | LayoutRect) {
  const z = (box.minZ + box.maxZ) / 2;
  return {
    type: 'polyline' as const,
    points: [pt(box.minX, z), pt(box.maxX, z)],
    widthM: round(box.maxZ - box.minZ),
  };
}

/** A line along z through the middle of a box, as wide as the box is wide. */
function lineAlongZ(box: Box | LayoutRect) {
  const x = (box.minX + box.maxX) / 2;
  return {
    type: 'polyline' as const,
    points: [pt(x, box.minZ), pt(x, box.maxZ)],
    widthM: round(box.maxX - box.minX),
  };
}

/** A free placement's local rectangle on the site, turned with the station. */
function freeRect(placement: FreePlacement, r: LayoutRect) {
  const c = freeToSite(placement, (r.minX + r.maxX) / 2, (r.minZ + r.maxZ) / 2);
  return {
    type: 'rect' as const,
    center: pt(c.x, c.z),
    widthM: round(r.maxX - r.minX),
    depthM: round(r.maxZ - r.minZ),
    angleDeg: normalizeDeg(placement.rotationDeg),
  };
}

const inside = (p: Point, b: Box | LayoutRect, slack = 0.01): boolean =>
  p.x >= b.minX - slack && p.x <= b.maxX + slack && p.z >= b.minZ - slack && p.z <= b.maxZ + slack;

interface Space {
  id: string;
  box: Box | LayoutRect | null;
}

/** The generated layout of a site as one editable ground floor. */
export function convertGenerated(
  layoutStations: readonly LayoutStation[],
  settings: PlacedLayoutSettings,
  /** The real dimensions of the site's region (`lotDimensions`); the US lot without them. */
  dims: LotDimensions = US_LOT_DIMENSIONS,
  /** The chargers of a saved design's accessible spaces; absent: the generated layout picks one. */
  accessibleHolders?: AccessibleHolders,
): Conversion {
  const p = sitePlacement(layoutStations, settings, dims, accessibleHolders);
  const { lot } = p;
  const elements: DesignElement[] = [];
  const equipment: PlacedEquipment[] = [];
  const evseSpaces: EvseSpace[] = [];
  const report: ReportItem[] = [];
  /** The spaces of grid spots by `col:row`. */
  const gridSpaces = new Map<string, Space>();
  let spaceNumber = 0;
  const nextNumber = (): string => String(++spaceNumber);

  const accessible = p.access != null ? accessibleSpaceBoxes(p.access, lot) : null;
  const accessibleBox: Box | null =
    accessible != null
      ? {
          minX: Math.min(accessible.vehicle.minX, accessible.aisle.minX),
          maxX: Math.max(accessible.vehicle.maxX, accessible.aisle.maxX),
          minZ: accessible.vehicle.minZ,
          maxZ: accessible.vehicle.maxZ,
        }
      : null;

  if (p.custom) {
    convertFree(p.freePlaces, elements, (id, space) => gridSpaces.set(id, space), nextNumber);
  } else if (lot.depot != null) {
    convertDepot(lot, elements, gridSpaces);
  } else {
    convertGrid(lot, elements, gridSpaces, accessibleBox, nextNumber);
  }
  if (accessible != null && accessibleBox != null) {
    elements.push({
      id: 'accessible-1',
      kind: 'accessible_space',
      v: 1,
      geometry: rectOf(accessibleBox),
      aisleSide: accessible.aisle.minX >= accessible.vehicle.maxX - 0.01 ? 'right' : 'left',
      spaceNumber: nextNumber(),
    });
  }
  const accessibleSpace: Space | null =
    accessibleBox != null ? { id: 'accessible-1', box: accessibleBox } : null;

  for (const s of p.stations) {
    const place = p.places.get(s.id);
    if (place == null) {
      report.push({ code: 'station_without_position', refId: s.id, detail: s.stationId });
      continue;
    }
    const pose = placedPoseOf(s, place, lot);
    equipment.push({
      id: `station:${s.id}`,
      kind: 'station',
      refId: s.id,
      at: pt(pose.x, pose.z),
      angleDeg: normalizeDeg(pose.angleDeg),
      readOnly: true,
      hidden: false,
    });
    const spaces = stationSpaces(s, place, lot, gridSpaces, accessibleSpace, p.custom);
    const evses = [...s.evses].sort((a, b) => a.evseId - b.evseId);
    if (spaces.length === 0) {
      report.push({
        code: 'station_off_lot',
        refId: s.id,
        detail: `${s.stationId} stands outside the spots`,
      });
      continue;
    }
    evses.forEach((e, i) => {
      const space = spaces[Math.min(i, spaces.length - 1)];
      if (space == null) {
        report.push({
          code: 'evse_without_space',
          refId: s.id,
          detail: `EVSE ${String(e.evseId)}`,
        });
        return;
      }
      evseSpaces.push({ stationId: s.id, evseId: e.evseId, spaceId: space });
    });
  }

  // Transformers and energy assets the generated layout hides on this site type stay on the floor, hidden.
  const shownTx = new Set(visibleTransformersOf(settings).map((t) => t.id));
  for (const t of settings.transformers) {
    equipment.push({
      id: `transformer:${t.id}`,
      kind: 'transformer',
      refId: t.id,
      at: pt(t.x, t.z),
      angleDeg: 0,
      readOnly: false,
      hidden: !shownTx.has(t.id),
    });
  }
  const shownAssets = new Set(visibleEnergyAssetsOf(settings).map((a) => a.id));
  for (const a of settings.energyAssets) {
    const hidden = !shownAssets.has(a.id);
    if (a.type === 'battery') {
      equipment.push({
        id: `battery:${a.id}`,
        kind: 'battery',
        refId: a.id,
        at: pt(a.x, a.z),
        angleDeg: 0,
        readOnly: false,
        hidden,
      });
      continue;
    }
    // A free canopy (custom site, depot) at its own place; a carport over its row of the lot.
    const free = p.custom || p.depot ? freeSolarPlacement(a, settings, dims) : null;
    const row = spotRect({ col: 0, row: a.row }, lot);
    equipment.push({
      id: `solar_canopy:${a.id}`,
      kind: 'solar_canopy',
      refId: a.id,
      at: free != null ? pt(free.x, free.z) : pt(lot.width / 2, (row.minZ + row.maxZ) / 2),
      angleDeg: free != null ? normalizeDeg(free.rotationDeg) : 0,
      readOnly: false,
      hidden,
    });
  }

  const floor: DesignFloor = {
    id: 'ground',
    name: 'Ground',
    level: 0,
    // The lot keeps its facing as the scene's turn about y (radians, counterclockwise);
    // the floor keeps the site's facing in degrees, clockwise from above.
    facingDeg: round(((((-lot.facing * 180) / Math.PI) % 360) + 360) % 360) + 0,
    elements,
    equipment,
    evseSpaces,
    plan: null,
  };
  return { floors: [floor], report };
}

/** A parking lot, an office or retail row or a street: every spot its own space. */
function convertGrid(
  lot: Lot,
  elements: DesignElement[],
  spaces: Map<string, Space>,
  accessibleBox: Box | null,
  nextNumber: () => string,
): void {
  const street = lot.siteType === 'curbside';
  const office = lot.siteType === 'office_retail';
  if (street) {
    const xs = lot.rowLengths.flatMap((n, r) =>
      n > 0
        ? [spotRect({ col: 0, row: r }, lot).minX, spotRect({ col: n - 1, row: r }, lot).maxX]
        : [],
    );
    const minX = Math.min(0, ...xs) - STREET_RUN_OUT_M;
    const maxX = Math.max(lot.width, ...xs) + STREET_RUN_OUT_M;
    elements.push({
      id: 'street-1',
      kind: 'street',
      v: 1,
      geometry: lineAlongX({ minX, maxX, minZ: 0, maxZ: lot.depth }),
    });
    for (const [i, z] of [-CURB_M, lot.depth + CURB_M].entries()) {
      const walk = i === 0 ? { minZ: z - 2.4, maxZ: z } : { minZ: z, maxZ: z + 2.4 };
      elements.push({
        id: `walkway-${String(i + 1)}`,
        kind: 'walkway',
        v: 1,
        geometry: lineAlongX({ minX, maxX, ...walk }),
      });
      const curbZ =
        i === 0 ? { minZ: -CURB_M, maxZ: 0 } : { minZ: lot.depth, maxZ: lot.depth + CURB_M };
      elements.push({
        id: `curb-${String(i + 1)}`,
        kind: 'curb',
        v: 1,
        geometry: lineAlongX({ minX, maxX, ...curbZ }),
      });
    }
  } else {
    elements.push({
      id: 'paved-1',
      kind: 'paved_area',
      v: 1,
      geometry: polygonOf({ minX: 0, maxX: lot.width, minZ: 0, maxZ: lot.depth }),
    });
    const c = CURB_M;
    elements.push({
      id: 'curb-1',
      kind: 'curb',
      v: 1,
      geometry: {
        type: 'polyline',
        points: [
          pt(-c / 2, -c / 2),
          pt(lot.width + c / 2, -c / 2),
          pt(lot.width + c / 2, lot.depth + c / 2),
          pt(-c / 2, lot.depth + c / 2),
          pt(-c / 2, -c / 2),
        ],
        widthM: c,
      },
    });
    if (lot.siteType === 'parking_lot') {
      parkingRowGaps(lot).forEach((gap, i) => {
        const box = { minX: 0, maxX: lot.width, minZ: gap.minZ, maxZ: gap.maxZ };
        if (gap.kind === 'aisle') {
          elements.push({
            id: `lane-${String(i + 1)}`,
            kind: 'lane',
            v: 1,
            geometry: lineAlongX(box),
            oneWay: false,
          });
        } else {
          elements.push({
            id: `island-${String(i + 1)}`,
            kind: 'curb_island',
            v: 1,
            geometry: polygonOf(box),
          });
        }
      });
    } else {
      // One row with the aisle behind it (`Lot.depth` holds both).
      const aisle = { minX: 0, maxX: lot.width, minZ: lot.spotD, maxZ: lot.depth };
      if (aisle.maxZ - aisle.minZ > 0.01) {
        elements.push({
          id: 'lane-1',
          kind: 'lane',
          v: 1,
          geometry: lineAlongX(aisle),
          oneWay: false,
        });
      }
    }
    if (office) {
      const b = buildingBox(lot);
      elements.push({
        id: 'building-1',
        kind: 'building',
        v: 1,
        // The facade is the outline's last edge, along FACADE_Z (from max z back to the first point).
        geometry: polygonOf({ ...b, maxZ: Math.max(b.maxZ, FACADE_Z) }),
        heightM: BUILDING_HEIGHT_M,
        facadeEdge: 2,
      });
      elements.push({
        id: 'walkway-1',
        kind: 'walkway',
        v: 1,
        geometry: lineAlongX({ minX: b.minX, maxX: b.maxX, minZ: FACADE_Z, maxZ: -CURB_M }),
      });
    }
  }
  for (let r = 0; r < lot.rows; r++) {
    for (let col = 0; col < (lot.rowLengths[r] ?? 0); col++) {
      const box = spotRect({ col, row: r }, lot);
      const center = { x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2 };
      // The accessible space and its aisle take the place of the spots under them.
      if (accessibleBox != null && inside(center, accessibleBox, -0.05)) continue;
      const id = `space-r${String(r)}-c${String(col)}`;
      elements.push({
        id,
        kind: 'parking_space',
        v: 1,
        geometry: rectOf(box),
        stallAngle: 90,
        spaceNumber: nextNumber(),
      });
      spaces.set(`${String(col)}:${String(r)}`, { id, box });
    }
  }
  // Lot Edge: the rows between the first and the last are ordinary parking, without a
  // charger (`layoutRowLengths`); their spaces are numbered after the charging ones.
  if (lot.siteType !== 'parking_lot') return;
  for (let r = 0; r < lot.rows; r++) {
    if ((lot.rowLengths[r] ?? 0) > 0) continue;
    for (let col = 0; col < lot.cols; col++) {
      elements.push({
        id: `space-r${String(r)}-c${String(col)}`,
        kind: 'parking_space',
        v: 1,
        geometry: rectOf(spotRect({ col, row: r }, lot)),
        stallAngle: 90,
        spaceNumber: nextNumber(),
      });
    }
  }
}

/** A depot: the yard, its bus bays, truck lanes, islands, drive lanes and roads. */
function convertDepot(lot: Lot, elements: DesignElement[], spaces: Map<string, Space>): void {
  const d = lot.depot;
  if (d == null) return;
  elements.push({
    id: 'yard-1',
    kind: 'depot_yard',
    v: 1,
    geometry: { type: 'polygon', points: d.outline.map((q) => pt(q.x, q.z)) },
  });
  d.bays.forEach((b, i) => {
    const id = `bus-bay-${String(i + 1)}`;
    elements.push({ id, kind: 'bus_bay', v: 1, geometry: rectOf(b) });
    spaces.set(`${String(i)}:0`, { id, box: b });
  });
  d.lanes.forEach((b, i) => {
    const id = `truck-lane-${String(i + 1)}`;
    // A lane's drawing runs along its depth: turned, so the trucks drive toward +x.
    const { center, widthM, depthM } = rectOf(b);
    elements.push({
      id,
      kind: 'truck_lane',
      v: 1,
      geometry: { type: 'rect', center, widthM: depthM, depthM: widthM, angleDeg: -90 },
    });
    spaces.set(`${String(i)}:1`, { id, box: b });
  });
  d.islands.forEach((b, i) => {
    elements.push({
      id: `island-${String(i + 1)}`,
      kind: 'curb_island',
      v: 1,
      // Clear of the lane ends and edges, a bollard near each end (`buildDepotYard`).
      geometry: polygonOf({
        minX: b.minX + 1,
        maxX: b.maxX - 1,
        minZ: b.minZ + 0.15,
        maxZ: b.maxZ - 0.15,
      }),
    });
    for (const [end, x] of [b.minX + 1.3, b.maxX - 1.3].entries()) {
      elements.push({
        id: `island-${String(i + 1)}-bollard-${String(end + 1)}`,
        kind: 'bollard',
        v: 1,
        geometry: { type: 'point', at: pt(x, (b.minZ + b.maxZ) / 2), angleDeg: 0 },
      });
    }
  });
  if (d.busHead != null) {
    elements.push({ id: 'bus-head-1', kind: 'curb_island', v: 1, geometry: polygonOf(d.busHead) });
  }
  d.driveLanes.forEach((b, i) => {
    elements.push({
      id: `lane-${String(i + 1)}`,
      kind: 'lane',
      v: 1,
      geometry: lineAlongX(b),
      oneWay: false,
    });
  });
  if (d.entryRoad != null) {
    elements.push({
      id: 'entry-road-1',
      kind: 'lane',
      v: 1,
      geometry: lineAlongZ(d.entryRoad),
      oneWay: true,
    });
    // Away from the drive lane, one arrow every 12 m.
    const zs: number[] = [];
    for (let z = d.entryRoad.maxZ - 4; z > d.entryRoad.minZ + 2; z -= 12) zs.push(z);
    roadArrows(elements, 'entry', d.entryRoad, zs, -90);
  }
  if (d.exitRoad != null) {
    elements.push({
      id: 'exit-road-1',
      kind: 'lane',
      v: 1,
      geometry: lineAlongZ(d.exitRoad),
      oneWay: true,
    });
    const zs: number[] = [];
    for (let z = d.exitRoad.minZ + 4; z < d.exitRoad.maxZ - 2; z += 12) zs.push(z);
    roadArrows(elements, 'exit', d.exitRoad, zs, 90);
  }
  if (d.median != null) {
    elements.push({ id: 'median-1', kind: 'planting_area', v: 1, geometry: polygonOf(d.median) });
  }
}

/** The arrows of a one-way road at `zs`, pointing along `angleDeg` (0: +x). */
function roadArrows(
  elements: DesignElement[],
  name: string,
  road: Box | LayoutRect,
  zs: readonly number[],
  angleDeg: number,
): void {
  zs.forEach((z, i) => {
    elements.push({
      id: `${name}-arrow-${String(i + 1)}`,
      kind: 'direction_arrow',
      v: 1,
      geometry: { type: 'point', at: pt((road.minX + road.maxX) / 2, z), angleDeg },
    });
  });
}

/** A custom site: each station's apron and its spots, turned with the station. */
function convertFree(
  places: ReadonlyMap<string, FreeStationPlace>,
  elements: DesignElement[],
  setSpace: (key: string, space: Space) => void,
  nextNumber: () => string,
): void {
  for (const [stationId, place] of places) {
    const spotType = freeSpotTypeOf(place.placement);
    const e = freeSpotsExtent(place.spots, spotType);
    const truck = spotType === 'truck_pull_through';
    const apron = FREE_LAYOUT.apronM;
    const behind = truck ? 0 : 0.9;
    const front = Math.min(e.front, -behind) - apron;
    const corners = [
      [e.minX - apron, front],
      [e.maxX + apron, front],
      [e.maxX + apron, e.back + apron],
      [e.minX - apron, e.back + apron],
    ].map(([x = 0, z = 0]) => {
      const q = freeToSite(place.placement, x, z);
      return pt(q.x, q.z);
    });
    elements.push({
      id: `apron-${stationId}`,
      kind: 'paved_area',
      v: 1,
      geometry: { type: 'polygon', points: corners },
    });
    // The curb round the apron; a truck lane's open ends have none (trucks drive through).
    const [a, b, c, d] = corners;
    if (a != null && b != null && c != null && d != null) {
      const curbs = truck
        ? [
            [a, b],
            [d, c],
          ]
        : [[a, b, c, d, a]];
      curbs.forEach((points, i) => {
        elements.push({
          id: `apron-curb${i > 0 ? '-2' : ''}-${stationId}`,
          kind: 'curb',
          v: 1,
          geometry: { type: 'polyline', points, widthM: 0.1 },
        });
      });
    }
    freeSpotRects(place.spots, spotType).forEach((r, i) => {
      const id = `space-${stationId}-${String(i + 1)}`;
      const geometry = freeRect(place.placement, r);
      if (spotType === 'car') {
        elements.push({
          id,
          kind: 'parking_space',
          v: 1,
          geometry,
          stallAngle: 90,
          spaceNumber: nextNumber(),
        });
      } else if (spotType === 'bus_bay') {
        elements.push({ id, kind: 'bus_bay', v: 1, geometry });
      } else {
        elements.push({ id, kind: 'pull_through_bay', v: 1, geometry });
      }
      setSpace(`${stationId}:${String(i)}`, { id, box: null });
    });
  }
}

/** The spaces a station's EVSEs park in, in EVSE order (EVSE 1 the left stall). */
function stationSpaces(
  s: LayoutStation,
  place: {
    bay: LayoutBay;
    place: FreeStationPlace | undefined;
    stalls: { stalls: Array<{ x: number }>; shiftX: number } | null;
  },
  lot: Lot,
  spaces: ReadonlyMap<string, Space>,
  accessible: Space | null,
  custom: boolean,
): string[] {
  if (custom && place.place != null) {
    const count = freeCarStalls(place.place)?.length ?? place.place.spots;
    return Array.from(
      { length: Math.max(1, count) },
      (_, i) => spaces.get(`${s.id}:${String(i)}`)?.id,
    ).filter((id): id is string => id != null);
  }
  if (lot.depot != null) {
    const own = spaces.get(`${String(place.bay.col)}:${String(place.bay.row)}`);
    const span = place.place?.spots ?? 1;
    const out = [own?.id];
    for (let i = 1; i < span; i++) {
      out.push(spaces.get(`${String(place.bay.col + i)}:${String(place.bay.row)}`)?.id);
    }
    return out.filter((id): id is string => id != null);
  }
  if (!isSpot(place.bay, lot)) return [];
  const base = bayToWorld(place.bay, lot);
  const turn = bayTurn(place.bay, lot);
  const stallXs = place.stalls?.stalls.map((st) => st.x) ?? [0];
  // A turned row: the station frame's +x is lot -x.
  const dir = Math.cos(turn) < 0 ? -1 : 1;
  return stallXs.flatMap((x) => {
    const at = {
      x: base.x + (place.stalls?.shiftX ?? 0) + dir * x,
      z: spotCenterZ(place.bay, lot),
    };
    if (accessible?.box != null && inside(at, accessible.box)) return [accessible.id];
    for (const sp of spaces.values()) {
      if (sp.box != null && inside(at, sp.box)) return [sp.id];
    }
    return [];
  });
}

function spotCenterZ(bay: LayoutBay, lot: Lot): number {
  const b = spotRect(bay, lot);
  return (b.minZ + b.maxZ) / 2;
}
