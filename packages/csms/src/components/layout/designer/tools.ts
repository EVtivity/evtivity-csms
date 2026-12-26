// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one gesture state of the site layout designer, shared by the 3D editor
// and the Plan view: a pure reducer. Pointer moves only update the gesture
// (the preview); the change comes out once, as the `commit` of the action
// that ends the gesture, and a gesture that changes nothing commits nothing.

import {
  KINDS,
  type ElementKind,
  type Point,
  type PixelPoint,
} from '@evtivity/lib/site-layout-design';

export type ToolId = ElementKind | 'select' | 'row' | 'calibrate_scale' | 'calibrate_fit';

export type Gesture =
  | { type: 'idle' }
  | { type: 'drawing'; kind: ElementKind; points: Point[]; preview: Point }
  | { type: 'dragging'; ids: string[]; start: Point; current: Point }
  | { type: 'handle-drag'; id: string; handle: number; start: Point; current: Point }
  | { type: 'rotating'; ids: string[]; center: Point; startDeg: number; currentDeg: number }
  | {
      type: 'calibrating';
      mode: 'scale' | 'fit';
      imagePoints: PixelPoint[];
      sitePoints: Point[];
    }
  | { type: 'box-select'; start: Point; current: Point };

export interface EditorState {
  floorId: string;
  tool: ToolId | null;
  selection: string[];
  /** Stations, units and EVSEs: read-only in the editor. */
  locked: ReadonlySet<string>;
  gesture: Gesture;
}

export type Commit =
  | { type: 'move'; ids: string[]; dx: number; dz: number }
  | { type: 'handle'; id: string; handle: number; to: Point }
  | { type: 'rotate'; ids: string[]; center: Point; deltaDeg: number }
  | { type: 'draw'; kind: ElementKind; points: Point[] }
  | { type: 'box-select'; min: Point; max: Point }
  | { type: 'calibrate'; mode: 'scale' | 'fit'; imagePoints: PixelPoint[]; sitePoints: Point[] };

export type Action =
  | { type: 'arm'; tool: ToolId }
  | { type: 'disarm' }
  | { type: 'select'; ids: string[] }
  | { type: 'set-locked'; ids: Iterable<string> }
  | { type: 'switch-floor'; floorId: string }
  | { type: 'begin-draw'; kind: ElementKind; at: Point }
  | { type: 'add-point'; at: Point }
  | { type: 'begin-drag'; ids: string[]; at: Point }
  | { type: 'begin-handle'; id: string; handle: number; at: Point }
  | { type: 'begin-rotate'; ids: string[]; center: Point; deg: number }
  | { type: 'begin-box'; at: Point }
  | { type: 'calibration-image-point'; at: PixelPoint }
  | { type: 'calibration-site-point'; at: Point }
  | { type: 'update'; at: Point }
  | { type: 'update-angle'; deg: number }
  | { type: 'end' }
  | { type: 'cancel' };

export interface Reduced {
  state: EditorState;
  commit: Commit | null;
  /** Why the action changed nothing (a locked item, no gesture to continue). */
  refused?: 'locked' | 'no-gesture';
}

/** Points a finished drawing of each geometry needs. */
export const MIN_DRAW_POINTS = { rect: 2, polygon: 3, polyline: 2, point: 1 } as const;
/** Image and floor points a calibration needs: scale needs two image points, fit two of each. */
const CALIBRATION_POINTS = { scale: { image: 2, site: 0 }, fit: { image: 2, site: 2 } } as const;

const IDLE: Gesture = { type: 'idle' };

export function initialEditorState(floorId: string): EditorState {
  return { floorId, tool: null, selection: [], locked: new Set(), gesture: IDLE };
}

const same = (a: Point, b: Point): boolean => a.x === b.x && a.z === b.z;

function result(state: EditorState, commit: Commit | null = null): Reduced {
  return { state, commit };
}

/** The commit of a finished gesture; null when it changes nothing or is incomplete. */
function commitOf(g: Gesture): Commit | null {
  switch (g.type) {
    case 'idle':
      return null;
    case 'drawing':
      return g.points.length >= MIN_DRAW_POINTS[KINDS[g.kind].geometry]
        ? { type: 'draw', kind: g.kind, points: g.points }
        : null;
    case 'dragging': {
      const dx = g.current.x - g.start.x;
      const dz = g.current.z - g.start.z;
      return dx === 0 && dz === 0 ? null : { type: 'move', ids: g.ids, dx, dz };
    }
    case 'handle-drag':
      return same(g.start, g.current)
        ? null
        : { type: 'handle', id: g.id, handle: g.handle, to: g.current };
    case 'rotating': {
      const deltaDeg = g.currentDeg - g.startDeg;
      return deltaDeg === 0 ? null : { type: 'rotate', ids: g.ids, center: g.center, deltaDeg };
    }
    case 'box-select':
      return {
        type: 'box-select',
        min: { x: Math.min(g.start.x, g.current.x), z: Math.min(g.start.z, g.current.z) },
        max: { x: Math.max(g.start.x, g.current.x), z: Math.max(g.start.z, g.current.z) },
      };
    case 'calibrating': {
      const need = CALIBRATION_POINTS[g.mode];
      return g.imagePoints.length >= need.image && g.sitePoints.length >= need.site
        ? { type: 'calibrate', mode: g.mode, imagePoints: g.imagePoints, sitePoints: g.sitePoints }
        : null;
    }
  }
}

