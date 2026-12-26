// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What one undo step did, for the designer's timeline: compared from the
// draft before and after it. Pure.

import type { DesignDraft, DesignFloor } from '@evtivity/lib/site-layout-design';

export type StepKind =
  | 'siteType'
  | 'floors'
  | 'plan'
  | 'add'
  | 'delete'
  | 'group'
  | 'lock'
  | 'move'
  | 'edit';

export interface StepSummary {
  kind: StepKind;
  /** How many items it touched (0 where a count does not apply). */
  count: number;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function itemsOf(floor: DesignFloor): Map<string, unknown> {
  return new Map<string, unknown>([
    ...floor.elements.map((e): [string, unknown] => [`el:${e.id}`, e]),
    ...floor.equipment.map((q): [string, unknown] => [`eq:${q.id}`, q]),
  ]);
}

/** The step from `before` to `after`, by the largest thing it changed. */
export function stepSummary(before: DesignDraft, after: DesignDraft): StepSummary {
  if (before.siteType !== after.siteType) return { kind: 'siteType', count: 0 };
  const floorShape = (d: DesignDraft) => d.floors.map((f) => [f.id, f.name, f.level]);
  if (!same(floorShape(before), floorShape(after))) return { kind: 'floors', count: 0 };
  let added = 0;
  let removed = 0;
  let changed = 0;
  let plan = false;
  let groups = false;
  let pinned = false;
  for (const f of after.floors) {
    const was = before.floors.find((b) => b.id === f.id);
    if (was == null) continue;
    if (!same(was.plan, f.plan)) plan = true;
    if (!same(was.groups ?? [], f.groups ?? [])) groups = true;
    if (!same(was.pinned ?? [], f.pinned ?? [])) pinned = true;
    const a = itemsOf(was);
    const b = itemsOf(f);
    for (const [id, item] of b) {
      // A panel enters the draft the first time it moves: that is a move, not an addition.
      if (!a.has(id) && id.startsWith('eq:panel:')) changed++;
      else if (!a.has(id)) added++;
      else if (!same(a.get(id), item)) changed++;
    }
    for (const id of a.keys()) {
      // A panel moved back to its own place leaves the draft: also a move.
      if (!b.has(id) && id.startsWith('eq:panel:')) changed++;
      else if (!b.has(id)) removed++;
    }
  }
  if (added > 0) return { kind: 'add', count: added };
  if (removed > 0) return { kind: 'delete', count: removed };
  if (changed > 0) return { kind: 'move', count: changed };
  if (plan) return { kind: 'plan', count: 0 };
  if (groups) return { kind: 'group', count: 0 };
  if (pinned) return { kind: 'lock', count: 0 };
  return { kind: 'edit', count: 0 };
}
