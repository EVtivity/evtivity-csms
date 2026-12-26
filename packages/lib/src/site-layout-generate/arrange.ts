// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the stations of a site stand before the site layout designer moves
// them: a site without a saved design is arranged from its site type and its
// stations alone, each time it is read; a saved design keeps the places it was
// made from (its base), and only a station added since gets a new one. Pure.

import { placeInRows } from './row-places.js';
import {
  automaticLotSteps,
  bayInLayout,
  DEFAULT_LAYOUT_GRID,
  effectiveLayoutSettings,
  freePlacer,
  firstFreeSlotFor,
  layoutCapacity,
  layoutPositionsOf,
  layoutStationCountsOfKinds,
  layoutStationPlaces,
  LAYOUT_GRID_LIMITS,
  lotStepsFor,
  narrowLot,
  placePowerEquipment,
  positionToBay,
  sharesSpotPair,
  stationFreeSpotCount,
  stationSpanCount,
  usesFreePositions,
  type ChargerPlacement,
  type FreePlacement,
  type LayoutPowerEquipment,
  type LayoutStationKind,
  type PlacedSlot,
  type SiteDimensions,
  type SiteLayoutSettings,
  type SiteType,
} from '../site-layout.js';

/** A station as the arrangement needs it, in the order the site got its stations. */
export interface ArrangedStation {
  id: string;
  /** AC or DC, its depot spot and ports; undefined before its connectors are known. */
  kind: LayoutStationKind | undefined;
  /** Its in-service EVSEs: the spots it brings on a custom site. */
  evseCount: number;
}

/** Where a station stands: its slot of the grid, and on a custom site its point and turn. */
export interface StationPlace {
  x: number;
  y: number;
  free: FreePlacement | null;
}

/** The places and settings a saved design was made from. */
export interface LayoutBase {
  settings: SiteLayoutSettings | null;
  places: Readonly<Record<string, StationPlace>>;
}

export interface ArrangeInput {
  siteType: SiteType;
  chargerPlacement: ChargerPlacement;
  stations: readonly ArrangedStation[];
  equipment: LayoutPowerEquipment;
  /** The lot row picked for a solar carport, by energy asset id. */
  carportRows: ReadonlyMap<string, number>;
  /** The lot of the site's region. */
  dims: SiteDimensions;
  /** The base of the site's saved design; null: arrange every station. */
  base: LayoutBase | null;
  /**
   * Arrange it as v0.1.56 did, every lot 10 spots wide (`narrowLot`): what the
   * conversion of an earlier layout compares with. The settings then name the
   * lot, so nothing sizes it anew.
   */
  asBefore?: boolean | undefined;
}

export interface ArrangedLayout {
  /** The settings the views draw from (`effectiveLayoutSettings`); null: the lot of a small site. */
  settings: SiteLayoutSettings | null;
  /** Every station's place. */
  places: Map<string, StationPlace>;
}

const BARE = { transformers: [], energyAssets: [] };

/**
 * The settings of a site without a saved design: its site type and charger
 * placement, every count left to the stations. The narrow Lot Edge lot, whose
 * size is not read from the stations, is as wide as they need.
 */
function automaticSettings(
  input: ArrangeInput,
  kinds: ReadonlyArray<LayoutStationKind | undefined>,
): SiteLayoutSettings | null {
  const { siteType, chargerPlacement } = input;
  const counts = layoutStationCountsOfKinds([...kinds]);
  const rows = carportRowsOf(input);
  if (siteType === 'parking_lot' && chargerPlacement === 'islands') {
    return rows.length === 0 && input.asBefore !== true
      ? null
      : { ...narrowLot(counts), energyAssets: rows };
  }
  const { spotsPerRow, rows: lotRows, facingDeg } = DEFAULT_LAYOUT_GRID;
  const settings: SiteLayoutSettings = {
    siteType,
    spotsPerRow,
    rows: lotRows,
    facingDeg,
    ...BARE,
    energyAssets: rows,
    ...(siteType === 'parking_lot' ? { chargerPlacement } : {}),
  };
  if (siteType !== 'parking_lot') return settings;
  const needed = (counts.spots ?? counts.total) + 1;
  while (
    layoutCapacity(settings) < needed &&
    settings.spotsPerRow < LAYOUT_GRID_LIMITS.spotsPerRow.max
  ) {
    settings.spotsPerRow += 1;
  }
  return settings;
}

const carportRowsOf = (input: ArrangeInput) =>
  [...input.carportRows].map(([id, row]) => ({ id, row }));

function slotOf(s: ArrangedStation, at: StationPlace, settings: SiteLayoutSettings): PlacedSlot {
  return {
    x: at.x,
    y: at.y,
    charging: s.kind?.charging ?? null,
    pair: sharesSpotPair(s.kind, settings),
    span: stationSpanCount(s.kind, settings),
    unitRun: (s.kind?.units?.length ?? 0) > 0,
  };
}

