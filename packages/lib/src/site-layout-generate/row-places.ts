// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the stations of a large automatic parking lot stand: in whole rows.
// The DC chargers fill rows from the end the power equipment stands at, one
// charger beside the other, the AC chargers whole rows from the other end of
// the lot, so the cable of a row runs straight along it and the free spots lie
// together between the two. The stations a service transformer feeds (a power
// area) stand together, its transformer at the end of their rows. Pure.

import {
  TRANSFORMER_CLEARANCE_M,
  DEFAULT_TRANSFORMER_PITCH_M,
  bayToPosition,
  LAYOUT_GRID_LIMITS,
  lotRowsFor,
  ROW_REACH_M,
  chargerPlacementOf,
  layoutEquipmentGround,
  positionToBay,
  sharesSpotPair,
  spanSpots,
  spotCenterM,
  spotPairPartner,
  stationSpanCount,
  type LayoutBay,
  type LayoutPoint,
  type LayoutPowerEquipment,
  type LayoutStationKind,
  type SiteDimensions,
  type SiteLayoutSettings,
} from '../site-layout.js';

export interface RowStation {
  id: string;
  /** Undefined before its connectors are known: it joins the AC rows. */
  kind: LayoutStationKind | undefined;
}

type Side = 'left' | 'right';

interface Area {
  /** The service transformer; null for stations fed by none. */
  transformerId: string | null;
  dc: RowStation[];
  ac: RowStation[];
}

export interface RowPlaces {
  /** The rows of the lot: those the chargers fill, and one or two to spare (`lotRowsFor`). */
  rows: number;
  places: Map<string, LayoutPoint>;
  /** Where each transformer that feeds stations stands: at the end of its DC rows. */
  transformers: Array<{ id: string; x: number; z: number }>;
}

const isDc = (s: RowStation): boolean => s.kind?.charging === 'dc';

/**
 * The power areas, those with the larger share of DC chargers first, so an
 * area with both kinds has its two groups near each other; stations without a
 * transformer last: a new one joins the end of its group and moves no other.
 */
function areasOf(stations: readonly RowStation[], equipment: LayoutPowerEquipment): Area[] {
  const areas: Area[] = [];
  const byStation = new Map<string, Area>();
  const own = new Set(stations.map((s) => s.id));
  for (const t of equipment.transformers) {
    if (t.kind !== 'service') continue;
    const fed = (t.stationIds ?? []).filter((id) => own.has(id) && !byStation.has(id));
    if (fed.length === 0) continue;
    const area: Area = { transformerId: t.id, dc: [], ac: [] };
    areas.push(area);
    for (const id of fed) byStation.set(id, area);
  }
  const loose: Area = { transformerId: null, dc: [], ac: [] };
  for (const s of stations) (byStation.get(s.id) ?? loose)[isDc(s) ? 'dc' : 'ac'].push(s);
  // The chargers of one panelboard side by side: its step-down transformer names them.
  const boardOf = new Map<string, number>();
  equipment.transformers.forEach((t, i) => {
    if (t.kind !== 'service') for (const id of t.stationIds ?? []) boardOf.set(id, i);
  });
  const board = (s: RowStation): number => boardOf.get(s.id) ?? equipment.transformers.length;
  for (const a of areas) a.ac = [...a.ac].sort((x, y) => board(x) - board(y));
  const share = (a: Area): number => a.dc.length / Math.max(1, a.dc.length + a.ac.length);
  const sorted = areas
    .map((a, i) => ({ a, i }))
    .sort((x, y) => share(y.a) - share(x.a) || x.i - y.i);
  const out = sorted.map(({ a }) => a);
  if (loose.dc.length + loose.ac.length > 0 || out.length === 0) out.push(loose);
  return out;
}

const spotsOf = (stations: readonly RowStation[], settings: SiteLayoutSettings): number =>
  stations.reduce(
    (n, s) => n + (sharesSpotPair(s.kind, settings) ? 2 : stationSpanCount(s.kind, settings)),
    0,
  );

/**
 * Fills one run of stations into rows, each row from the equipment's end,
 * first fit in order. The rows it took, or null when they do not hold it.
 */
