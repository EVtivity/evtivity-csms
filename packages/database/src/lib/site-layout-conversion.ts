// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Turns the layout of a site arranged with the editor of v0.1.56 and earlier
// into a saved design, once per site, after the migrations of an update
// (convert-site-layouts.ts). The design is the drawing the site layout
// designer opens for that layout (`layoutForType`), so the picture stays.
//
// This file is the only reader of what that editor stored: the columns
// sites.layout_settings, station_layout_positions and
// station_unit_board_positions left the schema and stay in the database for
// one release, unread and unwritten, so a return to v0.1.56 keeps its layouts.
//
// Told apart by hand or not (`arrangedByHand`): every station had a stored
// slot, so a stored slot says nothing. A site was arranged by hand when a
// station stands neither where the CSMS put it when it was created nor where
// the automatic arrangement puts it now, when a transformer or battery stands
// off its default place, or when a layout value is not the one its stations
// give. Any doubt counts as by hand: the picture is kept. Any other site stays
// automatic and gets no design.

import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  effectiveLayoutSettings,
  energyAssetsOf,
  layoutStationCountsOfKinds,
  narrowLot,
  positionToBay,
  siteTypeOf,
  type ChargerPlacement,
  type FreePlacement,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import {
  arrangeStations,
  type LayoutBase,
  type StationPlace,
} from '@evtivity/lib/site-layout-generate';
import type { db } from '../config.js';
import { siteLayoutDesigns, sites } from '../schema/assets.js';
import { siteAuditLog } from '../schema/audit.js';
import { writeAudit } from './audit.js';
import { operatorStationSql } from './conformance-stations.js';
import { saveGeneratedDesign } from './generated-design.js';
import { moveCarportRow } from './site-energy-assets.js';
import { drawnSettings, fillLayoutBase } from './site-layout-design.js';
import { readSiteLayout, type SiteLayout } from './station-layout.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Who saved a converted design, in place of a user id. */
export const LAYOUT_CONVERSION_USER = 'system';

/**
 * - `converted`: the site has a saved design now.
 * - `automatic`: never arranged by hand, it stays automatic.
 * - `kept`: it had a saved design, which stays as it is.
 * - `gone`: the site was deleted meanwhile, or another run converted it.
 */
export type LayoutConversion = 'converted' | 'automatic' | 'kept' | 'gone';

interface OldPlace extends StationPlace {
  /** The CSMS placed it when it created the station, and nothing moved it since. */
  untouched: boolean;
}

interface OldLayout {
  settings: SiteLayoutSettings | null;
  places: Map<string, OldPlace>;
}

/** What the old editor stored for a site: its settings and the slot of each of its stations. */
async function readOldLayout(tx: Tx, siteId: string): Promise<OldLayout> {
  const [site] = await tx.execute<{ settings: SiteLayoutSettings | null }>(
    sql`SELECT layout_settings AS settings FROM sites WHERE id = ${siteId}`,
  );
  const rows = await tx.execute<{
    station_id: string;
    x: string;
    y: string;
    free_x: string | null;
    free_z: string | null;
    free_deg: string | null;
    untouched: boolean;
  }>(sql`
    SELECT p.station_id, p.position_x AS x, p.position_y AS y,
      p.free_x_m AS free_x, p.free_z_m AS free_z, p.free_rotation_deg AS free_deg,
      (p.created_at = p.updated_at AND p.created_at = s.created_at) AS untouched
    FROM station_layout_positions p
    JOIN charging_stations s ON s.id = p.station_id AND s.site_id = p.site_id
      AND ${sql.raw(operatorStationSql('s'))}
    WHERE p.site_id = ${siteId}`);
  return {
    settings: site?.settings ?? null,
    places: new Map(
      rows.map((r) => [
        r.station_id,
        {
          x: Number(r.x),
          y: Number(r.y),
          free:
            r.free_x == null || r.free_z == null || r.free_deg == null
              ? null
              : { x: Number(r.free_x), z: Number(r.free_z), rotationDeg: Number(r.free_deg) },
          untouched: r.untouched,
        },
      ]),
    ),
  };
}

const NEAR_M = 0.05;

