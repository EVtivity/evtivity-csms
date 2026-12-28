// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Starting layouts of the eight site types that exist for designed sites
// only (today's five types come from their generated layout,
// `convert-generated.ts`). Each draws editable floors around a site's own
// stations: DC chargers first and AC after them (the two groups apart), every
// station standing at the head of a run of spaces as the custom site rules
// draw it (`freeSpotRects`), every EVSE on its own space, and a place on the
// grass for the transformer pad. Dimensions come from `model/standards.ts`
// (sources there).

import {
  CLEAR_HEIGHT,
  ELEVATOR_CORE,
  GARAGE_GRID,
  GARAGE_RAMP,
  MARKINGS,
  RESIDENTIAL,
  STAIR_CORE,
  STALL_90,
  TRUCK_BAY,
  WALKWAY_M,
  normalizeDeg,
  type Conversion,
  type DesignElement,
  type DesignFloor,
  type DesignSiteType,
  type EvseSpace,
  type PlacedEquipment,
  type Point,
  type ReportItem,
} from '../site-layout-design/index.js';
import {
  FREE_SPOT_DIMENSIONS,
  freeSpotRects,
  freeToSite,
  layoutStationKind,
  stationFreeSpotCount,
  type FreePlacement,
  type FreeSpotType,
  type SiteDimensions,
} from '../site-layout.js';
import { type LayoutStation } from './station.js';
import { layoutKindOfStation } from './unit-chargers.js';

/** The longest row of spaces a blank site draws before it starts the next row. */
const BLANK_ROW_SPACES = 12;

export interface TemplateCounts {
  /** Parking spaces (per floor on the garage types). */
  spaces: number;
  /** Floors of a multi-storey car park, its open roof included. */
  floors?: number;
  /** Pull-through bays (fast-charging hub, truck and coach site). */
  bays?: number;
  /** Parking areas of a campus. */
  areas?: number;
}

type Station = Pick<LayoutStation, 'id' | 'evses' | 'chargingKind'> &
  Partial<Pick<LayoutStation, 'units'>>;

/** A template drawn around a site's stations: the floors and where each station stands. */
export interface TemplateResult extends Conversion {
  /** Each placed station's free position, its spot type included. */
  placements: Map<string, FreePlacement>;
  /** Where the equipment pad starts on the grass (the floor of `padFloorId`), and the way it runs. */
  pad: { at: Point; step: Point; floorId: string };
  /** The middle and turn of each row of car spaces on the pad's floor no canopy covers yet, in order. */
  openRows: Array<{ at: Point; angleDeg: number }>;
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;

const pt = (x: number, z: number): Point => ({ x: r3(x), z: r3(z) });

/** The curbed island between rows that stand back to back, where their chargers stand (8 ft). */
const ISLAND_M = 2.4;

/** A truck lane and the dispenser island beside it, as the custom site rules lay them out. */
const LANE_PITCH_M = FREE_SPOT_DIMENSIONS.truck_pull_through.widthM + 2;

/* FREE_LAYOUT.truckIslandM */

/** One space of a template: where its head is and which row it belongs to. */
interface TemplateSpace {
  id: string;
  row: number;
  kind: FreeSpotType;
  /** The middle of its head edge (the charger side), for car spaces and bus bays. */
  head: Point;
  /** The low x, low z corner (truck lanes, which run along +x). */
  corner: Point;
  /** The way the space opens from its head, as a station turn (0: toward +z). */
  angleDeg: number;
}

/** The car stall (90 degree) and two-way aisle a template draws with: `STALL_90` in the US. */
export interface TemplateStall {
  readonly widthM: number;
  readonly depthM: number;
  readonly aisleTwoWayM: number;
}

/** The template stall of a site region's lot: its stall width and depth and its drive aisle. */
export function templateStall(dims: SiteDimensions): TemplateStall {
  return { widthM: dims.spotWidthM, depthM: dims.spotDepthM, aisleTwoWayM: dims.laneWidthM };
}

/** One floor being built: elements, the free spaces in order, and running ids. */
/** Garage slabs and walls: cast-in-place concrete in its own gray. */
export const GARAGE_CONCRETE = { material: 'concrete' } as const;

class FloorBuilder {
  readonly elements: DesignElement[] = [];
  readonly spaces: TemplateSpace[] = [];
  private n = 0;
  private rows = 0;
  private numbers = 0;
  constructor(
    readonly prefix: string,
    /** The car stall and aisle of the site's region (`TemplateStall`). */
    readonly stall: TemplateStall = STALL_90,
  ) {}

  id(kind: string): string {
    this.n += 1;
    return `${this.prefix}${kind}-${String(this.n)}`;
  }

