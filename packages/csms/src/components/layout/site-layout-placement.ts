// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the 3D layout puts each station, stall, spot pair, split dispenser,
// accessible space and cable end point, from the layout reply and the layout
// settings. Pure, no three.js and no React: `SiteLayout3D` calls each step in
// its own memo, and `sitePlacement` runs the steps in the same order for
// code that needs the whole placement at once (the site layout designer).

import { freeStationsBox, freeToSite, type LayoutBay } from '@evtivity/lib/site-layout';
import type { LayoutStation } from './StationCard';
import {
  bayToWorld,
  depotLinkGround,
  FACADE_Z,
  freeBackPoint,
  isSpot,
  STATION_BACK_OFFSET,
  stationBackPoint,
  stationBackShift,
  wallMounted,
  type Lot,
} from './site-layout-grid';
import { equipmentPadBox, splitDispenserId, type LinkStationPoint } from './site-layout-links';
import { type FreeStationPlace } from './site-layout-free';
import { curbPairStalls, stationStalls } from '@evtivity/lib/site-layout-generate';
import {
  normalized,
  type StationPose,
  visibleEnergyAssetsOf,
  visibleTransformersOf,
} from '@evtivity/lib/site-layout-generate';

// The part the server draws with too (`packages/lib/src/site-layout-generate/placement.ts`).
export {
  stationBays,
  unitChargersOf,
  unitRunSpansOf,
  unitPartnersOf,
  sharesPairOf,
  splitSpansOf,
  depotSpansOf,
  kindsOf,
  placedSlotsOf,
  pairIdsOf,
  accessOf,
  stallsOfStation,
  freePlacesOf,
  customDispenserXsOf,
  depotPlacesOf,
  visibleTransformersOf,
  visibleEnergyAssetsOf,
  stationPlaceOf,
  placedPoseOf,
  sitePlacement,
  type PlacedSlots,
  type AccessibleHolders,
  type Access,
  type StationPose,
} from '@evtivity/lib/site-layout-generate';

/** The ground the equipment stands beside: a custom site's stations' spots, a depot's bays and lanes. */
export function freeGroundOf(
  custom: boolean,
  depot: boolean,
  freePlaces: ReadonlyMap<string, FreeStationPlace>,
  lot: Lot,
) {
  return custom
    ? (freeStationsBox([...freePlaces.values()]) ?? undefined)
    : depot && lot.depot != null
      ? depotLinkGround(lot.depot)
      : undefined;
}

/** The transformer and battery pads the feeders keep outside of. */
export function equipmentPadsOf(
  transformers: ReturnType<typeof visibleTransformersOf>,
  energyAssets: ReturnType<typeof visibleEnergyAssetsOf>,
) {
  return [
    ...transformers.map((t) => equipmentPadBox(t, 'transformer')),
    ...energyAssets.flatMap((a) => (a.type === 'battery' ? [equipmentPadBox(a, 'battery')] : [])),
  ];
}

/**
 * The ground the cable runs keep to (the lot, the yard, a custom site's
 * stations' spots).
 */
export function linkGroundOf(freeGround: ReturnType<typeof freeGroundOf>, lot: Lot) {
  return freeGround ?? { minX: 0, maxX: lot.width, minZ: 0, maxZ: lot.depth };
}

export interface LinkPointInputs {
  drawsPanels: boolean;
  custom: boolean;
  depot: boolean;
  freePlaces: ReadonlyMap<string, FreeStationPlace>;
  depotPlaces: ReadonlyMap<string, FreeStationPlace>;
  bays: ReadonlyMap<string, LayoutBay>;
  lot: Lot;
  pairIds: ReadonlySet<string>;
  unitPartners: ReadonlyMap<string, number>;
  kinds: ReadonlyMap<string, LayoutStation['chargingKind']>;
  splitSpans: ReadonlyMap<string, number>;
  depotSpans: ReadonlyMap<string, number>;
  customDispenserXs: (id: string, place: FreeStationPlace) => number[] | null;
}

