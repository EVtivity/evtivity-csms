// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one writer of site_layout_designs and site_layout_floor_plans. A save
// stores the whole design of a site with the revision it started from: the
// row is written only when the stored revision still matches (no lock), else
// the save is stale. A retry of a save that already landed returns the stored
// row. Before writing, the design is checked: its elements (unreadable ones
// already stored are kept), its floor plan pictures (each one of this site),
// its placed equipment and EVSE spaces (each one of this site; ids that left
// the site are dropped) and its picked styles (each fitting its station or
// controller; a stored pick that stopped fitting is dropped). A saved design
// that drops a floor plan deletes the plan's row once it is past the grace
// period; the caller deletes the objects after the commit.

import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { canonicalJson } from '@evtivity/lib';
import {
  DESIGN_VERSION,
  chargerConfigOf,
  chargerStyle,
  checkDesignForWrite,
  designWallMount,
  drawnTypeSettings,
  fittingStyleIds,
  isChargerStyleId,
  isControllerStyleId,
  readDesign,
  stationFixedModel,
  stationIdOfViewId,
  type ChargerConfig,
  type DesignSettings,
  type FixedChargerModel,
  type SiteLayoutDesign,
  type StoredSiteLayoutDesign,
} from '@evtivity/lib/site-layout-design';
import {
  effectiveLayoutSettings,
  layoutPositionsOf,
  layoutStationCountsOfKinds,
  layoutStationKind,
  layoutStationPlaces,
  placePowerEquipment,
  positionToBay,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import type { LayoutBase } from '@evtivity/lib/site-layout-generate';
import type { db } from '../config.js';
import {
  chargingStations,
  connectors,
  evses,
  siteLayoutDesigns,
  siteLayoutFloorPlans,
} from '../schema/assets.js';
import { localControllers } from '../schema/local-controllers.js';
import { panels, siteEnergyAssets, transformers } from '../schema/load-management.js';
import { readSiteLayout, type SiteLayout } from './station-layout.js';

export type SiteLayoutDesignDb = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete'>;

/** The highest revision a save may send (the column is a 32-bit integer). */
export const SITE_LAYOUT_DESIGN_MAX_REVISION = 2 ** 31 - 1;

/** The most floor plan pictures a site keeps. */
export const SITE_LAYOUT_FLOOR_PLAN_CAP = 20;

/**
 * Hours a floor plan stays after the save that dropped it: Undo brings it back,
 * and an upload whose save is still on its way (Save uploads first) stays.
 */
export const SITE_LAYOUT_FLOOR_PLAN_GRACE_HOURS = 24;

const FLOOR_PLAN_ID = /^sfp_[0-9a-z]{12}$/;

/** Whether `id` has the form of a floor plan id (`sfp_` and 12 lowercase letters or digits). */
export function isSiteLayoutFloorPlanId(id: string): boolean {
  return FLOOR_PLAN_ID.test(id);
}

export interface SiteLayoutDesignRow {
  siteId: string;
  document: unknown;
  base: LayoutBase | null;
  schemaVersion: number;
  revision: number;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SiteLayoutFloorPlanRow {
  id: string;
  siteId: string;
  s3Key: string;
  s3Bucket: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  uploadedBy: string | null;
  createdAt: Date;
}

export interface SavedSiteLayoutDesign {
  revision: number;
  updatedAt: Date;
  /** The revision the save replaced; null when it stored the site's first design. */
  before: { revision: number } | null;
  counts: { floors: number; elements: number };
  /** The site type of the design; null for one saved before a design always named it. */
  siteType: string | null;
  /** The save had already landed: the stored row is returned and nothing was written. */
  retried: boolean;
  /** The objects of the floor plan rows the save deleted; the caller deletes them after the commit. */
  removedFloorPlans: SiteLayoutFloorPlanObject[];
}

/**
 * The design changed since the revision the save started from, or the stored
 * design is one this release cannot read (`unreadable`): it is never overwritten.
 */
export class SiteLayoutDesignStaleError extends Error {
  constructor(
    readonly currentRevision: number,
    readonly unreadable = false,
  ) {
    super(
      unreadable
        ? `The stored site layout design (revision ${String(currentRevision)}) cannot be read by this release`
        : `The site layout design is at revision ${String(currentRevision)}`,
    );
    this.name = 'SiteLayoutDesignStaleError';
  }
}

/** The design cannot be stored: `field` names the part, `detail` says why. */
export class SiteLayoutDesignInvalidError extends Error {
  constructor(
    readonly field: string,
    readonly detail: string,
    readonly details?: Readonly<Record<string, unknown>>,
  ) {
    super(`Invalid site layout design (${field}): ${detail}`);
    this.name = 'SiteLayoutDesignInvalidError';
  }
}

/** The site holds `SITE_LAYOUT_FLOOR_PLAN_CAP` floor plans already. */
export class SiteLayoutFloorPlanCapError extends Error {
  constructor(readonly cap: number) {
    super(`A site keeps at most ${String(cap)} floor plan pictures`);
    this.name = 'SiteLayoutFloorPlanCapError';
  }
}

/** A station as the style check needs it. */
export interface StationStyleFit {
  kind: 'ac' | 'dc';
  config: ChargerConfig;
  /** Any in-service EVSE belongs to a unit: the station keeps its automatic model. */
  hasUnits: boolean;
  /** The depot spot its connectors ask for (MCS a truck lane, other DC a bus bay). */
  depot: 'bus' | 'truck' | null;
  connectorTypes: Array<string | null>;
  /** In-service EVSEs (at least 1, as the designer counts a station without EVSEs). */
  ports: number;
}

export type StationStyleProblem =
  | 'unknown_style'
  | 'units'
  | 'fixed_model'
  | 'kind'
  | 'evses'
  | 'connectors'
  | 'socket'
  | 'facade';

/** The fit of a station from its in-service EVSEs (EVSE order) and their in-service connectors. */
export function stationStyleFit(
  inServiceEvses: ReadonlyArray<{
    unitId: string | null;
    connectors: ReadonlyArray<{ connectorType: string | null; maxPowerKw: string | null }>;
  }>,
): StationStyleFit {
  const all = inServiceEvses.flatMap((e) => e.connectors);
  const kind = layoutStationKind(all);
  return {
    kind: kind.charging,
    config: chargerConfigOf(kind.charging, inServiceEvses),
    hasUnits: inServiceEvses.some((e) => e.unitId != null),
    depot: kind.depot,
    connectorTypes: all.map((c) => c.connectorType),
    ports: inServiceEvses.length || 1,
  };
}

/** How the design draws its stations: the generated type and whether AC stations hang on a facade. */
export interface DesignDrawing {
  siteType: SiteType;
  facade: boolean;
}

/**
 * The drawing of a design on a site with these stored layout settings
 * (`drawnTypeSettings`): the design's own layout values first, then the stored ones.
 */
export function designDrawing(
  designSiteType: string | undefined,
  stored: SiteLayoutSettings | null,
  designSettings?: DesignSettings,
): DesignDrawing {
  const drawn = drawnTypeSettings(designSiteType, stored, designSettings);
  return { siteType: drawn.siteType, facade: designWallMount(drawn) };
}

/** The automatic model the station keeps on the drawing, by the rules that do not depend on its placement. */
function fixedModelOf(station: StationStyleFit, drawing: DesignDrawing): FixedChargerModel | null {
  return stationFixedModel(
    {
      kind: station.kind,
      depot: station.depot,
      connectorTypes: station.connectorTypes,
      ports: station.ports,
      units: station.hasUnits,
    },
    drawing.siteType,
  );
}

/**
 * Why `style` does not fit the station on the drawing, null when it does. The
 * shared rule (`fittingStyleIds`, the designer's picker too) decides; the
 * reason names the first rule the style breaks.
 */
export function stationStyleProblem(
  style: string,
  station: StationStyleFit,
  drawing: DesignDrawing,
): StationStyleProblem | null {
  if (!isChargerStyleId(style)) return 'unknown_style';
  const fixedModel = fixedModelOf(station, drawing);
  const fitting = fittingStyleIds({
    config: station.config,
    units: station.hasUnits,
    fixedModel,
    facade: drawing.facade,
  });
  if (fitting.includes(style)) return null;
  if (station.hasUnits) return 'units';
  if (fixedModel != null) return 'fixed_model';
  const entry = chargerStyle(style);
  const { connectors: perEvse } = station.config;
  if (entry.kind !== station.kind) return 'kind';
  if (!entry.configs.some((c) => c.length === perEvse.length)) return 'evses';
  if (
    !entry.configs.some((c) => c.length === perEvse.length && c.every((n, i) => n === perEvse[i]))
  ) {
    return 'connectors';
  }
  if (entry.socketOnly !== station.config.socket) return 'socket';
  return 'facade';
}

/**
 * Whether a stale save is a retry of one that already landed: the stored row
 * is one revision ahead of the sent one, written by the same user, with the
 * same document (canonical JSON).
 */
export function isSiteLayoutDesignRetry(
  stored: Pick<SiteLayoutDesignRow, 'revision' | 'updatedBy' | 'document'> | null,
  sent: { revision: number; userId: string; document: unknown },
): boolean {
  return (
    stored != null &&
    stored.revision === sent.revision + 1 &&
    stored.updatedBy === sent.userId &&
    canonicalJson(stored.document) === canonicalJson(sent.document)
  );
}

/** The saved design of a site, null when it has none. */
export async function readSiteLayoutDesign(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
): Promise<SiteLayoutDesignRow | null> {
  const [row] = await executor
    .select()
    .from(siteLayoutDesigns)
    .where(eq(siteLayoutDesigns.siteId, siteId));
  return row ?? null;
}

/**
 * The site type of a site's saved design: `siteType` null for a design saved
 * before it always named one (drawn as the site's stored type); null without
 * a design.
 */
export async function readSiteLayoutDesignType(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
): Promise<{ siteType: string | null } | null> {
  const [row] = await executor
    .select({ siteType: sql<string | null>`${siteLayoutDesigns.document} ->> 'siteType'` })
    .from(siteLayoutDesigns)
    .where(eq(siteLayoutDesigns.siteId, siteId));
  return row ?? null;
}

/** One floor plan picture of a site, null when the site has no such plan. */
export async function readSiteLayoutFloorPlan(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
  planId: string,
): Promise<SiteLayoutFloorPlanRow | null> {
  if (!isSiteLayoutFloorPlanId(planId)) return null;
  const [row] = await executor
    .select()
    .from(siteLayoutFloorPlans)
    .where(and(eq(siteLayoutFloorPlans.id, planId), eq(siteLayoutFloorPlans.siteId, siteId)));
  return row ?? null;
}

/** The stored objects of a floor plan row, deleted after the commit that removed the row. */
export interface SiteLayoutFloorPlanObject {
  s3Key: string;
  s3Bucket: string;
}

/**
 * The objects of every floor plan of a site. The site delete reads them in
 * its transaction (the rows go with the site) and deletes them after the commit.
 */
export async function readSiteLayoutFloorPlanObjects(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
): Promise<SiteLayoutFloorPlanObject[]> {
  return executor
    .select({ s3Key: siteLayoutFloorPlans.s3Key, s3Bucket: siteLayoutFloorPlans.s3Bucket })
    .from(siteLayoutFloorPlans)
    .where(eq(siteLayoutFloorPlans.siteId, siteId));
}

/** How many floor plan pictures a site keeps. */
export async function countSiteLayoutFloorPlans(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
): Promise<number> {
  const [row] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(siteLayoutFloorPlans)
    .where(eq(siteLayoutFloorPlans.siteId, siteId));
  return row?.n ?? 0;
}

/** The fields of a floor plan row a confirm stores. */
export interface SiteLayoutFloorPlanValues {
  s3Key: string;
  s3Bucket: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  uploadedBy: string | null;
}

/**
 * Records an uploaded floor plan picture. A retry with the same key returns
 * the stored row; a key stored for another site is refused.
 */
export async function recordSiteLayoutFloorPlan(
  executor: Pick<typeof db, 'select' | 'insert'>,
  row: SiteLayoutFloorPlanValues & { siteId: string },
): Promise<SiteLayoutFloorPlanRow> {
  const [inserted] = await executor
    .insert(siteLayoutFloorPlans)
    .values(row)
    .onConflictDoNothing({ target: siteLayoutFloorPlans.s3Key })
    .returning();
  if (inserted != null) return inserted;
  const [stored] = await executor
    .select()
    .from(siteLayoutFloorPlans)
    .where(eq(siteLayoutFloorPlans.s3Key, row.s3Key));
  if (stored?.siteId !== row.siteId) {
    throw new Error(`Floor plan key ${row.s3Key} is not stored for site ${row.siteId}`);
  }
  return stored;
}

/**
 * Confirms one upload. `store` checks and stores the picture and answers its
 * row fields; it downloads and re-encodes up to 25 MB, so it runs before the
 * transaction and holds no connection and no lock. Then, under a lock on the
 * stored key, the row is read again: two confirms of one key both store the
 * same picture under it, and the second finds the row of the first. A new row
 * needs room under the site's cap, counted under a lock on the site
 * (SiteLayoutFloorPlanCapError, also before `store` when the site is full).
 */
export async function confirmSiteLayoutFloorPlan(
  executor: Pick<typeof db, 'transaction' | 'select'>,
  input: { siteId: string; s3Key: string },
  store: () => Promise<SiteLayoutFloorPlanValues>,
): Promise<{ row: SiteLayoutFloorPlanRow; created: boolean }> {
  const readStored = async (
    from: Pick<typeof db, 'select'>,
  ): Promise<SiteLayoutFloorPlanRow | undefined> => {
    const [row] = await from
      .select()
      .from(siteLayoutFloorPlans)
      .where(
        and(
          eq(siteLayoutFloorPlans.siteId, input.siteId),
          eq(siteLayoutFloorPlans.s3Key, input.s3Key),
        ),
      );
    return row;
  };
  const checkRoom = async (from: Pick<typeof db, 'select'>): Promise<void> => {
    if ((await countSiteLayoutFloorPlans(from, input.siteId)) >= SITE_LAYOUT_FLOOR_PLAN_CAP) {
      throw new SiteLayoutFloorPlanCapError(SITE_LAYOUT_FLOOR_PLAN_CAP);
    }
  };

  const before = await readStored(executor);
  if (before != null) return { row: before, created: false };
  await checkRoom(executor);
  let values: SiteLayoutFloorPlanValues;
  try {
    values = await store();
  } catch (err) {
    // Another confirm of the key finished meanwhile and removed the upload.
    const stored = await readStored(executor);
    if (stored != null) return { row: stored, created: false };
    throw err;
  }
  if (values.s3Key !== input.s3Key) {
    throw new Error(`Floor plan stored under ${values.s3Key}, expected ${input.s3Key}`);
  }

  return executor.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`evtivity:site-floor-plan:${input.s3Key}`}))`,
    );
    const existing = await readStored(tx);
    if (existing != null) return { row: existing, created: false };
    // Confirms of different keys for one site count one after the other, so
    // two of them can never both pass the cap. Taken after the key lock, in
    // that order everywhere, so the two locks cannot deadlock.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`evtivity:site-floor-plans:${input.siteId}`}))`,
    );
    await checkRoom(tx);
    const row = await recordSiteLayoutFloorPlan(tx, { ...values, siteId: input.siteId });
    return { row, created: true };
  });
}

