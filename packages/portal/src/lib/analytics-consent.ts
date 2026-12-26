// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useSyncExternalStore } from 'react';

/** What this visitor answered to the Google Analytics question; null: not asked yet. */
export type AnalyticsChoice = 'accepted' | 'declined' | null;

const KEY = 'portal_analytics_choice';
const listeners = new Set<() => void>();

function read(): AnalyticsChoice {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'accepted' || stored === 'declined' ? stored : null;
  } catch {
    // fail-open: storage is blocked, so the question comes again on the next visit
    return null;
  }
}

let choice = read();

export function analyticsChoice(): AnalyticsChoice {
  return choice;
}

/** Stores the answer in this browser; null asks again. */
export function setAnalyticsChoice(next: AnalyticsChoice): void {
  choice = next;
  try {
    if (next == null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch (err) {
    console.warn('The analytics choice is kept for this visit only', err);
  }
  for (const listener of listeners) listener();
}

// An answer in another tab counts here too: a withdrawal ends the script in every tab.
window.addEventListener('storage', (event) => {
  // A null key: the whole storage was cleared.
  if (event.key !== KEY && event.key !== null) return;
  choice = read();
  for (const listener of listeners) listener();
});

export function useAnalyticsChoice(): AnalyticsChoice {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, analyticsChoice);
}
