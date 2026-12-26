// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Keeps a saved design in step with the site's station list, without
// touching what was drawn by hand: a station that
// left takes its charger off its floor (the space stays), a station added
// later gets a place and its spaces. A new charger goes, in this order,
//   1. where the generated layout puts it, when that spot is drawn and free,
//      or lies free on the drawn street or yard;
//   2. onto free drawn spaces of its size nearest the chargers of the site;
//   3. onto new spaces on the clear ground nearest them, paved, with the drive
//      aisle of the region in front, clear of the power equipment.
// The same design and station list always give the same places, so nothing
// moves between two openings; the first save keeps them. Pure.

import {
  TRUCK_BAY,
  stationIdOfViewId,
  type DesignElement,
  type DesignFloor,
  type EvseSpace,
  type PlacedEquipment,
  type Point,
} from '@evtivity/lib/site-layout-design';
import { freeSpotRects } from '@evtivity/lib/site-layout';
import type { LotDimensions } from '../site-layout-grid';
import type { LayoutStation } from '../StationCard';
import { applyCommit, centerOf, type FloorItem } from './edit-ops';
import { homeFloorOf } from './floor-contents';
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
import { boundsOf, type Bounds } from './selection-ops';
import { outlineOf } from './shape-ops';
import type { TypeLayout } from '@evtivity/lib/site-layout-generate';

/**
 * The clear ground from the middle of a transformer, a battery or a switchboard, on every
 * side: the 10 ft in front of a pad-mounted transformer's doors (sources at
 * `PANEL_FROM_TRANSFORMER_M`) past half its 2.9 m pad.
 */
const EQUIPMENT_CLEAR_M = 3.05 + EQUIPMENT_HALF_M;
/** The paving behind a stall head a charger stands on, and beside its spaces (`FREE_LAYOUT.apronM`). */
const APRON_M = 0.5;
const BEHIND_CHARGER_M = 0.9;
/** The step of the search for clear ground. */
const SEARCH_STEP_M = 1;
/** Two spaces are the same drawn space, or side by side as the charger needs, within this. */
const SAME_M = 0.15;

/** The chargers of one station with the spaces of their EVSEs, as the generated layout draws them. */
interface Piece {
  chargers: PlacedEquipment[];
  spaces: DesignElement[];
  links: EvseSpace[];
}

const normalized = (deg: number): number => ((deg % 360) + 360) % 360;
const spaceCenter = (e: DesignElement): Point => centerOf({ type: 'element', element: e });

/** The piece of each station, by station id: the generated layout's, else a custom site's. */
function piecesOf(
  fresh: TypeLayout,
  stations: readonly LayoutStation[],
  dims: LotDimensions,
): Map<string, Piece> {
  const out = new Map<string, Piece>();
  for (const f of fresh.floors) {
    const elements = new Map(f.elements.map((e) => [e.id, e]));
    for (const q of f.equipment) {
      if (q.kind !== 'station') continue;
      const id = stationIdOfViewId(q.refId);
      const piece = out.get(id) ?? { chargers: [], spaces: [], links: [] };
      out.set(id, piece);
      piece.chargers.push(q);
      const links = f.evseSpaces.filter((s) => s.stationId === q.refId);
      piece.links.push(...links);
      for (const spaceId of new Set(links.map((l) => l.spaceId))) {
        const e = elements.get(spaceId);
        if (e != null && !piece.spaces.some((s) => s.id === e.id)) piece.spaces.push(e);
      }
    }
  }
  // A station the generated layout has no spot for: its spaces as a custom site draws them.
  for (const s of stations) {
    const piece = out.get(s.id) ?? { chargers: [], spaces: [], links: [] };
    if (piece.spaces.length > 0) continue;
    out.set(s.id, piece);
    if (piece.chargers.length === 0) {
      piece.chargers.push({
        id: `station:${s.id}`,
        kind: 'station',
        refId: s.id,
        at: { x: 0, z: 0 },
        angleDeg: 0,
        readOnly: true,
        hidden: false,
      });
    }
    const charger = piece.chargers[0];
    if (charger == null) continue;
    const evses = [...s.evses].sort((a, b) => a.evseId - b.evseId);
    const rects = freeSpotRects(Math.max(1, Math.min(2, evses.length)));
    piece.spaces = rects.map((r, i) =>
      turnedAbout(
        {
          id: `space-${s.id}-${String(i + 1)}`,
          kind: 'parking_space',
          v: 1,
          geometry: {
            type: 'rect',
            center: {
              x: charger.at.x + (r.minX + r.maxX) / 2,
              z: charger.at.z + r.minZ + dims.spotDepthM / 2,
            },
            widthM: r.maxX - r.minX,
            depthM: dims.spotDepthM,
            angleDeg: 0,
          },
          stallAngle: 90,
        },
        charger.at,
        charger.angleDeg,
      ),
    );
    piece.links = evses.map((e, i) => ({
      stationId: charger.refId,
      evseId: e.evseId,
      spaceId: piece.spaces[Math.min(i, piece.spaces.length - 1)]?.id ?? '',
    }));
  }
  return out;
}