async function checkPlanImages(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
  design: StoredSiteLayoutDesign,
): Promise<void> {
  const keys = [
    ...new Set(design.floors.flatMap((f) => (f.plan == null ? [] : [f.plan.imageKey]))),
  ];
  if (keys.length === 0) return;
  const ids = keys.filter(isSiteLayoutFloorPlanId);
  const found =
    ids.length === 0
      ? []
      : await executor
          .select({ id: siteLayoutFloorPlans.id })
          .from(siteLayoutFloorPlans)
          .where(
            and(eq(siteLayoutFloorPlans.siteId, siteId), inArray(siteLayoutFloorPlans.id, ids)),
          );
  const known = new Set(found.map((r) => r.id));
  const missing = keys.filter((k) => !known.has(k));
  if (missing.length > 0) {
    throw new SiteLayoutDesignInvalidError(
      'floors.plan',
      'the floor plan picture is not a floor plan of this site',
      { imageKeys: missing },
    );
  }
}

/** A station of the site as the save check reads it. */
interface SiteStation {
  fit: StationStyleFit;
  /** The OCPP numbers of its in-service EVSEs. */
  evseIds: Set<number>;
}

/**
 * The stations among `stationIds` that stand at the site (kind station), with
 * their in-service EVSEs and connectors. An id of another site or no station
 * is absent from the answer.
 */