function sameFree(a: FreePlacement | null, b: FreePlacement | null): boolean {
  if (a == null || b == null) return a === b;
  return (
    Math.hypot(a.x - b.x, a.z - b.z) <= NEAR_M &&
    Math.abs(((a.rotationDeg - b.rotationDeg + 540) % 360) - 180) <= 0.1
  );
}

/** The layout values of the old editor that a site type draws from. */
const TYPE_VALUES: Readonly<Record<SiteType, ReadonlyArray<keyof SiteLayoutSettings>>> = {
  parking_lot: ['spotsPerRow', 'rows', 'facingDeg'],
  office_retail: ['chargers', 'mounting'],
  curbside: ['chargersLeft', 'chargersRight'],
  depot: ['busBays', 'truckLanes', 'facingDeg'],
  custom: [],
};

/** Whether the site was arranged by hand (the rule at the top of this file). */
export function arrangedByHand(
  old: OldLayout,
  automatic: Pick<SiteLayout, 'settings' | 'places' | 'stations' | 'dims' | 'equipment'>,
): boolean {
  for (const s of automatic.stations) {
    const was = old.places.get(s.id);
    const now = automatic.places.get(s.id);
    if (was == null || now == null || was.untouched) continue;
    if (was.x !== now.x || was.y !== now.y || !sameFree(was.free, now.free)) return true;
  }
  if (old.settings == null) return false;
  const stored = old.settings;
  const type = siteTypeOf(stored);
  const drawn = drawnSettings(automatic);
  // The site form stored the default lot with every site type it set.
  const untouchedLot = effectiveLayoutSettings(null);
  for (const key of TYPE_VALUES[type]) {
    const value = stored[key];
    if (value === undefined || value === drawn[key]) continue;
    if (type === 'parking_lot' && value === untouchedLot[key]) continue;
    return true;
  }
  const drawnTransformers = new Map(drawn.transformers.map((t) => [t.id, t]));
  for (const t of stored.transformers) {
    const at = drawnTransformers.get(t.id);
    if (at != null && Math.hypot(at.x - t.x, at.z - t.z) > NEAR_M) return true;
  }
  const drawnAssets = new Map(energyAssetsOf(drawn).map((a) => [a.id, a]));
  for (const a of energyAssetsOf(stored)) {
    const at = drawnAssets.get(a.id);
    // The row of a solar carport moves to its own column (`carportRowsOf`).
    if (at?.x == null || at.z == null || a.x == null || a.z == null) continue;
    if (Math.hypot(at.x - a.x, at.z - a.z) > NEAR_M) return true;
    if ((at.rotationDeg ?? 0) !== (a.rotationDeg ?? 0)) return true;
  }
  return false;
}

/** The lot rows the old editor stored for solar carports, by energy asset id. */
function carportRowsOf(old: OldLayout, layout: SiteLayout): Map<string, number> {
  const solar = new Set(
    layout.equipment.energyAssets.filter((a) => a.type === 'solar').map((a) => a.id),
  );
  return new Map(
    (old.settings?.energyAssets ?? []).flatMap((a) =>
      solar.has(a.id) && a.row != null ? [[a.id, a.row] as const] : [],
    ),
  );
}

/**
 * What the site was drawn from by v0.1.56: its stored settings with every
 * count filled in, its equipment in place, and the slot of each station (one
 * without a stored slot gets the free one v0.1.56 showed it on).
 */
function oldBase(old: OldLayout, layout: SiteLayout): LayoutBase {
  const equipmentIds = new Set([
    ...layout.equipment.transformers.map((t) => t.id),
    ...layout.equipment.energyAssets.map((a) => a.id),
  ]);
  const stored =
    old.settings == null
      ? null
      : {
          ...old.settings,
          transformers: old.settings.transformers.filter((t) => equipmentIds.has(t.id)),
          energyAssets: energyAssetsOf(old.settings).filter((a) => equipmentIds.has(a.id)),
        };
  const known: Record<string, StationPlace> = {};
  for (const [id, at] of old.places) known[id] = { x: at.x, y: at.y, free: at.free };
  const bays = Object.values(known).map((p) => positionToBay(p));
  const counts = layoutStationCountsOfKinds(layout.stations.map((s) => s.kind));
  const settings =
    stored == null
      ? narrowLot(counts, bays)
      : effectiveLayoutSettings(stored, bays, counts, layout.dims);
  const { places } = arrangeStations({
    siteType: siteTypeOf(settings),
    chargerPlacement: 'islands',
    stations: layout.stations,
    equipment: layout.equipment,
    carportRows: new Map(),
    dims: layout.dims,
    base: { settings, places: known },
  });
  return {
    settings: drawnSettings({ ...layout, settings, places }),
    places: Object.fromEntries(places),
  };
}

