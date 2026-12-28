// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Draws a design again (other counts, another site type, Regenerate) and
// keeps what a person drew, moved or changed. The generated layout before the
// change (`was`) tells the two apart: an item it does not hold, or holds
// elsewhere, is a person's. Such an item stays where it is unless the new
// drawing puts something in its place that was not there before; what cannot
// stay is counted, so the user is asked first. Pure.

import {
  KINDS,
  canonicalJson,
  type DesignElement,
  type DesignFloor,
  type ElementKind,
  type EvseSpace,
  type PlacedEquipment,
  type Point,
} from '@evtivity/lib/site-layout-design';
import {
  CHARGER_APART_M,
  EQUIPMENT_HALF_M,
  areasOf,
  blocksCharger,
  blocksPaving,
  distance,
  isSpaceKind,
  outlinesOverlap,
  square,
} from './footprints';
import { middleOf } from './shape-ops';
import { freeName, withoutLooseEnds } from './site-changes';

/** What a lost item is called in the question to the user. */
export type LostNoun =
  | 'charger'
  | 'equipment'
  | 'space'
  | 'row'
  | 'building'
  | 'wall'
  | 'fence'
  | 'tree'
  | 'planting'
  | 'pond'
  | 'island'
  | 'sign'
  | 'lane'
  | 'plan'
  | 'other';

export type LostCounts = Partial<Record<LostNoun, number>>;

export interface Lost {
  /** Drawn items the new drawing has no room for. */
  removed: LostCounts;
  /** Moved items that go back to their automatic place. */
  putBack: LostCounts;
}

export function losesAnything(lost: Lost): boolean {
  return Object.keys(lost.removed).length > 0 || Object.keys(lost.putBack).length > 0;
}

const NOUNS: Partial<Record<ElementKind, LostNoun>> = {
  parking_row: 'row',
  building: 'building',
  maintenance_building: 'building',
  gatehouse: 'building',
  bus_wash_bay: 'building',
  wall: 'wall',
  fence: 'fence',
  tree: 'tree',
  planting_area: 'planting',
  planting_bed: 'planting',
  pond: 'pond',
  curb_island: 'island',
  lane: 'lane',
  street: 'lane',
  walkway: 'lane',
  ev_sign: 'sign',
  wall_sign: 'sign',
  road_sign: 'sign',
};

const nounOf = (kind: ElementKind): LostNoun =>
  NOUNS[kind] ?? (isSpaceKind(kind) ? 'space' : 'other');

/** Kinds that lie on, over or along other things on purpose: they fit anywhere. */
const FITS_ANYWHERE: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'restricted_area',
  'wheel_stop',
  'height_clearance_bar',
  'entry_barrier',
  'sliding_gate',
  'charging_canopy',
  'ramp',
]);

function fitsAnywhere(kind: ElementKind): boolean {
  const { layer } = KINDS[kind];
  return (
    FITS_ANYWHERE.has(kind) ||
    (layer === 'ground' && kind !== 'curb_island') ||
    ((layer === 'markings' || layer === 'labels') && !isSpaceKind(kind))
  );
}

/** A shape written to the millimeter, whatever the order of its fields. */
const shapeOf = (value: unknown): string =>
  canonicalJson(
    JSON.parse(
      JSON.stringify(value, (_, v: unknown) =>
        typeof v === 'number' ? Math.round(v * 1000) / 1000 + 0 : v,
      ),
    ),
  );
const sameShape = (a: DesignElement, b: DesignElement): boolean =>
  a.kind === b.kind && shapeOf(a.geometry) === shapeOf(b.geometry);

/** What stands in the way of `item` on `floor`, by kind; items `skip` names are its own. */
function inTheWay(
  floor: DesignFloor,
  item: DesignElement | PlacedEquipment,
  skip: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  const element = 'geometry' in item ? item : null;
  if (element != null && fitsAnywhere(element.kind)) return out;
  const parks = element != null && isSpaceKind(element.kind);
  const areas =
    element != null
      ? areasOf(element)
      : [square((item as PlacedEquipment).at, item.kind === 'station' ? 0.2 : EQUIPMENT_HALF_M)];
  const hits = (other: readonly (readonly { x: number; z: number }[])[]): boolean =>
    areas.some((a) => other.some((b) => outlinesOverlap(a, b)));
  for (const e of floor.elements) {
    if (skip.has(e.id) || out.has(e.kind)) continue;
    if ((blocksCharger(e) || (parks && blocksPaving(e))) && hits(areasOf(e))) out.add(e.kind);
  }
  for (const q of floor.equipment) {
    if (skip.has(q.id) || q.hidden || q.kind === 'solar_canopy' || out.has(q.kind)) continue;
    // A charger stands at the head of a space, so it is in the way of solid things only.
    if (q.kind === 'station' && parks) continue;
    const near =
      q.kind === 'station' && item.kind === 'station'
        ? distance(q.at, item.at) < CHARGER_APART_M
        : hits([square(q.at, q.kind === 'station' ? 0.2 : EQUIPMENT_HALF_M)]);
    if (near) out.add(q.kind);
  }
  return out;
}