/** The editor reducer. */
export function reduceEditor(state: EditorState, action: Action): Reduced {
  const g = state.gesture;
  const lockedAny = (ids: readonly string[]): boolean => ids.some((id) => state.locked.has(id));
  switch (action.type) {
    case 'arm': {
      const calibrate: Gesture =
        action.tool === 'calibrate_scale' || action.tool === 'calibrate_fit'
          ? {
              type: 'calibrating',
              mode: action.tool === 'calibrate_scale' ? 'scale' : 'fit',
              imagePoints: [],
              sitePoints: [],
            }
          : IDLE;
      return result({ ...state, tool: action.tool, gesture: calibrate });
    }
    case 'disarm':
      return result({ ...state, tool: null, gesture: IDLE });
    case 'select':
      return result({ ...state, selection: [...new Set(action.ids)] });
    case 'set-locked':
      return result({ ...state, locked: new Set(action.ids) });
    case 'switch-floor':
      return result({ ...initialEditorState(action.floorId), locked: state.locked });
    case 'begin-draw':
      return result({
        ...state,
        gesture: { type: 'drawing', kind: action.kind, points: [action.at], preview: action.at },
      });
    case 'add-point':
      if (g.type !== 'drawing') return { ...result(state), refused: 'no-gesture' };
      return result({
        ...state,
        gesture: { ...g, points: [...g.points, action.at], preview: action.at },
      });
    case 'begin-drag':
      if (action.ids.length === 0) return { ...result(state), refused: 'no-gesture' };
      if (lockedAny(action.ids)) return { ...result(state), refused: 'locked' };
      return result({
        ...state,
        gesture: { type: 'dragging', ids: action.ids, start: action.at, current: action.at },
      });
    case 'begin-handle':
      if (state.locked.has(action.id)) return { ...result(state), refused: 'locked' };
      return result({
        ...state,
        gesture: {
          type: 'handle-drag',
          id: action.id,
          handle: action.handle,
          start: action.at,
          current: action.at,
        },
      });
    case 'begin-rotate':
      if (action.ids.length === 0) return { ...result(state), refused: 'no-gesture' };
      if (lockedAny(action.ids)) return { ...result(state), refused: 'locked' };
      return result({
        ...state,
        gesture: {
          type: 'rotating',
          ids: action.ids,
          center: action.center,
          startDeg: action.deg,
          currentDeg: action.deg,
        },
      });
    case 'begin-box':
      return result({
        ...state,
        gesture: { type: 'box-select', start: action.at, current: action.at },
      });
    case 'calibration-image-point':
    case 'calibration-site-point': {
      if (g.type !== 'calibrating') return { ...result(state), refused: 'no-gesture' };
      const need = CALIBRATION_POINTS[g.mode];
      if (action.type === 'calibration-site-point' && need.site === 0) {
        return { ...result(state), refused: 'no-gesture' };
      }
      const next =
        action.type === 'calibration-image-point'
          ? { ...g, imagePoints: [...g.imagePoints, action.at].slice(-need.image) }
          : { ...g, sitePoints: [...g.sitePoints, action.at].slice(-need.site) };
      return result({ ...state, gesture: next });
    }
    case 'update':
      switch (g.type) {
        case 'drawing':
          return result({ ...state, gesture: { ...g, preview: action.at } });
        case 'dragging':
        case 'handle-drag':
        case 'box-select':
          return result({ ...state, gesture: { ...g, current: action.at } });
        default:
          return { ...result(state), refused: 'no-gesture' };
      }
    case 'update-angle':
      if (g.type !== 'rotating') return { ...result(state), refused: 'no-gesture' };
      return result({ ...state, gesture: { ...g, currentDeg: action.deg } });
    case 'end': {
      if (g.type === 'idle') return { ...result(state), refused: 'no-gesture' };
      const commit = commitOf(g);
      // A calibration stays armed until both of its points sets are complete.
      if (g.type === 'calibrating' && commit == null) return result(state);
      const after: EditorState = { ...state, gesture: IDLE };
      if (commit?.type === 'calibrate') after.tool = null;
      return result(after, commit);
    }
    case 'cancel':
      return result({
        ...state,
        gesture: g.type === 'calibrating' ? { ...g, imagePoints: [], sitePoints: [] } : IDLE,
      });
  }
}