function turnedAbout(e: DesignElement, center: Point, deltaDeg: number): DesignElement {
  const moved = applyCommit(
    { e: { type: 'element', element: e } },
    { type: 'rotate', ids: ['e'], center, deltaDeg },
    new Set(),
  )['e'];
  return moved?.type === 'element' ? moved.element : e;
}

/** The piece turned by `deltaDeg` about `from` and moved so `from` comes to `to`. */
function carried(piece: Piece, from: Point, to: Point, deltaDeg: number): Piece {
  const items: Record<string, FloorItem> = {};
  piece.chargers.forEach((q, i) => (items[`q${String(i)}`] = { type: 'equipment', equipment: q }));
  piece.spaces.forEach((e, i) => (items[`e${String(i)}`] = { type: 'element', element: e }));
  const ids = Object.keys(items);
  const none = new Set<string>();
  const turned = applyCommit(items, { type: 'rotate', ids, center: from, deltaDeg }, none);
  const moved = applyCommit(
    turned,
    { type: 'move', ids, dx: to.x - from.x, dz: to.z - from.z },
    none,
  );
  return {
    ...piece,
    chargers: Object.values(moved).flatMap((i) => (i.type === 'equipment' ? [i.equipment] : [])),
    spaces: Object.values(moved).flatMap((i) => (i.type === 'element' ? [i.element] : [])),
  };
}

const usedSpaces = (floor: DesignFloor): Set<string> =>
  new Set(floor.evseSpaces.map((s) => s.spaceId));

/**
 * Whether the chargers of a piece stand clear: of the other chargers, and of
 * spaces, lanes and buildings, their own spaces (`own`) apart: a DC dispenser
 * stands in the head of its stall.
 */
function chargersClear(floor: DesignFloor, piece: Piece, own: readonly string[]): boolean {
  const others = floor.equipment.filter((q) => q.kind === 'station');
  return piece.chargers.every(
    (q) =>
      others.every((o) => distance(o.at, q.at) >= CHARGER_APART_M) &&
      !floor.elements.some(
        (e) =>
          blocksCharger(e) &&
          !own.includes(e.id) &&
          areasOf(e).some((area) => outlinesOverlap(square(q.at, 0.2), area)),
      ),
  );
}

/** 1. The place of the generated layout, when the spaces it uses are drawn there and free. */
function atGenerated(floor: DesignFloor, piece: Piece): Piece | null {
  if (piece.spaces.length === 0) return null;
  const used = usedSpaces(floor);
  const drawn = new Map(floor.elements.map((e) => [e.id, e]));
  const free = piece.spaces.every((s) => {
    const own = drawn.get(s.id);
    return (
      own?.kind === s.kind &&
      !used.has(s.id) &&
      distance(spaceCenter(own), spaceCenter(s)) <= SAME_M
    );
  });
  // The generated place of a wall box is on its spot line: only the other chargers matter there.
  const others = floor.equipment.filter((q) => q.kind === 'station');
  const clear = piece.chargers.every((q) =>
    others.every((o) => distance(o.at, q.at) >= CHARGER_APART_M),
  );
  if (!clear) return null;
  if (free) return { ...piece, spaces: [] };
  // Not drawn, but free on a street or in a yard: a spot more in line with the others.
  const ground = floor.elements.filter((e) => e.kind === 'street' || e.kind === 'depot_yard');
  const onGround = piece.spaces.every((s) => {
    const outline = outlineOf(s);
    const lies = ground.some((e) =>
      areasOf(e).some((area) => outline.every((p) => outlinesOverlap(square(p, 0.05), area))),
    );
    return (
      lies &&
      !floor.elements.some(
        (e) =>
          (isSpaceKind(e.kind) || blocksPaving(e)) &&
          areasOf(e).some((area) => outlinesOverlap(outline, area)),
      )
    );
  });
  return onGround ? withOwnNames(floor, piece) : null;
}