async function readSiteStations(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
  stationIds: readonly string[],
): Promise<Map<string, SiteStation>> {
  const out = new Map<string, SiteStation>();
  if (stationIds.length === 0) return out;
  const stations = await executor
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(
      and(
        eq(chargingStations.siteId, siteId),
        eq(chargingStations.kind, 'station'),
        inArray(chargingStations.id, [...stationIds]),
      ),
    );
  if (stations.length === 0) return out;
  const ids = stations.map((s) => s.id);
  const evseRows = await executor
    .select({
      id: evses.id,
      stationId: evses.stationId,
      evseId: evses.evseId,
      unitId: evses.unitId,
    })
    .from(evses)
    .where(and(inArray(evses.stationId, ids), isNull(evses.retiredAt)))
    .orderBy(asc(evses.stationId), asc(evses.evseId));
  const connectorRows =
    evseRows.length === 0
      ? []
      : await executor
          .select({
            evseId: connectors.evseId,
            connectorType: connectors.connectorType,
            maxPowerKw: connectors.maxPowerKw,
          })
          .from(connectors)
          .where(
            and(
              inArray(
                connectors.evseId,
                evseRows.map((e) => e.id),
              ),
              isNull(connectors.retiredAt),
            ),
          )
          .orderBy(asc(connectors.evseId), asc(connectors.connectorId));
  const connectorsOf = new Map<
    string,
    Array<{ connectorType: string | null; maxPowerKw: string | null }>
  >();
  for (const c of connectorRows) {
    const list = connectorsOf.get(c.evseId) ?? [];
    list.push({ connectorType: c.connectorType, maxPowerKw: c.maxPowerKw });
    connectorsOf.set(c.evseId, list);
  }
  for (const id of ids) {
    const own = evseRows.filter((e) => e.stationId === id);
    out.set(id, {
      fit: stationStyleFit(
        own.map((e) => ({ unitId: e.unitId, connectors: connectorsOf.get(e.id) ?? [] })),
      ),
      evseIds: new Set(own.map((e) => e.evseId)),
    });
  }
  return out;
}

