// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the stations of a custom site stand and the spots each brings. Pure.

import { type LayoutStation } from './station.js';
import {
  SPLIT_SYSTEM,
  freePlacer,
  freeSpotRects,
  freeSpotTypeOf,
  layoutStationCountsOfKinds,
  resolveFreeOverlaps,
  type FreePlacement,
  type LayoutShape,
  type LayoutStationCounts,
  type LayoutStationKind,
  usesFreePositions,
} from '../site-layout.js';
import {
  expandUnitStations,
  layoutKindOfStation,
  layoutStationFreeSpots,
  layoutUnitChargers,
  withoutRetired,
} from './unit-chargers.js';

/**
 * The car spots of a station or a unit charger view on a custom site: a unit
 * charger its own (`expandUnitStations`), a station with units one per unit
 * EVSE (`stationFreeSpotCount`), else one per EVSE up to four.
 */
function freeSpotsOf(station: Pick<LayoutStation, 'evses' | 'units' | 'unitCharger'>): number {
  return station.unitCharger?.spots ?? layoutStationFreeSpots(station);
}

/** A station of a custom site: where it stands and its spots (one per EVSE, at most two). */
export interface FreeStationPlace {
  placement: FreePlacement;
  spots: number;
}

/**
 * The free position and spots of every station of a custom site: its own
 * position, else one right of the others (the API sends one for each). Stored
 * positions whose spots overlap an earlier station's (a site saved before car
 * spots began 0.6 m in front of their charger instead of 0.9 m into it, so
 * the spots of two stations facing each other reach 1.5 m further) slide by
 * the shortest step that clears them, along the row or back along the spots
 * (`resolveFreeOverlaps` with `nearest`), so a saved site always shows a
 * valid layout; the layout Save stores what the view shows. Stations that
 * overlap nothing keep their hand-placed positions.
 */
export function freeStationPlaces(
  stations: readonly LayoutStation[],
): Map<string, FreeStationPlace> {
  const places = new Map<string, FreeStationPlace>();
  const stored = stations.flatMap((s) =>
    s.freePosition != null ? [{ key: s.id, placement: s.freePosition, spots: freeSpotsOf(s) }] : [],
  );
  const moved = resolveFreeOverlaps(stored, { nearest: true });
  for (const s of stored) {
    places.set(s.key, { placement: moved.get(s.key) ?? s.placement, spots: s.spots });
  }
  const next = freePlacer([...places.values()]);
  for (const s of stations) {
    if (places.has(s.id)) continue;
    const spots = freeSpotsOf(s);
    places.set(s.id, { placement: next(spots), spots });
  }
  return places;
}

/** The layout kind of a station (AC or DC, its depot spot) from its connectors, as the API reads it. */
export function stationLayoutKindOf(
  station: Pick<LayoutStation, 'evses' | 'units'>,
): LayoutStationKind {
  return layoutKindOfStation(station);
}

/**
 * The stations of a site for the layout defaults: all of them, and how many
 * take a depot's truck lanes (an MCS connector) and bus bays (any other DC
 * station; an AC station takes neither), as the API counts them.
 */
export function layoutStationCountsOf(
  stations: ReadonlyArray<Pick<LayoutStation, 'evses' | 'units'>>,
): LayoutStationCounts {
  return layoutStationCountsOfKinds(stations.map(stationLayoutKindOf));
}

/**
 * A custom site's DC split system (a DC station with three or more EVSEs,
 * `SPLIT_SYSTEM`): the x of a dispenser at the head of each of its car spots,
 * in its own frame, EVSE order; null for any other station or spot type.
 */
export function customSplitDispenserXs(
  station: Pick<LayoutStation, 'chargingKind' | 'evses' | 'units' | 'unitCharger'>,
  place: FreeStationPlace,
): number[] | null {
  if (station.chargingKind !== 'dc' || station.evses.length < SPLIT_SYSTEM.minDispensers) {
    return null;
  }
  // A unit charger is never a split system, nor is a station with units.
  if (station.unitCharger != null || layoutUnitChargers(station) != null) return null;
  if (freeSpotTypeOf(place.placement) !== 'car' || place.spots < SPLIT_SYSTEM.minDispensers) {
    return null;
  }
  return freeSpotRects(place.spots, 'car').map(
    (r) => Math.round(((r.minX + r.maxX) / 2) * 100) / 100 + 0,
  );
}

/**
 * The stalls of a custom site's station with two or more car spots (one per
 * EVSE, EVSE order, the first on the left in its own frame, `freeSpotRects`):
 * each EVSE with a cable in gets its own vehicle in its own spot, as on a
 * parking lot (`stationStalls`). Null for one spot and for bus bays and truck
 * lanes (their large chargers place their one vehicle themselves).
 */
export function freeCarStalls(place: FreeStationPlace): Array<{ x: number; width: number }> | null {
  if (freeSpotTypeOf(place.placement) !== 'car' || place.spots < 2) return null;
  return freeSpotRects(place.spots, 'car').map((r) => ({
    x: Math.round(((r.minX + r.maxX) / 2) * 100) / 100 + 0,
    width: r.maxX - r.minX,
  }));
}

/**
 * The view stations of the site layout (`expandUnitStations`): a station with
 * units as one view station per unit charger. On a custom site each station
 * with units first takes its resolved free position (`freeStationPlaces`
 * over the stations), so its unit chargers stand together across its car
 * spots. A retired EVSE or connector is no port of the charger, so no view has it. A site
 * without a station with units and without a retired port returns the list as given.
 */
export function layoutViewStations(
  all: readonly LayoutStation[],
  settings: LayoutShape,
): readonly LayoutStation[] {
  const inService = all.map(withoutRetired);
  const stations = inService.some((s, i) => s !== all[i]) ? inService : all;
  if (!stations.some((s) => layoutUnitChargers(s) != null)) return stations;
  let base = stations;
  if (usesFreePositions(settings)) {
    const places = freeStationPlaces(stations);
    base = stations.map((s) =>
      layoutUnitChargers(s) == null
        ? s
        : { ...s, freePosition: places.get(s.id)?.placement ?? s.freePosition ?? null },
    );
  }
  return expandUnitStations(base, settings);
}
