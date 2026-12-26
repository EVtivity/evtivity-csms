// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the stations of a site stand and what its layout is drawn from, read
// in one place (`readSiteLayout`) for the API, the saved design and the demo
// data. Nothing is stored per station: a site without a saved design is
// arranged from its site type and its stations on each read
// (`arrangeStations`, @evtivity/lib/site-layout-generate); a saved design
// keeps the places it was made from (`site_layout_designs.base`), and only a
// station added since gets a new one. A station that joins, leaves or moves
// needs no write here.
//
// setSiteType is the one writer of sites.site_type and charger_placement: the
// site form until the site has a saved design, then the design's save.

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  layoutStationKind,
  stationUnitChargers,
  unitChargerKinds,
} from '@evtivity/lib/site-layout';
import type {
  ChargerPlacement,
  LayoutPowerEquipment,
  LayoutStationKind,
  SiteDimensions,
  SiteLayoutSettings,
  SiteType,
} from '@evtivity/lib/site-layout';
import {
  arrangeStations,
  type ArrangeInput,
  type ArrangedLayout,
  type ArrangedStation,
  type LayoutBase,
  type StationPlace,
} from '@evtivity/lib/site-layout-generate';
import { siteDimensions, siteRegion, type SiteRegion } from '@evtivity/lib/site-region';
import { db } from '../config.js';
import {
  chargingStations,
  connectors,
  evses,
  siteLayoutDesigns,
  sites,
  stationUnits,
} from '../schema/assets.js';
import { circuits, panels, siteEnergyAssets, transformers } from '../schema/load-management.js';
import { isOperatorStation } from './conformance-stations.js';

/**
 * The layout kind of each station (`layoutStationKind`: AC or DC, its depot
 * spot and its ports) from the connectors of its in-service EVSEs, by station id. A
 * station without connectors yet (a new station before its boot report) has
 * no entry: it joins no group.
 */
export async function readStationLayoutKinds(
  stationIds: readonly string[],
  executor: Pick<typeof db, 'select'> = db,
): Promise<Map<string, LayoutStationKind>> {
  const out = new Map<string, LayoutStationKind>();
  if (stationIds.length === 0) return out;
  const ids = [...new Set(stationIds)];
  const rows = await executor
    .select({
      stationId: evses.stationId,
      evseId: evses.id,
      evseNumber: evses.evseId,
      unitId: evses.unitId,
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
    })
    .from(connectors)
    .innerJoin(evses, eq(evses.id, connectors.evseId))
    .where(
      and(inArray(evses.stationId, ids), isNull(evses.retiredAt), isNull(connectors.retiredAt)),
    );
  const byStation = new Map<
    string,
    Array<{ connectorType: string | null; maxPowerKw: string | null }>
  >();
  interface KindEvse {
    evseId: number;
    unitId: string | null;
    connectors: Array<{ connectorType: string | null; maxPowerKw: string | null }>;
  }
  const evsesOf = new Map<string, Map<string, KindEvse>>();
  for (const r of rows) {
    const list = byStation.get(r.stationId) ?? [];
    const connector = { connectorType: r.connectorType, maxPowerKw: r.maxPowerKw };
    list.push(connector);
    byStation.set(r.stationId, list);
    const map = evsesOf.get(r.stationId) ?? new Map<string, KindEvse>();
    const evse: KindEvse = map.get(r.evseId) ?? {
      evseId: r.evseNumber,
      unitId: r.unitId,
      connectors: [],
    };
    evse.connectors.push(connector);
    map.set(r.evseId, evse);
    evsesOf.set(r.stationId, map);
  }
  // The units of the stations whose in-service EVSEs name one (a station
  // without units reads no unit row and keeps its kind of today).
  const withUnits = [...evsesOf].flatMap(([id, map]) =>
    [...map.values()].some((e) => e.unitId != null) ? [id] : [],
  );
  const unitRows =
    withUnits.length === 0
      ? []
      : await executor
          .select({
            id: stationUnits.id,
            stationId: stationUnits.stationId,
            name: stationUnits.name,
          })
          .from(stationUnits)
          .where(inArray(stationUnits.stationId, withUnits))
          .orderBy(asc(stationUnits.sortOrder), asc(stationUnits.name), asc(stationUnits.id));
  // The in-service EVSEs are the station's ports (a dual-port AC pedestal
  // shares two spots); a station with units adds the kind of each unit charger.
  for (const [id, list] of byStation) {
    const stationEvses = [...(evsesOf.get(id)?.values() ?? [])];
    const units = unitRows
      .filter((u) => u.stationId === id)
      .map((u) => ({
        id: u.id,
        name: u.name,
        evseIds: stationEvses.filter((e) => e.unitId === u.id).map((e) => e.evseId),
      }));
    const chargers = stationUnitChargers({ units, evses: stationEvses });
    out.set(id, layoutStationKind(list, stationEvses.length || 1, unitChargerKinds(chargers)));
  }
  return out;
}

