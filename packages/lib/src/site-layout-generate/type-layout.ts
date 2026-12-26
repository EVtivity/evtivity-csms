// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 13 site types of the layout designer and the layout of a site drawn as
// any of them around the same assets: the site's stations, units, EVSEs,
// transformers and energy assets keep their count, ids and models; only
// where they stand follows the type. Today's five types run the generated
// layout (the site type change the site form makes, `setSiteLayoutType` of
// the layout writer), the eight new ones the templates (`templates.ts`). The site's own type gives its own drawing.

import {
  effectiveDesignSettings,
  type DesignFloor,
  type DesignSettings,
  type DesignerSiteType,
  type PlacedEquipment,
  type ReportItem,
  isDesignSiteType,
  type DesignSiteType,
} from '../site-layout-design/index.js';
import { designTemplate, templateCounts, templateStall, type TemplateCounts } from './templates.js';
import { type LayoutStation } from './station.js';
import {
  bayInLayout,
  bayToPosition,
  effectiveLayoutSettings,
  fitFreePlacementsInReach,
  fitGroupedPositions,
  freePlacementFromSlot,
  layoutCapacity,
  layoutStationPlaces,
  placePowerEquipment,
  positionToBay,
  resolveFreeOverlaps,
  siteTypeOf,
  type FreePlacement,
  type LayoutPowerEquipment,
  type PlacedLayoutSettings,
  type SiteLayoutSettings,
  type SiteType,
  usesDepotSpots,
  usesFreePositions,
  withSiteType,
} from '../site-layout.js';
import { type SiteRegion } from '../site-region.js';
import { sitePlacement, type AccessibleHolders } from './placement.js';
import { lotDimensions, type LotDimensions } from './lot.js';
import { layoutStationCountsOf } from './free-places.js';
import { convertGenerated } from './convert-generated.js';
import { layoutKindOfStation, layoutStationFreeSpots } from './unit-chargers.js';

/** What a site is drawn from: its stations, stored settings and power equipment. */
export interface DrawnSite {
  stations: readonly LayoutStation[];
  /** The stored layout settings (null: the default lot). */
  stored: SiteLayoutSettings | null;
  equipment: LayoutPowerEquipment;
  /** The region of the site's country (`siteRegion`): its stalls, signs and equipment. */
  region: SiteRegion;
  /** A template fixture's own counts (a real site's come from its stations). */
  counts?: TemplateCounts | undefined;
}

/** A site drawn as one type: the floors, and what the 3D scene draws the assets from. */
export interface TypeLayout {
  floors: DesignFloor[];
  report: ReportItem[];
  settings: PlacedLayoutSettings;
  /** The layout before spots were added for new stations (`withRoom`); absent when none were. */
  ground?: SiteLayoutSettings | undefined;
  /** The stations as the scene places them (a template's at its free positions). */
  stations: LayoutStation[];
  /** True on a template: the stations stand at their free positions on a custom site. */
  freeStations: boolean;
}

/** What a saved design has settled that the generated layout must not change. */
export interface HeldDesign {
  /** The stations the design has a place for, by station id. */
  stations: ReadonlySet<string>;
  /** The chargers whose EVSEs park in an accessible space of the design. */
  accessible: AccessibleHolders;
}

/** The type a site is drawn as today: its stored type, a parking lot when it never saved one. */
export function ownTypeOf(stored: SiteLayoutSettings | null): SiteType {
  return siteTypeOf(stored ?? {});
}

/** The fields the site form keeps per type: a type change drops what the old type showed. */
const TYPE_FIELDS = [
  'chargers',
  'mounting',
  'chargersLeft',
  'chargersRight',
  'busBays',
  'truckLanes',
  'chargerPlacement',
  'wholeRows',
] as const;

function bayOf(s: LayoutStation) {
  return positionToBay({ x: s.positionX, y: s.positionY });
}

/** The count fields of each type that `grownBy` raises (a design value of one is never grown). */
const GROWN_FIELDS: Record<SiteType, readonly (keyof DesignSettings)[]> = {
  parking_lot: ['spotsPerRow', 'rows'],
  office_retail: ['chargers'],
  curbside: ['chargersLeft', 'chargersRight'],
  depot: ['busBays', 'truckLanes'],
  custom: ['spotsPerRow', 'rows'],
};

