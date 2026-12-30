// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Direct handling on the designer canvas: click to select, Shift+click to add
// or take away, Shift+drag a box in the 2D plan view to select what lies in
// it; drag a selected element or equipment to move the selection (Alt copies
// its elements), drag a handle to resize, reshape, turn or lengthen a row,
// type a measurement in place, drop a palette tile on the ground. The
// selection duplicates, turns, mirrors, nudges, moves to a typed distance
// from its neighbour and deletes. While a gesture runs only outlines follow
// the pointer and the camera is held; every change is one undo step and the
// 3D scene redraws once. A charger moves with the spaces of its EVSEs, as one
// piece; neither can be deleted here. By touch a tap
// selects with a 10 px slop, a long press adds or takes away like
// Shift+click, and a second finger cancels a move, handle or box drag with no
// change so the camera's pinch and pan take over.

import type { RoadSignFace } from '../regions/road-signs';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  normalizeDeg,
  stationIdOfViewId,
  SURFACE_KINDS,
  WALL_SIGN,
  WALL_SIGN_TOP_GAP_M,
  WALL_SNAP_M,
  type Appearance,
  type DesignElement,
  type ElementKind,
  type DesignFloor,
  type DesignerSiteType,
} from '@evtivity/lib/site-layout-design';
import {
  applyCommit,
  chargerPieces,
  itemsOf,
  spacesWithEvse,
  withItems,
  type FloorItem,
} from './edit-ops';
import { paletteElement, type PaletteTile } from './palette-defaults';
import type {
  ClientPoint,
  DesignerPick,
  DesignerSceneApi,
  FloorPoint,
  ItemFrame,
} from './scene-api';
import {
  draggedHandle,
  handlesOf,
  measureRange,
  measuresOf,
  middleOf,
  movedBy,
  movesByHandle,
  outlineClosed,
  outlineOf,
  textsOf,
  withMeasure,
  withText,
  type Handle,
  type TextField,
} from './shape-ops';
import { distanceToSegment } from '../site-layout-scene-interaction';
import { inside, isSpaceKind } from './footprints';
import {
  EQUIPMENT_BOX_M,
  boundsMiddle,
  boundsOf,
  itemOutline,
  mirroredItems,
  moveForGap,
  narrowAisle,
  neighbourGaps,
  overlappingIds,
  type ChargerBoxes,
  wallSnap,
  type Bounds,
  type Gap,
} from './selection-ops';
import { anchorsOf, resolveAlignment, snapToGrid, type SnapMode } from './snap';
import type { OverlayShape } from './CanvasOverlay';
import type { LotDimensions } from '../site-layout-grid';

/** How far a press may travel and still count as a click, in px. */
const CLICK_PX = 5;
/** The same for a finger, which rolls more than a mouse moves. */
const TAP_PX = 10;
/** A finger held still this long on an item adds it to or takes it away from the selection. */
const LONG_PRESS_MS = 500;
/** The short buzz a long press gives where the device can vibrate. */
const LONG_PRESS_VIBRATE_MS = 15;

/** How far a press may travel and still be a click: more for a finger. */
const slopOf = (e: { pointerType: string }): number =>
  e.pointerType === 'touch' ? TAP_PX : CLICK_PX;
/** How near an anchor must come to line up with another, in meters (alignment snap). */
const ALIGN_M = 0.6;
/** Neighbours searched for the gaps: the nearest this many items is plenty for a view. */
const MAX_NEIGHBOURS = 800;
/** Kinds that wrap round what stands on them, or mark it, never a neighbour to measure to. */
const NOT_NEIGHBOURS: ReadonlySet<ElementKind> = new Set<ElementKind>([
  'paved_area',
  'depot_yard',
  'street',
  'lane',
  'walkway',
  'label',
  'direction_arrow',
]);

type Gesture =
  | {
      kind: 'move';
      ids: string[];
      lead: string;
      start: FloorPoint;
      originals: Record<string, FloorItem>;
      copy: boolean;
    }
  | { kind: 'handle'; itemId: string; handle: Handle; original: FloorItem }
  | { kind: 'box'; from: { x: number; y: number }; to: { x: number; y: number } }
  | {
      kind: 'turn';
      ids: string[];
      pivot: FloorPoint;
      fromDeg: number;
      originals: Record<string, FloorItem>;
    };

/** The direction from one floor point to another, in degrees (the turn's own sense). */
const degOf = (from: FloorPoint, to: FloorPoint): number =>
  (Math.atan2(to.z - from.z, to.x - from.x) * 180) / Math.PI;

/** How far beside a thin thing a click still means it, in px (a mouse, a finger). */
const THIN_REACH_PX = 8;
export const THIN_REACH_TOUCH_PX = 18;

export interface Refusals {
  copy: Refusal | null;
  remove: Refusal | null;
  turn: Refusal | null;
}

export type EditNotice = 'spaceHoldsEvse' | Refusal;

/** Why the selection cannot be changed so: locked, managed on another tab, always the same way round, or a canopy over its parking lot row. */
export type Refusal = 'pinned' | 'managedStations' | 'managedPower' | 'noTurn' | 'rowCanopy';

/** A rectangle being dragged out, in px of the canvas. */
export interface SelectBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What the canvas draws round several selected items, and the checks while placing. */
export interface SelectionView {
  /** Outlines of every selected item when more than one is selected (or moves). */
  outlines: Array<{ id: string; outline: readonly FloorPoint[]; closed: boolean }>;
  /** Outlines of selected items that overlap another item that takes room. */
  overlaps: Array<{ id: string; outline: readonly FloorPoint[] }>;
  gaps: Array<Gap & { narrowAisle: boolean }>;
  /** The two-way drive aisle of the site's country, for the narrow aisle warning. */
  aisleM: number;
  bounds: Bounds;
  moving: boolean;
}

/** The item id of what the pointer picked (`el:` element, `eq:` equipment). */
function itemIdOf(pick: DesignerPick | null): string | null {
  if (pick == null) return null;
  switch (pick.kind) {
    case 'element':
      return `el:${pick.id}`;
    case 'transformer':
      return `eq:transformer:${pick.id}`;
    case 'battery':
      return `eq:battery:${pick.id}`;
    case 'solar':
      return `eq:solar_canopy:${pick.id}`;
    case 'station':
      return `eq:station:${pick.id}`;
    case 'panel':
      return `eq:panel:${pick.id}`;
  }
}

function newIdOn(taken: Set<string>, kind: string, count: number): string {
  let n = count + 1;
  while (taken.has(`${kind}-${String(n)}`)) n++;
  const id = `${kind}-${String(n)}`;
  taken.add(id);
  return id;
}

/** Whether an item is a drawn space for vehicles. */
function isSpaceItem(item: FloorItem | undefined): boolean {
  return item?.type === 'element' && isSpaceKind(item.element.kind);
}