/**
 * The stations each transformer feeds through the load management tree: the
 * circuits of its panels and their sub-panels, and of the panels its
 * step-down transformers (fed from one of those panels) feed. Pure, for the
 * default equipment places (`placePowerEquipment`).
 */
export function transformerStationIds(tree: {
  panels: ReadonlyArray<{ id: string; parentPanelId: string | null; transformerId: string | null }>;
  transformers: ReadonlyArray<{ id: string; fedFromPanelId: string | null }>;
  circuits: ReadonlyArray<{ id: string; panelId: string }>;
  stations: ReadonlyArray<{ id: string; circuitId: string | null }>;
}): Map<string, string[]> {
  const childPanels = new Map<string, string[]>();
  for (const p of tree.panels) {
    if (p.parentPanelId == null) continue;
    childPanels.set(p.parentPanelId, [...(childPanels.get(p.parentPanelId) ?? []), p.id]);
  }
  const panelsOf = new Map<string, string[]>();
  for (const p of tree.panels) {
    if (p.transformerId == null) continue;
    panelsOf.set(p.transformerId, [...(panelsOf.get(p.transformerId) ?? []), p.id]);
  }
  const stepDownsFrom = new Map<string, string[]>();
  for (const t of tree.transformers) {
    if (t.fedFromPanelId == null) continue;
    stepDownsFrom.set(t.fedFromPanelId, [...(stepDownsFrom.get(t.fedFromPanelId) ?? []), t.id]);
  }
  const circuitsOf = new Map<string, string[]>();
  for (const c of tree.circuits) {
    circuitsOf.set(c.panelId, [...(circuitsOf.get(c.panelId) ?? []), c.id]);
  }
  const stationsOf = new Map<string, string[]>();
  for (const st of tree.stations) {
    if (st.circuitId == null) continue;
    stationsOf.set(st.circuitId, [...(stationsOf.get(st.circuitId) ?? []), st.id]);
  }
  const out = new Map<string, string[]>();
  for (const t of tree.transformers) {
    const seen = new Set<string>();
    const queue = [...(panelsOf.get(t.id) ?? [])];
    const ids: string[] = [];
    while (queue.length > 0) {
      const panel = queue.shift() as string;
      if (seen.has(panel)) continue;
      seen.add(panel);
      for (const c of circuitsOf.get(panel) ?? []) ids.push(...(stationsOf.get(c) ?? []));
      queue.push(...(childPanels.get(panel) ?? []));
      for (const sd of stepDownsFrom.get(panel) ?? []) queue.push(...(panelsOf.get(sd) ?? []));
    }
    if (ids.length > 0) out.set(t.id, [...new Set(ids)]);
  }
  return out;
}