/** The piece with names for its spaces no element of the floor has, and the next space numbers. */
function withOwnNames(floor: DesignFloor, piece: Piece): Piece {
  const names = new Set(floor.elements.map((e) => e.id));
  let number = Math.max(
    0,
    ...floor.elements.map((e) => ('spaceNumber' in e ? Number(e.spaceNumber) || 0 : 0)),
  );
  const renamed = new Map<string, string>();
  const station = stationIdOfViewId(piece.chargers[0]?.refId ?? 'station');
  const spaces = piece.spaces.map((s, i) => {
    const id = freeName(names, `space-${station}-${String(i + 1)}`);
    renamed.set(s.id, id);
    return 'spaceNumber' in s ? { ...s, id, spaceNumber: String(++number) } : { ...s, id };
  });
  return {
    ...piece,
    spaces,
    links: piece.links.map((l) => ({ ...l, spaceId: renamed.get(l.spaceId) ?? l.spaceId })),
  };
}

export function freeName(names: Set<string>, base: string): string {
  let id = base;
  for (let n = 2; names.has(id); n++) id = `${base}-${String(n)}`;
  names.add(id);
  return id;
}

/** 2. Free drawn spaces side by side as the charger needs them, nearest the chargers of the floor. */
function onFreeSpaces(floor: DesignFloor, piece: Piece): Piece | null {
  const first = piece.spaces[0];
  if (first?.geometry.type !== 'rect') return null;
  const size = first.geometry;
  const used = usedSpaces(floor);
  const free = floor.elements.filter(
    (e) =>
      e.kind === first.kind &&
      e.geometry.type === 'rect' &&
      !used.has(e.id) &&
      Math.abs(e.geometry.widthM - size.widthM) <= SAME_M &&
      Math.abs(e.geometry.depthM - size.depthM) <= SAME_M,
  );
  const chargers = floor.equipment.filter((q) => q.kind === 'station').map((q) => q.at);
  const near = (p: Point): number =>
    chargers.length === 0 ? 0 : Math.min(...chargers.map((c) => distance(c, p)));
  let best: { piece: Piece; at: number } | null = null;
  for (const space of free) {
    if (space.geometry.type !== 'rect') continue;
    // A drawn space does not say which end is its head: the charger may fit at either.
    for (const flip of [0, 180]) {
      const turn = normalized(space.geometry.angleDeg - size.angleDeg + flip);
      const there = carried(piece, size.center, space.geometry.center, turn);
      const taken: string[] = [];
      for (const s of there.spaces) {
        const match = free.find(
          (e) =>
            e.kind === s.kind &&
            !taken.includes(e.id) &&
            distance(spaceCenter(e), spaceCenter(s)) <= SAME_M,
        );
        if (match != null) taken.push(match.id);
      }
      if (taken.length < there.spaces.length || !chargersClear(floor, there, taken)) continue;
      const at = near(there.chargers[0]?.at ?? space.geometry.center);
      if (best != null && at >= best.at - 1e-6) continue;
      const names = new Map(there.spaces.map((s, i) => [s.id, taken[i] ?? s.id]));
      best = {
        at,
        piece: {
          ...there,
          spaces: [],
          links: there.links.map((l) => ({ ...l, spaceId: names.get(l.spaceId) ?? l.spaceId })),
        },
      };
    }
  }
  return best?.piece ?? null;
}

/** The ground of a new piece: its chargers and spaces, and the drive aisle its vehicles come from. */
function groundOf(piece: Piece, dims: LotDimensions): Bounds | null {
  const charger = piece.chargers[0];
  const spaces = boundsOf(piece.spaces.map(outlineOf));
  if (charger == null || spaces == null) return null;
  const middle = { x: (spaces.minX + spaces.maxX) / 2, z: (spaces.minZ + spaces.maxZ) / 2 };
  const around = boundsOf([
    ...piece.chargers.map((q) => square(q.at, BEHIND_CHARGER_M)),
    [
      { x: spaces.minX - APRON_M, z: spaces.minZ - APRON_M },
      { x: spaces.maxX + APRON_M, z: spaces.maxZ + APRON_M },
    ],
  ]);
  if (around == null) return null;
  const kind = piece.spaces[0]?.kind;
  if (kind === 'pull_through_bay' || kind === 'truck_lane') {
    // Driven through along its length: a road at both ends.
    const road = TRUCK_BAY.exitRoadM;
    return spaces.maxX - spaces.minX >= spaces.maxZ - spaces.minZ
      ? { ...around, minX: around.minX - road, maxX: around.maxX + road }
      : { ...around, minZ: around.minZ - road, maxZ: around.maxZ + road };
  }
  const aisle = kind === 'bus_bay' ? TRUCK_BAY.exitRoadM : dims.laneWidthM;
  const dx = middle.x - charger.at.x;
  const dz = middle.z - charger.at.z;
  // On the side of the spaces away from the charger.
  if (Math.abs(dz) >= Math.abs(dx)) {
    return dz >= 0
      ? { ...around, maxZ: around.maxZ + aisle }
      : { ...around, minZ: around.minZ - aisle };
  }
  return dx >= 0
    ? { ...around, maxX: around.maxX + aisle }
    : { ...around, minX: around.minX - aisle };
}