/** Whether the design sets one of the layout fields `fields`. */
function setsAny(design: DesignSettings | undefined, fields: readonly (keyof DesignSettings)[]) {
  return design != null && fields.some((f) => design[f] !== undefined);
}

/** Whether the design's values change the stored drawing (`effectiveDesignSettings`). */
function changesDrawing(design: DesignSettings | undefined, before: SiteLayoutSettings): boolean {
  if (design == null) return false;
  const after = effectiveDesignSettings(design, before);
  return (Object.keys(design) as (keyof DesignSettings)[]).some((f) => after[f] !== before[f]);
}

/**
 * The site drawn as one of today's five types by the generated layout. The
 * design's own layout values (`design`) win over the stored settings field
 * by field; a field the design never set follows the stored value, else the
 * type's default.
 */
function generatedLayout(
  site: DrawnSite,
  type: SiteType,
  design: DesignSettings | undefined,
  held: HeldDesign | undefined,
): TypeLayout {
  // The lot of the site's region, as the Layout tab measures it (`useSiteLayoutView`).
  const dims = lotDimensions(site.region);
  const counts = layoutStationCountsOf(site.stations);
  const bays = site.stations.map(bayOf);
  const before = effectiveLayoutSettings(site.stored, bays, counts, dims);
  let effective = before;
  let stations = [...site.stations];
  const typeChanged = type !== siteTypeOf(before);
  if (typeChanged || changesDrawing(design, before)) {
    let next: SiteLayoutSettings;
    if (typeChanged) {
      // The new type's own fields, equipment back at its default places for that type.
      const kept = Object.fromEntries(
        Object.entries(before).filter(([k]) => !(TYPE_FIELDS as readonly string[]).includes(k)),
      ) as unknown as SiteLayoutSettings;
      next = withSiteType(
        effectiveDesignSettings(design, { ...kept, transformers: [], energyAssets: [] }),
        type,
        counts,
      );
      // A lot too small for every station grows the way a site without settings does.
      const sized = effectiveLayoutSettings(null, [], counts, dims);
      if (
        !setsAny(design, ['spotsPerRow', 'rows']) &&
        layoutCapacity(next) < (counts.spots ?? counts.total)
      ) {
        next = { ...next, spotsPerRow: sized.spotsPerRow, rows: sized.rows };
      }
    } else {
      next = effectiveDesignSettings(design, before);
    }
    // Pairs, spans and the accessible space take spots too: grow until every
    // station has one, unless the design set the counts itself.
    const grows = typeChanged && !setsAny(design, GROWN_FIELDS[type]);
    for (let attempt = 0; ; attempt++) {
      effective = effectiveLayoutSettings(next, bays, counts, dims);
      const fit = refitStations(site.stations, before, effective);
      stations = fit.stations;
      if (!grows || fit.unfit === 0 || attempt >= 6) break;
      next = grownBy(effective, type, fit.unfit);
    }
  }
  const ground = effective;
  if (held != null)
    ({ settings: effective, stations } = withRoom(effective, stations, counts, dims, held));
  const settings = placePowerEquipment(
    effective,
    site.equipment,
    layoutStationPlaces(stations, effective, dims),
    dims,
  );
  const conversion = convertGenerated(stations, settings, dims, held?.accessible);
  return {
    ...conversion,
    settings,
    stations,
    freeStations: false,
    ...(ground === effective ? {} : { ground }),
  };
}

/**
 * Where the stations stand on the new type, as the layout writer moves them
 * on a site type change: to a custom site at a free position where each
 * stands now; to the other types grouped AC and DC (a depot: buses and
 * trucks in their areas), a station that keeps a spot of its group staying.
 */
