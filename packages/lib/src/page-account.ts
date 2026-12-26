// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Browser-safe: imported by the CSMS and the portal through `@evtivity/lib/page-account`.

/**
 * The request header that names the account a page was loaded for. Every tab of a
 * browser shares the session cookie, so a tab from before another person signed in would
 * otherwise write into that person's account. The API refuses a write whose header names
 * another account than the session (409 SESSION_ACCOUNT_CHANGED); the page then reloads.
 */
export const PAGE_ACCOUNT_HEADER = 'X-Page-Account';

/** The error code of that refusal. */
export const SESSION_ACCOUNT_CHANGED = 'SESSION_ACCOUNT_CHANGED';

export interface PageAccount {
  /** The account this tab shows, null while signed out. */
  id: () => string | null;
  /** Sets it after a sign-in, a page load or a sign-out, and tells the other tabs. */
  set: (id: string | null) => void;
  /**
   * Whether this browser was signed in, for a session the server no longer knows. Forgets
   * it, so the next visit is not told that a session expired.
   */
  expired: () => boolean;
  /** Loads the page again, once, for the account the browser is signed in with now. */
  reload: () => void;
}

/**
 * The account of this tab. Another tab that signs in or out changes the stored value; a
 * tab that shows somebody else then loads again. Without storage (a private window) only
 * the API's refusal is left.
 */
export function createPageAccount(storageKey: string): PageAccount {
  let current: string | null = null;
  let reloading = false;
  const reload = (): void => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  };
  window.addEventListener('storage', (event) => {
    if (event.key !== storageKey || current == null) return;
    if (event.newValue !== current) reload();
  });
  return {
    id: () => current,
    set: (id) => {
      if (id === current) return;
      current = id;
      try {
        localStorage.setItem(storageKey, id ?? '');
      } catch (err) {
        console.warn('Local storage unavailable, other tabs do not learn of this sign-in', err);
      }
    },
    expired: () => {
      let stored: string | null = null;
      try {
        stored = localStorage.getItem(storageKey);
        localStorage.setItem(storageKey, '');
      } catch (err) {
        console.warn('Local storage unavailable, the sign-in of this browser is not known', err);
      }
      return current != null || (stored != null && stored !== '');
    },
    reload,
  };
}