/**
 * Converts one site in the caller's transaction. Safe to run again: a site is
 * looked at once (`sites.layout_converted_at`), and a saved design is never
 * written over.
 */
export async function convertSiteLayout(tx: Tx, siteId: string): Promise<LayoutConversion> {
  const [site] = await tx
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.id, siteId), isNull(sites.layoutConvertedAt)))
    .for('update', { skipLocked: true });
  if (site == null) return 'gone';
  const old = await readOldLayout(tx, siteId);
  const siteType = siteTypeOf(old.settings ?? {});
  const chargerPlacement: ChargerPlacement =
    siteType === 'parking_lot' && old.settings?.chargerPlacement === 'lot_edge'
      ? 'lot_edge'
      : 'islands';
  const [design] = await tx
    .select({ siteId: siteLayoutDesigns.siteId })
    .from(siteLayoutDesigns)
    .where(eq(siteLayoutDesigns.siteId, siteId));
  // The type the old editor stored, also one its site form set after the migrations ran. A
  // site without old settings keeps its own: it was created or typed in this release.
  const takesType = design == null && old.settings != null;
  await tx
    .update(sites)
    .set({ layoutConvertedAt: new Date(), ...(takesType ? { siteType, chargerPlacement } : {}) })
    .where(eq(sites.id, siteId));
  const layout = await readSiteLayout(siteId, tx);
  if (layout == null) return 'gone';
  if (design != null) {
    await fillLayoutBase(tx, siteId, oldBase(old, layout));
    return 'kept';
  }
  const rows = carportRowsOf(old, layout);
  for (const [id, row] of siteType === 'parking_lot' ? rows : []) {
    await moveCarportRow(tx, { siteId, assetId: id, row });
  }
  // Without old settings the old editor drew a parking lot: another type is this release's.
  if (old.settings == null && layout.siteType !== 'parking_lot') return 'automatic';
  // Compared with the arrangement of v0.1.56: a large lot is wider since (`automaticLotSteps`).
  const before = arrangeStations({ ...layout, carportRows: new Map(), base: null, asBefore: true });
  if (!arrangedByHand(old, { ...layout, ...before })) return 'automatic';

  const base = oldBase(old, layout);
  const saved = await saveGeneratedDesign(tx, {
    siteId,
    base,
    userId: LAYOUT_CONVERSION_USER,
  });
  await writeAudit(
    { table: siteAuditLog, idColumn: 'site_id' },
    {
      entityId: siteId,
      entityIdSnapshot: siteId,
      action: 'updated',
      actor: 'system',
      before: null,
      after: { layoutDesign: { revision: saved.revision, ...saved.counts } },
      notes: 'layout of an earlier release converted',
    },
    tx,
  );
  return 'converted';
}

export interface LayoutConversionReport {
  converted: number;
  automatic: number;
  kept: number;
  /** The sites that could not be converted: each opens with its automatic layout. */
  failed: Array<{ siteId: string; error: string }>;
  ms: number;
}

/**
 * Converts every site not looked at yet, each in its own transaction. A site
 * that fails is reported and the next one follows; it is tried again by the
 * next run.
 */
export async function convertSiteLayouts(
  executor: Pick<typeof db, 'select' | 'transaction'>,
): Promise<LayoutConversionReport> {
  const started = performance.now();
  const report: LayoutConversionReport = {
    converted: 0,
    automatic: 0,
    kept: 0,
    failed: [],
    ms: 0,
  };
  const todo = await executor
    .select({ id: sites.id })
    .from(sites)
    .where(isNull(sites.layoutConvertedAt))
    .orderBy(sites.id);
  for (const { id } of todo) {
    try {
      const result = await executor.transaction((tx) => convertSiteLayout(tx, id));
      if (result !== 'gone') report[result] += 1;
    } catch (err) {
      report.failed.push({ siteId: id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  report.ms = Math.round(performance.now() - started);
  return report;
}
