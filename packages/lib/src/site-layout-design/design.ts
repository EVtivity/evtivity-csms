// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The stored site layout design: the floors with their elements, placed
// equipment and EVSE spaces, and the picked charger and controller styles.
// Reading never throws and never drops an element it cannot read (a newer
// release may have written it); writing accepts only elements valid at their
// kind's current version, older ones that upgrade to it, or unreadable ones
// that were already stored.

import { z } from 'zod';
import { canonicalJson } from '../canonical-json.js';
import { angleDeg, pointSchema } from './geometry.js';
import { DESIGNER_SITE_TYPES } from './site-types.js';
import { designSettingsSchema, type DesignSettings } from './settings.js';
import { isElementKind, type ElementKind } from './kinds.js';
import { FLOOR_NAME_MAX, type DesignFloor } from './floor.js';
import {
  CURRENT_VERSION,
  UPGRADERS,
  checkElementForWrite,
  elementFault,
  readElement,
  readElements,
  type ElementFault,
  type ReadResult,
  type UpgraderChains,
} from './versions.js';

export const DESIGN_VERSION = 1;

const id = z.string().min(1).max(128);

const equipmentSchema = z.strictObject({
  id,
  kind: z.enum(['station', 'transformer', 'battery', 'solar_canopy', 'panel']),
  refId: id,
  at: pointSchema,
  angleDeg,
  readOnly: z.boolean(),
  hidden: z.boolean(),
});

const evseSpaceSchema = z.strictObject({
  stationId: id,
  evseId: z.number().int().positive(),
  spaceId: id,
});

const planSchema = z.strictObject({
  imageKey: id,
  widthPx: z.number().int().positive().max(8192),
  heightPx: z.number().int().positive().max(8192),
  calibration: z
    .strictObject({ pxPerM: z.number().positive(), rotationDeg: angleDeg, origin: pointSchema })
    .nullable(),
  opacity: z.number().min(0).max(1),
  locked: z.boolean(),
});

/** A floor as stored; its elements are read one by one (`readElements`). */
const storedFloorSchema = z.strictObject({
  id,
  name: z.string().trim().min(1).max(FLOOR_NAME_MAX),
  level: z.number().int().min(-20).max(200),
  facingDeg: z.number().min(0).lt(360),
  elements: z.array(z.unknown()).max(20000),
  equipment: z.array(equipmentSchema).max(5000),
  evseSpaces: z.array(evseSpaceSchema).max(20000),
  plan: planSchema.nullable(),
  groups: z
    .array(z.strictObject({ id, itemIds: z.array(id).min(2).max(5000) }))
    .max(2000)
    .optional(),
  pinned: z.array(id).max(25000).optional(),
});

/** A picked style per station or controller id (at most 5000, each a short style key). */
const stylesSchema = z
  .record(id, z.string().min(1).max(40))
  .refine((r) => Object.keys(r).length <= 5000, 'too many styles');

/** The fields of a stored design; the browser draft adds its own (`draft.ts`). */
export const designFields = {
  v: z.literal(DESIGN_VERSION),
  /** The site type the floors were drawn as (absent: the site's own type). */
  siteType: z.enum(DESIGNER_SITE_TYPES).optional(),
  floors: z.array(storedFloorSchema).min(1).max(200),
  /** The charger style picked per station id (absent: every station its automatic model). */
  stationStyles: stylesSchema.optional(),
  /** The style picked per Local Controller id (absent: the wall enclosure). */
  controllerStyles: stylesSchema.optional(),
  /** The layout values the design sets itself (absent fields: the site's stored settings). */
  settings: designSettingsSchema.optional(),
};

const storedDesignSchema = z.strictObject(designFields);

type StoredFloor = z.infer<typeof storedFloorSchema>;

export interface SiteLayoutDesign {
  v: typeof DESIGN_VERSION;
  /** The site type the floors were drawn as (absent: the site's own type). */
  siteType?: string | undefined;
  floors: DesignFloor[];
  /** The charger style picked per station id; a key the page does not know is ignored. */
  stationStyles?: Readonly<Record<string, string>> | undefined;
  /** The style picked per Local Controller id; a key the page does not know is ignored. */
  controllerStyles?: Readonly<Record<string, string>> | undefined;
  /** The layout values the design sets itself; a field it never set follows the stored settings. */
  settings?: DesignSettings | undefined;
}

/** A design as stored: each floor's elements are stored shapes, unreadable ones included. */
export type StoredSiteLayoutDesign = Omit<SiteLayoutDesign, 'floors'> & {
  floors: Array<Omit<DesignFloor, 'elements'> & { elements: unknown[] }>;
};