export async function readLayoutPowerEquipment(
  siteId: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<LayoutPowerEquipment> {
  const [txRows, assetRows, panelRows, circuitRows, stationRows] = await Promise.all([
    executor
      .select({
        id: transformers.id,
        kind: transformers.kind,
        name: transformers.name,
        ratedKva: transformers.ratedKva,
        maxContinuousKw: transformers.maxContinuousKw,
        fedFromPanelId: transformers.fedFromPanelId,
      })
      .from(transformers)
      .where(eq(transformers.siteId, siteId))
      .orderBy(transformers.sortOrder, transformers.createdAt, transformers.id),
    executor
      .select({
        id: siteEnergyAssets.id,
        type: siteEnergyAssets.type,
        name: siteEnergyAssets.name,
        capacityKwh: siteEnergyAssets.capacityKwh,
        peakKwp: siteEnergyAssets.peakKwp,
      })
      .from(siteEnergyAssets)
      .where(eq(siteEnergyAssets.siteId, siteId))
      .orderBy(siteEnergyAssets.createdAt, siteEnergyAssets.id),
    // The load management tree, for the stations each transformer feeds.
    executor
      .select({
        id: panels.id,
        parentPanelId: panels.parentPanelId,
        transformerId: panels.transformerId,
      })
      .from(panels)
      .where(eq(panels.siteId, siteId)),
    executor
      .select({ id: circuits.id, panelId: circuits.panelId })
      .from(circuits)
      .innerJoin(panels, eq(panels.id, circuits.panelId))
      .where(eq(panels.siteId, siteId)),
    executor
      .select({ id: chargingStations.id, circuitId: chargingStations.circuitId })
      .from(chargingStations)
      .where(eq(chargingStations.siteId, siteId)),
  ]);
  const fed = transformerStationIds({
    panels: panelRows,
    transformers: txRows.map((t) => ({ id: t.id, fedFromPanelId: t.fedFromPanelId })),
    circuits: circuitRows,
    stations: stationRows,
  });
  return {
    transformers: txRows.map((t) => ({
      id: t.id,
      kind: t.kind,
      name: t.name,
      ratedKva: t.ratedKva == null ? null : Number(t.ratedKva),
      maxContinuousKw: t.maxContinuousKw == null ? null : Number(t.maxContinuousKw),
      ...(fed.has(t.id) ? { stationIds: fed.get(t.id) ?? [] } : {}),
    })),
    energyAssets: assetRows,
  };
}

/** A site's layout: the settings and station places every view draws from. */
export interface SiteLayout {
  siteType: SiteType;
  chargerPlacement: ChargerPlacement;
  region: SiteRegion;
  /** The lot of the site's region. */
  dims: SiteDimensions;
  /** The settings to draw from (`effectiveLayoutSettings`); null: the default parking lot. */
  settings: SiteLayoutSettings | null;
  /** The operator stations of the site in the order they were created. */
  stations: ArrangedStation[];
  places: Map<string, StationPlace>;
  /** The stations whose place comes from the saved design's base; the others were given one now. */
  held: ReadonlySet<string>;
  /** The base of the saved design; null without one. */
  base: LayoutBase | null;
  equipment: LayoutPowerEquipment;
}

/**
 * The arrangements of the last sites read, by what they are made from: the
 * search takes about a second for a site of 500 stations, and the Layout tab
 * reads its site again every few seconds.
 */
const ARRANGEMENTS_KEPT = 50;
const arrangements = new Map<string, ArrangedLayout>();

function arranged(input: ArrangeInput): ArrangedLayout {
  const key = JSON.stringify([
    input.siteType,
    input.chargerPlacement,
    input.stations,
    // Names and ratings do not move anything.
    input.equipment.transformers.map((t) => [t.id, t.kind, t.stationIds]),
    input.equipment.energyAssets.map((a) => [a.id, a.type]),
    [...input.carportRows],
    input.dims,
    input.base,
  ]);
  const known = arrangements.get(key);
  if (known != null) {
    arrangements.delete(key);
    arrangements.set(key, known);
    return known;
  }
  const layout = arrangeStations(input);
  arrangements.set(key, layout);
  const oldest = arrangements.keys().next().value;
  if (arrangements.size > ARRANGEMENTS_KEPT && oldest != null) arrangements.delete(oldest);
  return layout;
}

/** The layout of a site, null when there is no such site. */
export async function readSiteLayout(
  siteId: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<SiteLayout | null> {
  const [site] = await executor
    .select({
      siteType: sites.siteType,
      chargerPlacement: sites.chargerPlacement,
      country: sites.country,
      state: sites.state,
      base: siteLayoutDesigns.base,
    })
    .from(sites)
    .leftJoin(siteLayoutDesigns, eq(siteLayoutDesigns.siteId, sites.id))
    .where(eq(sites.id, siteId));
  if (site == null) return null;
  const stationRows = await executor
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(and(eq(chargingStations.siteId, siteId), isOperatorStation()))
    .orderBy(chargingStations.createdAt, chargingStations.id);
  const ids = stationRows.map((s) => s.id);
  const [kinds, evseCounts, equipment, carports] = await Promise.all([
    readStationLayoutKinds(ids, executor),
    readEvseCounts(ids, executor),
    readLayoutPowerEquipment(siteId, executor),
    executor
      .select({ id: siteEnergyAssets.id, row: siteEnergyAssets.carportRow })
      .from(siteEnergyAssets)
      .where(eq(siteEnergyAssets.siteId, siteId))
      .orderBy(siteEnergyAssets.createdAt, siteEnergyAssets.id),
  ]);
  const region = siteRegion({ country: site.country, state: site.state });
  const dims = siteDimensions(region);
  const stations = ids.map((id) => ({
    id,
    kind: kinds.get(id),
    evseCount: evseCounts.get(id) ?? 1,
  }));
  const base = site.base ?? null;
  const layout = arranged({
    siteType: site.siteType,
    chargerPlacement: site.chargerPlacement,
    stations,
    equipment,
    carportRows: new Map(carports.flatMap((a) => (a.row == null ? [] : [[a.id, a.row]]))),
    dims,
    base,
  });
  return {
    siteType: site.siteType,
    chargerPlacement: site.chargerPlacement,
    region,
    dims,
    settings: layout.settings,
    stations,
    places: layout.places,
    held: new Set(ids.filter((id) => base?.places[id] != null)),
    base,
    equipment,
  };
}

/** The in-service EVSEs of each station (its spots on a custom site). */
async function readEvseCounts(
  stationIds: readonly string[],
  executor: Pick<typeof db, 'select'>,
): Promise<Map<string, number>> {
  if (stationIds.length === 0) return new Map();
  const rows = await executor
    .select({ id: evses.stationId, n: sql<number>`count(*)::int` })
    .from(evses)
    .where(and(inArray(evses.stationId, [...stationIds]), isNull(evses.retiredAt)))
    .groupBy(evses.stationId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** A charger placement sent for a site type other than a parking lot. */
export class ChargerPlacementSiteTypeError extends Error {
  constructor() {
    super('Charger placement is a parking lot setting');
    this.name = 'ChargerPlacementSiteTypeError';
  }
}

/** A station moved to another site: its history at the old one stays there (`sites` day replay). */
export async function markStationMoved(
  tx: Pick<typeof db, 'update'>,
  stationId: string,
): Promise<void> {
  await tx
    .update(chargingStations)
    .set({ siteSince: sql`now()` })
    .where(eq(chargingStations.id, stationId));
}

export interface SiteTypeChange {
  /** False when the site already had this type and charger placement (nothing written). */
  changed: boolean;
  typeChanged: boolean;
  /** The parking lot's charger placement changed. */
  placementChanged: boolean;
  before: { siteType: SiteType; chargerPlacement: ChargerPlacement };
  after: { siteType: SiteType; chargerPlacement: ChargerPlacement };
}

/**
 * Sets the site type and the charger placement (the site form; a design's
 * save sets its own type). A charger placement belongs to a parking lot only:
 * leaving the type puts it back to the islands.
 */
export async function setSiteType(
  tx: Pick<typeof db, 'select' | 'update'>,
  siteId: string,
  siteType: SiteType | undefined,
  options: { chargerPlacement?: ChargerPlacement | undefined } = {},
): Promise<SiteTypeChange> {
  const [before] = await tx
    .select({ siteType: sites.siteType, chargerPlacement: sites.chargerPlacement })
    .from(sites)
    .where(eq(sites.id, siteId))
    .for('update');
  if (before == null) throw new Error(`Site ${siteId} not found`);
  const type = siteType ?? before.siteType;
  if (options.chargerPlacement != null && type !== 'parking_lot') {
    throw new ChargerPlacementSiteTypeError();
  }
  const placement =
    type === 'parking_lot' ? (options.chargerPlacement ?? before.chargerPlacement) : 'islands';
  const typeChanged = type !== before.siteType;
  const placementChanged = type === 'parking_lot' && placement !== before.chargerPlacement;
  const after = { siteType: type, chargerPlacement: placement };
  if (!typeChanged && !placementChanged) {
    return { changed: false, typeChanged, placementChanged, before, after };
  }
  await tx
    .update(sites)
    // From here the type is this release's: the conversion of an earlier layout no longer sets
    // it.
    .set({
      ...after,
      layoutConvertedAt: sql`coalesce(${sites.layoutConvertedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(eq(sites.id, siteId));
  return { changed: true, typeChanged, placementChanged, before, after };
}
