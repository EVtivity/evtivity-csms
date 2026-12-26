// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Undo and redo of one floor's draft, shared by the 3D editor and the Plan
// view. A step is a patch (the changed items, null for removed) and its
// inverse; one gesture is one step, a gesture that changes nothing pushes no
// step, and typing in one field joins one step while the edits come within
// MERGE_WINDOW_MS of each other.

/** The items of one floor's draft by id (elements and placed equipment). */
export type Draft<T> = Readonly<Record<string, T>>;
export type Patch<T> = Readonly<Record<string, T | null>>;

export interface Step<T> {
  patch: Patch<T>;
  inverse: Patch<T>;
  selectionBefore: string[];
  selectionAfter: string[];
  /** Edits with the same key (one field of one item) join one step. */
  mergeKey?: string;
  /** When the step was last extended, in ms. */
  at: number;
}

export interface History<T> {
  past: Step<T>[];
  future: Step<T>[];
}

export const HISTORY_LIMIT = 50;
export const MERGE_WINDOW_MS = 800;

export function emptyHistory<T>(): History<T> {
  return { past: [], future: [] };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a == null || b == null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.hasOwn(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** The patch from `before` to `after` and its inverse; both empty when nothing changed. */
export function diffDrafts<T>(
  before: Draft<T>,
  after: Draft<T>,
): { patch: Patch<T>; inverse: Patch<T> } {
  const patch: Record<string, T | null> = {};
  const inverse: Record<string, T | null> = {};
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = Object.hasOwn(before, id) ? (before[id] as T) : null;
    const now = Object.hasOwn(after, id) ? (after[id] as T) : null;
    if (deepEqual(was, now)) continue;
    patch[id] = now;
    inverse[id] = was;
  }
  return { patch, inverse };
}

export function applyPatch<T>(draft: Draft<T>, patch: Patch<T>): Draft<T> {
  const out = new Map(Object.entries(draft));
  for (const [id, value] of Object.entries(patch)) {
    if (value == null) out.delete(id);
    else out.set(id, value);
  }
  return Object.fromEntries(out);
}

export interface RecordOptions {
  selectionBefore: string[];
  selectionAfter: string[];
  mergeKey?: string;
  at: number;
}

/**
 * The history after a change from `before` to `after`. No step for no change;
 * the same `mergeKey` within MERGE_WINDOW_MS of the last step extends it; a
 * new step clears the redo list; at most HISTORY_LIMIT steps.
 */
export function recordChange<T>(
  history: History<T>,
  before: Draft<T>,
  after: Draft<T>,
  options: RecordOptions,
): History<T> {
  const { patch, inverse } = diffDrafts(before, after);
  if (Object.keys(patch).length === 0) return history;
  const last = history.past[history.past.length - 1];
  if (
    last != null &&
    options.mergeKey != null &&
    last.mergeKey === options.mergeKey &&
    options.at - last.at <= MERGE_WINDOW_MS
  ) {
    const joined: Step<T> = {
      patch: { ...last.patch, ...patch },
      // The first inverse of each item wins: undo returns to before the first edit.
      inverse: { ...inverse, ...last.inverse },
      selectionBefore: last.selectionBefore,
      selectionAfter: options.selectionAfter,
      mergeKey: options.mergeKey,
      at: options.at,
    };
    return { past: [...history.past.slice(0, -1), joined], future: [] };
  }
  const step: Step<T> = {
    patch,
    inverse,
    selectionBefore: options.selectionBefore,
    selectionAfter: options.selectionAfter,
    at: options.at,
    ...(options.mergeKey != null ? { mergeKey: options.mergeKey } : {}),
  };
  return { past: [...history.past, step].slice(-HISTORY_LIMIT), future: [] };
}

export interface Restored<T> {
  history: History<T>;
  draft: Draft<T>;
  /** The step's selection, without the ids the restored draft no longer holds. */
  selection: string[];
}

const existing = <T>(ids: readonly string[], draft: Draft<T>): string[] =>
  ids.filter((id) => Object.hasOwn(draft, id));

export function undo<T>(history: History<T>, draft: Draft<T>): Restored<T> | null {
  const step = history.past[history.past.length - 1];
  if (step == null) return null;
  const restored = applyPatch(draft, step.inverse);
  return {
    history: { past: history.past.slice(0, -1), future: [step, ...history.future] },
    draft: restored,
    selection: existing(step.selectionBefore, restored),
  };
}

export function redo<T>(history: History<T>, draft: Draft<T>): Restored<T> | null {
  const step = history.future[0];
  if (step == null) return null;
  const restored = applyPatch(draft, step.patch);
  return {
    history: {
      past: [...history.past, step].slice(-HISTORY_LIMIT),
      future: history.future.slice(1),
    },
    draft: restored,
    selection: existing(step.selectionAfter, restored),
  };
}