/** An element that could not be read, with the floor it stays on. */
export type SkippedElement = Extract<ReadResult, { ok: false }> & { floorId: string };

export type DesignReadResult =
  | { ok: true; design: SiteLayoutDesign; skipped: SkippedElement[] }
  | { ok: false; reason: string };

/**
 * Reads the elements of parsed floors; null when two floors share an id.
 * Shared by `readDesign` and the browser draft.
 */
export function readStoredFloors(
  stored: readonly StoredFloor[],
  chains: UpgraderChains = UPGRADERS,
): { floors: DesignFloor[]; skipped: SkippedElement[] } | null {
  const skipped: SkippedElement[] = [];
  const floors = stored.map((f): DesignFloor => {
    const read = readElements(f.elements, chains);
    skipped.push(...read.skipped.map((s) => ({ ...s, floorId: f.id })));
    return { ...f, elements: read.elements };
  });
  if (new Set(floors.map((f) => f.id)).size !== floors.length) return null;
  return { floors, skipped };
}

/** Reads a stored design: upgrades each element, and returns every unreadable one as skipped. */
export function readDesign(raw: unknown, chains: UpgraderChains = UPGRADERS): DesignReadResult {
  const parsed = storedDesignSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues[0]?.message ?? 'not a site layout design' };
  }
  const read = readStoredFloors(parsed.data.floors, chains);
  if (read == null) return { ok: false, reason: 'two floors share an id' };
  return { ok: true, design: { ...parsed.data, floors: read.floors }, skipped: read.skipped };
}

/** Appends each skipped element back to its floor, so no element is dropped. */
export function withSkippedElements<T extends { floors: readonly DesignFloor[] }>(
  doc: T,
  skipped: readonly SkippedElement[],
): Omit<T, 'floors'> & { floors: Array<Omit<DesignFloor, 'elements'> & { elements: unknown[] }> } {
  return {
    ...doc,
    floors: doc.floors.map((f) => ({
      ...f,
      elements: [
        ...f.elements,
        ...skipped.filter((s) => s.floorId === f.id).map((s) => s.raw),
      ] as unknown[],
    })),
  };
}

/** The design in its stored form, with the elements skipped on read back on their floors. */
export function designToStored(
  design: SiteLayoutDesign,
  skipped: readonly SkippedElement[] = [],
): StoredSiteLayoutDesign {
  return withSkippedElements(design, skipped);
}

/** Why a design cannot be stored, for the page to say in the user's language. */
export type DesignRefusal =
  /** One item of the drawing. */
  | { reason: ElementFault; floorId: string; elementId: string; kind: ElementKind }
  /** More floors, items or corners than a design may hold. */
  | { reason: 'tooMuch' }
  /** Anything else: nothing the drawing on the page can lead to. */
  | { reason: 'unknown' };

export type DesignWriteResult =
  | { ok: true; design: StoredSiteLayoutDesign }
  | { ok: false; field: string; detail: string; refusal: DesignRefusal };

/** The most polygon and polyline points a design may hold in all (checked before any shape check). */
export const MAX_DESIGN_POINTS = 200_000;

/** An unreadable element already stored, with the floor it stands on. */
export interface KeptElement {
  floorId: string;
  raw: unknown;
}

function pointCountOf(el: unknown): number {
  if (typeof el !== 'object' || el == null) return 0;
  const geometry = (el as { geometry?: unknown }).geometry;
  if (typeof geometry !== 'object' || geometry == null) return 0;
  const points = (geometry as { points?: unknown }).points;
  return Array.isArray(points) ? points.length : 0;
}

function elementIdOf(el: unknown): string | null {
  if (typeof el !== 'object' || el == null) return null;
  const id = (el as { id?: unknown }).id;
  return typeof id === 'string' ? id : null;
}

function refusalOf(floorId: string, el: unknown): DesignRefusal {
  const elementId = elementIdOf(el);
  const kind = (el as { kind?: unknown } | null)?.kind;
  return elementId == null || !isElementKind(kind)
    ? { reason: 'unknown' }
    : { reason: elementFault(el), floorId, elementId, kind };
}

/** Unreadable elements that may still be stored when they were stored before. */
const KEEPABLE: ReadonlySet<Extract<ReadResult, { ok: false }>['reason']> = new Set([
  'newer_version',
  'unknown_kind',
  'no_upgrader',
]);

/**
 * The elements a save sends back though this release cannot read them: those
 * the server holds already (`storedOnes`). It refuses any other, an item of an
 * imported file or one whose shape cannot be stored, so a save leaves those out.
 */