/** The ground vehicles drive and park on. */
const PAVING: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'paved_area',
  'depot_yard',
  'street',
  'lane',
  'curb_island',
]);

/** Whether any of `areas` lies on the paving of a floor; `skip`: the item itself. */
function onPaving(floor: DesignFloor, areas: readonly Point[][], skip: string | null): boolean {
  return floor.elements.some(
    (e) =>
      e.id !== skip &&
      PAVING.has(e.kind) &&
      areasOf(e).some((b) => areas.some((a) => outlinesOverlap(a, b))),
  );
}

/** An entrance or lane that led onto the lot and would lie alone in the grass. */
const leadsNowhere = (e: DesignElement, old: DesignFloor, next: DesignFloor): boolean =>
  (e.kind === 'lane' || e.kind === 'street' || e.kind === 'walkway') &&
  onPaving(old, areasOf(e), e.id) &&
  !onPaving(next, areasOf(e), e.id);

/** The fields of `now` a person changed since `was`, put on `next`. */
function withChanges<T extends object>(next: T, now: T, was: T, except: readonly string[]): T {
  const before = was as Record<string, unknown>;
  const changed = Object.entries(now).filter(
    ([k, v]) => !except.includes(k) && canonicalJson(v) !== canonicalJson(before[k]),
  );
  return changed.length === 0 ? next : { ...next, ...Object.fromEntries(changed) };
}

/**
 * The floors `next` with what a person drew, moved or changed on `old`, whose
 * generated drawing was `was`. `sameType`: the drawing keeps its site type, so
 * an item with the same id is the same item. `keepDeleted`: a generated item
 * the person deleted stays away.
 */
