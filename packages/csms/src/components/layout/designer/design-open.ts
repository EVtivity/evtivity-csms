// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the designer opens: the saved design on the server, or the unsaved
// changes this browser kept on top of it. The browser draft records the
// revision it started from; it opens only while the server still holds that
// revision, so a newer save by someone else is never hidden behind it.

import {
  DRAFT_VERSION,
  canonicalJson,
  designToStored,
  readDesign,
  readDraft,
  type DesignDraft,
  type DesignFloor,
  type SiteLayoutDesign,
  type SkippedElement,
  type StoredSiteLayoutDesign,
} from '@evtivity/lib/site-layout-design';
import { stationsOn } from './site-changes';
import type { KeptDraft } from './draft-store';
import type { History, Patch } from './history';

export interface ServerDesign {
  revision: number;
  document: unknown;
}

export interface OpenedDraft {
  draft: DesignDraft;
  /** The design as the server holds it (without a saved one, the generated drawing): what `draft` counts as saved against. */
  saved: DesignDraft;
  /** Elements kept in the opened design that this version cannot read. */
  skipped: SkippedElement[];
  /** True when the browser's unsaved changes opened. */
  dirty: boolean;
  /** True when the browser held a draft that holds nothing to keep (delete it). */
  discardBrowser: boolean;
  /**
   * The changes of that draft when the layout was saved again after they were
   * made: they do not open by themselves, the user opens or deletes them.
   */
  older: KeptDraft | null;
  /** The stations the saved design holds; null without a saved design. */
  savedStations: ReadonlySet<string> | null;
  /** Why the saved design could not be read, when the generated drawing opened instead. */
  warning: string | null;
  /**
   * True when the saved design is one this version cannot read at all (a
   * newer release saved it): the site opens View only, since the server
   * refuses every save over it and a save would replace the newer design.
   */
  unreadable: boolean;
}

/** The design as the server stores it: no browser fields, the unreadable elements back on their floors. */
export function documentForSave(
  draft: DesignDraft,
  skipped: readonly SkippedElement[] = [],
): StoredSiteLayoutDesign {
  const design = { ...draft } as Partial<DesignDraft>;
  delete design.siteKey;
  delete design.savedAt;
  delete design.baseRevision;
  return designToStored(design as SiteLayoutDesign, skipped);
}

/**
 * Decides what opens for a site. A browser draft of the server's current
 * revision that differs from the server design opens as unsaved changes; one
 * of another revision is kept beside the server design (`older`). Otherwise the server design opens, or,
 * with none saved, the drawing `generate` makes from the site's setup.
 */
export function openingDraft(
  server: ServerDesign,
  browser: unknown,
  siteKey: string,
  generate: () => DesignFloor[],
  now: Date = new Date(),
): OpenedDraft {
  const savedAt = now.toISOString();
  let opened: Omit<
    OpenedDraft,
    'saved' | 'dirty' | 'discardBrowser' | 'older' | 'savedStations' | 'unreadable'
  >;
  if (server.document == null) {
    opened = {
      draft: {
        v: DRAFT_VERSION,
        siteKey,
        savedAt,
        baseRevision: server.revision,
        floors: generate(),
      },
      skipped: [],
      warning: null,
    };
  } else {
    const read = readDesign(server.document);
    opened = read.ok
      ? {
          draft: { ...read.design, siteKey, savedAt, baseRevision: server.revision },
          skipped: read.skipped,
          warning: null,
        }
      : {
          draft: {
            v: DRAFT_VERSION,
            siteKey,
            savedAt,
            baseRevision: server.revision,
            floors: generate(),
          },
          skipped: [],
          warning: read.reason,
        };
  }
  const clean = {
    ...opened,
    saved: opened.draft,
    dirty: false,
    discardBrowser: false,
    older: null,
    savedStations: server.document == null ? null : stationsOn(opened.draft.floors),
    unreadable: opened.warning != null,
  };
  // Changes kept in this browser cannot be saved over a design this version cannot read.
  if (browser == null || clean.unreadable) return clean;
  const local = readDraft(browser);
  if (!local.ok || local.draft.siteKey !== siteKey) return { ...clean, discardBrowser: true };
  const changed = !sameDesign(
    documentForSave(local.draft, local.skipped),
    documentForSave(opened.draft, opened.skipped),
  );
  if (changed && local.draft.baseRevision === server.revision) {
    return {
      draft: { ...local.draft, baseRevision: server.revision },
      saved: opened.draft,
      skipped: local.skipped,
      warning: null,
      dirty: true,
      discardBrowser: false,
      older: null,
      savedStations: clean.savedStations,
      unreadable: false,
    };
  }
  if (!changed) return { ...clean, discardBrowser: true };
  // On the revision they are saved over, once the user opens them.
  const older = { ...local.draft, baseRevision: server.revision };
  return { ...clean, older: { draft: older, skipped: local.skipped } };
}

/**
 * The older changes `stored` holds that still differ from the saved design, on
 * the server's revision like `OpenedDraft.older`.
 */
export function olderDrafts(
  stored: unknown,
  opened: Pick<OpenedDraft, 'saved'>,
  siteKey: string,
  revision: number,
): KeptDraft[] {
  if (!Array.isArray(stored)) return [];
  const saved = documentForSave(opened.saved);
  return stored.flatMap((raw: unknown) => {
    const read = readDraft(raw);
    if (!read.ok || read.draft.siteKey !== siteKey) return [];
    if (sameDesign(documentForSave(read.draft, read.skipped), saved)) return [];
    return [{ draft: { ...read.draft, baseRevision: revision }, skipped: read.skipped }];
  });
}

const SERVER_PLAN_ID = /^sfp_[0-9a-z]{12}$/;

/** Whether a plan image key names a floor plan stored on the server (`sfp_` and 12 letters or digits). */
export function isServerPlanKey(key: string): boolean {
  return SERVER_PLAN_ID.test(key);
}

/** The plan pictures only this browser holds, one key each. */
export function localPlanKeys(draft: DesignDraft): string[] {
  const keys = draft.floors.flatMap((f) => (f.plan == null ? [] : [f.plan.imageKey]));
  return [...new Set(keys.filter((k) => !isServerPlanKey(k)))];
}

/** The draft with plan image keys replaced by `map`; the same object when none changes. */
export function withPlanKeys(draft: DesignDraft, map: ReadonlyMap<string, string>): DesignDraft {
  const floors = draft.floors.map((f) => {
    const next = f.plan == null ? undefined : map.get(f.plan.imageKey);
    return f.plan == null || next == null ? f : { ...f, plan: { ...f.plan, imageKey: next } };
  });
  return floors.some((f, i) => f !== draft.floors[i]) ? { ...draft, floors } : draft;
}

/** The undo history with the same plan keys replaced, so undo never brings back a key that is gone. */
export function historyWithPlanKeys(
  history: History<DesignDraft>,
  map: ReadonlyMap<string, string>,
): History<DesignDraft> {
  if (map.size === 0) return history;
  const patch = (p: Patch<DesignDraft>): Patch<DesignDraft> =>
    Object.fromEntries(
      Object.entries(p).map(([k, d]) => [k, d == null ? d : withPlanKeys(d, map)]),
    );
  const step = (s: History<DesignDraft>['past'][number]) => ({
    ...s,
    patch: patch(s.patch),
    inverse: patch(s.inverse),
  });
  return { past: history.past.map(step), future: history.future.map(step) };
}

/** Whether two designs hold the same content. */
export function sameDesign(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}