export function skippedToStore(
  skipped: readonly SkippedElement[],
  storedOnes: readonly SkippedElement[],
): SkippedElement[] {
  const keyOf = (s: SkippedElement) => `${s.floorId} ${canonicalJson(s.raw)}`;
  const known = new Set(storedOnes.map(keyOf));
  return skipped.filter((s) => KEEPABLE.has(s.reason) && known.has(keyOf(s)));
}

function fieldOf(path: readonly PropertyKey[]): string {
  let field = '';
  for (const p of path) {
    field += typeof p === 'number' ? `[${String(p)}]` : `${field === '' ? '' : '.'}${String(p)}`;
  }
  return field === '' ? 'document' : field;
}

/**
 * Checks a design before it is stored. Each element must be valid at its
 * kind's current version, or older and upgrade to it (stored upgraded). An
 * element this release cannot read (newer version, unknown kind, no
 * upgrader) is accepted only when it equals one of `kept`, the unreadable
 * elements already stored on that floor, each stored copy used at most once,
 * so a save by an older release keeps what a newer one wrote and never
 * copies or moves it. Element ids are unique within a floor. The design
 * holds at most `MAX_DESIGN_POINTS` shape points in all, counted before any
 * shape is checked.
 */
export function checkDesignForWrite(
  raw: unknown,
  kept: readonly KeptElement[] = [],
  versions: {
    chains?: UpgraderChains;
    current?: Readonly<Record<ElementKind, number>>;
  } = {},
): DesignWriteResult {
  const chains = versions.chains ?? UPGRADERS;
  const current = versions.current ?? CURRENT_VERSION;
  const parsed = storedDesignSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      field: fieldOf(issue?.path ?? []),
      detail: issue?.message ?? 'not a site layout design',
      refusal: {
        reason: issue?.code === 'too_big' && issue.origin === 'array' ? 'tooMuch' : 'unknown',
      },
    };
  }
  const seen = new Set<string>();
  let points = 0;
  for (const [i, f] of parsed.data.floors.entries()) {
    if (seen.has(f.id)) {
      return {
        ok: false,
        field: `floors[${String(i)}].id`,
        detail: 'two floors share an id',
        refusal: { reason: 'unknown' },
      };
    }
    seen.add(f.id);
    const ids = new Set<string>();
    for (const [j, el] of f.elements.entries()) {
      points += pointCountOf(el);
      const id = elementIdOf(el);
      if (id == null) continue;
      if (ids.has(id)) {
        return {
          ok: false,
          field: `floors[${String(i)}].elements[${String(j)}].id`,
          detail: 'two elements of the floor share an id',
          refusal: { reason: 'unknown' },
        };
      }
      ids.add(id);
    }
  }
  if (points > MAX_DESIGN_POINTS) {
    return {
      ok: false,
      field: 'floors',
      detail: `the design holds more than ${String(MAX_DESIGN_POINTS)} shape points`,
      refusal: { reason: 'tooMuch' },
    };
  }
  // The stored copies left to match, per floor id and canonical JSON.
  const keptLeft = new Map<string, Map<string, number>>();
  for (const k of kept) {
    const onFloor = keptLeft.get(k.floorId) ?? new Map<string, number>();
    const key = canonicalJson(k.raw);
    onFloor.set(key, (onFloor.get(key) ?? 0) + 1);
    keptLeft.set(k.floorId, onFloor);
  }
  const takeKept = (floorId: string, el: unknown): boolean => {
    const onFloor = keptLeft.get(floorId);
    const key = canonicalJson(el);
    const left = onFloor?.get(key) ?? 0;
    if (onFloor == null || left === 0) return false;
    onFloor.set(key, left - 1);
    return true;
  };
  const floors: StoredSiteLayoutDesign['floors'] = [];
  for (const [i, f] of parsed.data.floors.entries()) {
    const elements: unknown[] = [];
    for (const [j, el] of f.elements.entries()) {
      const write = checkElementForWrite(el, current);
      if (write.ok) {
        elements.push(write.element);
        continue;
      }
      const read = readElement(el, chains, current);
      if (read.ok) {
        elements.push(read.element);
        continue;
      }
      if (KEEPABLE.has(read.reason) && takeKept(f.id, el)) {
        elements.push(el);
        continue;
      }
      return {
        ok: false,
        field: `floors[${String(i)}].elements[${String(j)}]`,
        detail: read.detail,
        refusal: refusalOf(f.id, el),
      };
    }
    floors.push({ ...f, elements });
  }
  return { ok: true, design: { ...parsed.data, floors } };
}
