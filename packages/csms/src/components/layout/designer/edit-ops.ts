// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What an edit does to a floor: a committed gesture (`tools.ts`) or a field
// typed in the element panel, applied to the floor's items. Pure. Assets are
// moved and turned only, never resized; read-only equipment never changes.

import {
  normalizeDeg,
  KINDS,
  stationIdOfViewId,
  type Point,
  type DesignElement,
  type ElementKind,
  type DesignFloor,
  type PlacedEquipment,
} from '@evtivity/lib/site-layout-design';
import type { Commit } from './tools';
import type { Draft } from './history';

/** One thing on a floor the editor can select: a drawn element or placed equipment. */
export type FloorItem =
  | { type: 'element'; element: DesignElement }
  | { type: 'equipment'; equipment: PlacedEquipment };

/** The floor's items by id (`el:` elements, `eq:` equipment), the set the undo history patches. */
export function itemsOf(floor: DesignFloor): Draft<FloorItem> {
  const out: Record<string, FloorItem> = {};
  for (const element of floor.elements) out[`el:${element.id}`] = { type: 'element', element };
  for (const equipment of floor.equipment)
    out[`eq:${equipment.id}`] = { type: 'equipment', equipment };
  return out;
}

/** The floor with its items replaced (in the order they come). */
export function withItems(floor: DesignFloor, items: Draft<FloorItem>): DesignFloor {
  const all = Object.values(items);
  return {
    ...floor,
    elements: all.flatMap((i) => (i.type === 'element' ? [i.element] : [])),
    equipment: all.flatMap((i) => (i.type === 'equipment' ? [i.equipment] : [])),
  };
}

/** The ids of read-only items: stations (and with them their units and EVSEs). */
export function lockedIds(floor: DesignFloor): string[] {
  return floor.equipment.filter((q) => q.readOnly).map((q) => `eq:${q.id}`);
}

/** Space ids that hold an EVSE: they move freely but cannot be deleted. */
export function spacesWithEvse(floor: DesignFloor): Set<string> {
  return new Set(floor.evseSpaces.map((s) => `el:${s.spaceId}`));
}

/**
 * What moves as one piece, a list per station: its chargers (every unit
 * charger of a station with units), the spaces of their EVSEs and the apron
 * a custom site draws under each.
 */