/** A battery cabinet and a panel have no turn: after a group turn each keeps its own angle. */
function keepBatteryAngles(
  next: Record<string, FloorItem>,
  before: Readonly<Record<string, FloorItem>>,
): Record<string, FloorItem> {
  for (const [id, item] of Object.entries(next)) {
    const was = before[id];
    if (
      item.type === 'equipment' &&
      (item.equipment.kind === 'battery' || item.equipment.kind === 'panel') &&
      was?.type === 'equipment'
    )
      next[id] = {
        type: 'equipment',
        equipment: { ...item.equipment, angleDeg: was.equipment.angleDeg },
      };
  }
  return next;
}

export interface CanvasEditing {
  /** The last item selected (the one with handles when it is the only one). */
  selected: string | null;
  selection: readonly string[];
  select: (id: string | null) => void;
  overlay: OverlayShape | null;
  view: SelectionView | null;
  /** The items a gesture in progress has moved, turned or reshaped (null: no gesture). */
  preview: Readonly<Record<string, FloorItem>> | null;
  box: SelectBox | null;
  containerHandlers: {
    onPointerDownCapture: (e: React.PointerEvent<HTMLElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
    onPointerCancel: () => void;
  };
  onHandleDown: (handle: Handle, e: React.PointerEvent) => void;
  onMeasure: (id: string, value: number) => void;
  onText: (id: TextField['id'], value: string) => void;
  /** A press on a text of the one selected item: it covers a small item, so a drag from there moves the item. */
  onTextDown: (e: React.PointerEvent) => void;
  /** Moves the selection so the gap on that side is `valueM`. */
  onGap: (gap: Gap, valueM: number) => void;
  /** A palette tile dragged over the canvas (null tile or point: no ghost). */
  ghostAt: (tile: PaletteTile | null, at: ClientPoint | null) => void;
  /** A palette tile dropped at a pointer position (or the canvas middle). */
  place: (tile: PaletteTile, at: ClientPoint | null) => void;
  deleteSelected: () => void;
  duplicateSelected: () => void;
  /** Why the selection cannot be duplicated (`copy`), deleted (`remove`), turned or mirrored (`turn`), or null. */
  refusals: Refusals;
  turnSelected: (deg: number) => void;
  mirrorSelected: () => void;
  /** Whether the selection holds a wall, floor or structure whose look can change. */
  hasSurface: boolean;
  /** The look of the first selected surface. */
  surfaceLook: Appearance | undefined;
  setSurfaceLook: (look: Appearance | undefined) => void;
  /** Moves the selection by keys; a wall sign that comes near a wall goes onto it, as in a drag. */
  nudgeSelected: (dx: number, dz: number) => void;
  /** The middle and size of an item, to frame it (null: nothing there). */
  frameOf: (id: string) => ItemFrame | null;
  /** The item under a pointer position, if it can be selected. */
  itemAt: (at: ClientPoint, reachPx?: number) => string | null;
  /** Several items are selected and none is locked: the selection has its own move and turn handles. */
  selectionHandles: boolean;
  onSelectionHandleDown: (kind: 'move' | 'turn', e: React.PointerEvent) => void;
  /** Selects these items with everything that goes with them (the Browser). */
  selectIds: (ids: readonly string[]) => void;
  /** Selects every item of the floor that can move or be chosen. */
  selectAll: () => void;
  /** Locks items in place, or unlocks them. */
  pinIds: (ids: readonly string[], on: boolean) => void;
  /** The middle and size of the selection, to look at it (null: nothing selected). */
  frameOfSelection: () => ItemFrame | null;
  /** Some selected item belongs to a group. */
  grouped: boolean;
  /** Every selected item is locked in place. */
  pinnedAll: boolean;
  groupSelected: () => void;
  ungroupSelected: () => void;
  pinSelected: (on: boolean) => void;
  cancel: () => boolean;
  gestureRunning: boolean;
}

export function useCanvasEditing(options: {
  api: DesignerSceneApi | null;
  floor: DesignFloor | null;
  snapMode: SnapMode;
  labelText: string;
  /** The text a new wall sign carries. */
  wallSignText: string;
  /** The standard legend of a road sign face in the site's country. */
  standardSign: (face: RoadSignFace) => string;
  /** The real dimensions of the site's region: new stalls, rows and aisles take its sizes (`paletteElement`). */
  dims: LotDimensions;
  /**
   * Where a dragged transformer may stand (on the grass clear of the lot, as
   * on the Layout tab); the items moving with it keep their place beside it.
   */
  placeTransformer?: ((p: FloorPoint) => FloorPoint) | undefined;
  /** The site type drawn: on a parking lot a solar canopy stays over its row. */
  siteType: DesignerSiteType;
  /** What each charger takes on the ground, by station view id. */
  chargers: ChargerBoxes;
  /** Shift+drag on the ground draws a selection box (the 2D plan view). */
  boxSelect: boolean;
  /** The Box Select tool: a drag on the ground draws a selection box, Shift or not, in 2D and 3D. */
  boxTool: boolean;
  /** Pan in the 3D view: a drag moves the view, also from an item; a click still selects. */
  panDrag: boolean;
  commitFloor: (next: DesignFloor) => void;
  notify: (notice: EditNotice) => void;
  canvasMiddle: () => ClientPoint | null;
}): CanvasEditing {
  const {
    api,
    floor,
    snapMode,
    labelText,
    wallSignText,
    standardSign,
    dims,
    placeTransformer,
    siteType,
    chargers,
    boxSelect,
    boxTool,
    panDrag,
    commitFloor,
    notify,
    canvasMiddle,
  } = options;
  const [selection, setSelection] = useState<string[]>([]);
  const [preview, setPreview] = useState<Record<string, FloorItem> | null>(null);
  const [ghost, setGhost] = useState<DesignElement | null>(null);
  const [box, setBox] = useState<SelectBox | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const downAt = useRef<{
    x: number;
    y: number;
    id: string | null;
    shift: boolean;
    slop: number;
    /** The selection before the press, for a press that is cancelled. */
    before: string[];
  } | null>(null);
  // A press on the text over the selected item that has not travelled yet.
  const textPress = useRef<(ClientPoint & { slop: number }) | null>(null);
  // The pending long press of a finger held on an item.
  const longPress = useRef<number | null>(null);
  const stopLongPress = () => {
    if (longPress.current != null) window.clearTimeout(longPress.current);
    longPress.current = null;
  };
  const items = useMemo(() => (floor == null ? {} : itemsOf(floor)), [floor]);
  const outlineOfItem = useCallback((item: FloorItem) => itemOutline(item, chargers), [chargers]);
  const pinned = useMemo(() => new Set(floor?.pinned ?? []), [floor]);
  // The scene draws a parking lot's canopy over its row, whatever place the design holds.
  const rowCanopies = useMemo(
    () =>
      new Set(
        siteType === 'parking_lot'
          ? (floor?.equipment ?? [])
              .filter((q) => q.kind === 'solar_canopy')
              .map((q) => `eq:${q.id}`)
          : [],
      ),
    [floor, siteType],
  );
  // Items that stay where they are: locked ones and canopies over a row. A charger moves on
  // every site type, always with the spaces of its EVSEs.
  const locked = useMemo(() => {
    const out = new Set([...pinned, ...rowCanopies]);
    for (const q of floor?.equipment ?? []) {
      if (q.readOnly && q.kind !== 'station') out.add(`eq:${q.id}`);
    }
    return out;
  }, [floor, pinned, rowCanopies]);
  // The items that select and move with an item: its group, and a charger with
  // the spaces of its EVSEs (one physical piece).
  const linked = useMemo(() => {
    const out = new Map<string, Set<string>>();
    const join = (ids: readonly string[]) => {
      const all = new Set<string>(ids);
      for (const id of ids) for (const x of out.get(id) ?? []) all.add(x);
      for (const id of all) out.set(id, all);
    };
    if (floor != null) for (const ids of chargerPieces(floor)) join(ids);
    for (const g of floor?.groups ?? []) join(g.itemIds);
    return out;
  }, [floor]);
  const evseSpaces = useMemo(
    () => (floor == null ? new Set<string>() : spacesWithEvse(floor)),
    [floor],
  );
  const chosen = useMemo(() => selection.filter((id) => items[id] != null), [selection, items]);
  const selected = chosen.at(-1) ?? null;
  const current = selected != null ? (items[selected] ?? null) : null;

  const select = useCallback((id: string | null) => {
    setSelection(id == null ? [] : [id]);
  }, []);

  /** The ids with everything that goes with them (groups, a charger's spaces). */
  const expand = (ids: readonly string[]): string[] => [
    ...new Set(
      ids.flatMap((id) => [...(linked.get(id) ?? [id])]).filter((id) => items[id] != null),
    ),
  ];
  /** Equipment managed in its own tab that never moves here: no selection, no cursor. */
  const fixedEquipment = (id: string): boolean =>
    locked.has(id) && !pinned.has(id) && !rowCanopies.has(id);
  /** Left out when many items are selected at once: one that never moves would hold the rest. */
  const singleOnly = (id: string): boolean => fixedEquipment(id) || rowCanopies.has(id);
  /** Says why a selection stays where it is; false when all of it can move. */
  const heldInPlace = (ids: readonly string[]): boolean => {
    if (!ids.some((id) => locked.has(id))) return false;
    notify(ids.some((id) => rowCanopies.has(id)) ? 'rowCanopy' : 'pinned');
    return true;
  };

  const snapPoint = useCallback(
    (p: FloorPoint): FloorPoint => (snapMode === 'grid' ? snapToGrid(p) : p),
    [snapMode],
  );
  const stepDeg = snapMode === 'off' || snapMode === 'alignment' ? 1 : 15;

  /** An element moved by (dx, dz), lined up with its neighbours in the alignment snap. */
  const movedElement = (
    e: DesignElement,
    dx: number,
    dz: number,
    skip: ReadonlySet<string>,
  ): DesignElement => {
    if (snapMode === 'grid') {
      const m = middleOf(e);
      const to = snapToGrid({ x: m.x + dx, z: m.z + dz });
      return movedBy(e, to.x - m.x, to.z - m.z);
    }
    const next = movedBy(e, dx, dz);
    if (snapMode !== 'alignment' || floor == null) return next;
    const others = floor.elements
      .filter((o) => !skip.has(`el:${o.id}`) && o.kind !== 'paved_area')
      .slice(0, 400)
      .flatMap((o) => anchorsOf(outlineOf(o)));
    const a = resolveAlignment(anchorsOf(outlineOf(next)), others, ALIGN_M);
    return movedBy(next, a.dx, a.dz);
  };

  /** The canvas cursor: what a press there would do. */
  const setCursor = (cursor: string) => {
    const canvas = document.querySelector<HTMLElement>('[data-designer-stage] canvas');
    if (canvas != null && canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
  };
  const hoverFrame = useRef<number | null>(null);

  /** Move over what a drag moves, pointer over what a click selects, a crosshair for the box. */
  const hoverAt = (at: ClientPoint & { shiftKey: boolean }) => {
    const id = itemAt(at);
    const item = id != null ? items[id] : undefined;
    const area = item?.type === 'element' && movesByHandle(item.element);
    if ((boxTool || (boxSelect && at.shiftKey)) && (item == null || area)) setCursor('crosshair');
    else if (item == null || id == null || fixedEquipment(id)) setCursor('');
    else if (panDrag || expand([id]).some((x) => locked.has(x))) setCursor('pointer');
    else if (area && !(chosen.length > 1 && chosen.includes(id)) && expand([id]).length === 1)
      setCursor('pointer');
    else setCursor('move');
  };

  /** The nearest wall face a wall sign goes onto; null without one near. */
  const wallNear = (e: DesignElement, skip: ReadonlySet<string>) => {
    if (e.kind !== 'wall_sign' || floor == null) return null;
    const walls = floor.elements.filter((o) => !skip.has(`el:${o.id}`));
    return wallSnap(walls, e.geometry.at, WALL_SNAP_M);
  };

  /** A wall sign set on the nearest wall face (unchanged without a wall near). */
  const onWall = (e: DesignElement, skip: ReadonlySet<string>): DesignElement => {
    const snap = wallNear(e, skip);
    if (e.kind !== 'wall_sign' || snap == null) return e;
    // At 7 ft, or lower so the whole plate stays on a shorter wall.
    const mountM =
      snap.wallHeightM == null
        ? WALL_SIGN.bottomM
        : Math.max(
            0,
            Math.min(WALL_SIGN.bottomM, snap.wallHeightM - WALL_SIGN.heightM - WALL_SIGN_TOP_GAP_M),
          );
    return {
      ...e,
      geometry: { ...e.geometry, at: snap.at, angleDeg: snap.angleDeg },
      mountM: Math.round(mountM * 1000) / 1000,
    };
  };

  const endGesture = (e?: React.PointerEvent<HTMLElement>) => {
    gesture.current = null;
    setCursor('');
    setPreview(null);
    setBox(null);
    api?.holdCamera(false);
    if (e != null && e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  /** Puts changed items on the floor as one undo step. */
  const putItems = (changed: Record<string, FloorItem>) => {
    if (floor == null) return;
    commitFloor(withItems(floor, { ...items, ...changed }));
  };

  /** Adds copies of the elements among `changed` (equipment is never copied) and selects them. */
  const putCopies = (changed: Record<string, FloorItem>) => {
    if (floor == null) return;
    const taken = new Set(floor.elements.map((e) => e.id));
    const next: Record<string, FloorItem> = { ...items };
    const copies: string[] = [];
    for (const item of Object.values(changed)) {
      if (item.type !== 'element') continue;
      const newId = newIdOn(taken, item.element.kind, floor.elements.length);
      next[`el:${newId}`] = { type: 'element', element: { ...item.element, id: newId } };
      copies.push(`el:${newId}`);
    }
    if (copies.length === 0) return;
    commitFloor(withItems(floor, next));
    setSelection(copies);
  };

  /** The move, changed so a transformer among the items lands where a transformer may stand. */
  const onGrass = (
    from: Readonly<Record<string, FloorItem>>,
    ids: readonly string[],
    move: { dx: number; dz: number },
  ): { dx: number; dz: number } => {
    if (placeTransformer == null) return move;
    for (const id of ids) {
      const it = from[id];
      if (it?.type !== 'equipment' || it.equipment.kind !== 'transformer') continue;
      const at = it.equipment.at;
      const to = placeTransformer({ x: at.x + move.dx, z: at.z + move.dz });
      return { dx: to.x - at.x, dz: to.z - at.z };
    }
    return move;
  };

  const movePreview = (g: Extract<Gesture, { kind: 'move' }>, p: FloorPoint) => {
    const dx = p.x - g.start.x;
    const dz = p.z - g.start.z;
    const lead = g.originals[g.lead];
    if (lead == null) return null;
    // The lead item snaps; the others keep their place beside it.
    let move = { dx, dz };
    if (lead.type === 'element') {
      const from = middleOf(lead.element);
      const to = middleOf(movedElement(lead.element, dx, dz, new Set(g.ids)));
      move = { dx: to.x - from.x, dz: to.z - from.z };
    } else {
      const to = snapPoint({ x: lead.equipment.at.x + dx, z: lead.equipment.at.z + dz });
      move = { dx: to.x - lead.equipment.at.x, dz: to.z - lead.equipment.at.z };
    }
    move = onGrass(g.originals, g.ids, move);
    const moved = applyCommit(g.originals, { type: 'move', ids: g.ids, ...move }, locked);
    // A wall sign dragged on its own lands on the nearest wall.
    const single = g.ids.length === 1 ? moved[g.lead] : undefined;
    if (single?.type === 'element' && single.element.kind === 'wall_sign') {
      const placed: FloorItem = {
        type: 'element',
        element: onWall(single.element, new Set(g.ids)),
      };
      return { [g.lead]: placed };
    }
    return Object.fromEntries(g.ids.flatMap((id) => (moved[id] ? [[id, moved[id]]] : [])));
  };

  const handlePreview = (
    g: Extract<Gesture, { kind: 'handle' }>,
    p: FloorPoint,
  ): Record<string, FloorItem> => {
    const o = g.original;
    if (o.type === 'element') {
      const to = g.handle.kind === 'turn' ? p : snapPoint(p);
      return {
        [g.itemId]: {
          type: 'element',
          element: draggedHandle(o.element, g.handle.id, to, stepDeg),
        },
      };
    }
    // Equipment turns about its own point.
    const a = o.equipment.at;
    const raw = (Math.atan2(p.z - a.z, p.x - a.x) * 180) / Math.PI + 90;
    const deg = Math.round(raw / stepDeg) * stepDeg;
    return {
      [g.itemId]: {
        type: 'equipment',
        equipment: { ...o.equipment, angleDeg: normalizeDeg(deg) },
      },
    };
  };

  /** A pointer position in px of the canvas (where `toScreen` measures from). */
  const canvasPoint = (at: ClientPoint): { x: number; y: number } => {
    const r = document.querySelector('[data-designer-stage] canvas')?.getBoundingClientRect();
    return { x: at.clientX - (r?.left ?? 0), y: at.clientY - (r?.top ?? 0) };
  };

  /**
   * The nearest thin thing (a fence, a wall, a post) within a few px of the
   * pointer: seen from above a fence is thinner than a pointer can hit.
   */
  const thinAt = (at: ClientPoint, reachPx: number): string | null => {
    if (api == null) return null;
    const p = canvasPoint(at);
    let best: { id: string; far: number } | null = null;
    for (const [id, item] of Object.entries(items)) {
      if (item.type !== 'element' || movesByHandle(item.element)) continue;
      const g = item.element.geometry;
      if (g.type !== 'polyline' && g.type !== 'point') continue;
      const line = (g.type === 'point' ? [g.at] : g.points).map((q) => api.toScreen(q));
      for (let i = g.type === 'point' ? 0 : 1; i < line.length; i += 1) {
        const a = line[g.type === 'point' ? i : i - 1];
        const b = line[i];
        if (a == null || b == null) continue;
        const far = distanceToSegment({ x: p.x, z: p.y }, { x: a.x, z: a.y }, { x: b.x, z: b.y });
        // A layer turned off draws nothing to click.
        if (far > reachPx || (best != null && far >= best.far)) continue;
        if (api.screenBoxOf([id]) != null) best = { id, far };
      }
    }
    return best?.id ?? null;
  };

  /**
   * The selected point item (a sign, a post) whose drawn outline holds the pointer: the outline is
   * larger than the item, and a drag from anywhere in it moves the item.
   */
  const selectedPointAt = (at: ClientPoint): string | null => {
    if (api == null) return null;
    const p = canvasPoint(at);
    const held = chosen.find((id) => {
      const item = items[id];
      if (item?.type !== 'element' || item.element.geometry.type !== 'point') return false;
      const outline = outlineOf(item.element).map((q) => api.toScreen(q));
      return (
        outline.every((q) => q != null) &&
        inside(
          { x: p.x, z: p.y },
          outline.map((q) => ({ x: q.x, z: q.y })),
        )
      );
    });
    return held ?? null;
  };

  const itemAt = (at: ClientPoint, reachPx = THIN_REACH_PX): string | null => {
    const direct = directItemAt(at);
    const item = direct == null ? undefined : items[direct];
    // Another sign, post or piece of equipment inside the outline is what was meant.
    const small =
      item?.type === 'equipment' ||
      (item?.type === 'element' && item.element.geometry.type === 'point');
    const held = small ? null : selectedPointAt(at);
    if (held != null) return held;
    // Over the ground or an area a thin thing beside the pointer is what was meant.
    const ground = direct == null || (item?.type === 'element' && movesByHandle(item.element));
    return ground ? (thinAt(at, reachPx) ?? direct) : direct;
  };

  const directItemAt = (at: ClientPoint): string | null => {
    if (api == null) return null;
    const id = itemIdOf(api.pickAt(at));
    if (id == null || items[id] != null) return id;
    // A new site type places a station with units as one item: its unit chargers pick it.
    const station = id.startsWith('eq:station:') ? stationIdOfViewId(id) : id;
    return items[station] != null ? station : null;
  };

  /** Adds the item's unit (its group, a charger's spaces) to `prev`, or takes it away. */
  const toggled = (prev: readonly string[], unit: readonly string[]): string[] =>
    unit.every((x) => prev.includes(x))
      ? prev.filter((x) => !unit.includes(x))
      : [...prev.filter((x) => !unit.includes(x)), ...unit];

  /** The items `ids` name, as they are now. */
  const itemsWith = (ids: readonly string[]): Record<string, FloorItem> =>
    Object.fromEntries(ids.flatMap((id) => (items[id] ? [[id, items[id]]] : [])));

  /** Begins the move of `ids` from `start`; a press on a text ends here. */
  const startMove = (ids: readonly string[], lead: string, start: FloorPoint, copy: boolean) => {
    textPress.current = null;
    gesture.current = { kind: 'move', ids: [...ids], lead, start, originals: itemsWith(ids), copy };
  };

  const onPointerDownCapture = (e: React.PointerEvent<HTMLElement>) => {
    downAt.current = null;
    // Before `onTextDown`: a press on a text that went away without a release is over.
    textPress.current = null;
    if (e.button !== 0 || api == null || floor == null) return;
    const target = e.target as HTMLElement;
    // Pan: a label covers the canvas. A drag from it moves the view, a click still opens it.
    if (panDrag && target.closest('button[data-canvas-part]') != null) onTextDown(e);
    if (target.closest('[data-designer-ui]') != null || target.tagName !== 'CANVAS') return;
    const known = itemAt(e, e.pointerType === 'touch' ? THIN_REACH_TOUCH_PX : THIN_REACH_PX);
    downAt.current = {
      x: e.clientX,
      y: e.clientY,
      id: known,
      shift: e.shiftKey,
      slop: slopOf(e),
      before: selection,
    };
    stopLongPress();
    if (e.pointerType === 'touch' && known != null && !fixedEquipment(known)) {
      // A finger held still on an item: what Shift+click does, from the selection before the press.
      const before = chosen;
      const unit = expand([known]);
      longPress.current = window.setTimeout(() => {
        longPress.current = null;
        if (downAt.current == null) return;
        downAt.current = null;
        if (gesture.current != null) endGesture();
        setSelection(toggled(before, unit));
        if (typeof navigator.vibrate === 'function') navigator.vibrate(LONG_PRESS_VIBRATE_MS);
      }, LONG_PRESS_MS);
    }
    // Keys (Delete, the arrows, R) go to the stage the canvas sits in, also after a press we keep.
    target.closest<HTMLElement>('[role="application"]')?.focus({ preventScroll: true });
    const hold = () => {
      e.stopPropagation();
      e.preventDefault();
      setCursor(gesture.current?.kind === 'box' ? 'crosshair' : 'grabbing');
      api.holdCamera(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const pressed = known != null ? items[known] : undefined;
    const onGround =
      pressed == null || (pressed.type === 'element' && movesByHandle(pressed.element));
    // Shift+drag on the ground or an area of the plan view draws a selection box.
    if ((boxTool || (boxSelect && e.shiftKey)) && onGround) {
      const at = canvasPoint(e);
      gesture.current = { kind: 'box', from: at, to: at };
      hold();
      return;
    }
    // Shift+click adds or takes away; it never drags.
    if (known == null || e.shiftKey) return;
    // Pan: the camera keeps the drag, and a press that does not travel selects on its release.
    if (panDrag) return;
    // A press on a movable element or equipment selects it and a drag moves it at
    // once; on the ground, paving, areas and stations the camera keeps the drag
    // (a click there still selects an area, which then moves by its handle).
    const start = api.groundAt(e);
    const original = items[known];
    if (start == null || original == null) return;
    if (fixedEquipment(known)) return;
    const groupPress = chosen.length > 1 && chosen.includes(known);
    // A press on one of several selected items moves them all; on a grouped item, its group.
    const ids = groupPress ? chosen : expand([known]);
    if (original.type === 'element' && movesByHandle(original.element) && ids.length === 1) return;
    if (!groupPress) setSelection(ids);
    // Locked items select but never move: the camera keeps the drag.
    if (ids.some((id) => locked.has(id))) return;
    // A charger's space leads: it is what lines up with the grid and the other spaces.
    const lead =
      original.type === 'equipment' ? (ids.find((id) => isSpaceItem(items[id])) ?? known) : known;
    startMove(ids, lead, start, e.altKey);
    hold();
  };

  /** The selection turned about its middle toward the pointer (one undo step on release). */
  const turnPreview = (g: Extract<Gesture, { kind: 'turn' }>, p: FloorPoint) => {
    const raw = degOf(g.pivot, p) - g.fromDeg;
    const deg = Math.round(raw / stepDeg) * stepDeg;
    const turned = keepBatteryAngles(
      applyCommit(
        g.originals,
        { type: 'rotate', ids: g.ids, center: g.pivot, deltaDeg: deg },
        locked,
      ),
      g.originals,
    );
    return Object.fromEntries(g.ids.flatMap((id) => (turned[id] ? [[id, turned[id]]] : [])));
  };

  const previewOf = (g: Exclude<Gesture, { kind: 'box' }>, p: FloorPoint) =>
    g.kind === 'move'
      ? movePreview(g, p)
      : g.kind === 'turn'
        ? turnPreview(g, p)
        : handlePreview(g, p);

  /** The move handle in the middle of a selection of several, or its turn handle above it. */
  const onSelectionHandleDown = (kind: 'move' | 'turn', e: React.PointerEvent) => {
    textPress.current = null;
    if (api == null || chosen.length < 2 || chosen.some((id) => locked.has(id))) return;
    const start = api.groundAt(e);
    const b = boundsOf(chosen.flatMap((id) => (items[id] ? [outlineOfItem(items[id])] : [])));
    if (start == null || b == null) return;
    if (kind === 'move') {
      startMove(chosen, chosen[0] ?? '', start, false);
    } else {
      const pivot = boundsMiddle(b);
      gesture.current = {
        kind: 'turn',
        ids: [...chosen],
        pivot,
        fromDeg: degOf(pivot, start),
        originals: itemsWith(chosen),
      };
    }
    downAt.current = null;
    setCursor('grabbing');
    api.holdCamera(true);
    const stage = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-designer-stage]');
    stage?.setPointerCapture(e.pointerId);
  };

  const onHandleDown = (handle: Handle, e: React.PointerEvent) => {
    // A handle works with Pan too: this press is no drag of the view.
    textPress.current = null;
    if (api == null || selected == null) return;
    const original = items[selected];
    if (original == null) return;
    gesture.current = { kind: 'handle', itemId: selected, handle, original };
    setCursor('grabbing');
    api.holdCamera(true);
    const stage = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-designer-stage]');
    stage?.setPointerCapture(e.pointerId);
  };

  const onTextDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    textPress.current = { clientX: e.clientX, clientY: e.clientY, slop: slopOf(e) };
  };

  /** Starts the move of the selection pressed at its text (with Pan, of the view), once the press travels. */
  const dragFromText = (e: React.PointerEvent<HTMLElement>) => {
    const press = textPress.current;
    if (press == null) return;
    if (e.buttons === 0) {
      textPress.current = null;
      return;
    }
    if (Math.hypot(e.clientX - press.clientX, e.clientY - press.clientY) <= press.slop) return;
    textPress.current = null;
    if (panDrag) {
      // The text covers the canvas: the camera takes the press over from where it began.
      e.currentTarget.querySelector('canvas')?.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          isPrimary: false,
          button: 0,
          buttons: 1,
          clientX: press.clientX,
          clientY: press.clientY,
          bubbles: true,
          cancelable: true,
        }),
      );
      return;
    }
    const start = api?.groundAt(press);
    if (api == null || start == null || selected == null) return;
    if (heldInPlace(chosen)) return;
    startMove(chosen, selected, start, e.altKey);
    setCursor('grabbing');
    api.holdCamera(true);
    // The stage keeps the pointer: the text goes away while the item moves.
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    dragFromText(e);
    const down = downAt.current;
    if (
      longPress.current != null &&
      down != null &&
      Math.hypot(e.clientX - down.x, e.clientY - down.y) > down.slop
    ) {
      stopLongPress();
    }
    const g = gesture.current;
    if (g == null && api != null && e.buttons === 0) {
      // One pick a frame at most; the scene's own hover labels over a model count as the canvas.
      if ((e.target as HTMLElement).closest('[data-designer-ui]') != null) {
        setCursor('');
        return;
      }
      const at = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
      if (hoverFrame.current != null) cancelAnimationFrame(hoverFrame.current);
      hoverFrame.current = requestAnimationFrame(() => {
        hoverFrame.current = null;
        hoverAt(at);
      });
      return;
    }
    if (g == null || api == null) return;
    if (g.kind === 'box') {
      g.to = canvasPoint(e);
      setBox({ x0: g.from.x, y0: g.from.y, x1: g.to.x, y1: g.to.y });
      return;
    }
    const p = api.groundAt(e);
    if (p == null) return;
    setPreview(previewOf(g, p));
  };