type StoredFloor = StoredSiteLayoutDesign['floors'][number];
type EquipmentKind = StoredFloor['equipment'][number]['kind'];

/** The ids of the site's transformers, batteries, solar assets and panels the floors name. */
async function readSiteAssets(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
  floors: readonly StoredFloor[],
): Promise<Record<Exclude<EquipmentKind, 'station'>, Set<string>>> {
  const named = (kind: EquipmentKind): string[] => [
    ...new Set(
      floors.flatMap((f) => f.equipment.filter((q) => q.kind === kind).map((q) => q.refId)),
    ),
  ];
  const txIds = named('transformer');
  const panelIds = named('panel');
  const assetIds = [...named('battery'), ...named('solar_canopy')];
  const [txRows, panelRows, assetRows] = await Promise.all([
    txIds.length === 0
      ? []
      : executor
          .select({ id: transformers.id })
          .from(transformers)
          .where(and(eq(transformers.siteId, siteId), inArray(transformers.id, txIds))),
    panelIds.length === 0
      ? []
      : executor
          .select({ id: panels.id })
          .from(panels)
          .where(and(eq(panels.siteId, siteId), inArray(panels.id, panelIds))),
    assetIds.length === 0
      ? []
      : executor
          .select({ id: siteEnergyAssets.id, type: siteEnergyAssets.type })
          .from(siteEnergyAssets)
          .where(and(eq(siteEnergyAssets.siteId, siteId), inArray(siteEnergyAssets.id, assetIds))),
  ]);
  return {
    transformer: new Set(txRows.map((r) => r.id)),
    panel: new Set(panelRows.map((r) => r.id)),
    battery: new Set(assetRows.filter((r) => r.type === 'battery').map((r) => r.id)),
    solar_canopy: new Set(assetRows.filter((r) => r.type === 'solar').map((r) => r.id)),
  };
}