function refitStations(
  stations: readonly LayoutStation[],
  before: SiteLayoutSettings,
  after: SiteLayoutSettings,
): { stations: LayoutStation[]; unfit: number } {
  if (usesFreePositions(after)) {
    const converted = stations.map((s) => ({
      key: s.id,
      placement:
        s.freePosition != null && usesFreePositions(before)
          ? s.freePosition
          : freePlacementFromSlot(bayOf(s), before),
      spots: layoutStationFreeSpots(s),
    }));
    const resolved = resolveFreeOverlaps(converted);
    const settled = converted.map((c) => ({ ...c, placement: resolved.get(c.key) ?? c.placement }));
    const fitted = fitFreePlacementsInReach(settled);
    return {
      stations: stations.map((s) => {
        const c = settled.find((x) => x.key === s.id);
        const placement: FreePlacement | null = fitted.get(s.id) ?? c?.placement ?? null;
        return { ...s, placed: true, freePosition: placement };
      }),
      unfit: 0,
    };
  }
  const fit = fitGroupedPositions(
    stations.map((s) => ({
      key: s.id,
      position: { x: s.positionX, y: s.positionY },
      kind: layoutKindOfStation(s),
    })),
    after,
  );
  // A depot leaves its AC stations below the yard by its rules: they do not ask for more bays.
  const unfit = fit.unfit.filter(
    (id) => !usesDepotSpots(after) || stations.find((s) => s.id === id)?.chargingKind === 'dc',
  );
  return {
    stations: stations.map((s) => {
      const moved = fit.moved.get(s.id);
      const base = { ...s, freePosition: null };
      return moved == null
        ? base
        : { ...base, positionX: moved.x, positionY: moved.y, placed: true };
    }),
    unfit: unfit.length,
  };
}

/**
 * The layout with a spot for every station that stands off it (added after
 * the lot was full or the design was saved): on a free spot, else, where the
 * charger's look comes from its spot (a street post, a depot charger), on a
 * spot more. So does a station the design does not hold yet that stands on
 * the aisle of its accessible space. The other stations keep theirs. A design draws its own ground,
 * so only the chargers the design does not hold yet are placed from this.
 */
function withRoom(
  settings: SiteLayoutSettings,
  stations: LayoutStation[],
  counts: ReturnType<typeof layoutStationCountsOf>,
  dims: LotDimensions,
  held: HeldDesign,
): { settings: SiteLayoutSettings; stations: LayoutStation[] } {
  const same = { settings, stations };
  if (usesFreePositions(settings)) return same;
  // A depot leaves its AC stations below the yard by its rules.
  const aisle =
    sitePlacement(
      stations.filter((s) => held.stations.has(s.id)),
      { ...settings, transformers: [], energyAssets: [] },
      dims,
      held.accessible,
    ).access?.aisle ?? null;
  // Beside the aisle too: a charger for two spots reaches onto it.
  const onAisle = (s: LayoutStation): boolean => {
    const bay = bayOf(s);
    return aisle != null && bay.row === aisle.row && Math.abs(bay.col - aisle.col) <= 1;
  };
  const off = new Set(
    stations
      .filter((s) => !usesDepotSpots(settings) || s.chargingKind === 'dc')
      .filter((s) => !bayInLayout(bayOf(s), settings) || (!held.stations.has(s.id) && onAisle(s)))
      .map((s) => s.id),
  );
  if (off.size === 0) return same;
  // Nobody is placed on the aisle: a station that is not there holds it.
  const first = stations[0];
  const outside = bayToPosition({ col: 0, row: 1000 });
  const searched = stations.map((s) =>
    off.has(s.id) ? { ...s, positionX: outside.x, positionY: outside.y } : s,
  );
  if (aisle != null && first != null) {
    const at = bayToPosition(aisle);
    const evses = first.evses.slice(0, 1);
    searched.push({ ...first, id: 'aisle', evses, units: [], positionX: at.x, positionY: at.y });
  }
  const type = siteTypeOf(settings);
  const grows = type === 'depot' || type === 'curbside';
  let next = settings;
  for (let attempt = 0; attempt < 6; attempt++) {
    const fit = refitStations(searched, settings, next);
    if (fit.unfit === 0 || !grows) {
      const placed = new Map(fit.stations.map((s) => [s.id, s]));
      return {
        settings: next,
        stations: stations.map((s) => (off.has(s.id) ? (placed.get(s.id) ?? s) : s)),
      };
    }
    next = effectiveLayoutSettings(
      grownBy(next, type, fit.unfit),
      stations.map(bayOf),
      counts,
      dims,
    );
  }
  return same;
}

