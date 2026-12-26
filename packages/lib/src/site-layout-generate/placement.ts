// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where every station of a generated layout stands: its bay, pair, spots and pose. Pure.

import { type LayoutStation } from './station.js';
import {
  US_LOT_DIMENSIONS,
  bayToWorld,
  bayTurn,
  depotStationPlacement,
  lotOf,
  stationBackShift,
  type Lot,
  type LotDimensions,
  wallMounted,
} from './lot.js';
import {
  customSplitDispenserXs,
  freeStationPlaces,
  layoutViewStations,
  stationLayoutKindOf,
  type FreeStationPlace,
} from './free-places.js';
import {
  accessibleChargingSpace,
  assignBays,
  bayInLayout,
  bayToPosition,
  freeSpotTypeOf,
  layoutRowLengths,
  positionToBay,
  settlePairs,
  sharesSpotPair,
  showsBatteries,
  showsSolar,
  showsTransformers,
  siteTypeOf,
  spanSpots,
  splitDispenserCount,
  spotPairPartner,
  stationSpanCount,
  type LayoutBay,
  type PlacedLayoutSettings,
  type SiteLayoutSettings,
  usesDepotSpots,
  usesFreePositions,
} from '../site-layout.js';
import { layoutStationIdOf, unitPartnerCol } from './unit-chargers.js';
import { curbPairStalls, stationStalls } from './stalls.js';

type Settings = PlacedLayoutSettings;

/**
 * The spot of every station: its 2D slot, or the nearest free spot when
 * another holds it. A station below or beside the lot keeps its slot there.
 */
export function stationBays(
  stations: readonly LayoutStation[],
  settings: SiteLayoutSettings,
): Map<string, LayoutBay> {
  const cols = Math.max(
    ...layoutRowLengths(settings),
    ...stations.map((s) => positionToBay({ x: s.positionX, y: s.positionY }).col + 1),
  );
  const assigned = assignBays(
    stations.map((s) => ({ x: s.positionX, y: s.positionY })),
    cols,
  );
  const bays = new Map<string, LayoutBay>();
  stations.forEach((s, i) => {
    const bay = assigned[i];
    if (bay != null) bays.set(s.id, bay);
  });
  return bays;
}

/** The unit charger of each view id. */
export function unitChargersOf(stations: readonly LayoutStation[]) {
  return new Map(
    stations.flatMap((s) => (s.unitCharger != null ? [[s.id, s.unitCharger] as const] : [])),
  );
}

/** The run spans of the stations with units (`stationSpanCount`). */
export function unitRunSpansOf(layoutStations: readonly LayoutStation[], settings: Settings) {
  return new Map(
    layoutStations.flatMap((s) => {
      const kind = stationLayoutKindOf(s);
      return (kind.units?.length ?? 0) > 0
        ? [[s.id, stationSpanCount(kind, settings)] as const]
        : [];
    }),
  );
}

/** The partner column of each two-spot unit charger (`unitPartnerCol`). */
export function unitPartnersOf(stations: readonly LayoutStation[]) {
  return new Map(
    stations.flatMap((s) => {
      const col = unitPartnerCol(s);
      return col == null ? [] : [[s.id, col] as const];
    }),
  );
}

/** Dual-port AC pedestals and dual-outlet DC dispensers (two spots each). */
export function sharesPairOf(stations: readonly LayoutStation[], settings: Settings) {
  return new Set(
    stations
      .filter((s) => s.unitCharger == null && sharesSpotPair(stationLayoutKindOf(s), settings))
      .map((s) => s.id),
  );
}

/** DC split systems: a dispenser per EVSE, one spot each (`splitDispenserCount`). */
export function splitSpansOf(stations: readonly LayoutStation[], settings: Settings) {
  return new Map(
    stations.flatMap((s) => {
      // A unit charger is never a split system.
      if (s.unitCharger != null) return [];
      const n = splitDispenserCount(stationLayoutKindOf(s), settings);
      return n > 1 ? [[s.id, n] as const] : [];
    }),
  );
}