/** Every station id the design names: picked styles, station equipment and EVSE spaces. */
function namedStationIds(design: StoredSiteLayoutDesign): string[] {
  const ids = new Set(Object.keys(design.stationStyles ?? {}));
  for (const f of design.floors) {
    for (const q of f.equipment) if (q.kind === 'station') ids.add(stationIdOfViewId(q.refId));
    for (const e of f.evseSpaces) ids.add(stationIdOfViewId(e.stationId));
  }
  return [...ids];
}

/** The items (`eq:<id>`) of a floor's power equipment: everything placed that is not a station. */
function powerItemsOf(floor: Pick<StoredFloor, 'equipment'>): Set<string> {
  return new Set(floor.equipment.filter((q) => q.kind !== 'station').map((q) => `eq:${q.id}`));
}

/** The floor without these items in its groups (one of a single item is none) and locks. */
function withoutItems<F extends Pick<StoredFloor, 'groups' | 'pinned'>>(
  floor: F,
  items: ReadonlySet<string>,
): F {
  if (items.size === 0) return floor;
  const out = { ...floor };
  if (floor.groups != null) {
    out.groups = floor.groups
      .map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => !items.has(id)) }))
      .filter((g) => g.itemIds.length >= 2);
  }
  if (floor.pinned != null) out.pinned = floor.pinned.filter((id) => !items.has(id));
  return out;
}

/**
 * The design as a caller sees it who may not read the site's power equipment: its
 * transformers, batteries, solar canopies and panels left out, with their group and
 * lock entries. A save puts them back (`withHiddenEquipment`).
 */
export function withoutPowerEquipment(design: StoredSiteLayoutDesign): StoredSiteLayoutDesign {
  return {
    ...design,
    floors: design.floors.map((f) => ({
      ...withoutItems(f, powerItemsOf(f)),
      equipment: f.equipment.filter((q) => q.kind === 'station'),
    })),
  };
}

/**
 * The groups of the stored floor that hold `hidden` items, put back into `groups`. A
 * group the caller saw takes its hidden items again; one it saw and undid keeps the
 * hidden ones together; one it never saw, since a single item of it was left, comes back
 * with the items still on the floor.
 */
function withHiddenGroups(
  groups: StoredFloor['groups'],
  stored: SiteLayoutDesign['floors'][number],
  hidden: ReadonlySet<string>,
  onFloor: ReadonlySet<string>,
): StoredFloor['groups'] {
  let out = groups ?? [];
  for (const g of stored.groups ?? []) {
    const back = g.itemIds.filter((id) => hidden.has(id));
    if (back.length === 0) continue;
    if (out.some((o) => o.id === g.id)) {
      out = out.map((o) => (o.id === g.id ? { ...o, itemIds: [...o.itemIds, ...back] } : o));
      continue;
    }
    const seen = g.itemIds.filter((id) => !hidden.has(id));
    const grouped = new Set(out.flatMap((o) => o.itemIds));
    const itemIds =
      seen.length >= 2
        ? back
        : [...seen.filter((id) => onFloor.has(id) && !grouped.has(id)), ...back];
    if (itemIds.length >= 2) out = [...out, { id: g.id, itemIds }];
  }
  return groups == null && out.length === 0 ? undefined : out;
}