const cornersOf = (b: Bounds): Point[] => [
  { x: b.minX, z: b.minZ },
  { x: b.maxX, z: b.minZ },
  { x: b.maxX, z: b.maxZ },
  { x: b.minX, z: b.maxZ },
];

/** 3. New spaces on the clear ground nearest the chargers of the floor. */
function onNewGround(floor: DesignFloor, piece: Piece, dims: LotDimensions): Piece {
  const ground = groundOf(piece, dims);
  if (ground == null) return piece;
  const areas = [
    ...floor.elements.filter((e) => e.kind !== 'label').flatMap(areasOf),
    ...floor.equipment
      .filter((q) => !q.hidden)
      .map((q) => square(q.at, q.kind === 'station' ? CHARGER_APART_M : EQUIPMENT_CLEAR_M)),
  ].flatMap((area) => {
    const box = boundsOf([area]);
    return box == null ? [] : [{ area, box }];
  });
  const all = boundsOf(areas.map((a) => cornersOf(a.box))) ?? ground;
  const chargers = floor.equipment.filter((q) => q.kind === 'station').map((q) => q.at);
  const near =
    chargers.length === 0
      ? { x: (all.minX + all.maxX) / 2, z: (all.minZ + all.maxZ) / 2 }
      : {
          x: chargers.reduce((n, c) => n + c.x, 0) / chargers.length,
          z: chargers.reduce((n, c) => n + c.z, 0) / chargers.length,
        };
  const w = ground.maxX - ground.minX;
  const d = ground.maxZ - ground.minZ;
  let best: { x: number; z: number; far: number } | null = null;
  // Past the drawing on every side there is always clear ground.
  for (let x = Math.floor(all.minX - w - 1); x <= all.maxX + 1; x += SEARCH_STEP_M) {
    for (let z = Math.floor(all.minZ - d - 1); z <= all.maxZ + 1; z += SEARCH_STEP_M) {
      const far = Math.hypot(x + w / 2 - near.x, z + d / 2 - near.z);
      if (best != null && far >= best.far - 1e-6) continue;
      const box = { minX: x, maxX: x + w, minZ: z, maxZ: z + d };
      const taken = areas.some(
        (a) =>
          a.box.minX < box.maxX &&
          a.box.maxX > box.minX &&
          a.box.minZ < box.maxZ &&
          a.box.maxZ > box.minZ &&
          outlinesOverlap(cornersOf(box), a.area),
      );
      if (!taken) best = { x, z, far };
    }
  }
  const to = best ?? { x: Math.ceil(all.maxX + 1), z: Math.floor(all.minZ) };
  const from = { x: ground.minX, z: ground.minZ };
  const there = carried(piece, from, to, 0);
  const own = withOwnNames(floor, there);
  const station = stationIdOfViewId(piece.chargers[0]?.refId ?? 'station');
  const paving: DesignElement = {
    id: freeName(new Set(floor.elements.map((e) => e.id)), `paving-${station}`),
    kind: 'paved_area',
    v: 1,
    geometry: {
      type: 'polygon',
      points: cornersOf({ minX: to.x, maxX: to.x + w, minZ: to.z, maxZ: to.z + d }).map((p) => ({
        x: Math.round(p.x * 1000) / 1000,
        z: Math.round(p.z * 1000) / 1000,
      })),
    },
  };
  return { ...own, spaces: [paving, ...own.spaces] };
}

/** The floor without the groups and locks of items it no longer has. */
export function withoutLooseEnds(floor: DesignFloor): DesignFloor {
  const items = new Set([
    ...floor.elements.map((e) => `el:${e.id}`),
    ...floor.equipment.map((q) => `eq:${q.id}`),
  ]);
  const out = { ...floor };
  if (floor.groups != null) {
    out.groups = floor.groups
      .map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => items.has(id)) }))
      .filter((g) => g.itemIds.length >= 2);
  }
  if (floor.pinned != null) out.pinned = floor.pinned.filter((id) => items.has(id));
  return out;
}