/** The settings of a type with room for `stations` more stations (two spots each at most). */
function grownBy(
  settings: SiteLayoutSettings,
  type: SiteType,
  stations: number,
): SiteLayoutSettings {
  const spots = 2 * stations;
  switch (type) {
    case 'office_retail':
      return { ...settings, chargers: (settings.chargers ?? 0) + spots };
    case 'curbside':
      return {
        ...settings,
        chargersLeft: (settings.chargersLeft ?? 0) + Math.ceil(spots / 2),
        chargersRight: (settings.chargersRight ?? 0) + Math.ceil(spots / 2),
      };
    case 'depot':
      return {
        ...settings,
        busBays: (settings.busBays ?? 0) + spots,
        truckLanes: (settings.truckLanes ?? 0) + 1,
      };
    default:
      return { ...settings, rows: settings.rows + 2 };
  }
}

/**
 * The site drawn as one of the new types: the template around its stations,
 * each at its free position on a custom site, and the transformers and
 * batteries on the equipment pad the template leaves on the grass.
 */
function templateLayout(site: DrawnSite, type: DesignSiteType): TypeLayout {
  // The template draws the stalls and aisles of the site's region.
  const dims = lotDimensions(site.region);
  const t = designTemplate(
    type,
    site.counts ?? templateCounts(type, site.stations),
    site.stations,
    site.equipment.energyAssets.filter((a) => a.type === 'solar').length,
    templateStall(dims),
  );
  const stations = site.stations.flatMap((s) => {
    const placement = t.placements.get(s.id);
    return placement == null ? [] : [{ ...s, placed: true, freePosition: placement }];
  });
  const base: SiteLayoutSettings = {
    ...effectiveLayoutSettings(null),
    siteType: 'custom',
    transformers: [],
    energyAssets: [],
  };
  // Service transformers first along the pad, then the batteries.
  let slot = 0;
  const nextPad = () => {
    const at = { x: t.pad.at.x + t.pad.step.x * slot, z: t.pad.at.z + t.pad.step.z * slot };
    slot += 1;
    return at;
  };
  for (const tx of site.equipment.transformers.filter((x) => x.kind === 'service')) {
    base.transformers.push({ id: tx.id, ...nextPad() });
  }
  for (const a of site.equipment.energyAssets.filter((x) => x.type === 'battery')) {
    base.energyAssets?.push({ id: a.id, ...nextPad() });
  }
  // Solar carports over the rows of car spaces no canopy covers yet (never on the grass).
  site.equipment.energyAssets
    .filter((x) => x.type === 'solar')
    .forEach((a, i) => {
      const row = t.openRows[i];
      if (row != null) {
        base.energyAssets?.push({ id: a.id, x: row.at.x, z: row.at.z, rotationDeg: row.angleDeg });
      }
    });
  const settings = placePowerEquipment(
    base,
    site.equipment,
    layoutStationPlaces(stations, base, dims),
    dims,
  );
  const padFloor = t.floors.find((f) => f.id === t.pad.floorId) ?? t.floors[0];
  if (padFloor != null) {
    const placed: PlacedEquipment[] = [
      ...settings.transformers.map(
        (tx): PlacedEquipment => ({
          id: `transformer:${tx.id}`,
          kind: 'transformer',
          refId: tx.id,
          at: { x: tx.x, z: tx.z },
          angleDeg: 0,
          readOnly: false,
          hidden: false,
        }),
      ),
      ...settings.energyAssets.map(
        (a): PlacedEquipment => ({
          id: `${a.type === 'battery' ? 'battery' : 'solar_canopy'}:${a.id}`,
          kind: a.type === 'battery' ? 'battery' : 'solar_canopy',
          refId: a.id,
          at: { x: a.x ?? 0, z: a.z ?? 0 },
          angleDeg: a.type === 'solar' ? (a.rotationDeg ?? 0) : 0,
          readOnly: false,
          hidden: false,
        }),
      ),
    ];
    padFloor.equipment.push(...placed);
  }
  return { floors: t.floors, report: t.report, settings, stations, freeStations: true };
}

/**
 * The site drawn as `type`, around its own assets. `design` holds the
 * design's own layout values (the generated types read them; a template
 * places its stations freely and has none). `held`: the layout behind a saved
 * design, which draws its own ground: a station off the generated lot gets a
 * spot (`withRoom`) and the accessible space stays whose the design drew it.
 */
export function layoutForType(
  site: DrawnSite,
  type: DesignerSiteType,
  design?: DesignSettings,
  held?: HeldDesign,
): TypeLayout {
  return isDesignSiteType(type)
    ? templateLayout(site, type)
    : generatedLayout(site, type, design, held);
}