export function chargerPieces(floor: DesignFloor): string[][] {
  const pieces = new Map<string, Set<string>>();
  const add = (viewId: string, id: string): void => {
    const station = stationIdOfViewId(viewId);
    pieces.set(station, (pieces.get(station) ?? new Set<string>()).add(id));
  };
  const elements = new Set(floor.elements.map((e) => e.id));
  for (const q of floor.equipment) {
    if (q.kind !== 'station') continue;
    add(q.refId, `eq:${q.id}`);
    for (const part of ['apron', 'apron-curb', 'apron-curb-2']) {
      if (elements.has(`${part}-${q.refId}`)) add(q.refId, `el:${part}-${q.refId}`);
    }
  }
  for (const s of floor.evseSpaces) add(s.stationId, `el:${s.spaceId}`);
  return [...pieces.values()].map((ids) => [...ids]);
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;

function moved(p: Point, dx: number, dz: number): Point {
  return { x: r3(p.x + dx), z: r3(p.z + dz) };
}

function turned(p: Point, c: Point, deg: number): Point {
  const t = (deg * Math.PI) / 180;
  const x = p.x - c.x;
  const z = p.z - c.z;
  return {
    x: r3(c.x + x * Math.cos(t) - z * Math.sin(t)),
    z: r3(c.z + x * Math.sin(t) + z * Math.cos(t)),
  };
}

/** The middle of an item (its rotation center). */
export function centerOf(item: FloorItem): Point {
  if (item.type === 'equipment') return item.equipment.at;
  const g = item.element.geometry;
  switch (g.type) {
    case 'rect':
      return g.center;
    case 'point':
      return g.at;
    case 'polygon':
    case 'polyline': {
      const xs = g.points.map((p) => p.x);
      const zs = g.points.map((p) => p.z);
      return {
        x: (Math.min(...xs) + Math.max(...xs)) / 2,
        z: (Math.min(...zs) + Math.max(...zs)) / 2,
      };
    }
  }
}

function moveElement(e: DesignElement, dx: number, dz: number): DesignElement {
  const g = e.geometry;
  switch (g.type) {
    case 'rect':
      return { ...e, geometry: { ...g, center: moved(g.center, dx, dz) } } as DesignElement;
    case 'point':
      return { ...e, geometry: { ...g, at: moved(g.at, dx, dz) } } as DesignElement;
    case 'polygon':
    case 'polyline':
      return {
        ...e,
        geometry: { ...g, points: g.points.map((p) => moved(p, dx, dz)) },
      } as DesignElement;
  }
}

function turnElement(e: DesignElement, c: Point, deg: number): DesignElement {
  const g = e.geometry;
  switch (g.type) {
    case 'rect':
      return {
        ...e,
        geometry: {
          ...g,
          center: turned(g.center, c, deg),
          angleDeg: normalizeDeg(g.angleDeg + deg),
        },
      } as DesignElement;
    case 'point':
      return {
        ...e,
        geometry: { ...g, at: turned(g.at, c, deg), angleDeg: normalizeDeg(g.angleDeg + deg) },
      } as DesignElement;
    case 'polygon':
    case 'polyline':
      return {
        ...e,
        geometry: { ...g, points: g.points.map((p) => turned(p, c, deg)) },
      } as DesignElement;
  }
}

/** The items after a committed gesture; read-only items stay as they are. */
export function applyCommit(
  items: Draft<FloorItem>,
  commit: Commit,
  locked: ReadonlySet<string>,
): Draft<FloorItem> {
  const out: Record<string, FloorItem> = { ...items };
  if (commit.type === 'move' || commit.type === 'rotate') {
    for (const id of commit.ids) {
      const item = items[id];
      if (item == null || locked.has(id)) continue;
      if (commit.type === 'move') {
        out[id] =
          item.type === 'element'
            ? { type: 'element', element: moveElement(item.element, commit.dx, commit.dz) }
            : {
                type: 'equipment',
                equipment: {
                  ...item.equipment,
                  at: moved(item.equipment.at, commit.dx, commit.dz),
                },
              };
      } else {
        out[id] =
          item.type === 'element'
            ? {
                type: 'element',
                element: turnElement(item.element, commit.center, commit.deltaDeg),
              }
            : {
                type: 'equipment',
                equipment: {
                  ...item.equipment,
                  at: turned(item.equipment.at, commit.center, commit.deltaDeg),
                  angleDeg: normalizeDeg(item.equipment.angleDeg + commit.deltaDeg),
                },
              };
      }
    }
  }
  return out;
}

/** A new element of a fixed-shape kind at a floor point, with its standard size. */
export function newElement(
  kind: ElementKind,
  at: Point,
  id: string,
  defaults: Record<string, unknown>,
): DesignElement | null {
  const facts = KINDS[kind];
  const size = (defaults['size'] as { widthM: number; depthM: number } | undefined) ?? {
    widthM: 1,
    depthM: 1,
  };
  const fields = { ...defaults };
  delete fields['size'];
  if (facts.geometry === 'rect') {
    return {
      id,
      kind,
      v: 1,
      geometry: { type: 'rect', center: at, widthM: size.widthM, depthM: size.depthM, angleDeg: 0 },
      ...fields,
    } as DesignElement;
  }
  if (facts.geometry === 'point') {
    return {
      id,
      kind,
      v: 1,
      geometry: { type: 'point', at, angleDeg: 0 },
      ...fields,
    } as DesignElement;
  }
  return null;
}