export function keepDrawn(
  old: readonly DesignFloor[],
  was: readonly DesignFloor[],
  next: readonly DesignFloor[],
  { sameType, keepDeleted = false }: { sameType: boolean; keepDeleted?: boolean },
): { floors: DesignFloor[]; lost: Lost } {
  const lost: Lost = { removed: {}, putBack: {} };
  const count = (where: keyof Lost, noun: LostNoun): void => {
    lost[where][noun] = (lost[where][noun] ?? 0) + 1;
  };
  const out: DesignFloor[] = next.map((f) => ({
    ...f,
    elements: [...f.elements],
    equipment: [...f.equipment],
    evseSpaces: [...f.evseSpaces],
  }));
  const wasFloor = new Map(was.map((f) => [f.id, f]));
  // A floor the person added stays, without the chargers the new drawing places.
  for (const f of old) {
    if (wasFloor.has(f.id) || out.some((o) => o.id === f.id)) continue;
    out.push({ ...f, elements: [], equipment: [], evseSpaces: [], groups: [], pinned: [] });
  }

  for (const f of old) {
    const before = wasFloor.get(f.id);
    const target = out.find((o) => o.id === f.id);
    const byId = new Map(f.elements.map((e) => [e.id, e]));
    const wasElements = new Map(before?.elements.map((e) => [e.id, e]));
    const wasEquipment = new Map(before?.equipment.map((q) => [q.id, q]));
    const spacesOf = (floor: DesignFloor | undefined, q: PlacedEquipment): EvseSpace[] =>
      q.kind === 'station' ? (floor?.evseSpaces.filter((s) => s.stationId === q.refId) ?? []) : [];
    /** The ground a person drew or changed: what stands on it stays on it. */
    const ownGround = {
      ...f,
      elements: f.elements.filter((e) => {
        const from = wasElements.get(e.id);
        return from == null || !sameShape(from, e);
      }),
    };
    /** The spaces already handled with their charger, and the name each has now. */
    const names = new Map<string, string>();

    for (const q of f.equipment) {
      const from = wasEquipment.get(q.id);
      const links = spacesOf(f, q);
      const spaces = [...new Set(links.map((l) => l.spaceId))].flatMap((id) => {
        const e = byId.get(id);
        return e == null ? [] : [e];
      });
      const spacesBefore = new Set(
        spacesOf(before, q).flatMap((l) => {
          const e = wasElements.get(l.spaceId);
          return e == null ? [] : [shapeOf(e.geometry)];
        }),
      );
      const moved =
        from == null ||
        shapeOf([from.at, from.angleDeg]) !== shapeOf([q.at, q.angleDeg]) ||
        spaces.some((e) => !spacesBefore.has(shapeOf(e.geometry)));
      const holder = out.find((o) => o.equipment.some((x) => x.id === q.id));
      const placed = holder?.equipment.find((x) => x.id === q.id);
      if (!moved) {
        if (holder != null && placed != null) {
          holder.equipment = holder.equipment.map((x) =>
            x === placed ? withChanges(x, q, from, ['at', 'angleDeg']) : x,
          );
        }
        continue;
      }
      const own = new Set([q.id, ...spaces.map((e) => e.id)]);
      // The generated spaces of this charger give way with it.
      const generated = holder == null ? [] : spacesOf(holder, q).map((l) => l.spaceId);
      // A charger moved on the lot goes back when the new lot ends before it or before one of
      // its spaces: a post at the head of an edge row stands beside the paving itself.
      const stands = [q.at, ...spaces.map(middleOf)].map((at) => [square(at, 0.2)]);
      const offLot =
        target != null &&
        before != null &&
        q.kind === 'station' &&
        stands.some(
          (s) =>
            onPaving(before, s, null) &&
            !onPaving(target, s, null) &&
            !onPaving(ownGround, s, null),
        );
      const fits =
        target != null &&
        !offLot &&
        [q, ...spaces].every((item) => {
          const had = inTheWay(f, item, own);
          const now = inTheWay(
            target,
            item,
            new Set([q.id, ...(sameType ? spaces.map((e) => e.id) : []), ...generated]),
          );
          return [...now].every((kind) => had.has(kind));
        });
      if (!fits) {
        if (placed != null) count('putBack', q.kind === 'station' ? 'charger' : 'equipment');
        // Its spaces go with it: the new drawing has its own for it.
        for (const e of spaces) names.set(e.id, e.id);
        continue;
      }
      if (holder != null) {
        holder.equipment = holder.equipment.filter((x) => x.id !== q.id);
        if (q.kind === 'station') {
          holder.evseSpaces = holder.evseSpaces.filter((l) => l.stationId !== q.refId);
        }
      }
      // Whether the site type draws it is the new drawing's to say.
      target.equipment.push({ ...q, hidden: placed?.hidden ?? q.hidden });
      for (const e of spaces) {
        if (names.has(e.id)) continue;
        const usedByOther = target.evseSpaces.some((l) => l.spaceId === e.id);
        if (sameType && !usedByOther) {
          target.elements = target.elements.filter((x) => x.id !== e.id);
        }
        const taken = new Set(target.elements.map((x) => x.id));
        const id = freeName(taken, e.id);
        names.set(e.id, id);
        target.elements.push({ ...e, id });
      }
      target.evseSpaces.push(
        ...links.map((l) => ({ ...l, spaceId: names.get(l.spaceId) ?? l.spaceId })),
      );
    }

    for (const e of f.elements) {
      if (names.has(e.id)) continue;
      const from = wasElements.get(e.id);
      const at = sameType ? target?.elements.find((x) => x.id === e.id && x.kind === e.kind) : null;
      if (from != null && sameShape(from, e)) {
        if (target != null && at != null) {
          target.elements = target.elements.map((x) =>
            x === at ? withChanges(x, e, from, ['geometry', 'spaces']) : x,
          );
        }
        continue;
      }
      const skip = new Set(at == null ? [] : [at.id]);
      const had = target == null ? null : inTheWay(f, e, new Set([e.id]));
      if (
        target == null ||
        had == null ||
        leadsNowhere(e, f, target) ||
        ![...inTheWay(target, e, skip)].every((k) => had.has(k))
      ) {
        count(at != null ? 'putBack' : 'removed', nounOf(e.kind));
        continue;
      }
      // Changed ground stays beside new ground of another size: the rows may need both.
      const beside = at != null && fitsAnywhere(e.kind) && from != null && !sameShape(at, from);
      const linked = at != null && target.evseSpaces.some((l) => l.spaceId === at.id);
      if (at != null && !beside && !linked) {
        target.elements = target.elements.map((x) => (x === at ? e : x));
        continue;
      }
      const id = freeName(new Set(target.elements.map((x) => x.id)), e.id);
      names.set(e.id, id);
      target.elements.push({ ...e, id });
    }

    if (target == null) {
      if (f.plan != null) count('removed', 'plan');
      continue;
    }
    if (keepDeleted && before != null) {
      const linked = new Set(target.evseSpaces.map((l) => l.spaceId));
      target.elements = target.elements.filter(
        (e) => !wasElements.has(e.id) || byId.has(e.id) || linked.has(e.id),
      );
    }
    target.plan = f.plan;
    if (before != null && f.name !== before.name) target.name = f.name;
    if (sameType && before != null && f.level !== before.level) target.level = f.level;
    const renamed = (item: string): string =>
      item.startsWith('el:') ? `el:${names.get(item.slice(3)) ?? item.slice(3)}` : item;
    Object.assign(
      target,
      withoutLooseEnds({
        ...target,
        groups: f.groups?.map((g) => ({ ...g, itemIds: g.itemIds.map(renamed) })),
        pinned: f.pinned?.map(renamed),
      }),
    );
  }
  return { floors: out, lost };
}
