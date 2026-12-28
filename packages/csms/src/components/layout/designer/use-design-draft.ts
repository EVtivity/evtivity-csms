// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The open design of the site layout designer: it loads from the API (or the
// changes kept in this browser), keeps every change in this browser until Save,
// holds the undo history and saves with the revision it started from.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSavedToast } from '@/components/saved-message';
import { ApiError, getApiErrorCode } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  deleteDraft,
  exportDraft,
  importDraft,
  indexedDbStorage,
  memoryStorage,
  saveDraft,
  saveOlder,
  storedDraft,
  storedOlder,
  userStorage,
  type DraftStorage,
  type KeptDraft,
} from './draft-store';
import {
  checkFloorPlanUpload,
  fetchSiteLayoutDesign,
  FloorPlanUploadBrokenError,
  floorPlanBlobKey,
  planFileName,
  saveSiteLayoutDesign,
  siteLayoutDesignKey,
  uploadFloorPlan,
} from './design-api';
import {
  documentForSave,
  historyWithPlanKeys,
  localPlanKeys,
  olderDrafts,
  openingDraft,
  sameDesign,
  withPlanKeys,
  type ServerDesign,
} from './design-open';
import {
  checkDesignForWrite,
  isGeneratedSiteType,
  readDesign,
  skippedToStore,
  type DesignDraft,
  type SkippedElement,
  type DesignFloor,
  type DesignerSiteType,
} from '@evtivity/lib/site-layout-design';
import { planWasRefused, savedWithoutPlanText } from './plan-errors';
import { refusalText, serverRefusal } from './save-refusal';
import { emptyHistory, recordChange, redo, undo, type History } from './history';
import { removeSteps } from './history-remove';
import { deletePlanImage, loadPlanImage } from './plan-store';
import { useSiteDesign } from './use-designed-scene';
import { keepDrawn, type Lost } from './keep-drawn';
import { stationsOn } from './site-changes';
import { settingsForType, withLayoutValue, type LayoutValueChange } from './site-layout-values';
import { chargerPlacementOf } from '@evtivity/lib/site-layout';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from './designer-site';

/** A change saves itself this long after the last one. */
const AUTOSAVE_MS = 800;

/** The browser storage of the signed-in user (memory when nobody is signed in). */
function storageOf(userId: string | null): DraftStorage {
  if (userId == null) return memoryStorage();
  try {
    if ('indexedDB' in globalThis) return userStorage(indexedDbStorage(), userId);
  } catch (err) {
    console.warn('IndexedDB could not be used, keeping layout drafts in memory', err);
  }
  return memoryStorage();
}

/** The draft as the one item of its undo history (a site type change spans every floor). */
const asItems = (d: DesignDraft): Record<string, DesignDraft> => ({ draft: d });

/** A change that draws the site again. */
export type Redraw =
  | { kind: 'type'; type: DesignerSiteType }
  | { kind: 'value'; change: LayoutValueChange }
  | { kind: 'regenerate' };

/** The design without the plans whose picture could not be stored. */
function withoutPlans(d: DesignDraft, keys: ReadonlyMap<string, unknown>): DesignDraft {
  if (keys.size === 0) return d;
  return {
    ...d,
    floors: d.floors.map((f) =>
      f.plan != null && keys.has(f.plan.imageKey) ? { ...f, plan: null } : f,
    ),
  };
}

/** The floor plan pictures of `keys` that none of `drafts` still needs. */
function withoutPicturesOf(
  keys: readonly string[],
  drafts: ReadonlyArray<Pick<KeptDraft, 'draft'>>,
): string[] {
  const needed = new Set(drafts.flatMap((o) => localPlanKeys(o.draft)));
  return keys.filter((key) => !needed.has(key));
}

/** The elements of the server's design this version cannot read. */
function unreadableOf(server: ServerDesign | undefined): SkippedElement[] {
  if (server?.document == null) return [];
  const read = readDesign(server.document);
  return read.ok ? read.skipped : [];
}

/** Whether a refused save says the stored design is one this version cannot read (a newer release saved it). */
function isUnreadableConflict(err: unknown): boolean {
  if (getApiErrorCode(err) !== 'SITE_LAYOUT_DESIGN_STALE') return false;
  const body: unknown = (err as { body?: unknown }).body;
  if (body == null || typeof body !== 'object') return false;
  const details: unknown = (body as { details?: unknown }).details;
  return (
    details != null &&
    typeof details === 'object' &&
    (details as { unreadable?: unknown }).unreadable === true
  );
}