/**
 * A depot's dual-outlet bus chargers (`dualOutletBusCharger`) and a street's two-port
 * curb posts (`twoPortCurbPost`): two adjacent bays or parallel spots, held only while
 * the next one is on the layout and no other station's (a stored position from before
 * the rule stays valid and serves its own spot).
 */
export function depotSpansOf(
  stations: readonly LayoutStation[],
  bays: ReadonlyMap<string, LayoutBay>,
  settings: Settings,
) {
  const out = new Map<string, number>();
  if (!usesDepotSpots(settings) && siteTypeOf(settings) !== 'curbside') return out;
  const own = new Set([...bays.values()].map((b) => `${String(b.col)}:${String(b.row)}`));
  for (const s of stations) {
    // A two-EVSE unit charger is one too: its run
    // holds the next bay or spot for it, so the check below passes.
    const span = stationSpanCount(stationLayoutKindOf(s), settings);
    const bay = bays.get(s.id);
    if (span < 2 || bay == null) continue;
    const run = spanSpots(bay, span, settings);
    if (run?.slice(1).every((b) => !own.has(`${String(b.col)}:${String(b.row)}`)) === true) {
      out.set(s.id, span);
    }
  }
  return out;
}

/** AC or DC by station, for where its charger stands in its spot. */
export function kindsOf(stations: readonly LayoutStation[]) {
  return new Map(stations.map((s) => [s.id, s.chargingKind]));
}

/**
 * A pair holds only while its partner spot is free (`settlePairs`): a stored
 * position from before a kind paired stays valid.
 */
export function placedSlotsOf(
  stations: readonly LayoutStation[],
  bays: ReadonlyMap<string, LayoutBay>,
  sharesPair: ReadonlySet<string>,
  splitSpans: ReadonlyMap<string, number>,
  depotSpans: ReadonlyMap<string, number>,
  unitRunSpans: ReadonlyMap<string, number>,
  settings: Settings,
) {
  return settlePairs(
    stations.flatMap((s) => {
      const bay = bays.get(s.id);
      // A station with units holds one run from its first charger's slot.
      const unit = s.unitCharger;
      if (bay == null || (unit != null && unit.index > 0)) return [];
      return [
        {
          id: s.id,
          ...bayToPosition(bay),
          charging: unit?.stationKind ?? s.chargingKind,
          pair: unit == null && sharesPair.has(s.id),
          span:
            unit != null
              ? (unitRunSpans.get(unit.stationUuid) ?? 1)
              : (splitSpans.get(s.id) ?? depotSpans.get(s.id) ?? 1),
          unitRun: unit != null,
        },
      ];
    }),
    settings,
  );
}

export type PlacedSlots = ReturnType<typeof placedSlotsOf>;

export function pairIdsOf(placedSlots: PlacedSlots) {
  return new Set(placedSlots.filter((p) => p.pair).map((p) => p.id));
}

/**
 * The chargers whose spaces hold the accessible space of a saved design, by
 * view id, with the side of the space its aisle lies on.
 */
export type AccessibleHolders = ReadonlyMap<string, 'left' | 'right'>;

/**
 * The accessible charging space. A saved design has drawn whose it is
 * (`holders`): it stays theirs, on the side it was drawn, when a station is
 * added, even one the API put on the slot of its aisle.
 */