/**
 * The design with the power equipment of the stored one it leaves out, each on
 * its floor (the first when that floor is gone), in its groups and locked as it
 * was. `checkFloorRefs` then drops what left the site.
 */
function withHiddenEquipment(
  design: StoredSiteLayoutDesign,
  stored: SiteLayoutDesign | null,
): StoredSiteLayoutDesign {
  if (stored == null) return design;
  const sent = new Set(
    design.floors.flatMap((f) => f.equipment.map((q) => `${q.kind}:${q.refId}`)),
  );
  const ids = new Set(design.floors.flatMap((f) => f.equipment.map((q) => q.id)));
  const floors = new Map(design.floors.map((f) => [f.id, f]));
  let changed = false;
  for (const from of stored.floors) {
    const back = from.equipment.filter(
      (q) => q.kind !== 'station' && !sent.has(`${q.kind}:${q.refId}`) && !ids.has(q.id),
    );
    const to = floors.get(from.id) ?? floors.get(design.floors[0]?.id ?? '');
    if (back.length === 0 || to == null) continue;
    changed = true;
    const hidden = powerItemsOf({ equipment: back });
    const onFloor = new Set([
      ...to.equipment.map((q) => `eq:${q.id}`),
      ...to.elements.map((el) => `el:${String((el as { id?: unknown }).id)}`),
    ]);
    const groups = withHiddenGroups(to.groups, from, hidden, onFloor);
    const pinned = (from.pinned ?? []).filter((id) => hidden.has(id));
    const whole: StoredFloor = { ...to, equipment: [...to.equipment, ...back] };
    if (groups != null) whole.groups = groups;
    if (pinned.length > 0) whole.pinned = [...(to.pinned ?? []), ...pinned];
    floors.set(to.id, whole);
  }
  return changed ? { ...design, floors: design.floors.map((f) => floors.get(f.id) ?? f) } : design;
}

/**
 * The floors with the equipment and EVSE spaces of this site only. Station
 * equipment is read-only and nothing else is. Equipment whose station,
 * transformer, battery, solar asset or panel is not of the site is dropped,
 * with its group and pin entries; an EVSE space of a station not on the site
 * is dropped. An EVSE space naming an EVSE its station does not have (in
 * service) is refused, unless the stored design held that same space on that
 * floor (the EVSE left after the save): then it is dropped.
 */
function checkFloorRefs(
  floors: readonly StoredFloor[],
  stations: ReadonlyMap<string, SiteStation>,
  assets: Record<Exclude<EquipmentKind, 'station'>, Set<string>>,
  stored: SiteLayoutDesign | null,
): StoredFloor[] {
  const storedSpaces = new Set(
    (stored?.floors ?? []).flatMap((f) =>
      f.evseSpaces.map((e) => `${f.id}\u0000${e.stationId}\u0000${String(e.evseId)}`),
    ),
  );
  return floors.map((f, i) => {
    const dropped = new Set<string>();
    const equipment = f.equipment.filter((q, j) => {
      if (q.readOnly !== (q.kind === 'station')) {
        throw new SiteLayoutDesignInvalidError(
          `floors[${String(i)}].equipment[${String(j)}].readOnly`,
          'only station equipment is read-only, and station equipment always is',
        );
      }
      const known =
        q.kind === 'station'
          ? stations.has(stationIdOfViewId(q.refId))
          : assets[q.kind].has(q.refId);
      if (!known) dropped.add(q.id);
      return known;
    });
    const evseSpaces = f.evseSpaces.filter((e) => {
      const station = stations.get(stationIdOfViewId(e.stationId));
      if (station == null) return false;
      if (station.evseIds.has(e.evseId)) return true;
      if (storedSpaces.has(`${f.id}\u0000${e.stationId}\u0000${String(e.evseId)}`)) return false;
      throw new SiteLayoutDesignInvalidError(
        'floors.evseSpaces',
        'the EVSE is not an EVSE of its station',
        { floorId: f.id, stationId: e.stationId, evseId: e.evseId },
      );
    });
    const items = new Set([...dropped].map((id) => `eq:${id}`));
    return withoutItems({ ...f, equipment, evseSpaces }, items);
  });
}

/**
 * The picked styles of the site's stations. A station not on the site loses
 * its style. A style that does not fit its station on the design's drawing
 * (`stationStyleProblem`) is refused when it is newly picked or changed, and
 * dropped when it is the stored pick (the station changed after the save).
 */