function fillRows(
  run: readonly RowStation[],
  rows: readonly LayoutBay[][],
  settings: SiteLayoutSettings,
  held: Set<string>,
  places: Map<string, LayoutPoint>,
): number | null {
  const key = (b: LayoutBay): string => `${String(b.col)}:${String(b.row)}`;
  const allowed = rows.map((row) => new Set(row.map(key)));
  let rowsUsed = 0;
  for (const s of run) {
    const span = stationSpanCount(s.kind, settings);
    const pair = span === 1 && sharesSpotPair(s.kind, settings);
    let done = false;
    for (const [i, row] of rows.entries()) {
      for (const bay of row) {
        if (held.has(key(bay))) continue;
        const partner = pair ? spotPairPartner(bay, settings) : null;
        const spots = pair
          ? partner == null
            ? null
            : [bay, partner]
          : spanSpots(bay, span, settings);
        if (
          spots == null ||
          spots.some((b) => held.has(key(b)) || allowed[i]?.has(key(b)) !== true)
        ) {
          continue;
        }
        for (const b of spots) held.add(key(b));
        places.set(s.id, bayToPosition(bay));
        rowsUsed = Math.max(rowsUsed, i + 1);
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) return null;
  }
  return rowsUsed;
}

/**
 * The places of every station on the lot `settings`, and of the transformers
 * that feed them; null when the lot has not enough rows.
 */
export function placeInRows(
  stations: readonly RowStation[],
  equipment: LayoutPowerEquipment,
  settings: SiteLayoutSettings,
  d: SiteDimensions,
): RowPlaces | null {
  const cols = settings.spotsPerRow;
  // On the islands the lot gets the rows the chargers fill: they are placed on the deepest lot
  // first, the AC rows then move up.
  const deep = LAYOUT_GRID_LIMITS.rows.max;
  const areas = areasOf(stations, equipment);
  const edge = chargerPlacementOf(settings) === 'lot_edge';
  const rowNumbers = edge ? [0, settings.rows - 1] : Array.from({ length: deep }, (_, r) => r);
  // A row longer than one reach has equipment at both ends, each area's DC rows
  // from its side to the middle.
  const twoSides = !edge && cols * d.spotWidthM > ROW_REACH_M && areas.length > 1;
  // Even halves: a pedestal between two spots never lies across the middle.
  const middle = twoSides ? 2 * Math.floor(cols / 4) : 0;
  /** A row's spots from the end its equipment stands at; a DC row of a wide lot ends at the middle. */
  const rowOf = (side: Side, row: number, half: boolean): LayoutBay[] => {
    const from = half && side === 'right' ? middle : 0;
    const to = half && side === 'left' ? middle : cols;
    const spots = Array.from({ length: to - from }, (_, i) => ({ col: from + i, row }));
    return side === 'right' ? spots.reverse() : spots;
  };
  const sideOf = new Map<Area, Side>();
  const load = { left: 0, right: 0 };
  for (const a of areas) {
    // The areas with DC chargers share the two sides evenly, the others take turns.
    const left = twoSides && load.left < load.right;
    const side: Side = left ? 'left' : 'right';
    sideOf.set(a, side);
    load[side] += a.dc.length > 0 ? spotsOf(a.dc, settings) : 1;
  }
  const places = new Map<string, LayoutPoint>();
  const held = new Set<string>();
  const lot = edge ? settings : { ...settings, rows: deep };
  let dcRows = 0;
  for (const side of ['right', 'left'] as const) {
    const run = areas.filter((a) => sideOf.get(a) === side).flatMap((a) => a.dc);
    const used = fillRows(
      run,
      rowNumbers.map((r) => rowOf(side, r, twoSides)),
      lot,
      held,
      places,
    );
    if (used == null) return null;
    dcRows = Math.max(dcRows, used);
  }
  // Whole rows from the far end, a panelboard's chargers side by side.
  const fed = areas.filter((a) => a.transformerId != null).reverse();
  const loose = areas.filter((a) => a.transformerId == null);
  const ac = fillRows(
    [...fed, ...loose].flatMap((a) => a.ac),
    rowNumbers
      .slice(dcRows)
      .reverse()
      .map((r) => rowOf('right', r, false)),
    lot,
    held,
    places,
  );
  if (ac == null) return null;
  const rows = edge ? settings.rows : lotRowsFor(dcRows + ac);
  if (dcRows + ac > rows) return null;
  if (!edge) {
    for (const [id, at] of places) {
      const bay = positionToBay(at);
      if (bay.row >= dcRows) places.set(id, bayToPosition({ ...bay, row: bay.row - deep + rows }));
    }
  }
  return {
    rows,
    places,
    transformers: transformerPlaces(sideOf, places, { ...settings, rows }, d),
  };
}

/** Each area's transformer on the grass at the end its rows start at, level with its DC chargers. */
function transformerPlaces(
  sideOf: ReadonlyMap<Area, Side>,
  places: ReadonlyMap<string, LayoutPoint>,
  settings: SiteLayoutSettings,
  d: SiteDimensions,
): RowPlaces['transformers'] {
  const ground = layoutEquipmentGround(settings, d);
  const round = (v: number): number => Math.round(v * 10) / 10;
  const wanted = [...sideOf].flatMap(([area, side]) => {
    const stations = area.dc.length > 0 ? area.dc : area.ac;
    if (area.transformerId == null || stations.length === 0) return [];
    const zs = stations.flatMap((s) => {
      const at = places.get(s.id);
      return at == null ? [] : [spotCenterM(positionToBay(at), settings, d).z];
    });
    return [{ id: area.transformerId, side, z: zs.reduce((n, z) => n + z, 0) / zs.length }];
  });
  const next: Record<Side, number> = { left: -Infinity, right: -Infinity };
  return wanted
    .sort((a, b) => a.z - b.z)
    .map(({ id, side, z }) => {
      const at = Math.max(z, next[side]);
      next[side] = at + DEFAULT_TRANSFORMER_PITCH_M;
      return {
        id,
        x: round(
          side === 'right'
            ? ground.maxX + TRANSFORMER_CLEARANCE_M
            : ground.minX - TRANSFORMER_CLEARANCE_M,
        ),
        z: round(at),
      };
    });
}