export function accessOf(
  placedSlots: PlacedSlots,
  settings: Settings,
  holders?: AccessibleHolders,
): { stall: LayoutBay; aisle: LayoutBay } | null {
  if (holders == null) return accessibleChargingSpace(placedSlots, settings);
  const sides = new Map([...holders].map(([id, side]) => [layoutStationIdOf(id), side]));
  for (const p of placedSlots) {
    const side = sides.get(layoutStationIdOf(p.id));
    if (side == null) continue;
    const bay = positionToBay(p);
    const partner = p.pair ? spotPairPartner(bay, settings) : null;
    const cols = [bay.col, partner?.col ?? bay.col, bay.col + p.span - 1];
    // The aisle lies outside the spots of its charger.
    const stall = side === 'right' ? Math.max(...cols) : Math.min(...cols);
    const aisle = { col: stall + (side === 'right' ? 1 : -1), row: bay.row };
    return bayInLayout(aisle, settings) ? { stall: { col: stall, row: bay.row }, aisle } : null;
  }
  return null;
}

export type Access = ReturnType<typeof accessOf>;

/** The stalls of a station on the grid (`stationStalls`). */
export function stallsOfStation(
  id: string,
  bay: LayoutBay,
  lot: Lot,
  pairIds: ReadonlySet<string>,
  unitPartners: ReadonlyMap<string, number>,
  access: Access,
  splitSpans: ReadonlyMap<string, number>,
) {
  return stationStalls(bay, lot, {
    // A two-spot unit charger stands on the line between its own two spots.
    pair: pairIds.has(id) || unitPartners.has(id),
    access,
    span: splitSpans.get(id),
    partnerCol: unitPartners.get(id),
  });
}

export function freePlacesOf(custom: boolean, stations: readonly LayoutStation[]) {
  return custom ? freeStationPlaces(stations) : new Map<string, FreeStationPlace>();
}

/** A custom site's DC split systems: a dispenser at the head of each car spot. */
export function customDispenserXsOf(
  stationById: ReadonlyMap<string, LayoutStation>,
  id: string,
  place: FreeStationPlace,
): number[] | null {
  const st = stationById.get(id);
  return st == null ? null : customSplitDispenserXs(st, place);
}

/**
 * A depot: each station in its slot's bus bay or truck lane, one spot each; a
 * dual-outlet bus charger on the line between its two bays (`depotSpans`).
 */
export function depotPlacesOf(
  depot: boolean,
  bays: ReadonlyMap<string, LayoutBay>,
  lot: Lot,
  depotSpans: ReadonlyMap<string, number>,
) {
  const places = new Map<string, FreeStationPlace>();
  if (!depot) return places;
  for (const [id, bay] of bays) {
    const placement = depotStationPlacement(bay, lot);
    const spots = depotSpans.get(id) ?? 1;
    if (spots > 1) {
      const last = depotStationPlacement({ col: bay.col + spots - 1, row: bay.row }, lot);
      places.set(id, { placement: { ...placement, x: (placement.x + last.x) / 2 }, spots });
    } else {
      places.set(id, { placement, spots });
    }
  }
  return places;
}

/**
 * Transformers, batteries, solar canopies and load management panels show on
 * a parking lot only; the other site types keep them stored, hidden.
 */
export function visibleTransformersOf(settings: Settings) {
  return showsTransformers(settings) ? settings.transformers : [];
}

export function visibleEnergyAssetsOf(settings: Settings) {
  return settings.energyAssets.filter((a) =>
    a.type === 'battery' ? showsBatteries(settings) : showsSolar(settings),
  );
}

/**
 * Where one station stands: its bay, its free place (a custom site or a
 * depot), its spot type, whether it is a two-port curb post, and its stalls
 * on the grid.
 */
export function stationPlaceOf(
  s: LayoutStation,
  bays: ReadonlyMap<string, LayoutBay>,
  freePlaces: ReadonlyMap<string, FreeStationPlace>,
  depotPlaces: ReadonlyMap<string, FreeStationPlace>,
  depotSpans: ReadonlyMap<string, number>,
  lot: Lot,
  stallsOf: (id: string, bay: LayoutBay) => ReturnType<typeof stationStalls>,
) {
  const bay = bays.get(s.id) ?? { col: 0, row: 0 };
  const place = freePlaces.get(s.id) ?? depotPlaces.get(s.id);
  const spotType = freeSpotTypeOf(place?.placement);
  // A two-port curb post: on the line between its two parallel spots, a car in each.
  const curbPair = lot.siteType === 'curbside' && depotSpans.get(s.id) === 2;
  const stalls = place == null ? (curbPair ? curbPairStalls(bay, lot) : stallsOf(s.id, bay)) : null;
  return { bay, place, spotType, curbPair, stalls };
}

