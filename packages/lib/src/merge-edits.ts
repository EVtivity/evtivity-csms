// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The edits of one person on top of what is stored now. The forms merge a
// reload with it, and the API merges a save that names what its caller loaded
// (`base`). Pure and safe in the browser.

/** Two values are the same JSON; a missing value is null. */
export const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A list of IDs or names, each once. */
const isIdList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((item) => typeof item === 'string') &&
  new Set(value).size === value.length;

export interface MergedEdits {
  value: unknown;
  base: unknown;
  /** A field the user edited was changed by another user as well. */
  conflict: boolean;
}

/**
 * One value of the form after a reload. An untouched value follows the reload
 * and a touched one stays. In a list of IDs the additions and removals of the
 * user apply to the reloaded list.
 */
export function mergeReload(
  value: unknown,
  base: unknown,
  loaded: unknown,
  saved?: unknown,
): MergedEdits {
  if (
    sameJson(value, base) ||
    sameJson(value, loaded) ||
    (saved !== undefined && sameJson(value, saved))
  ) {
    return { value: loaded, base: loaded, conflict: false };
  }
  if (sameJson(base, loaded)) return { value, base: loaded, conflict: false };
  if (isRecord(value) && isRecord(base) && isRecord(loaded)) {
    const merged = { value: {}, base: {}, conflict: false } as {
      value: Record<string, unknown>;
      base: Record<string, unknown>;
      conflict: boolean;
    };
    const sent = isRecord(saved) ? saved : {};
    for (const key of new Set([...Object.keys(loaded), ...Object.keys(value)])) {
      const field = mergeReload(value[key], base[key], loaded[key], sent[key]);
      merged.value[key] = field.value;
      merged.base[key] = field.base;
      merged.conflict ||= field.conflict;
    }
    return merged;
  }
  if (isIdList(value) && isIdList(base) && isIdList(loaded)) {
    const [inValue, inBase, inLoaded] = [new Set(value), new Set(base), new Set(loaded)];
    const kept = loaded.filter((id) => inValue.has(id) || !inBase.has(id));
    const added = value.filter((id) => !inBase.has(id) && !inLoaded.has(id));
    return { value: [...kept, ...added], base: loaded, conflict: false };
  }
  return { value, base, conflict: true };
}

/** A list of names holds each one once; anything else stays as it is. */
function eachOnce<T>(value: T): T {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? ([...new Set(value)] as T)
    : value;
}

/**
 * `value` as edited from `base`, on top of `stored`: an untouched field takes
 * the stored value, an edited one the edited value, and in a list of IDs or
 * names the additions and removals apply to the stored list, a name sent twice
 * counts once.
 */
export function mergeEdits<T>(value: T, base: T, stored: T): T {
  return mergeReload(eachOnce(value), eachOnce(base), eachOnce(stored)).value as T;
}
