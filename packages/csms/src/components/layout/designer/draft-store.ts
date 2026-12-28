// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The unsaved changes of a site layout, kept in the browser (IndexedDB) until
// they are saved to the server: one draft per site, written shortly after each
// change. Export and Import move a draft as a JSON file.

import { tryParseJson } from '@evtivity/lib/safe-json';
import {
  DRAFT_VERSION,
  draftToJson,
  readDraft,
  type DesignDraft,
  type SkippedElement,
  type DesignFloor,
} from '@evtivity/lib/site-layout-design';
import { DESIGNER_DB_NAME } from './designer-browser-data';

/** Where drafts are kept: IndexedDB in the page, memory in tests. */
export interface DraftStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const DB_NAME = DESIGNER_DB_NAME;
const STORE = 'drafts';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(r.error ?? new Error('IndexedDB request failed'));
    };
  });
}

/** The browser's IndexedDB; rejects when the browser has none (private mode, blocked storage). */
export function indexedDbStorage(factory?: IDBFactory | null): DraftStorage {
  // Null: no IndexedDB at all (a test of the fallback); absent: the browser's own, if it has one.
  const idb =
    factory === undefined ? ('indexedDB' in globalThis ? globalThis.indexedDB : null) : factory;
  let db: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => {
    if (idb == null) return Promise.reject(new Error('IndexedDB is not available'));
    db ??= new Promise((resolve, reject) => {
      const r = idb.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(STORE);
      };
      r.onsuccess = () => {
        const opened = r.result;
        // Sign-out deletes the database: close so the delete is not blocked.
        opened.onversionchange = () => {
          opened.close();
          db = null;
        };
        resolve(opened);
      };
      r.onerror = () => {
        reject(r.error ?? new Error('IndexedDB could not open'));
      };
    });
    return db;
  };
  const store = async (mode: IDBTransactionMode) =>
    (await open()).transaction(STORE, mode).objectStore(STORE);
  return {
    get: async (key) => request<unknown>((await store('readonly')).get(key)),
    set: async (key, value) => {
      await request((await store('readwrite')).put(value, key));
    },
    delete: async (key) => {
      await request((await store('readwrite')).delete(key));
    },
  };
}

/** A storage that keeps drafts in memory (tests, and the page when IndexedDB is not available). */
export function memoryStorage(): DraftStorage {
  const map = new Map<string, unknown>();
  return {
    get: (key) => Promise.resolve(structuredClone(map.get(key))),
    set: (key, value) => {
      map.set(key, structuredClone(value));
      return Promise.resolve();
    },
    delete: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

/**
 * The storage of one signed-in user: every key carries the user id, so a
 * draft or floor plan picture is only ever read back by the user who made it
 * (`<userId>:draft:site:<siteId>`, `<userId>:plan:<imageKey>`).
 */
export function userStorage(storage: DraftStorage, userId: string): DraftStorage {
  const key = (k: string): string => `${userId}:${k}`;
  return {
    get: (k) => storage.get(key(k)),
    set: (k, value) => storage.set(key(k), value),
    delete: (k) => storage.delete(key(k)),
  };
}

const draftKey = (siteKey: string): string => `draft:${siteKey}`;

export function newDraft(
  siteKey: string,
  floors: DesignFloor[],
  now: Date = new Date(),
): DesignDraft {
  return { v: DRAFT_VERSION, siteKey, savedAt: now.toISOString(), floors };
}

/** The draft this browser keeps for a site as stored (read it with `readDraft`); null when none or unreadable storage. */
export async function storedDraft(storage: DraftStorage, siteKey: string): Promise<unknown> {
  try {
    return (await storage.get(draftKey(siteKey))) ?? null;
  } catch (err) {
    console.warn('Reading the unsaved layout changes kept in this browser failed', err);
    return null;
  }
}

/** Drops the draft this browser keeps for a site. */
export async function deleteDraft(storage: DraftStorage, siteKey: string): Promise<void> {
  await storage.delete(draftKey(siteKey));
}

/** Unsaved changes with the elements this version could not read. */
export interface KeptDraft {
  draft: DesignDraft;
  skipped: SkippedElement[];
}

// Changes from before another save wait for the user's answer under a key of their
// own, so the changes of the open drawing never write over them.
const olderKey = (siteKey: string): string => `older:${siteKey}`;

/** The older changes this browser keeps for a site as stored (read them with `olderDrafts`); null when none. */
export async function storedOlder(storage: DraftStorage, siteKey: string): Promise<unknown> {
  try {
    return (await storage.get(olderKey(siteKey))) ?? null;
  } catch (err) {
    console.warn('Reading the older layout changes kept in this browser failed', err);
    return null;
  }
}

/** Keeps the older changes of a site; an empty list deletes them. */
export async function saveOlder(
  storage: DraftStorage,
  siteKey: string,
  older: readonly KeptDraft[],
): Promise<void> {
  if (older.length === 0) await storage.delete(olderKey(siteKey));
  else {
    await storage.set(
      olderKey(siteKey),
      older.map((o) => JSON.parse(draftToJson(o.draft, o.skipped)) as unknown),
    );
  }
}

/** Saves the draft locally, the elements this version could not read included as they were. */
export async function saveDraft(
  storage: DraftStorage,
  draft: DesignDraft,
  skipped: readonly SkippedElement[] = [],
  now: Date = new Date(),
): Promise<DesignDraft> {
  const saved = { ...draft, savedAt: now.toISOString() };
  await storage.set(draftKey(draft.siteKey), JSON.parse(draftToJson(saved, skipped)) as unknown);
  return saved;
}

/** The draft as an Export file. */
export function exportDraft(draft: DesignDraft, skipped: readonly SkippedElement[] = []): string {
  return `${JSON.stringify(JSON.parse(draftToJson(draft, skipped)), null, 2)}\n`;
}

/** An Import file for `siteKey`: the draft, or why it cannot be used. */
export function importDraft(
  text: string,
  siteKey: string,
):
  | { ok: true; draft: DesignDraft; skipped: SkippedElement[] }
  | { ok: false; reason: 'notJson' | 'notDraft' | 'otherSite' } {
  const raw = tryParseJson(text);
  if (raw === undefined) return { ok: false, reason: 'notJson' };
  const read = readDraft(raw);
  if (!read.ok) return { ok: false, reason: 'notDraft' };
  if (read.draft.siteKey !== siteKey) return { ok: false, reason: 'otherSite' };
  return read;
}
