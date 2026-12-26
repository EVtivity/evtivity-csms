// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Takes chosen steps out of the designer's history: every kept step is replayed, in order, from
// the
// session's start, each applying only what it changed itself. A removed
// step's changes are gone; where a later step changed the same item, the
// later change wins. A step that changed the site type or the floors replaces
// the whole draft, as it did. Pure.

import type { DesignDraft, DesignFloor } from '@evtivity/lib/site-layout-design';
import { itemsOf, withItems, type FloorItem } from './edit-ops';
import type { History, Step } from './history';

type Change =
  | { whole: DesignDraft }
  | {
      floors: Array<{
        id: string;
        items: Record<string, FloorItem | null>;
        fields: Partial<Pick<DesignFloor, 'plan' | 'groups' | 'pinned' | 'name' | 'level'>>;
        cleared: Array<'plan' | 'groups' | 'pinned'>;
      }>;
    };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const floorIds = (d: DesignDraft): string => d.floors.map((f) => f.id).join('|');

/** What one step changed itself: its items and floor fields, or the whole draft. */
function changeOf(before: DesignDraft, after: DesignDraft): Change {
  if (before.siteType !== after.siteType || floorIds(before) !== floorIds(after)) {
    return { whole: after };
  }
  const floors = after.floors.flatMap((f) => {
    const was = before.floors.find((b) => b.id === f.id);
    if (was == null) return [];
    const a = itemsOf(was);
    const b = itemsOf(f);
    const items: Record<string, FloorItem | null> = {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!same(a[id], b[id])) items[id] = b[id] ?? null;
    }
    const fields: Partial<Pick<DesignFloor, 'plan' | 'groups' | 'pinned' | 'name' | 'level'>> = {};
    const cleared: Array<'plan' | 'groups' | 'pinned'> = [];
    for (const key of ['plan', 'groups', 'pinned'] as const) {
      if (same(was[key], f[key])) continue;
      if (f[key] == null) cleared.push(key);
      else Object.assign(fields, { [key]: f[key] });
    }
    if (was.name !== f.name) fields.name = f.name;
    if (was.level !== f.level) fields.level = f.level;
    return [{ id: f.id, items, fields, cleared }];
  });
  return { floors };
}

function applyChange(draft: DesignDraft, change: Change): DesignDraft {
  if ('whole' in change) return change.whole;
  return {
    ...draft,
    floors: draft.floors.map((f) => {
      const c = change.floors.find((x) => x.id === f.id);
      if (c == null) return f;
      const items = new Map(Object.entries(itemsOf(f)));
      for (const [id, item] of Object.entries(c.items)) {
        if (item == null) items.delete(id);
        else items.set(id, item);
      }
      const next: DesignFloor = { ...withItems(f, Object.fromEntries(items)), ...c.fields };
      const gone = new Set<string>(c.cleared);
      return Object.fromEntries(
        Object.entries(next).filter(([key]) => !gone.has(key)),
      ) as unknown as DesignFloor;
    }),
  };
}

/**
 * The draft and history with the steps at `remove` (indexes over the past
 * steps, oldest first, then the undone ones) taken out; null when nothing
 * would change.
 */
export function removeSteps(
  history: History<DesignDraft>,
  remove: ReadonlySet<number>,
): { draft: DesignDraft; history: History<DesignDraft> } | null {
  const all: Array<Step<DesignDraft>> = [...history.past, ...history.future];
  if (remove.size === 0 || all.length === 0) return null;
  const start = all[0]?.inverse['draft'];
  if (start == null) return null;
  let running: DesignDraft = start;
  const past: Array<Step<DesignDraft>> = [];
  const future: Array<Step<DesignDraft>> = [];
  let current: DesignDraft = start;
  all.forEach((step, i) => {
    if (remove.has(i)) return;
    const before = step.inverse['draft'];
    const after = step.patch['draft'];
    if (before == null || after == null) return;
    const next = applyChange(running, changeOf(before, after));
    if (same(next, running)) return;
    const replayed: Step<DesignDraft> = {
      ...step,
      patch: { draft: next },
      inverse: { draft: running },
    };
    if (i < history.past.length) {
      past.push(replayed);
      current = next;
    } else {
      future.push(replayed);
    }
    running = next;
  });
  // Undone steps stay in order: the next one redone first.
  return { draft: current, history: { past, future } };
}