  /**
   * The items whose middle lies inside a box on the canvas; an area (paving, a
   * yard, an island) only when its whole outline does, so a box drawn on the
   * paving never picks the paving.
   */
  const itemsInBox = (b: SelectBox): string[] => {
    if (api == null) return [];
    const left = Math.min(b.x0, b.x1);
    const right = Math.max(b.x0, b.x1);
    const top = Math.min(b.y0, b.y1);
    const bottom = Math.max(b.y0, b.y1);
    return Object.entries(items)
      .filter(([id]) => !singleOnly(id))
      .filter(([, item]) => {
        const within = (p: FloorPoint) => {
          const s = api.toScreen(p);
          return s != null && s.x >= left && s.x <= right && s.y >= top && s.y <= bottom;
        };
        const outline = outlineOfItem(item);
        if (item.type === 'element' && movesByHandle(item.element)) return outline.every(within);
        const b = boundsOf([outline]);
        return b != null && within(boundsMiddle(b));
      })
      .map(([id]) => id);
  };

  /**
   * The browser took the press, or a second finger made it a pinch of the view
   * (`useTwoFingers`): the press and its drag are taken back, the selection too.
   */
  const onPointerCancel = () => {
    stopLongPress();
    textPress.current = null;
    const before = downAt.current?.before;
    if (before != null) setSelection(before);
    downAt.current = null;
    if (gesture.current != null) endGesture();
  };

  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    stopLongPress();
    textPress.current = null;
    const g = gesture.current;
    if (g != null) {
      if (g.kind === 'box') {
        const to = canvasPoint(e);
        endGesture(e);
        // A box too small to drag is a Shift+click: it adds or takes away what is under it.
        if (Math.hypot(to.x - g.from.x, to.y - g.from.y) > slopOf(e)) {
          const found = expand(itemsInBox({ x0: g.from.x, y0: g.from.y, x1: to.x, y1: to.y }));
          setSelection((prev) => [...prev.filter((id) => !found.includes(id)), ...found]);
          downAt.current = null;
          return;
        }
      } else {
        const down = downAt.current;
        // A press that never travelled is a click: it selects, it does not snap the item.
        if (
          g.kind === 'move' &&
          down != null &&
          Math.hypot(e.clientX - down.x, e.clientY - down.y) <= down.slop
        ) {
          endGesture(e);
          downAt.current = null;
          return;
        }
        const p = api?.groundAt(e);
        const done = p == null ? null : previewOf(g, p);
        endGesture(e);
        if (done == null) return;
        const before = g.kind === 'handle' ? { [g.itemId]: g.original } : g.originals;
        if (JSON.stringify(done) === JSON.stringify(before)) return;
        if (g.kind === 'move' && g.copy) putCopies(done);
        else putItems(done);
        return;
      }
    }
    const down = downAt.current;
    downAt.current = null;
    if (down == null || Math.hypot(e.clientX - down.x, e.clientY - down.y) > down.slop) return;
    const id = down.id;
    if (id != null && fixedEquipment(id)) return;
    const unit = id == null ? [] : expand([id]);
    if (down.shift) {
      if (id != null) setSelection((prev) => toggled(prev, unit));
      return;
    }
    setSelection(unit);
  };

  const overlay = useMemo((): OverlayShape | null => {
    if (ghost != null) {
      return {
        outline: outlineOf(ghost),
        closed: outlineClosed(ghost),
        handles: [],
        measures: measuresOf(ghost),
        texts: [],
        ghost: true,
      };
    }
    if (chosen.length !== 1 || selected == null) return null;
    const moving = preview?.[selected];
    const item = moving ?? current;
    if (item == null) return null;
    if (item.type === 'element') {
      return {
        outline: outlineOf(item.element),
        closed: outlineClosed(item.element),
        handles: moving != null || locked.has(selected) ? [] : handlesOf(item.element),
        measures: measuresOf(item.element),
        texts: textsOf(item.element, standardSign),
        ghost: moving != null,
      };
    }
    const q = item.equipment;
    // A transformer and a solar canopy turn; a battery cabinet moves only (it has no turn).
    const turnable = q.kind === 'solar_canopy' || q.kind === 'transformer';
    return {
      outline: outlineOfItem(item),
      closed: true,
      handles:
        moving != null || !turnable || locked.has(selected)
          ? []
          : [{ id: 'turn', kind: 'turn', at: { x: q.at.x, z: q.at.z - EQUIPMENT_BOX_M } }],
      measures: turnable
        ? [
            {
              id: 'angle',
              at: { x: q.at.x, z: q.at.z + EQUIPMENT_BOX_M },
              value: q.angleDeg,
              unit: 'deg',
              range: measureRange('angle'),
            },
          ]
        : [],
      texts: [],
      ghost: moving != null,
    };
  }, [ghost, preview, current, chosen, selected, outlineOfItem, locked, standardSign]);

  const view = useMemo((): SelectionView | null => {
    if (ghost != null || chosen.length === 0) return null;
    const placed: Record<string, FloorItem> = { ...items, ...(preview ?? {}) };
    const ids = preview != null ? Object.keys(preview) : chosen;
    const outlines = ids.flatMap((id) => {
      const item = placed[id];
      if (item == null) return [];
      const closed = item.type === 'equipment' || outlineClosed(item.element);
      return [{ id, outline: outlineOfItem(item), closed }];
    });
    const bounds = boundsOf(outlines.map((o) => o.outline));
    // Gaps run from what is drawn: a charger's outline is only an approximate box.
    const drawn = outlines.filter((o) => placed[o.id]?.type === 'element');
    const gapBounds = drawn.length > 0 ? boundsOf(drawn.map((o) => o.outline)) : null;
    if (bounds == null) return null;
    const taken = new Set(ids);
    const others = Object.entries(placed)
      .filter(([id, item]) => {
        if (taken.has(id)) return false;
        if (item.type === 'equipment') return !item.equipment.readOnly;
        return !NOT_NEIGHBOURS.has(item.element.kind);
      })
      .slice(0, MAX_NEIGHBOURS)
      .flatMap(([, item]) => {
        const b = boundsOf([outlineOfItem(item)]);
        return b == null
          ? []
          : [{ bounds: b, kind: item.type === 'element' ? item.element.kind : null }];
      });
    // The stall depth runs along the space's own z: a drive aisle lies across it.
    const space = ids
      .map((id) => placed[id])
      .find((item) => item?.type === 'element' && isSpaceKind(item.element.kind));
    const depthAlongZ =
      space?.type === 'element' && space.element.geometry.type === 'rect'
        ? Math.abs(Math.cos((space.element.geometry.angleDeg * Math.PI) / 180)) >= Math.SQRT1_2
        : true;
    const overlapping = overlappingIds(placed, ids, linked, chargers);
    return {
      outlines: ids.length > 1 ? outlines : [],
      overlaps: outlines.filter((o) => overlapping.has(o.id)),
      gaps: neighbourGaps(gapBounds ?? bounds, others).map((g) => ({
        ...g,
        narrowAisle:
          space != null &&
          (g.side === 'front' || g.side === 'back') === depthAlongZ &&
          narrowAisle(g, true, dims.laneWidthM),
      })),
      aisleM: dims.laneWidthM,
      bounds,
      moving: preview != null,
    };
  }, [ghost, chosen, items, preview, linked, chargers, outlineOfItem, dims.laneWidthM]);

  /** Applies a change to the movable items of the selection as one undo step. */
  const changeSelection = (
    change: (from: Record<string, FloorItem>, ids: string[]) => Record<string, FloorItem>,
  ) => {
    if (floor == null || chosen.length === 0) return;
    // A locked item keeps the whole selection where it is (a charger never leaves its spaces).
    if (heldInPlace(chosen)) return;
    const ids = chosen;
    const next = change(items, ids);
    const changed = Object.fromEntries(
      ids.flatMap((id) => (next[id] != null && next[id] !== items[id] ? [[id, next[id]]] : [])),
    );
    if (Object.keys(changed).length > 0) putItems(changed);
  };

  const moveSelected = (from: Record<string, FloorItem>, ids: string[], dx: number, dz: number) =>
    applyCommit(from, { type: 'move', ids, ...onGrass(from, ids, { dx, dz }) }, locked);

  const nudgeSelected = (dx: number, dz: number) => {
    changeSelection((from, ids) => {
      const moved = moveSelected(from, ids, dx, dz);
      const [id] = ids;
      const was = id == null ? undefined : from[id];
      const now = id == null ? undefined : moved[id];
      if (ids.length !== 1 || id == null || was?.type !== 'element' || now?.type !== 'element') {
        return moved;
      }
      // Only on the way in: on the wall the keys move it freely, also off the wall again.
      const skip = new Set(ids);
      if (wallNear(was.element, skip) != null) return moved;
      return { ...moved, [id]: { type: 'element', element: onWall(now.element, skip) } };
    });
  };

  const turnSelected = (deg: number) => {
    if (refusals.turn != null) {
      notify(refusals.turn);
      return;
    }
    changeSelection((from, ids) => {
      const b = boundsOf(ids.flatMap((id) => (from[id] ? [outlineOfItem(from[id])] : [])));
      if (b == null) return from;
      const turned = applyCommit(
        from,
        { type: 'rotate', ids, center: boundsMiddle(b), deltaDeg: deg },
        locked,
      );
      return keepBatteryAngles(turned, from);
    });
  };

  /** The selected walls, floors and structures (the ones with a material). */
  const surfaceIds = chosen.filter((id) => {
    const it = items[id];
    return it?.type === 'element' && SURFACE_KINDS.has(it.element.kind);
  });
  const firstSurface = surfaceIds[0] != null ? items[surfaceIds[0]] : undefined;
  const surfaceLook =
    firstSurface?.type === 'element' ? firstSurface.element.appearance : undefined;

  /** Gives every selected surface the look, in one undo step (undefined: its own look). */
  const setSurfaceLook = (look: Appearance | undefined) => {
    changeSelection((from, ids) => {
      const out = { ...from };
      for (const id of ids) {
        const it = from[id];
        if (it?.type !== 'element' || !SURFACE_KINDS.has(it.element.kind)) continue;
        const element: DesignElement = { ...it.element };
        if (look == null) delete element.appearance;
        else element.appearance = look;
        out[id] = { type: 'element', element };
      }
      return out;
    });
  };

  const mirrorSelected = () => {
    changeSelection((from, ids) => mirroredItems(from, ids, locked));
  };

  /** The items with a charger and the spaces of its EVSEs, which belong to the station. */
  const pieces = useMemo(() => new Set(floor == null ? [] : chargerPieces(floor).flat()), [floor]);
  const managedIn = (ids: readonly string[]): 'managedStations' | 'managedPower' =>
    ids.some((id) => pieces.has(id)) ? 'managedStations' : 'managedPower';
  /** What a person drew among the selection: it can be copied and deleted. */
  const drawnIds = chosen.filter((id) => items[id]?.type === 'element' && !pieces.has(id));
  const [only] = chosen;
  const onlyItem = chosen.length === 1 && only != null ? items[only] : undefined;
  const refusals: Refusals = {
    // A battery cabinet and a panel have no turn (`keepBatteryAngles`).
    turn:
      onlyItem?.type !== 'equipment'
        ? null
        : onlyItem.equipment.kind === 'battery' || onlyItem.equipment.kind === 'panel'
          ? 'noTurn'
          : only != null && rowCanopies.has(only)
            ? 'rowCanopy'
            : null,
    copy: chosen.length === 0 || drawnIds.length > 0 ? null : managedIn(chosen),
    remove:
      chosen.length === 0 || drawnIds.some((id) => !locked.has(id))
        ? null
        : drawnIds.length > 0
          ? 'pinned'
          : managedIn(chosen),
  };

  const duplicateSelected = () => {
    const elements = drawnIds;
    if (elements.length === 0) {
      if (refusals.copy != null) notify(refusals.copy);
      return;
    }
    const b = boundsOf(elements.map((id) => outlineOfItem(items[id] as FloorItem)));
    if (b == null) return;
    // The copy lands right beside the original, so a duplicated space or row
    // continues it: on the first side that is free, else on the right.
    const w = b.maxX - b.minX;
    const d = b.maxZ - b.minZ;
    const sides = [
      { dx: w, dz: 0 },
      { dx: -w, dz: 0 },
      { dx: 0, dz: d },
      { dx: 0, dz: -d },
    ];
    const copyAt = (s: { dx: number; dz: number }) => {
      const moved = applyCommit(items, { type: 'move', ids: elements, ...s }, locked);
      return Object.fromEntries(elements.flatMap((id) => (moved[id] ? [[id, moved[id]]] : [])));
    };
    const free = sides.find((s) => {
      const copy = copyAt(s);
      const keyed = Object.fromEntries(
        Object.entries(copy).map(([id, item]) => [`copy:${id}`, item]),
      );
      return (
        overlappingIds({ ...items, ...keyed }, Object.keys(keyed), undefined, chargers).size === 0
      );
    });
    putCopies(copyAt(free ?? { dx: w, dz: 0 }));
  };

  const onGap = (gap: Gap, valueM: number) => {
    if (valueM < 0) return;
    const m = moveForGap(gap, valueM);
    changeSelection((from, ids) => moveSelected(from, ids, m.dx, m.dz));
  };

  const onMeasure = (id: string, value: number) => {
    if (selected == null || current == null) return;
    if (heldInPlace([selected])) return;
    if (current.type === 'equipment') {
      if (id === 'angle') {
        putItems({
          [selected]: {
            type: 'equipment',
            equipment: { ...current.equipment, angleDeg: normalizeDeg(value) },
          },
        });
      }
      return;
    }
    const next = withMeasure(current.element, id, value);
    if (next != null) putItems({ [selected]: { type: 'element', element: next } });
  };

  const onText = (id: TextField['id'], value: string) => {
    if (selected == null || current?.type !== 'element') return;
    const next = withText(current.element, id, value, standardSign);
    if (next != null) putItems({ [selected]: { type: 'element', element: next } });
  };

  const ghostAt = (tile: PaletteTile | null, at: ClientPoint | null) => {
    const p = tile != null && at != null ? api?.groundAt(at) : null;
    setGhost(
      tile != null && p != null
        ? onWall(
            paletteElement(tile, snapPoint(p), 'ghost', labelText, wallSignText, dims),
            new Set(),
          )
        : null,
    );
  };

  const place = (tile: PaletteTile, at: ClientPoint | null) => {
    setGhost(null);
    if (floor == null || api == null) return;
    const point = at ?? canvasMiddle();
    const p = point != null ? api.groundAt(point) : null;
    if (p == null) return;
    const taken = new Set(floor.elements.map((e) => e.id));
    const id = newIdOn(taken, tile.kind, floor.elements.length);
    const element = onWall(
      paletteElement(tile, snapPoint(p), id, labelText, wallSignText, dims),
      new Set(),
    );
    commitFloor({ ...floor, elements: [...floor.elements, element] });
    setSelection([`el:${id}`]);
  };

  const deleteSelected = () => {
    if (floor == null || chosen.length === 0) return;
    if (refusals.remove != null) {
      notify(refusals.remove);
      return;
    }
    const gone = chosen.filter(
      (id) => items[id]?.type === 'element' && !evseSpaces.has(id) && !locked.has(id),
    );
    const kept = chosen.filter((id) => !gone.includes(id));
    if (kept.some((id) => pinned.has(id))) notify('pinned');
    else if (kept.some((id) => evseSpaces.has(id))) notify('spaceHoldsEvse');
    else if (kept.length > 0) notify(managedIn(kept));
    if (gone.length === 0) return;
    const next = Object.fromEntries(Object.entries(items).filter(([id]) => !gone.includes(id)));
    const groups = (floor.groups ?? [])
      .map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => !gone.includes(id)) }))
      .filter((g) => g.itemIds.length >= 2);
    commitFloor({
      ...withItems(floor, next),
      groups: groups.length > 0 ? groups : undefined,
    });
    setSelection(kept);
  };

  /** Joins the selection into one group (taken out of any group it was in). */
  const groupSelected = () => {
    if (floor == null || chosen.length < 2) return;
    const taken = new Set((floor.groups ?? []).map((g) => g.id));
    let n = taken.size + 1;
    while (taken.has(`group-${String(n)}`)) n++;
    const rest = (floor.groups ?? [])
      .map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => !chosen.includes(id)) }))
      .filter((g) => g.itemIds.length >= 2);
    commitFloor({
      ...floor,
      groups: [...rest, { id: `group-${String(n)}`, itemIds: [...chosen] }],
    });
  };

  /** Splits every group the selection touches. */
  const ungroupSelected = () => {
    if (floor == null) return;
    const groups = (floor.groups ?? []).filter((g) => !g.itemIds.some((id) => chosen.includes(id)));
    commitFloor({ ...floor, groups: groups.length > 0 ? groups : undefined });
  };

  /** Locks the selection in place, or unlocks it. */
  const pinSelected = (on: boolean) => {
    pinIds(chosen, on);
  };

  const pinIds = (ids: readonly string[], on: boolean) => {
    if (floor == null || ids.length === 0) return;
    const next = new Set(floor.pinned ?? []);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    commitFloor({ ...floor, pinned: next.size > 0 ? [...next] : undefined });
  };

  const frameOfItems = (ids: readonly string[]): ItemFrame | null => {
    const b = boundsOf(ids.flatMap((id) => (items[id] ? [outlineOfItem(items[id])] : [])));
    if (b == null) return null;
    return { ids, at: boundsMiddle(b), sizeM: Math.max(b.maxX - b.minX, b.maxZ - b.minZ) };
  };
  const frameOfSelection = () => frameOfItems(chosen);
  const frameOf = (id: string) => frameOfItems([id]);

  return {
    selected,
    selection: chosen,
    select,
    overlay,
    view,
    preview,
    box,
    containerHandlers: {
      onPointerDownCapture,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
    onHandleDown,
    onMeasure,
    onText,
    onTextDown,
    onGap,
    ghostAt,
    place,
    deleteSelected,
    duplicateSelected,
    refusals,
    turnSelected,
    mirrorSelected,
    hasSurface: surfaceIds.length > 0,
    surfaceLook,
    setSurfaceLook,
    nudgeSelected,
    frameOf,
    itemAt,
    selectIds: (ids) => {
      setSelection(expand(ids));
    },
    selectAll: () => {
      setSelection(Object.keys(items).filter((id) => !singleOnly(id)));
    },
    pinIds,
    frameOfSelection,
    selectionHandles: chosen.length > 1 && !chosen.some((id) => locked.has(id)),
    onSelectionHandleDown,
    grouped: chosen.some((id) => floor?.groups?.some((g) => g.itemIds.includes(id)) === true),
    pinnedAll: chosen.length > 0 && chosen.every((id) => pinned.has(id)),
    groupSelected,
    ungroupSelected,
    pinSelected,
    cancel: () => {
      if (gesture.current != null) {
        endGesture();
        return true;
      }
      if (chosen.length > 0) {
        setSelection([]);
        return true;
      }
      return false;
    },
    gestureRunning: preview != null || box != null,
  };
}