/**
 * The settings and station places a site is drawn from. The stations of the
 * base stand where it says; the others take, one after the other, the first
 * free spot of their charging kind's group (`firstFreeSlotFor`), on a custom
 * site a place right of the stations before them. The same site gives the
 * same places on every read. A parking lot without a saved design that is past
 * the narrow lot of a small site takes the first of the automatic sizes that
 * holds every station (`automaticLotSteps`): a station added keeps the others
 * where they are until the next size.
 */
export function arrangeStations(input: ArrangeInput): ArrangedLayout {
  const { stations, siteType, chargerPlacement, base, dims } = input;
  const kinds = stations.map((s) => s.kind);
  const narrow = (): ArrangedLayout => {
    const settingsOf = (among: ReadonlyArray<LayoutStationKind | undefined>) =>
      base != null ? base.settings : automaticSettings(input, among);
    const places = placeStations(input, settingsOf);
    const settings = settingsOf(kinds);
    if (input.asBefore !== true || settings == null || chargerPlacement === 'lot_edge') {
      return { settings, places };
    }
    const lot = narrowLot(
      layoutStationCountsOfKinds(kinds),
      [...places.values()].map((p) => positionToBay(p)),
    );
    return {
      settings:
        siteType === 'parking_lot'
          ? { ...settings, spotsPerRow: lot.spotsPerRow, rows: lot.rows }
          : settings,
      places,
    };
  };
  if (base != null || siteType !== 'parking_lot' || input.asBefore === true) return narrow();

  const counts = layoutStationCountsOfKinds(kinds);
  const fits = ({ settings, places }: ArrangedLayout): boolean => {
    const bays = [...places.values()].map((p) => positionToBay(p));
    const drawn = effectiveLayoutSettings(settings, bays, counts, dims);
    return bays.every((b) => bayInLayout(b, drawn));
  };
  const steps = automaticLotSteps(counts, chargerPlacement);
  if (steps.length === 0) {
    const small = narrow();
    if (fits(small)) return small;
  }
  let largest: SiteLayoutSettings | null = null;
  for (const step of steps.length === 0 ? lotStepsFor(counts, chargerPlacement) : steps) {
    const settings: SiteLayoutSettings = {
      siteType,
      ...step,
      facingDeg: DEFAULT_LAYOUT_GRID.facingDeg,
      ...BARE,
      energyAssets: carportRowsOf(input),
      ...(chargerPlacement === 'lot_edge' ? { chargerPlacement } : {}),
    };
    largest = settings;
    const rows = placeInRows(stations, input.equipment, settings, dims);
    if (rows == null) continue;
    return {
      settings: { ...settings, rows: rows.rows, wholeRows: true, transformers: rows.transformers },
      // In the order of the stations, as every arrangement gives them.
      places: new Map(
        stations.flatMap((s) => {
          const at = rows.places.get(s.id);
          return at == null ? [] : [[s.id, { ...at, free: null }] as const];
        }),
      ),
    };
  }
  // More stations than the largest lot holds: the last ones stand below it.
  const settings = largest;
  return settings == null ? narrow() : { settings, places: placeStations(input, () => settings) };
}

/** Every station's place, one after the other, on the lot `settingsOf` gives for the ones so far. */
function placeStations(
  input: ArrangeInput,
  settingsOf: (among: ReadonlyArray<LayoutStationKind | undefined>) => SiteLayoutSettings | null,
): Map<string, StationPlace> {
  const { stations, equipment, dims, base } = input;
  const places = new Map<string, StationPlace>();
  const placed: ArrangedStation[] = [];
  for (const s of stations) {
    const at = base?.places[s.id];
    if (at == null) continue;
    places.set(s.id, at);
    placed.push(s);
  }
  const nextFree = freePlacer(
    placed.flatMap((p) => {
      const placement = places.get(p.id)?.free;
      return placement == null
        ? []
        : [{ placement, spots: stationFreeSpotCount(p.evseCount, p.kind) }];
    }),
  );
  for (const s of stations) {
    if (places.has(s.id)) continue;
    const among = [...placed, s];
    const effective = effectiveLayoutSettings(
      settingsOf(among.map((p) => p.kind)),
      placed.map((p) => positionToBay(places.get(p.id) as StationPlace)),
      layoutStationCountsOfKinds(among.map((p) => p.kind)),
      dims,
    );
    const settings = layoutPositionsOf(
      placePowerEquipment(
        effective,
        equipment,
        layoutStationPlaces(
          placed.map((p) => {
            const at = places.get(p.id) as StationPlace;
            return { id: p.id, positionX: at.x, positionY: at.y, freePosition: at.free };
          }),
          effective,
          dims,
        ),
        dims,
      ),
    );
    const slot = firstFreeSlotFor(
      placed.map((p) => slotOf(p, places.get(p.id) as StationPlace, settings)),
      settings,
      s.kind,
    );
    const free = usesFreePositions(settings)
      ? nextFree(stationFreeSpotCount(s.evseCount, s.kind))
      : null;
    places.set(s.id, { x: slot.x, y: slot.y, free });
    placed.push(s);
  }
  return places;
}