/** Where each station's cables end: its charger and the back of it. */
export function linkPointsOf({
  drawsPanels,
  custom,
  depot,
  freePlaces,
  depotPlaces,
  bays,
  lot,
  pairIds,
  unitPartners,
  kinds,
  splitSpans,
  depotSpans,
  customDispenserXs,
}: LinkPointInputs) {
  const points = new Map<string, LinkStationPoint>();
  if (!drawsPanels) return points;
  if (custom || depot) {
    for (const [id, place] of custom ? freePlaces : depotPlaces) {
      points.set(id, {
        charger: freeToSite(place.placement, 0, 0),
        back: freeBackPoint(place.placement),
      });
      // A custom site's DC split system: a dispenser at the head of each car spot.
      const xs = customDispenserXs(id, place);
      xs?.slice(1).forEach((x, i) => {
        points.set(splitDispenserId(id, i + 2), {
          charger: freeToSite(place.placement, x, 0),
          back: freeToSite(place.placement, x, -STATION_BACK_OFFSET),
        });
      });
    }
    return points;
  }
  for (const [id, bay] of bays) {
    // A pedestal stands on the line between its two spots, behind the stall head;
    // a two-port curb post on the line between its two parallel spots.
    const shift =
      (lot.siteType === 'curbside' && depotSpans.get(id) === 2
        ? curbPairStalls(bay, lot)
        : stationStalls(bay, lot, {
            pair: pairIds.has(id) || unitPartners.has(id),
            access: null,
            partnerCol: unitPartners.get(id),
          })
      )?.shiftX ?? 0;
    const kind = kinds.get(id) ?? 'dc';
    const wall = wallMounted(bay, lot, kind);
    if (wall) {
      // A wall box: its cable comes up the facade.
      const x = bayToWorld(bay, lot).x + shift;
      points.set(id, { charger: { x, z: FACADE_Z + 0.1 }, back: { x, z: FACADE_Z } });
      continue;
    }
    const backShift = stationBackShift(bay, lot, kind, wall);
    const charger = stationBackPoint(bay, lot, backShift - STATION_BACK_OFFSET);
    const back = stationBackPoint(bay, lot, backShift);
    points.set(id, {
      charger: { x: charger.x + shift, z: charger.z },
      back: { x: back.x + shift, z: back.z },
    });
    // A split system's other dispensers, each in the head of its own spot.
    for (let i = 1; i < (splitSpans.get(id) ?? 1); i++) {
      const sat = { col: bay.col + i, row: bay.row };
      if (!isSpot(sat, lot)) break;
      points.set(splitDispenserId(id, i + 1), {
        charger: stationBackPoint(sat, lot, backShift - STATION_BACK_OFFSET),
        back: stationBackPoint(sat, lot, backShift),
      });
    }
  }
  return points;
}

/** A design rounds its places to the millimeter: a charger this close to its generated place has not moved. */
const POSE_SAME_M = 0.01;
const POSE_SAME_DEG = 0.1;

/** Whether two poses are the same place and turn. */
export function samePose(a: StationPose, b: StationPose): boolean {
  const turn = Math.abs(normalized(a.angleDeg - b.angleDeg + 180) - 180);
  return Math.hypot(a.x - b.x, a.z - b.z) <= POSE_SAME_M && turn <= POSE_SAME_DEG;
}

/** A charger the design moved: where the generated layout has it and where it stands. */
export interface MovedStation {
  from: StationPose;
  to: StationPose;
}

/** The free places with each charger the design moved at its new place. */
export function movedPlaces(
  places: ReadonlyMap<string, FreeStationPlace>,
  poses: ReadonlyMap<string, StationPose> | undefined,
): ReadonlyMap<string, FreeStationPlace> {
  if (poses == null) return places;
  let changed = false;
  const out = new Map(places);
  for (const [id, place] of places) {
    const to = poses.get(id);
    const p = place.placement;
    if (to == null || samePose({ x: p.x, z: p.z, angleDeg: p.rotationDeg }, to)) continue;
    changed = true;
    out.set(id, {
      ...place,
      placement: { ...p, x: to.x, z: to.z, rotationDeg: normalized(to.angleDeg) },
    });
  }
  return changed ? out : places;
}

/** A point that goes with a moved charger, at its new place. */
export function movedPoint(p: { x: number; z: number }, m: MovedStation): { x: number; z: number } {
  const t = ((m.to.angleDeg - m.from.angleDeg) * Math.PI) / 180;
  const x = p.x - m.from.x;
  const z = p.z - m.from.z;
  return {
    x: m.to.x + x * Math.cos(t) - z * Math.sin(t),
    z: m.to.z + x * Math.sin(t) + z * Math.cos(t),
  };
}

/** The cable end points with those of the moved chargers (and their split dispensers) at their new places. */
export function movedLinkPoints(
  points: ReadonlyMap<string, LinkStationPoint>,
  moved: ReadonlyMap<string, MovedStation>,
): ReadonlyMap<string, LinkStationPoint> {
  if (moved.size === 0) return points;
  const owner = new Map<string, MovedStation>();
  for (const [id, m] of moved) {
    owner.set(id, m);
    for (let n = 2; points.has(splitDispenserId(id, n)); n++) owner.set(splitDispenserId(id, n), m);
  }
  return new Map(
    [...points].map(([id, p]) => {
      const m = owner.get(id);
      return m == null
        ? [id, p]
        : [id, { charger: movedPoint(p.charger, m), back: movedPoint(p.back, m) }];
    }),
  );
}

/**
 * Whether a charger the generated layout hangs on the facade still hangs
 * there: it slid along the wall. Moved off it or turned, it stands on a post.
 */
export function onFacade(m: MovedStation): boolean {
  return samePose({ ...m.from, x: m.to.x }, m.to);
}

/**
 * The scene pose of a moved charger (its turn about y). A wall box that left
 * the facade stands behind its stall head as a post does (`stationBackShift`).
 */
export function movedScenePose(
  s: Pick<LayoutStation, 'chargingKind'>,
  bay: LayoutBay,
  lot: Lot,
  m: MovedStation,
  wall: boolean,
): { x: number; z: number; turn: number } {
  const turn = (-m.to.angleDeg * Math.PI) / 180;
  const placedWall = wallMounted(bay, lot, s.chargingKind);
  const back =
    stationBackShift(bay, lot, s.chargingKind, wall) -
    stationBackShift(bay, lot, s.chargingKind, placedWall);
  return { x: m.to.x - back * Math.sin(turn), z: m.to.z - back * Math.cos(turn), turn };
}
