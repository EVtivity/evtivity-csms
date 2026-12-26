// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The IndexedDB database the site layout designer keeps unsaved changes and
// floor plan pictures in, and its removal at sign-out. A small module of its
// own, so the sign-in code does not load the designer.

/** The designer's IndexedDB database (drafts and floor plan pictures of every user and site). */
export const DESIGNER_DB_NAME = 'evtivity-layout-designer';

/**
 * Deletes the designer's IndexedDB database: the next user on this browser
 * never opens the previous user's unsaved changes or floor plan pictures.
 * Fails open: without IndexedDB, or when the delete fails, it only warns.
 * A delete that open tabs block finishes once they close their connection
 * (the draft store closes it on a version change).
 */
export function clearDesignerBrowserData(factory?: IDBFactory | null): Promise<void> {
  const idb =
    factory === undefined ? ('indexedDB' in globalThis ? globalThis.indexedDB : null) : factory;
  if (idb == null) {
    console.warn('IndexedDB is not available; no layout designer data to clear');
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    try {
      const r = idb.deleteDatabase(DESIGNER_DB_NAME);
      r.onsuccess = () => {
        resolve();
      };
      r.onerror = () => {
        console.warn('Clearing the layout designer data in this browser failed', r.error);
        resolve();
      };
    } catch (err) {
      console.warn('Clearing the layout designer data in this browser failed', err);
      resolve();
    }
  });
}