  rect(
    kind: DesignElement['kind'],
    x: number,
    z: number,
    w: number,
    d: number,
    extra = {},
  ): string {
    const id = this.id(kind);
    this.elements.push({
      id,
      kind,
      v: 1,
      geometry: {
        type: 'rect',
        center: pt(x + w / 2, z + d / 2),
        widthM: r3(w),
        depthM: r3(d),
        angleDeg: 0,
      },
      ...extra,
    } as DesignElement);
    return id;
  }

  box(kind: DesignElement['kind'], x: number, z: number, w: number, d: number, extra = {}): string {
    const id = this.id(kind);
    this.elements.push({
      id,
      kind,
      v: 1,
      geometry: {
        type: 'polygon',
        points: [pt(x, z), pt(x + w, z), pt(x + w, z + d), pt(x, z + d)],
      },
      ...extra,
    } as DesignElement);
    return id;
  }

  line(kind: DesignElement['kind'], points: Point[], widthM: number, extra = {}): string {
    const id = this.id(kind);
    this.elements.push({
      id,
      kind,
      v: 1,
      geometry: { type: 'polyline', points, widthM: r3(widthM) },
      ...extra,
    } as DesignElement);
    return id;
  }

  point(kind: DesignElement['kind'], at: Point, angleDeg: number, extra = {}): string {
    const id = this.id(kind);
    this.elements.push({
      id,
      kind,
      v: 1,
      geometry: { type: 'point', at, angleDeg: normalizeDeg(angleDeg) },
      ...extra,
    } as DesignElement);
    return id;
  }

  /**
   * A row of 90 degree spaces along x from `x0`, heads at `headZ`, opening
   * toward +z (`dir` 1) or -z (-1). With `columnEvery` a column stands on the
   * island behind the heads between every that many spaces. Returns the x where the row ends.
   */
  row(
    x0: number,
    headZ: number,
    count: number,
    dir: 1 | -1,
    opts: { columnEvery?: number; drawColumns?: boolean; widthM?: number; depthM?: number } = {},
  ): number {
    const w = opts.widthM ?? this.stall.widthM;
    const d = opts.depthM ?? this.stall.depthM;
    const col = GARAGE_GRID.columnM;
    const row = this.rows++;
    let x = x0;
    for (let i = 0; i < count; i++) {
      // A column on the island behind the heads, on the line between two spaces, so
      // the spaces of one row stay side by side (a station's run of spaces too).
      if (
        opts.columnEvery != null &&
        opts.drawColumns !== false &&
        i > 0 &&
        i % opts.columnEvery === 0
      ) {
        const cz = headZ - dir * (ISLAND_M / 2);
        this.rect('pillar', x - col / 2, cz - col / 2, col, col);
      }
      const z = dir === 1 ? headZ : headZ - d;
      this.numbers += 1;
      const id = this.rect('parking_space', x, z, w, d, {
        stallAngle: 90,
        spaceNumber: String(this.numbers),
      });
      this.spaces.push({
        id,
        row,
        kind: 'car',
        head: pt(x + w / 2, headZ),
        corner: pt(x, z),
        angleDeg: dir === 1 ? 0 : 180,
      });
      x += w;
    }
    return x;
  }