interface DesignDraftOptions {
  siteId: string;
  site: DesignerSite;
  canEdit: boolean;
  /** Shows a short message. */
  notify: (text: string) => void;
  /** A save found a design this version cannot read. */
  onUnreadable: () => void;
  /** A save found a newer version of another user. */
  onStale: () => void;
  /** An item of the drawing cannot be stored: the page selects it. */
  onRefused: (floorId: string, elementId: string) => void;
}

export function useDesignDraft({
  siteId,
  site,
  canEdit,
  notify,
  onUnreadable,
  onStale,
  onRefused,
}: DesignDraftOptions) {
  const { t } = useTranslation();
  // Drafts and floor plan pictures are kept per user: another user on this browser never opens them.
  const userId = useAuth((s) => s.user?.id ?? null);
  const storage = useMemo(() => storageOf(userId), [userId]);
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  // The key of the unsaved changes kept in this browser.
  const siteKey = `site:${siteId}`;
  const designQuery = useQuery({
    queryKey: siteLayoutDesignKey(siteId),
    queryFn: () => fetchSiteLayoutDesign(siteId),
    // Only Save and Reload replace the open design, never a background refetch.
    staleTime: Infinity,
  });
  const server: ServerDesign | undefined = designQuery.data;
  // The server revision the open design started from (sent with Save).
  const [revision, setRevision] = useState(0);
  // The design as it was opened or last changed; `draft` below adds what changed on the site.
  const [openDraft, setDraft] = useState<DesignDraft | null>(null);
  // The stations the saved design holds; null while the site has no saved design.
  const [savedStations, setSavedStations] = useState<ReadonlySet<string> | null>(null);
  const [skipped, setSkipped] = useState<SkippedElement[]>([]);
  const [warning, setWarning] = useState<string | null>(null);
  // The saved design is one this version cannot read: View only, no Save, nothing kept in this browser.
  const [unreadable, setUnreadable] = useState(false);
  const [floorIndex, setFloorIndex] = useState(0);
  const [history, setHistory] = useState<History<DesignDraft>>(emptyHistory);
  // Changes not saved to the server yet, and changes not yet kept in this browser.
  const [dirty, setDirty] = useState(false);
  const [localDirty, setLocalDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autosaving, setAutosaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  // Bumped to open the server design again (Reload after a conflict, Discard Changes).
  const [openNonce, setOpenNonce] = useState(0);
  // Unsaved changes made before the layout was saved again: the user opens or deletes them.
  const [older, setOlder] = useState<readonly KeptDraft[]>([]);
  // Bumped when the drawing changes as a whole: the view fits it again.
  const [fitKey, setFitKey] = useState(0);

  // The design with the chargers of the site as it is now: one added since the save has a
  // place and its spaces, one that left is gone. A change or a save keeps them.
  const { siteType, layout, held, draft } = useSiteDesign(site, openDraft);
  // The newest site and server reply, read when the design opens: a live station
  // update gives a new site object every few seconds and must not reopen it.
  const siteRef = useRef(site);
  useEffect(() => {
    siteRef.current = site;
  }, [site]);
  const serverRef = useRef(server);
  useEffect(() => {
    serverRef.current = server;
  }, [server]);
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  // What opened last: once per site, server revision and reload.
  const openedRef = useRef<{ siteKey: string; revision: number; nonce: number } | null>(null);
  // The drawing the server holds: an undo back to it leaves nothing to save.
  const savedRef = useRef<DesignDraft | null>(null);
  // The browser write in flight, awaited before the browser draft is deleted.
  const autosaveRef = useRef<Promise<void>>(Promise.resolve());
  /** Runs a browser write after those before it. */
  const afterWrites = useCallback((write: () => Promise<unknown>, failed: string) => {
    autosaveRef.current = autosaveRef.current.then(write).then(
      () => undefined,
      (err: unknown) => {
        console.warn(failed, err);
      },
    );
  }, []);
  // A save over the version of another user runs: that version must not open.
  const savingOverRef = useRef(false);
  // The older changes opened in the drawing are part of it, until an undo takes them out again.
  // The others wait for an answer, and only an answer or a save that holds them deletes them.
  const waitingOlder = useMemo(
    () => older.filter((o) => !history.past.some((step) => step.patch['draft'] === o.draft)),
    [older, history],
  );
  // The older changes this browser keeps.
  const keptOlderRef = useRef<readonly KeptDraft[]>([]);

  const serverRevision = server?.revision;
  useEffect(() => {
    const current = serverRef.current;
    if (current == null) return undefined;
    const prev = openedRef.current;
    if (prev?.siteKey === siteKey && prev.nonce === openNonce) {
      if (prev.revision === current.revision) return undefined;
      // Someone else saved meanwhile: unsaved changes stay open, and Save offers the reload.
      if (dirtyRef.current || savingOverRef.current) return undefined;
    }
    openedRef.current = { siteKey, revision: current.revision, nonce: openNonce };
    const run = { live: true, done: false };
    void (async () => {
      const [browser, keptOlder] = canEdit
        ? await Promise.all([storedDraft(storage, siteKey), storedOlder(storage, siteKey)])
        : [null, null];
      if (!run.live) return;
      run.done = true;
      const s = siteRef.current;
      const opened = openingDraft(
        current,
        browser,
        siteKey,
        () => layoutForType(s, s.ownType).floors,
      );
      setDraft(opened.draft);
      savedRef.current = opened.saved;
      setSkipped(opened.skipped);
      setWarning(opened.warning);
      setUnreadable(opened.unreadable);
      setRevision(current.revision);
      setFloorIndex(0);
      setHistory(emptyHistory());
      setDirty(opened.dirty);
      setLocalDirty(false);
      setSaveError(null);
      const waits = opened.unreadable
        ? []
        : [
            ...(opened.older == null ? [] : [opened.older]),
            ...olderDrafts(keptOlder, opened, siteKey, current.revision),
          ];
      setOlder(waits);
      keptOlderRef.current = waits;
      setSavedStations(opened.savedStations);
      if (opened.older != null) {
        // Out of the way of the next change, which is kept under the key they have now.
        afterWrites(async () => {
          await saveOlder(storage, siteKey, waits);
          await deleteDraft(storage, siteKey);
        }, 'Keeping the older layout changes in this browser failed');
      }
      if (opened.discardBrowser) {
        deleteDraft(storage, siteKey).catch((err: unknown) => {
          console.warn('Deleting the outdated layout changes kept in this browser failed', err);
        });
      }
    })();
    return () => {
      run.live = false;
      // An open that never finished runs again (React runs effects twice in development).
      if (!run.done) openedRef.current = prev;
    };
  }, [storage, siteKey, serverRevision, openNonce, canEdit, afterWrites]);

  useEffect(() => {
    if (!dirty) return undefined;
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => {
      window.removeEventListener('beforeunload', onLeave);
    };
  }, [dirty]);

  // Every change is kept in this browser shortly after it is made, until Save.
  // A write that a newer change overtook leaves the draft as it is and writes again.
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  const waiting = useMemo(
    () =>
      !canEdit || unreadable || !localDirty || draft == null
        ? null
        : { storage, userId, draft, skipped },
    [canEdit, unreadable, localDirty, draft, storage, userId, skipped],
  );
  useEffect(() => {
    if (waiting == null || autosaving) return undefined;
    const timer = window.setTimeout(() => {
      const sent = waiting.draft;
      setAutosaving(true);
      autosaveRef.current = autosaveRef.current
        .then(() => saveDraft(waiting.storage, sent, waiting.skipped))
        .then(() => {
          if (draftRef.current !== sent) return;
          setLocalDirty(false);
        })
        .catch((err: unknown) => {
          console.warn('Keeping the layout changes in this browser failed', err);
          notify(t('layoutDesigner.notice.saveFailed'));
        })
        .finally(() => {
          setAutosaving(false);
        });
    }, AUTOSAVE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [waiting, autosaving, t, notify]);

  // The editor goes away before that time is over: the change is kept at once. A save, a discard
  // and an undo to the saved drawing leave nothing waiting; a sign-out deleted every draft.
  const waitingRef = useRef(waiting);
  useEffect(() => {
    waitingRef.current = waiting;
  }, [waiting]);
  useEffect(() => {
    const keepNow = () => {
      const left = waitingRef.current;
      if (left == null || (useAuth.getState().user?.id ?? null) !== left.userId) return;
      const kept = saveDraft(left.storage, left.draft, left.skipped);
      // A save that still runs deletes the draft after this.
      autosaveRef.current = Promise.all([autosaveRef.current, kept]).then(
        () => undefined,
        (err: unknown) => {
          console.warn('Keeping the layout changes in this browser failed', err);
        },
      );
    };
    window.addEventListener('pagehide', keepNow);
    return () => {
      window.removeEventListener('pagehide', keepNow);
      keepNow();
    };
  }, [siteKey]);

  useEffect(() => {
    const kept = keptOlderRef.current;
    if (kept.length === waitingOlder.length && kept.every((o, i) => o === waitingOlder[i])) return;
    keptOlderRef.current = waitingOlder;
    const left = waitingRef.current;
    afterWrites(async () => {
      // The drawing first: it holds the older changes that no longer wait.
      if (left != null) await saveDraft(left.storage, left.draft, left.skipped);
      await saveOlder(storage, siteKey, waitingOlder);
    }, 'Keeping the older layout changes in this browser failed');
  }, [waitingOlder, storage, siteKey, afterWrites]);

  /** Marks an edit: not saved to the server, not yet kept in this browser. */
  const markChanged = () => {
    setDirty(true);
    setLocalDirty(true);
    setSaveError(null);
  };

  /** Marks a step back or forward: nothing is left to save when it reaches the saved drawing. */
  const markStep = (next: DesignDraft) => {
    const saved = savedRef.current;
    // A design without a site type is drawn as the site's own.
    const drawn = (d: DesignDraft) =>
      documentForSave({ ...d, siteType: d.siteType ?? site.ownType });
    if (saved == null || !sameDesign(drawn(next), drawn(saved))) {
      markChanged();
      return;
    }
    setDirty(false);
    setLocalDirty(false);
    setSaveError(null);
    afterWrites(
      () => deleteDraft(storage, siteKey),
      'Deleting the undone layout changes from this browser failed',
    );
  };

  const floor = draft?.floors[floorIndex] ?? draft?.floors[0] ?? null;

  /** Replaces the draft as one undo step. */
  const commit = useCallback(
    (next: DesignDraft) => {
      if (draft == null) return;
      const recorded = recordChange(history, asItems(draft), asItems(next), {
        selectionBefore: [],
        selectionAfter: [],
        at: Date.now(),
      });
      if (recorded === history) return;
      setHistory(recorded);
      setDraft(next);
      setDirty(true);
      setLocalDirty(true);
      setSaveError(null);
    },
    [draft, history],
  );

  const restore = (which: 'undo' | 'redo') => {
    if (draft == null) return;
    const r = which === 'undo' ? undo(history, asItems(draft)) : redo(history, asItems(draft));
    const next = r?.draft['draft'];
    if (r == null || next == null) return;
    setHistory(r.history);
    if (next.siteType !== draft.siteType) setFitKey((k) => k + 1);
    setDraft(next);
    setFloorIndex((i) => Math.min(i, next.floors.length - 1));
    markStep(next);
  };

  /** Rolls the drawing to `done` steps of the session in effect (the timeline). */
  const travel = (done: number) => {
    if (draft == null) return;
    let h = history;
    let items = asItems(draft);
    while (h.past.length > done) {
      const r = undo(h, items);
      if (r == null) break;
      h = r.history;
      items = r.draft;
    }
    while (h.past.length < done) {
      const r = redo(h, items);
      if (r == null) break;
      h = r.history;
      items = r.draft;
    }
    const next = items['draft'];
    if (next == null || h === history) return;
    setHistory(h);
    if (next.siteType !== draft.siteType) setFitKey((k) => k + 1);
    setDraft(next);
    setFloorIndex((i) => Math.min(i, next.floors.length - 1));
    markStep(next);
  };

  /** The draft after a redraw, keeping what a person drew or moved, and what cannot stay. */
  const redrawn = (redraw: Redraw): { draft: DesignDraft; lost: Lost } | null => {
    if (draft == null || floor == null) return null;
    const was = layoutForType(site, siteType, draft.settings).floors;
    switch (redraw.kind) {
      case 'type': {
        const settings = settingsForType(
          draft.settings,
          siteType,
          redraw.type,
          chargerPlacementOf(layout.settings),
        );
        const next = layoutForType(site, redraw.type, settings).floors;
        const kept = keepDrawn(draft.floors, was, next, { sameType: redraw.type === siteType });
        return {
          draft: { ...draft, siteType: redraw.type, settings, floors: kept.floors },
          lost: kept.lost,
        };
      }
      case 'value': {
        if (!isGeneratedSiteType(siteType)) return null;
        const settings = withLayoutValue(
          draft.settings,
          redraw.change,
          layout.ground ?? layout.settings,
        );
        const next = layoutForType(site, siteType, settings).floors;
        const kept = keepDrawn(draft.floors, was, next, { sameType: true, keepDeleted: true });
        return { draft: { ...draft, settings, floors: kept.floors }, lost: kept.lost };
      }
      case 'regenerate': {
        // This floor only: what stands on the other floors stays there.
        const elsewhere = new Set(
          draft.floors.flatMap((f) => (f.id === floor.id ? [] : f.equipment.map((q) => q.id))),
        );
        const views = new Set(
          draft.floors.flatMap((f) =>
            f.id === floor.id
              ? []
              : f.equipment.flatMap((q) => (q.kind === 'station' ? [q.refId] : [])),
          ),
        );
        const next = layout.floors
          .filter((f) => f.id === floor.id)
          .map((f) => ({
            ...f,
            equipment: f.equipment.filter((q) => !elsewhere.has(q.id)),
            evseSpaces: f.evseSpaces.filter((l) => !views.has(l.stationId)),
          }));
        const kept = keepDrawn(
          [floor],
          was.filter((f) => f.id === floor.id),
          next,
          {
            sameType: true,
          },
        );
        const [fresh] = kept.floors;
        if (fresh == null) return null;
        return {
          draft: { ...draft, floors: draft.floors.map((f) => (f.id === floor.id ? fresh : f)) },
          lost: kept.lost,
        };
      }
    }
  };

  /** Draws the site again as one undo step. */
  const applyRedraw = (redraw: Redraw) => {
    const next = redrawn(redraw);
    if (next == null) return;
    commit(next.draft);
    if (redraw.kind === 'regenerate') return;
    if (redraw.kind === 'type') setFloorIndex(0);
    setFitKey((k) => k + 1);
  };

  const commitFloor = (next: DesignFloor) => {
    if (draft == null) return;
    commit({ ...draft, floors: draft.floors.map((f) => (f.id === next.id ? next : f)) });
  };

  // For a change that ends after a wait: the drawing and its history as they are then.
  const latestRef = useRef({ draft, commit });
  useEffect(() => {
    latestRef.current = { draft, commit };
  }, [draft, commit]);
  /** Changes a floor of the newest drawing as one undo step; false when the floor is gone. */
  const changeFloor = (id: string, change: (floor: DesignFloor) => DesignFloor): boolean => {
    const now = latestRef.current;
    if (now.draft?.floors.some((f) => f.id === id) !== true) return false;
    now.commit({
      ...now.draft,
      floors: now.draft.floors.map((f) => (f.id === id ? change(f) : f)),
    });
    return true;
  };

  /** Takes timeline steps out (Delete on the selected steps). */
  const removeTimelineSteps = (indexes: ReadonlySet<number>) => {
    if (draft == null) return;
    const r = removeSteps(history, indexes);
    if (r == null) return;
    setHistory(r.history);
    if (r.draft.siteType !== draft.siteType) setFitKey((k) => k + 1);
    setDraft(r.draft);
    setFloorIndex((i) => Math.min(i, r.draft.floors.length - 1));
    markStep(r.draft);
  };

  // The page was asked to go away since the save started. Whoever stays saves again.
  const leavingRef = useRef(false);
  const isLeaving = () => leavingRef.current;
  useEffect(() => {
    const leaving = () => {
      leavingRef.current = true;
    };
    window.addEventListener('beforeunload', leaving);
    window.addEventListener('pagehide', leaving);
    return () => {
      window.removeEventListener('beforeunload', leaving);
      window.removeEventListener('pagehide', leaving);
    };
  }, []);

  /**
   * Saves the design to the server: uploads each plan picture only this browser
   * holds (its key becomes the server's id, not an undo step; one the server refuses
   * or the storage does
   * not take is left out, and a server without an answer stops the save), then sends the
   * design with the revision it started from (`theirs`: the newer design it
   * replaces when the user keeps their version). A drawing the server would
   * refuse is not sent: the page names the item and selects it.
   */
  const save = async (forSave: (d: DesignDraft) => DesignDraft, theirs?: ServerDesign) => {
    if (draft == null || saving) return;
    const held = unreadableOf(theirs ?? server);
    const kept = skippedToStore(skipped, held);
    const checked = checkDesignForWrite(
      documentForSave(forSave({ ...draft, siteType }), kept),
      held,
    );
    if (!checked.ok) {
      const { refusal } = checked;
      setSaveError(new Error(refusalText(refusal, draft.floors, t)));
      if ('elementId' in refusal) onRefused(refusal.floorId, refusal.elementId);
      return;
    }
    setSaving(true);
    setSaveError(null);
    leavingRef.current = false;
    const opened = older.filter((o) => !waitingOlder.includes(o));
    const uploaded = new Map<string, string>();
    /** The plans that could not be stored, with the reason. */
    const left = new Map<string, unknown>();
    /** An upload that ended without an answer. */
    let unanswered: { err: unknown } | null = null;
    try {
      for (const key of localPlanKeys(draft)) {
        const blob = await loadPlanImage(storage, key).catch((err: unknown) => {
          console.warn('A floor plan picture could not be read from this browser', err);
          return null;
        });
        if (blob == null) {
          left.set(key, new Error('The picture is not in this browser'));
          continue;
        }
        try {
          const id = await uploadFloorPlan(siteId, blob, planFileName(blob));
          queryClient.setQueryData(floorPlanBlobKey(siteId, id), blob);
          uploaded.set(key, id);
        } catch (err) {
          console.warn('A floor plan picture could not be uploaded', err);
          // The storage gave no answer: when our server still answers, only the storage is out of
          // reach. A page that is being left asks and sends nothing more.
          const storageOnly =
            err instanceof FloorPlanUploadBrokenError &&
            !isLeaving() &&
            (await checkFloorPlanUpload(siteId, blob, planFileName(blob)).then(
              () => true,
              planWasRefused,
            )) &&
            !isLeaving();
          if (!storageOnly && !planWasRefused(err)) {
            unanswered = { err };
            break;
          }
          // The rest of the layout is saved without it; the picture stays in this browser.
          left.set(key, err);
        }
      }
      if (uploaded.size > 0) {
        setHistory((h) => historyWithPlanKeys(h, uploaded));
        setDraft((d) => (d == null ? d : withPlanKeys(d, uploaded)));
      }
      // Sent without the plan, the layout would lose it for everybody.
      if (unanswered != null) {
        const { err } = unanswered;
        throw err instanceof ApiError ? err : new Error(t('errors.networkError'), { cause: err });
      }
      // A station style that no longer fits its station is drawn as the automatic model and not sent.
      // Always with its site type: the design sets it, whatever the site stored before.
      const documentOf = (d: DesignDraft) =>
        documentForSave(
          forSave({ ...withoutPlans(withPlanKeys(d, uploaded), left), siteType }),
          kept,
        );
      const document = documentOf(draft);
      const saved = await saveSiteLayoutDesign(siteId, theirs?.revision ?? revision, document);
      // The new revision is what is open now: it must not open again.
      openedRef.current = { siteKey, revision: saved.revision, nonce: openNonce };
      setRevision(saved.revision);
      setOlder((list) => list.filter((o) => !opened.includes(o)));
      setSavedStations(stationsOn(document.floors as DesignFloor[]));
      savedRef.current = withoutPlans(withPlanKeys(draft, uploaded), left);
      const latest = draftRef.current;
      const unchanged =
        latest != null &&
        latest.siteType === draft.siteType &&
        left.size === 0 &&
        sameDesign(documentOf(latest), document);
      setDraft((d) =>
        d == null ? d : { ...withPlanKeys(d, uploaded), baseRevision: saved.revision },
      );
      // Edits made while the save ran stay unsaved, kept in this browser on the new revision.
      setDirty(!unchanged);
      setLocalDirty(!unchanged);
      await autosaveRef.current;
      if (unchanged) {
        await deleteDraft(storage, siteKey).catch((err: unknown) => {
          console.warn('Deleting the saved layout changes from this browser failed', err);
        });
      }
      await Promise.all(
        withoutPicturesOf([...uploaded.keys()], waitingOlder).map((key) =>
          deletePlanImage(storage, key).catch((err: unknown) => {
            console.warn('Deleting an uploaded floor plan picture from this browser failed', err);
          }),
        ),
      );
      // The site too: its Details tab shows the site type of the design.
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId] });
      savedToast();
      if (left.size > 0) {
        setSaveError(new Error(savedWithoutPlanText([...left.values()], t)));
      }
    } catch (err) {
      if (isUnreadableConflict(err)) {
        setUnreadable(true);
        onUnreadable();
      } else if (getApiErrorCode(err) === 'SITE_LAYOUT_DESIGN_STALE') onStale();
      else setSaveError(serverRefusal(err, site.stations, t));
    } finally {
      setSaving(false);
    }
  };

  /** Saves this version over the one another user saved: on their revision, so a third save is noticed too. */
  const saveOverTheirs = async (forSave: (d: DesignDraft) => DesignDraft) => {
    savingOverRef.current = true;
    try {
      const { data, error } = await designQuery.refetch();
      if (data == null || error != null) {
        setSaveError(error);
        return;
      }
      await save(forSave, data);
    } finally {
      savingOverRef.current = false;
    }
  };

  /** Opens the changes made before the layout was saved again, as one change that Undo takes back. */
  const openOlder = () => {
    const [first] = waitingOlder;
    if (first == null) return;
    const opened = { ...first.draft, baseRevision: revision };
    setOlder((list) => list.map((o) => (o === first ? { ...o, draft: opened } : o)));
    commit(opened);
    setSkipped(first.skipped);
    setFloorIndex(0);
    setFitKey((k) => k + 1);
  };

  const deleteOlder = () => {
    const [first, ...rest] = waitingOlder;
    if (first == null) return;
    const pictures = withoutPicturesOf(localPlanKeys(first.draft), [
      ...rest,
      ...(draft == null ? [] : [{ draft }]),
    ]);
    setOlder((list) => list.filter((o) => o !== first));
    void Promise.all(pictures.map((key) => deletePlanImage(storage, key))).catch((err: unknown) => {
      console.warn('Deleting the layout changes kept in this browser failed', err);
    });
  };

  /** Drops the changes kept in this browser and opens the server design again. */
  const reopenFromServer = async (refetch: boolean) => {
    setLocalDirty(false);
    await autosaveRef.current;
    const pictures = draft == null ? [] : withoutPicturesOf(localPlanKeys(draft), waitingOlder);
    await Promise.all([
      deleteDraft(storage, siteKey),
      ...pictures.map((key) => deletePlanImage(storage, key)),
    ]).catch((err: unknown) => {
      console.warn('Deleting the layout changes kept in this browser failed', err);
    });
    if (refetch) {
      await designQuery.refetch();
    }
    setFitKey((k) => k + 1);
    setOpenNonce((n) => n + 1);
  };

  const exportFile = () => {
    if (draft == null) return;
    const url = URL.createObjectURL(
      new Blob([exportDraft(draft, skipped)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${siteKey.replace(/[^a-z0-9-]+/gi, '-')}-layout-draft.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /** Import replaces the draft as one unsaved change on the open revision. */
  const importFile = async (file: File) => {
    const r = importDraft(await file.text(), siteKey);
    if (!r.ok) {
      notify(
        t('layoutDesigner.notice.importFailed', {
          reason: t(`layoutDesigner.notice.importReasons.${r.reason}`),
        }),
      );
      return;
    }
    setDraft({ ...r.draft, baseRevision: revision });
    setSkipped(r.skipped);
    setHistory(emptyHistory());
    setFloorIndex(0);
    setFitKey((k) => k + 1);
    markChanged();
  };

  return {
    storage,
    siteKey,
    designQuery,
    siteType,
    layout,
    held,
    draft,
    floor,
    floorIndex,
    setFloorIndex,
    fitKey,
    history,
    dirty,
    saving,
    saveError,
    savedStations,
    skipped,
    warning,
    unreadable,
    older: waitingOlder[0] ?? null,
    commit,
    commitFloor,
    changeFloor,
    restore,
    travel,
    removeTimelineSteps,
    redrawn,
    applyRedraw,
    save,
    saveOverTheirs,
    openOlder,
    deleteOlder,
    reopenFromServer,
    exportFile,
    importFile,
  };
}