function checkStationStyles(
  design: StoredSiteLayoutDesign,
  stations: ReadonlyMap<string, SiteStation>,
  stored: SiteLayoutDesign | null,
  base: LayoutBase,
): Record<string, string> | undefined {
  const styles = design.stationStyles;
  if (styles == null) return undefined;
  if (!Object.keys(styles).some((id) => stations.has(id))) return {};
  const drawing = designDrawing(design.siteType, base.settings, design.settings);
  const storedStyles = stored?.stationStyles ?? {};
  const kept: Record<string, string> = {};
  for (const [stationId, style] of Object.entries(styles)) {
    const station = stations.get(stationId);
    // A station that left the site: its style goes with it.
    if (station == null) continue;
    const problem = stationStyleProblem(style, station.fit, drawing);
    if (problem == null) {
      kept[stationId] = style;
      continue;
    }
    // The stored pick no longer fits: the station draws its automatic model.
    if (storedStyles[stationId] === style) continue;
    throw new SiteLayoutDesignInvalidError(
      'stationStyles',
      'the charger style does not fit the station',
      { stationId, style, problem },
    );
  }
  return kept;
}

async function checkControllerStyles(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
  design: StoredSiteLayoutDesign,
): Promise<Record<string, string> | undefined> {
  const styles = design.controllerStyles;
  if (styles == null) return undefined;
  const ids = Object.keys(styles);
  if (ids.length === 0) return {};
  const rows = await executor
    .select({ id: localControllers.stationId })
    .from(localControllers)
    .innerJoin(chargingStations, eq(chargingStations.id, localControllers.stationId))
    .where(and(eq(chargingStations.siteId, siteId), inArray(localControllers.stationId, ids)));
  const known = new Set(rows.map((r) => r.id));
  const kept: Record<string, string> = {};
  for (const [controllerId, style] of Object.entries(styles)) {
    // A controller that left the site: its style goes with it.
    if (!known.has(controllerId)) continue;
    if (!isControllerStyleId(style)) {
      throw new SiteLayoutDesignInvalidError('controllerStyles', 'unknown controller style', {
        controllerId,
        style,
      });
    }
    kept[controllerId] = style;
  }
  return kept;
}

/**
 * Notes which floor plans of the site `document` names, and deletes the ones no
 * save has named for the grace period; answers their objects.
 */
async function pruneUnnamedFloorPlans(
  executor: Pick<typeof db, 'delete' | 'update'>,
  siteId: string,
  document: StoredSiteLayoutDesign,
): Promise<SiteLayoutFloorPlanObject[]> {
  const named = [
    ...new Set(document.floors.flatMap((f) => (f.plan == null ? [] : [f.plan.imageKey]))),
  ];
  const isNamed = named.length > 0 ? inArray(siteLayoutFloorPlans.id, named) : sql`false`;
  await executor
    .update(siteLayoutFloorPlans)
    .set({
      unnamedSince: sql`CASE WHEN ${isNamed} THEN NULL
        ELSE coalesce(${siteLayoutFloorPlans.unnamedSince}, now()) END`,
    })
    .where(eq(siteLayoutFloorPlans.siteId, siteId));
  return executor
    .delete(siteLayoutFloorPlans)
    .where(
      and(
        eq(siteLayoutFloorPlans.siteId, siteId),
        lt(
          siteLayoutFloorPlans.unnamedSince,
          sql`now() - ${sql.raw(`interval '${String(SITE_LAYOUT_FLOOR_PLAN_GRACE_HOURS)} hours'`)}`,
        ),
      ),
    )
    .returning({ s3Key: siteLayoutFloorPlans.s3Key, s3Bucket: siteLayoutFloorPlans.s3Bucket });
}

/**
 * What a design is made from: the settings and the place of every station of
 * the site as they are read now, the ones of an earlier save as they were.
 */
export async function readLayoutBase(
  executor: Pick<typeof db, 'select'>,
  siteId: string,
): Promise<LayoutBase> {
  const layout = await readSiteLayout(siteId, executor);
  if (layout == null) return { settings: null, places: {} };
  return {
    settings: layout.base?.settings ?? drawnSettings(layout),
    places: Object.fromEntries(layout.places),
  };
}

/** Gives a design saved without one the base it was made from; the design itself stays as it is. */
export async function fillLayoutBase(
  executor: Pick<typeof db, 'update'>,
  siteId: string,
  base: LayoutBase,
): Promise<void> {
  await executor
    .update(siteLayoutDesigns)
    .set({ base })
    .where(and(eq(siteLayoutDesigns.siteId, siteId), isNull(siteLayoutDesigns.base)));
}

/** The settings a site is drawn with, every count filled in and its power equipment in place. */
export function drawnSettings(
  layout: Pick<SiteLayout, 'settings' | 'places' | 'stations' | 'dims' | 'equipment'>,
): SiteLayoutSettings {
  const places = [...layout.places].map(([id, at]) => ({
    id,
    positionX: at.x,
    positionY: at.y,
    freePosition: at.free,
  }));
  const effective = effectiveLayoutSettings(
    layout.settings,
    places.map((p) => positionToBay({ x: p.positionX, y: p.positionY })),
    layoutStationCountsOfKinds(layout.stations.map((s) => s.kind)),
    layout.dims,
  );
  return layoutPositionsOf(
    placePowerEquipment(
      effective,
      layout.equipment,
      layoutStationPlaces(places, effective, layout.dims),
      layout.dims,
    ),
  );
}