  /**
   * Truck and coach pull-through lanes along +x from `x0`, the first from
   * `z0`, each with its dispenser island on its low z side (the vehicle's
   * left, `freeSpotRects`; the bay draws the island). Returns the z past the last lane.
   */
  lanes(x0: number, z0: number, count: number): number {
    const lane = FREE_SPOT_DIMENSIONS.truck_pull_through;
    const row = this.rows++;
    let z = z0;
    for (let i = 0; i < count; i++) {
      const id = this.rect('pull_through_bay', x0, z, lane.lengthM, lane.widthM);
      this.spaces.push({
        id,
        row,
        kind: 'truck_pull_through',
        head: pt(x0 + lane.lengthM / 2, z),
        corner: pt(x0, z),
        angleDeg: 0,
      });
      z += LANE_PITCH_M;
    }
    return z - LANE_PITCH_M + lane.widthM;
  }
}

/** A station's spot type at a site of this type, given the spaces the template drew. */
function spotTypeOf(station: Station, laneSite: boolean, hasLanes: boolean): FreeSpotType {
  if (!hasLanes) return 'car';
  const kind = stationKind(station);
  if (kind.depot === 'truck') return 'truck_pull_through';
  // A truck and coach site parks every DC vehicle in a lane; a hub only its trucks.
  return laneSite && kind.charging === 'dc' ? 'truck_pull_through' : 'car';
}

function stationKind(station: Station) {
  return 'units' in station && station.units != null
    ? layoutKindOfStation({ evses: station.evses, units: station.units })
    : layoutStationKind(
        station.evses.flatMap((e) => e.connectors),
        Math.max(1, station.evses.length),
      );
}

function spotsOf(station: Station): number {
  return stationFreeSpotCount(Math.max(1, station.evses.length), stationKind(station));
}

/**
 * Puts each station at the head of a run of spaces of its spot type in one
 * row (DC first, then AC) and each of its EVSEs on one of them, in the
 * order its spots lie (`freeSpotRects`).
 */
function placeStations(
  floors: Array<{ floor: DesignFloor; builder: FloorBuilder }>,
  stations: readonly Station[],
  laneSite: boolean,
  report: ReportItem[],
  stall: TemplateStall,
): Map<string, FreePlacement> {
  const placements = new Map<string, FreePlacement>();
  const free = floors.flatMap(({ floor, builder }) => builder.spaces.map((s) => ({ floor, ...s })));
  const hasLanes = free.some((s) => s.kind === 'truck_pull_through');
  const used = new Set<string>();
  const ordered = [...stations].sort(
    (a, b) => Number(a.chargingKind !== 'dc') - Number(b.chargingKind !== 'dc'),
  );
  for (const st of ordered) {
    const type = spotTypeOf(st, laneSite, hasLanes);
    const n = spotsOf(st);
    const evses = [...st.evses].sort((a, b) => a.evseId - b.evseId);
    // The first run of n unused spaces of the type, side by side in one row.
    let run: typeof free | null = null;
    for (let i = 0; i + n <= free.length && run == null; i++) {
      const cand = free.slice(i, i + n);
      if (
        cand.every((s) => s.kind === type && !used.has(s.id)) &&
        cand.every((s) => s.row === cand[0]?.row && s.floor === cand[0].floor)
      ) {
        run = cand;
      }
    }
    if (run == null || run[0] == null) {
      for (const e of evses) {
        report.push({
          code: 'evse_without_space',
          refId: st.id,
          detail: `EVSE ${String(e.evseId)}`,
        });
      }
      continue;
    }
    for (const s of run) used.add(s.id);
    const first = run[0];
    const rects = freeSpotRects(n, type);
    const angle = first.angleDeg;
    const turn = (lx: number, lz: number) => freeToSite({ x: 0, z: 0, rotationDeg: angle }, lx, lz);
    let anchorWorld: Point;
    let anchorLocal: { x: number; z: number };
    if (type === 'truck_pull_through') {
      anchorWorld = first.corner;
      anchorLocal = { x: rects[0]?.minX ?? 0, z: rects[0]?.minZ ?? 0 };
    } else {
      anchorWorld = pt(
        run.reduce((sum, s) => sum + s.head.x, 0) / run.length,
        run.reduce((sum, s) => sum + s.head.z, 0) / run.length,
      );
      const minX = Math.min(...rects.map((r) => r.minX));
      const maxX = Math.max(...rects.map((r) => r.maxX));
      anchorLocal = { x: (minX + maxX) / 2, z: rects[0]?.minZ ?? 0 };
    }
    const off = turn(anchorLocal.x, anchorLocal.z);
    const placement: FreePlacement = {
      x: r3(anchorWorld.x - off.x),
      z: r3(anchorWorld.z - off.z),
      rotationDeg: angle,
      ...(type !== 'car' ? { spotType: type } : {}),
    };
    placements.set(st.id, placement);
    const equipment: PlacedEquipment = {
      id: `station:${st.id}`,
      kind: 'station',
      refId: st.id,
      at: pt(placement.x, placement.z),
      angleDeg: angle,
      readOnly: true,
      hidden: false,
    };
    first.floor.equipment.push(equipment);
    // Each EVSE on the space under its spot (the spot of the last drawn EVSE for any past it).
    evses.forEach((e, i) => {
      const rect = rects[Math.min(i, rects.length - 1)];
      if (rect == null) return;
      const c = freeToSite(placement, (rect.minX + rect.maxX) / 2, (rect.minZ + rect.maxZ) / 2);
      const space = run.reduce((best, s) => {
        const sc = spaceCenter(s, stall.depthM);
        const bc = spaceCenter(best, stall.depthM);
        return (sc.x - c.x) ** 2 + (sc.z - c.z) ** 2 < (bc.x - c.x) ** 2 + (bc.z - c.z) ** 2
          ? s
          : best;
      }, first);
      const link: EvseSpace = { stationId: st.id, evseId: e.evseId, spaceId: space.id };
      first.floor.evseSpaces.push(link);
    });
  }
  return placements;
}

function spaceCenter(s: TemplateSpace, stallDepthM: number): Point {
  if (s.kind === 'truck_pull_through') {
    const lane = FREE_SPOT_DIMENSIONS.truck_pull_through;
    return { x: s.corner.x + lane.lengthM / 2, z: s.corner.z + lane.widthM / 2 };
  }
  const half = stallDepthM / 2;
  return { x: s.head.x, z: s.head.z + (s.angleDeg === 180 ? -half : half) };
}

/** The rows of car spaces a drawn canopy does not cover yet: where a solar carport can stand. */
function openRowsOf(b: FloorBuilder | undefined): Array<{ at: Point; angleDeg: number }> {
  if (b == null) return [];
  const canopies = b.elements.flatMap((e) => (e.kind === 'charging_canopy' ? [e.geometry] : []));
  const rows = new Map<number, TemplateSpace[]>();
  for (const s of b.spaces) {
    if (s.kind !== 'car') continue;
    rows.set(s.row, [...(rows.get(s.row) ?? []), s]);
  }
  return [...rows.values()].flatMap((spaces) => {
    const first = spaces[0];
    if (first == null) return [];
    const cs = spaces.map(spaceCenter);
    const at = pt(
      cs.reduce((n, c) => n + c.x, 0) / cs.length,
      cs.reduce((n, c) => n + c.z, 0) / cs.length,
    );
    const covered = canopies.some(
      (g) =>
        Math.abs(at.x - g.center.x) <= g.widthM / 2 && Math.abs(at.z - g.center.z) <= g.depthM / 2,
    );
    return covered ? [] : [{ at, angleDeg: first.angleDeg }];
  });
}

function floorOf(id: string, name: string, level: number, b: FloorBuilder): DesignFloor {
  return {
    id,
    name,
    level,
    facingDeg: 0,
    elements: b.elements,
    equipment: [],
    evseSpaces: [],
    plan: null,
  };
}

/**
 * A double-loaded parking area from (x0, z0): rows facing each other across
 * two-way aisles, rows that stand back to back on a curbed island (where
 * their chargers stand), a curbed strip along the first row's head and
 * lighting poles on the islands. Returns its size.
 */
function parkingArea(
  b: FloorBuilder,
  x0: number,
  z0: number,
  spaces: number,
  perRow: number,
  opts: {
    columnEvery?: number;
    drawColumns?: boolean;
    oneWay?: boolean;
    islands?: boolean;
    poles?: boolean;
    paved?: boolean;
  } = {},
): { width: number; depth: number; aisles: number[] } {
  const rows = Math.max(1, Math.ceil(spaces / perRow));
  const aisle = b.stall.aisleTwoWayM;
  const islands = opts.islands !== false;
  let z = z0;
  let left = spaces;
  let width = 0;
  const aisles: number[] = [];
  const islandZs: number[] = [];
  if (islands) {
    islandZs.push(z0 - ISLAND_M);
  }
  for (let r = 0; r < rows; r++) {
    const count = Math.min(perRow, left);
    left -= count;
    const dir: 1 | -1 = r % 2 === 0 ? 1 : -1;
    if (r > 0 && dir === 1 && islands) {
      islandZs.push(z);
      z += ISLAND_M;
    }
    const head = dir === 1 ? z : z + b.stall.depthM;
    // Rows back to back share their island's columns: the row after the island draws them.
    const columns = dir === 1 || r === rows - 1;
    const end = b.row(x0, head, count, dir, {
      ...opts,
      ...(columns ? {} : { drawColumns: false }),
    });
    width = Math.max(width, end - x0);
    z += b.stall.depthM;
    if (r % 2 === 0) {
      aisles.push(z + aisle / 2);
      z += aisle;
    }
  }
  // A closing island after the last row is part of the area: what is placed past its depth clears it.
  if (rows % 2 === 0 && islands) {
    islandZs.push(z);
    z += ISLAND_M;
  }
  const w = Math.max(width, 1);
  for (const iz of islandZs) {
    b.box('curb_island', x0, iz, w, ISLAND_M);
    if (opts.poles === true) {
      for (let x = x0 + 4 * b.stall.widthM; x < x0 + w - 1; x += 8 * b.stall.widthM) {
        b.point('lighting_pole', pt(x, iz + ISLAND_M / 2), 0);
      }
    }
  }
  for (const az of aisles) {
    b.line('lane', [pt(x0 - 3, az), pt(x0 + w + 3, az)], aisle, { oneWay: opts.oneWay ?? false });
  }
  if (opts.paved !== false) b.box('paved_area', x0 - 3, z0, w + 6, z - z0);
  return { width: w, depth: z - z0, aisles };
}

/** A row of trees along x on the grass. */
function trees(b: FloorBuilder, x0: number, x1: number, z: number, pitch = 9): void {
  for (let x = x0; x <= x1; x += pitch) b.point('tree', pt(x, z), 0);
}

/** The counts a site's own stations need on each template (spare parking as real sites have). */
export function templateCounts(type: DesignSiteType, stations: readonly Station[]): TemplateCounts {
  const truckSpots = stations
    .filter((s) => stationKind(s).depot === 'truck')
    .reduce((n, s) => n + spotsOf(s), 0);
  const dcSpots = stations
    .filter((s) => s.chargingKind === 'dc' && stationKind(s).depot !== 'truck')
    .reduce((n, s) => n + spotsOf(s), 0);
  const all = stations.reduce((n, s) => n + spotsOf(s), 0);
  const carSpots = all - truckSpots;
  // Rows end whole at every station, so leave a station's width of slack per row.
  const slack = Math.max(0, ...stations.map(spotsOf));
  switch (type) {
    case 'blank':
      return { spaces: carSpots, bays: truckSpots };
    case 'single_family_home':
      return { spaces: Math.max(2, all) };
    case 'multifamily':
      return { spaces: Math.max(12, Math.ceil(all * 1.5) + slack) };
    case 'underground_garage':
      return { spaces: Math.max(24, all + 8 + slack * 2) };
    case 'multi_storey':
      return { spaces: Math.max(20, Math.ceil(all / 2) + 4 + slack * 2), floors: 3 };
    case 'large_public':
      return { spaces: Math.max(60, all * 2 + slack * 2) };
    case 'fast_charging_hub':
      return { spaces: Math.max(6, carSpots + slack), bays: Math.max(2, truckSpots) };
    case 'truck_coach':
      return {
        spaces: Math.max(0, carSpots - dcSpots),
        bays: Math.max(4, truckSpots + dcSpots + 2),
      };
    case 'campus':
      return { spaces: Math.max(60, all * 2 + slack * 3), areas: 3 };
  }
}

export function designTemplate(
  type: DesignSiteType,
  counts: TemplateCounts,
  stations: readonly Station[],
  /** The site's solar carports: on a hub one of them is the charging row's canopy. */
  solarCanopies = 0,
  /** The car stall and two-way aisle of the site's region (US by default, `templateStall`). */
  stall: TemplateStall = STALL_90,
): TemplateResult {
  const report: ReportItem[] = [];
  const built: Array<{ floor: DesignFloor; builder: FloorBuilder }> = [];
  const add = (id: string, name: string, level: number, b: FloorBuilder) => {
    const floor = floorOf(id, name, level, b);
    built.push({ floor, builder: b });
    return floor;
  };
  const spaces = Math.max(1, counts.spaces);
  // A row holds the longest run of spaces one station takes (a station with units).
  const longest = Math.max(1, ...stations.map(spotsOf));
  const rowOf = (n: number, step = 1): number => Math.ceil(Math.max(n, longest) / step) * step;
  // The equipment pad: on the grass beside the area, stepping along it.
  let pad = { at: pt(-8, 0), step: pt(0, 6), floorId: 'ground' };
  switch (type) {
    case 'blank': {
      // Only what the site's chargers need: their spaces and truck lanes on the
      // grass, rows a two-way aisle apart so the drawing can grow around them.
      const b = new FloorBuilder('', stall);
      const perRow = rowOf(Math.min(BLANK_ROW_SPACES, Math.max(1, counts.spaces)));
      let z = 0;
      for (let left = counts.spaces; left > 0; left -= perRow) {
        b.row(0, z, Math.min(perRow, left), 1);
        z += stall.depthM + stall.aisleTwoWayM;
      }
      const bays = Math.max(0, counts.bays ?? 0);
      if (bays > 0) b.lanes(0, z, bays);
      pad = { at: pt(-8, 0), step: pt(0, 6), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'single_family_home': {
      const b = new FloorBuilder('', stall);
      const w = RESIDENTIAL.garageSpaceWidthM;
      const d = RESIDENTIAL.garageSpaceDepthM;
      // Two spaces on the driveway at the garage wall; more on a parking pad beside the house.
      const garage = Math.min(2, spaces);
      const extra = Math.max(0, spaces - garage);
      const houseW = 12;
      // The house behind a 1.2 m strip at the garage wall, where the chargers stand.
      b.box('building', -2, -11.2, houseW, 10, {
        heightM: 7,
        facadeEdge: 2,
        style: 'garage_house',
      });
      b.box('paved_area', 0, -1.2, garage * w, d + 1.2 + 6);
      b.row(0, 0, garage, 1, { widthM: w, depthM: d });
      let right = garage * w;
      if (extra > 0) {
        const x0 = houseW + 2;
        b.box('curb_island', x0, -ISLAND_M, extra * stall.widthM, ISLAND_M);
        b.box('paved_area', x0 - 1, 0, extra * stall.widthM + 2, stall.depthM + 6);
        right = b.row(x0, 0, extra, 1);
      }
      b.line('walkway', [pt(garage * w + 1.2, -1.2), pt(garage * w + 1.2, d + 6)], WALKWAY_M);
      b.line('street', [pt(-30, d + 10.5), pt(right + 30, d + 10.5)], 9);
      trees(b, right + 5, right + 14, d / 2);
      b.point('tree', pt(-6, d / 2), 0);
      pad = { at: pt(-5, -2), step: pt(-4, 0), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'multifamily': {
      const b = new FloorBuilder('', stall);
      const perRow = rowOf(Math.max(6, Math.min(16, Math.ceil(spaces / 2))));
      const area = parkingArea(b, 0, 0, spaces, perRow, { poles: true });
      const width = Math.max(area.width, 24);
      b.box('building', -3, -ISLAND_M - WALKWAY_M - 14, width + 6, 14, {
        heightM: 8,
        facadeEdge: 2,
        style: 'apartment_block',
      });
      b.line(
        'walkway',
        [pt(-3, -ISLAND_M - WALKWAY_M / 2), pt(width + 3, -ISLAND_M - WALKWAY_M / 2)],
        WALKWAY_M,
      );
      const aisleZ = area.aisles[0] ?? stall.depthM + stall.aisleTwoWayM / 2;
      b.line('lane', [pt(area.width + 3, aisleZ), pt(area.width + 18, aisleZ)], 6, {
        oneWay: false,
      });
      b.line('street', [pt(area.width + 21, -40), pt(area.width + 21, area.depth + 30)], 9);
      trees(b, 0, area.width, area.depth + 5);
      pad = { at: pt(-8, 2), step: pt(0, 6), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'underground_garage':
    case 'multi_storey': {
      const levels =
        type === 'underground_garage'
          ? [-1]
          : Array.from({ length: Math.max(2, counts.floors ?? 2) }, (_, i) => i);
      const perRow = rowOf(GARAGE_GRID.stallsBetweenColumns * 4, GARAGE_GRID.stallsBetweenColumns);
      levels.forEach((level, i) => {
        const b = new FloorBuilder(`l${String(level)}-`, stall);
        const roof = type === 'multi_storey' && i === levels.length - 1;
        const area = parkingArea(b, 0, 0, spaces, perRow, {
          columnEvery: GARAGE_GRID.stallsBetweenColumns,
          drawColumns: !roof,
          islands: true,
          // The level's concrete slab below is its floor.
          paved: false,
        });
        const rampLength =
          GARAGE_RAMP.storeyRiseM / GARAGE_RAMP.maxSlope + 2 * GARAGE_RAMP.transitionM;
        const rampX = area.width + 4;
        if (!roof) {
          const up = GARAGE_RAMP.storeyRiseM;
          b.rect('ramp', rampX, 0, GARAGE_RAMP.laneOneWayM, rampLength, {
            riseM: up,
            ...(type === 'multi_storey' ? { toFloorId: `level-${String(level + 1)}` } : {}),
          });
          b.rect('ramp', rampX + GARAGE_RAMP.laneOneWayM, 0, GARAGE_RAMP.laneOneWayM, rampLength, {
            riseM: -up,
            ...(type === 'multi_storey' ? { toFloorId: `level-${String(level + 1)}` } : {}),
          });
        }
        if (i === 0) {
          b.point('road_sign', pt(rampX - 0.5, rampLength + 1), 0, { face: 'entrance' });
          b.point('road_sign', pt(rampX + 2 * GARAGE_RAMP.laneOneWayM + 0.5, rampLength + 1), 0, {
            face: 'exit',
          });
          b.point('height_clearance_bar', pt(rampX + GARAGE_RAMP.laneOneWayM, rampLength + 2), 0, {
            clearanceM: CLEAR_HEIGHT.carM,
            spanM: 2 * GARAGE_RAMP.laneOneWayM,
          });
        }
        // The stair and elevator core reach every level, the roof included.
        const coreZ = area.depth + 1;
        b.rect('stair_core', 0, coreZ, STAIR_CORE.widthM, STAIR_CORE.depthM);
        b.rect(
          'elevator_core',
          STAIR_CORE.widthM + 0.5,
          coreZ,
          ELEVATOR_CORE.widthM,
          ELEVATOR_CORE.depthM,
        );
        // The level's slab, and its perimeter: the retaining wall of a level below
        // ground, a 42 in spandrel round an open deck (IBC 2021 1015.3 guard height).
        const x1 = rampX + 2 * GARAGE_RAMP.laneOneWayM + 1;
        const z0 = -ISLAND_M - 0.5;
        const z1 = coreZ + STAIR_CORE.depthM + 1;
        b.box('paved_area', -4, z0, x1 + 4, z1 - z0, { appearance: GARAGE_CONCRETE });
        // Open where the ramps leave the level.
        const wall = roof
          ? [pt(-4, z0), pt(x1, z0), pt(x1, z1), pt(-4, z1), pt(-4, z0)]
          : [
              pt(rampX + 2 * GARAGE_RAMP.laneOneWayM, z1),
              pt(x1, z1),
              pt(x1, z0),
              pt(-4, z0),
              pt(-4, z1),
              pt(rampX, z1),
            ];
        b.line('wall', wall, 0.3, {
          heightM: type === 'underground_garage' ? 2.8 : 1.067,
          appearance: GARAGE_CONCRETE,
        });
        const name =
          type === 'underground_garage'
            ? 'Level -1'
            : roof
              ? 'Roof'
              : level === 0
                ? 'Ground'
                : `Level ${String(level)}`;
        add(type === 'underground_garage' ? 'level--1' : `level-${String(level)}`, name, level, b);
      });
      pad = {
        at: pt(-10, 2),
        step: pt(0, 6),
        floorId: type === 'underground_garage' ? 'level--1' : 'level-0',
      };
      break;
    }
    case 'large_public': {
      const b = new FloorBuilder('', stall);
      const area = parkingArea(b, 0, 0, spaces, rowOf(20), { oneWay: false, poles: true });
      // Entrance and exit drives at both ends, from the aisles out to the street.
      const drive = stall.aisleTwoWayM;
      for (const [dx, face] of [
        [-3 - drive / 2, 'entrance'],
        [area.width + 3 + drive / 2, 'exit'],
      ] as const) {
        b.line('lane', [pt(dx, area.aisles[0] ?? 0), pt(dx, area.depth + 8 - 4.5)], drive, {
          oneWay: false,
        });
        b.point(
          'road_sign',
          pt(dx + (face === 'entrance' ? -drive / 2 - 0.6 : drive / 2 + 0.6), area.depth + 2),
          0,
          { face },
        );
      }
      for (const az of area.aisles) b.point('direction_arrow', pt(area.width / 2, az), 0);
      const aisleZ = area.aisles[0] ?? 0;
      b.rect(
        'pedestrian_crossing',
        area.width / 2 + 3,
        aisleZ - stall.aisleTwoWayM / 2,
        MARKINGS.crosswalkM,
        stall.aisleTwoWayM,
      );
      // The store the car park serves, behind a sidewalk at the far edge.
      b.box('building', -3, -ISLAND_M - WALKWAY_M - 3 - 18, area.width + 6, 18, {
        heightM: 8,
        facadeEdge: 2,
        style: 'retail_store',
      });
      b.line(
        'walkway',
        [pt(-3, -ISLAND_M - 2.2), pt(area.width + 3, -ISLAND_M - 2.2)],
        WALKWAY_M + 2,
      );
      b.line('street', [pt(-40, area.depth + 8), pt(area.width + 40, area.depth + 8)], 9);
      trees(b, 4, area.width - 4, area.depth + 5, 8);
      // Away from the lot: the ring road runs down its left side.
      pad = { at: pt(-9, 2), step: pt(-6, 0), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'fast_charging_hub': {
      const b = new FloorBuilder('', stall);
      const width = spaces * stall.widthM;
      b.box('curb_island', 0, -ISLAND_M, Math.max(width, 3), ISLAND_M);
      b.row(0, 0, spaces, 1);
      // The canopy over the charging row; a site's own solar carport takes its place.
      if (solarCanopies === 0) {
        b.rect('charging_canopy', 0, -ISLAND_M, Math.max(width, 3), stall.depthM + ISLAND_M);
      }
      const bays = Math.max(0, counts.bays ?? 2);
      const lanesZ = stall.depthM + stall.aisleTwoWayM + 3;
      const lanesEnd = bays > 0 ? b.lanes(0, lanesZ, bays) : stall.depthM + stall.aisleTwoWayM;
      const right = Math.max(width, FREE_SPOT_DIMENSIONS.truck_pull_through.lengthM);
      const laneZ = stall.depthM + stall.aisleTwoWayM / 2;
      b.line('lane', [pt(-12, laneZ), pt(right + 12, laneZ)], stall.aisleTwoWayM, {
        oneWay: true,
      });
      b.point('direction_arrow', pt(right / 2, laneZ), 0);
      b.box('building', right + 14, -ISLAND_M, 16, 11, {
        heightM: 4.5,
        facadeEdge: 3,
        style: 'convenience_store',
      });
      b.box('paved_area', -12, -ISLAND_M, right + 24, lanesEnd + 6 + ISLAND_M);
      b.point('road_sign', pt(-13, lanesEnd + 4), 0, { face: 'entrance' });
      b.point('road_sign', pt(right + 13, lanesEnd + 4), 0, { face: 'exit' });
      b.line('street', [pt(-50, lanesEnd + 11), pt(right + 50, lanesEnd + 11)], 9);
      trees(b, right + 14, right + 30, -ISLAND_M - 4, 8);
      pad = { at: pt(-17, 0), step: pt(0, 6), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'truck_coach': {
      const b = new FloorBuilder('', stall);
      const bays = Math.max(1, counts.bays ?? spaces);
      const lane = FREE_SPOT_DIMENSIONS.truck_pull_through;
      const x0 = TRUCK_BAY.exitRoadM + 4;
      const depth = b.lanes(x0, 3, bays) + 3;
      const left = TRUCK_BAY.exitRoadM / 2;
      const right = x0 + lane.lengthM + 4 + TRUCK_BAY.exitRoadM / 2;
      b.line('lane', [pt(left, depth + 10), pt(left, -6)], TRUCK_BAY.exitRoadM, { oneWay: true });
      b.line('lane', [pt(right, -6), pt(right, depth + 10)], TRUCK_BAY.exitRoadM, {
        oneWay: true,
      });
      b.point('direction_arrow', pt(left, depth / 2), 270);
      b.point('direction_arrow', pt(right, depth / 2), 90);
      const totalW = right + TRUCK_BAY.exitRoadM / 2;
      b.box('paved_area', 0, -6, totalW, depth + 16);
      // Cars of the drivers and of AC charging on a row beside the lounge.
      const cars = Math.max(0, counts.spaces);
      if (cars > 0) {
        b.box('curb_island', totalW + 6, -6 - ISLAND_M, cars * stall.widthM, ISLAND_M);
        b.row(totalW + 6, -6, cars, 1);
        b.box('paved_area', totalW, -6, cars * stall.widthM + 9, stall.depthM + stall.aisleTwoWayM);
      }
      b.box('building', totalW + 6, -6 - ISLAND_M - 12, Math.max(14, cars * 2.6), 10, {
        heightM: 4.5,
        facadeEdge: 2,
        style: 'convenience_store',
      });
      b.point('road_sign', pt(right + 5, depth + 9), 0, { face: 'entrance' });
      b.line('street', [pt(-40, depth + 14), pt(totalW + 60, depth + 14)], 10);
      pad = { at: pt(-8, 2), step: pt(0, 6), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
    case 'campus': {
      const b = new FloorBuilder('', stall);
      const areas = Math.max(2, counts.areas ?? 2);
      const per = Math.ceil(spaces / areas);
      let x = 0;
      let left = spaces;
      for (let a = 0; a < areas; a++) {
        const n = Math.min(per, left);
        left -= n;
        const area = parkingArea(b, x, 0, Math.max(1, n), rowOf(10), { poles: true });
        const w = Math.max(30, area.width);
        b.box('building', x, -ISLAND_M - WALKWAY_M - 3 - 20, w, 20, {
          heightM: 8,
          facadeEdge: 2,
          style: 'office',
        });
        b.line(
          'walkway',
          [pt(x - 3, -ISLAND_M - 1.8), pt(x + w + 3, -ISLAND_M - 1.8)],
          WALKWAY_M + 1,
        );
        // The drive from the area's first aisle out to the street, past its right end.
        const driveX = x + area.width + 3 + stall.aisleTwoWayM / 2;
        b.line(
          'lane',
          [pt(driveX, area.aisles[0] ?? 0), pt(driveX, 45 - 4.5)],
          stall.aisleTwoWayM,
          {
            oneWay: false,
          },
        );
        trees(b, x, x + area.width - 4, area.depth + 5);
        x += Math.max(w, area.width + 3 + stall.aisleTwoWayM) + 14;
        if (a < areas - 1) {
          b.line('walkway', [pt(x - 5, -ISLAND_M - 1.8), pt(x - 5, 40)], WALKWAY_M + 1);
        }
      }
      b.line('street', [pt(-30, 45), pt(x + 20, 45)], 9);
      pad = { at: pt(-9, 2), step: pt(0, 6), floorId: 'ground' };
      add('ground', 'Ground', 0, b);
      break;
    }
  }
  const placements = placeStations(built, stations, type === 'truck_coach', report, stall);
  return {
    floors: built.map((x) => x.floor),
    report,
    placements,
    pad,
    openRows: openRowsOf(built.find((x) => x.floor.id === pad.floorId)?.builder),
  };
}
