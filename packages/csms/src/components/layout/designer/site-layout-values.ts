// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The layout values the designer sets on the canvas: which controls each generated site
// type shows, and whether a change is allowed. A change is refused when the
// value is out of range, when it leaves a street without a charger or a
// depot without a bay or lane, or when it shrinks the layout below the
// site's stations (the rule of the removed Site Settings panel).

import {
  LAYOUT_GRID_LIMITS as L,
  LAYOUT_FACINGS,
  layoutCapacity,
  layoutHolds,
  stationSpotsNeeded,
  type ChargerMounting,
  type ChargerPlacement,
  type LayoutFacing,
  type LayoutStationKind,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import {
  storedTypeOf,
  type DesignerSiteType,
  type DesignSettings,
} from '@evtivity/lib/site-layout-design';

export type CountField =
  | 'spotsPerRow'
  | 'rows'
  | 'chargers'
  | 'chargersLeft'
  | 'chargersRight'
  | 'busBays'
  | 'truckLanes';

/** The counts each site type shows, in the order of the bar. */
export const COUNT_FIELDS: Record<SiteType, readonly CountField[]> = {
  parking_lot: ['spotsPerRow', 'rows'],
  office_retail: ['chargers'],
  curbside: ['chargersLeft', 'chargersRight'],
  depot: ['busBays', 'truckLanes'],
  custom: [],
};

/** The site types whose two counts share the chargers: one alone does not say how they are split. */
const PAIRED_COUNTS = [COUNT_FIELDS.curbside, COUNT_FIELDS.depot];

/** The site types whose lot or yard turns (the facing). */
export const TURNING_TYPES: ReadonlySet<SiteType> = new Set(['parking_lot', 'depot']);

export type LayoutValueChange =
  | { field: CountField; value: number }
  | { field: 'facingDeg'; value: LayoutFacing }
  | { field: 'chargerPlacement'; value: ChargerPlacement }
  | { field: 'mounting'; value: ChargerMounting };

export type LayoutValueRefusal =
  | { reason: 'range'; min: number; max: number }
  | { reason: 'capacity'; spots: number; stations: number; needed: number }
  | { reason: 'pairEmpty'; type: 'curbside' | 'depot' };

export function countLimit(field: CountField): { min: number; max: number } {
  if (field === 'chargersLeft' || field === 'chargersRight') return L.chargersPerSide;
  if (field === 'busBays' || field === 'truckLanes') return L.depotSpots;
  return L[field];
}

/** The value a count field draws with (the generator fills an absent one). */
export function countOf(settings: SiteLayoutSettings, field: CountField): number {
  return settings[field] ?? 0;
}

/** The facing after a quarter turn clockwise. */
export function nextFacing(facing: LayoutFacing): LayoutFacing {
  const i = LAYOUT_FACINGS.indexOf(facing);
  return LAYOUT_FACINGS[(i + 1) % LAYOUT_FACINGS.length] ?? 0;
}

/**
 * Why `change` is refused on a site drawn as `type` with `current` settings,
 * or null. A change that leaves fewer spots than the site's stations need
 * (`layoutHolds`: a charger for two spots needs both side by side) is refused;
 * one that keeps or grows them is not, even on a layout already too small.
 */
export function layoutValueRefusal(
  type: SiteType,
  current: SiteLayoutSettings,
  change: LayoutValueChange,
  stations: ReadonlyArray<LayoutStationKind | undefined>,
): LayoutValueRefusal | null {
  if (change.field === 'facingDeg') return null;
  if (change.field !== 'chargerPlacement' && change.field !== 'mounting') {
    const { min, max } = countLimit(change.field);
    if (!Number.isInteger(change.value) || change.value < min || change.value > max) {
      return { reason: 'range', min, max };
    }
  }
  const next: SiteLayoutSettings = { ...current, siteType: type, [change.field]: change.value };
  if (type === 'curbside' && next.chargersLeft === 0 && next.chargersRight === 0) {
    return { reason: 'pairEmpty', type };
  }
  if (type === 'depot' && next.busBays === 0 && next.truckLanes === 0) {
    return { reason: 'pairEmpty', type };
  }
  const spots = layoutCapacity(next);
  if (spots < layoutCapacity({ ...current, siteType: type })) {
    const each = stationSpotsNeeded(stations, next);
    if (!layoutHolds(next, each)) {
      const needed = each.reduce((sum, n) => sum + n, 0);
      return { reason: 'capacity', spots, stations: each.length, needed };
    }
  }
  return null;
}

/**
 * The design's layout values on another site type: each type keeps its own,
 * except that a parking lot which goes gives Lot Edge up (`placement`: how it
 * is drawn), so one drawn later starts with Islands.
 */
export function settingsForType(
  design: DesignSettings | undefined,
  from: DesignerSiteType,
  to: DesignerSiteType,
  placement: ChargerPlacement,
): DesignSettings | undefined {
  const leaves = storedTypeOf(from) === 'parking_lot' && storedTypeOf(to) !== 'parking_lot';
  return leaves && placement === 'lot_edge' ? { ...design, chargerPlacement: 'islands' } : design;
}

/**
 * The design's layout values with one changed. Both counts of a street or a
 * depot are kept as `shown`, so a change of one side never moves the other.
 */
export function withLayoutValue(
  design: DesignSettings | undefined,
  change: LayoutValueChange,
  shown: SiteLayoutSettings,
): DesignSettings {
  const pair = PAIRED_COUNTS.find((fields) => fields.some((f) => f === change.field)) ?? [];
  const both = Object.fromEntries(pair.map((f) => [f, countOf(shown, f)]));
  return { ...design, ...both, [change.field]: change.value };
}