/**
 * Stores the design of a site when the stored revision still equals
 * `revision` (0: the site has none yet). Throws SiteLayoutDesignInvalidError
 * for a design that cannot be stored and SiteLayoutDesignStaleError when
 * another save came first or the stored design is one this release cannot read.
 */
export async function saveSiteLayoutDesign(
  executor: SiteLayoutDesignDb,
  input: {
    siteId: string;
    revision: number;
    document: unknown;
    userId: string;
    /** What the design was made from (`readLayoutBase` when not given). */
    base?: LayoutBase | undefined;
    /** The caller may not read the site's power equipment: what it leaves out stays. */
    equipmentHidden?: boolean | undefined;
  },
): Promise<SavedSiteLayoutDesign> {
  const { siteId, revision, userId } = input;
  if (!Number.isInteger(revision) || revision < 0 || revision > SITE_LAYOUT_DESIGN_MAX_REVISION) {
    throw new SiteLayoutDesignInvalidError('revision', 'must be an integer from 0 to 2147483647');
  }
  const stored = await readSiteLayoutDesign(executor, siteId);
  const storedRead = stored == null ? null : readDesign(stored.document);
  // A design a newer release wrote at the top level: never overwritten.
  if (stored != null && storedRead?.ok !== true) {
    throw new SiteLayoutDesignStaleError(stored.revision, true);
  }
  const storedDesign = storedRead?.ok === true ? storedRead.design : null;
  const kept = storedRead?.ok === true ? storedRead.skipped : [];
  let checked = checkDesignForWrite(input.document, kept);
  // What is stored is what was checked, the equipment put back included.
  if (checked.ok && input.equipmentHidden === true) {
    const whole = withHiddenEquipment(checked.design, storedDesign);
    if (whole !== checked.design) checked = checkDesignForWrite(whole, kept);
  }
  if (!checked.ok) throw new SiteLayoutDesignInvalidError(checked.field, checked.detail);
  const design = checked.design;
  await checkPlanImages(executor, siteId, design);
  const [stations, assets] = await Promise.all([
    readSiteStations(executor, siteId, namedStationIds(design)),
    readSiteAssets(executor, siteId, design.floors),
  ]);
  const base = input.base ?? (await readLayoutBase(executor, siteId));
  const floors = checkFloorRefs(design.floors, stations, assets, storedDesign);
  const stationStyles = checkStationStyles(design, stations, storedDesign, base);
  const controllerStyles = await checkControllerStyles(executor, siteId, design);
  const document: StoredSiteLayoutDesign = { ...design, floors };
  delete document.stationStyles;
  delete document.controllerStyles;
  if (stationStyles != null) document.stationStyles = stationStyles;
  if (controllerStyles != null) document.controllerStyles = controllerStyles;
  const counts = {
    floors: document.floors.length,
    elements: document.floors.reduce((n, f) => n + f.elements.length, 0),
  };
  const before = revision === 0 ? null : { revision };

  const [written] =
    revision === 0
      ? await executor
          .insert(siteLayoutDesigns)
          .values({
            siteId,
            document,
            base,
            schemaVersion: DESIGN_VERSION,
            revision: 1,
            updatedBy: userId,
          })
          .onConflictDoNothing({ target: siteLayoutDesigns.siteId })
          .returning({
            revision: siteLayoutDesigns.revision,
            updatedAt: siteLayoutDesigns.updatedAt,
          })
      : await executor
          .update(siteLayoutDesigns)
          .set({
            document,
            base,
            schemaVersion: DESIGN_VERSION,
            revision: revision + 1,
            updatedBy: userId,
            updatedAt: new Date(),
          })
          .where(
            and(eq(siteLayoutDesigns.siteId, siteId), eq(siteLayoutDesigns.revision, revision)),
          )
          .returning({
            revision: siteLayoutDesigns.revision,
            updatedAt: siteLayoutDesigns.updatedAt,
          });
  if (written != null) {
    const removedFloorPlans = await pruneUnnamedFloorPlans(executor, siteId, document);
    return {
      ...written,
      before,
      counts,
      siteType: document.siteType ?? null,
      retried: false,
      removedFloorPlans,
    };
  }

  const current = await readSiteLayoutDesign(executor, siteId);
  if (current != null && isSiteLayoutDesignRetry(current, { revision, userId, document })) {
    return {
      revision: current.revision,
      updatedAt: current.updatedAt,
      before,
      counts,
      siteType: document.siteType ?? null,
      retried: true,
      removedFloorPlans: [],
    };
  }
  throw new SiteLayoutDesignStaleError(current?.revision ?? 0);
}