const pairOf = (s: EvseSpace): string => `${s.stationId}\u0000${String(s.evseId)}`;

/**
 * The floors with the chargers and power equipment of the site as it is now.
 * `fresh` is the generated layout of the same site type for the current
 * `stations`. Answers the same array when nothing left and nothing came. With
 * `equipmentHidden` the viewer may not read the site's power equipment, so none
 * of it counts as gone.
 */
export function withSiteChanges(
  floors: DesignFloor[],
  fresh: TypeLayout,
  stations: readonly LayoutStation[],
  dims: LotDimensions,
  equipmentHidden = false,
): DesignFloor[] {
  const pieces = piecesOf(fresh, stations, dims);
  const freshEquipment = fresh.floors.flatMap((f) => f.equipment);
  // A charger is known by its view id: a station whose units changed is placed again.
  const known = new Set([
    ...freshEquipment.map((q) => `${q.kind}:${q.refId}`),
    ...[...pieces.values()].flatMap((p) => p.chargers.map((q) => `station:${q.refId}`)),
  ]);
  const freshPairs = new Set([...pieces.values()].flatMap((p) => p.links.map(pairOf)));
  const placed = new Set(floors.flatMap((f) => f.equipment.map((q) => `${q.kind}:${q.refId}`)));
  const pairs = new Set(floors.flatMap((f) => f.evseSpaces.map(pairOf)));
  // A moved panel is checked by the server: this side does not list the site's panels.
  const gone = (q: PlacedEquipment): boolean =>
    q.kind !== 'panel' &&
    !(equipmentHidden && q.kind !== 'station') &&
    !known.has(`${q.kind}:${q.refId}`);
  const missing = [...pieces].filter(([, p]) =>
    p.chargers.some((q) => !placed.has(`station:${q.refId}`)),
  );
  const equipment = freshEquipment.filter(
    (q) => q.kind !== 'station' && !placed.has(`${q.kind}:${q.refId}`),
  );
  const lostPair = (s: EvseSpace): boolean => !freshPairs.has(pairOf(s));
  const missingIds = new Set(missing.map(([id]) => id));
  const newPairs = [...pieces]
    .filter(([id]) => !missingIds.has(id))
    .flatMap(([, p]) => p.links.filter((l) => !pairs.has(pairOf(l))));
  const changed =
    missing.length > 0 ||
    equipment.length > 0 ||
    newPairs.length > 0 ||
    floors.some((f) => f.equipment.some(gone) || f.evseSpaces.some(lostPair));
  if (!changed) return floors;

  const home = homeFloorOf(floors)?.id ?? floors[0]?.id;
  const out = floors.map((f) => {
    const kept = f.equipment.filter(
      (q) => !gone(q) && !(q.kind === 'station' && missingIds.has(stationIdOfViewId(q.refId))),
    );
    return withoutLooseEnds({
      ...f,
      equipment: f.id === home ? [...kept, ...equipment] : kept,
      evseSpaces: f.evseSpaces.filter(
        (s) => !lostPair(s) && !missingIds.has(stationIdOfViewId(s.stationId)),
      ),
    });
  });
  // An EVSE added to a station parks in the last space of its charger.
  for (const link of newPairs) {
    const f = out.find((x) => x.evseSpaces.some((s) => s.stationId === link.stationId));
    const last = f?.evseSpaces.filter((s) => s.stationId === link.stationId).at(-1);
    if (f != null && last != null)
      f.evseSpaces = [...f.evseSpaces, { ...link, spaceId: last.spaceId }];
  }
  for (const [, piece] of missing) {
    // The home floor first, then the others in order.
    const order = [...out].sort((a, b) => Number(b.id === home) - Number(a.id === home));
    let target = order[0];
    let put: Piece | null = null;
    for (const f of order) {
      put = atGenerated(f, piece) ?? onFreeSpaces(f, piece);
      if (put != null) {
        target = f;
        break;
      }
    }
    if (target == null) continue;
    put ??= onNewGround(target, piece, dims);
    target.equipment = [...target.equipment, ...put.chargers];
    target.elements = [...target.elements, ...put.spaces];
    target.evseSpaces = [...target.evseSpaces, ...put.links];
  }
  return out;
}

/** The stations the floors hold, by station id. */
export function stationsOn(floors: readonly DesignFloor[]): Set<string> {
  return new Set(
    floors.flatMap((f) =>
      f.equipment.filter((q) => q.kind === 'station').map((q) => stationIdOfViewId(q.refId)),
    ),
  );
}