/** Where a charger stands and its turn: lot meters, degrees clockwise from above. */
export interface StationPose {
  x: number;
  z: number;
  angleDeg: number;
}

export const normalized = (deg: number): number => ((deg % 360) + 360) % 360;

/** Where the generated layout draws a station (the scene's `poseOf`). */
export function placedPoseOf(
  s: Pick<LayoutStation, 'chargingKind'>,
  place: Pick<ReturnType<typeof stationPlaceOf>, 'bay' | 'place' | 'stalls'>,
  lot: Lot,
): StationPose {
  const free = place.place?.placement;
  if (free != null) return { x: free.x, z: free.z, angleDeg: normalized(free.rotationDeg) };
  const point = bayToWorld(place.bay, lot);
  const turn = bayTurn(place.bay, lot);
  const wall = wallMounted(place.bay, lot, s.chargingKind);
  const backShift = stationBackShift(place.bay, lot, s.chargingKind, wall);
  return {
    x: point.x + (place.stalls?.shiftX ?? 0),
    z: point.z - backShift * Math.cos(turn),
    angleDeg: normalized((-turn * 180) / Math.PI),
  };
}

/** Everything `SiteLayout3D` places, run in its order: for code that needs the whole placement at once. */
export function sitePlacement(
  layoutStations: readonly LayoutStation[],
  settings: Settings,
  /** The real dimensions of the site's region, as `SiteLayout3D` draws its lot (`lotDimensions`). */
  dims: LotDimensions = US_LOT_DIMENSIONS,
  /** The chargers of the design's accessible spaces (`accessOf`). */
  accessibleHolders?: AccessibleHolders,
) {
  const stations = layoutViewStations(layoutStations, settings);
  const unitOf = unitChargersOf(stations);
  const unitRunSpans = unitRunSpansOf(layoutStations, settings);
  const unitPartners = unitPartnersOf(stations);
  const lot = lotOf(settings, dims);
  const bays = stationBays(stations, settings);
  const sharesPair = sharesPairOf(stations, settings);
  const splitSpans = splitSpansOf(stations, settings);
  const depotSpans = depotSpansOf(stations, bays, settings);
  const kinds = kindsOf(stations);
  const placedSlots = placedSlotsOf(
    stations,
    bays,
    sharesPair,
    splitSpans,
    depotSpans,
    unitRunSpans,
    settings,
  );
  const pairIds = pairIdsOf(placedSlots);
  const access = accessOf(placedSlots, settings, accessibleHolders);
  const stallsOf = (id: string, bay: LayoutBay) =>
    stallsOfStation(id, bay, lot, pairIds, unitPartners, access, splitSpans);
  const custom = usesFreePositions(settings);
  const depot = usesDepotSpots(settings);
  const freePlaces = freePlacesOf(custom, stations);
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const customDispenserXs = (id: string, place: FreeStationPlace) =>
    customDispenserXsOf(stationById, id, place);
  const depotPlaces = depotPlacesOf(depot, bays, lot, depotSpans);
  const places = new Map(
    stations.map((s) => [
      s.id,
      stationPlaceOf(s, bays, freePlaces, depotPlaces, depotSpans, lot, stallsOf),
    ]),
  );
  return {
    stations,
    unitOf,
    unitPartners,
    lot,
    bays,
    splitSpans,
    depotSpans,
    kinds,
    placedSlots,
    pairIds,
    access,
    custom,
    depot,
    freePlaces,
    depotPlaces,
    customDispenserXs,
    places,
  };
}
