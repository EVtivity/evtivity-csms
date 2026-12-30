// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createLogger } from '@evtivity/lib';

const logger = createLogger('dashboard-totals');

/**
 * All-time dashboard totals (session count, energy, revenue, electricity
 * cost) read every session of the user's sites. They are computed with the
 * live definition, at most once a minute per site scope and API process, and
 * shared by every user with that scope, so a dashboard request never scans
 * every session. The figures of today stay live.
 */
export const DASHBOARD_TOTALS_TTL_MS = 60_000;

/**
 * How long the uptime may show its last figure while a new one is calculated. An average over 30
 * days moves by 0.14 points in an hour at most, and an open page asks again within a minute.
 */
export const UPTIME_STALE_MS = 60 * 60_000;

/** Entries kept at most; the oldest is dropped beyond it. */
const MAX_ENTRIES = 500;

interface Entry {
  expiresAt: number;
  value: Promise<unknown>;
  /** The value is there, not still loading. */
  loaded: boolean;
  /** A newer value is being loaded beside this one. */
  refreshing: boolean;
}

const entries = new Map<string, Entry>();

/** The cache key of a site scope: every site, or the sorted site ids. */
export function siteScopeKey(siteIds: readonly string[] | null): string {
  return siteIds == null ? '*' : [...siteIds].sort().join(',');
}

/**
 * The cached value of `key`, loaded with `load` when missing or older than
 * the TTL. Concurrent callers share one load; a failed load is not kept.
 *
 * With `staleMs` a value up to that much older than the TTL is still
 * returned at once, while one load in the background replaces it, so nobody
 * waits for a slow figure that exists already. A first load that takes
 * longer than the TTL is shared, never started again beside itself.
 */
export function cachedDashboardTotals<T>(
  key: string,
  load: () => Promise<T>,
  now: number = Date.now(),
  staleMs = 0,
): Promise<T> {
  const hit = entries.get(key);
  if (hit != null && hit.expiresAt > now) return hit.value as Promise<T>;
  if (hit != null && hit.expiresAt + staleMs > now) {
    if (hit.loaded && !hit.refreshing) refresh(key, hit, load, now);
    return hit.value as Promise<T>;
  }

  const entry = keep(key, load(), now);
  entry.value.then(
    () => {
      entry.loaded = true;
    },
    () => {
      // fail-open: the caller gets the rejection; the entry is dropped so the next request loads again
      if (entries.get(key) === entry) entries.delete(key);
    },
  );
  return entry.value as Promise<T>;
}

function keep(key: string, value: Promise<unknown>, now: number): Entry {
  const entry: Entry = {
    expiresAt: now + DASHBOARD_TOTALS_TTL_MS,
    value,
    loaded: false,
    refreshing: false,
  };
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest == null) break;
    entries.delete(oldest);
  }
  return entry;
}

function refresh(key: string, old: Entry, load: () => Promise<unknown>, now: number): void {
  old.refreshing = true;
  load().then(
    (value) => {
      if (entries.get(key) === old) keep(key, Promise.resolve(value), now).loaded = true;
    },
    (err: unknown) => {
      // fail-open: the old value stays until it is too old, and the next request tries again
      old.refreshing = false;
      logger.warn({ err, figure: key.split(':', 1)[0] }, 'A dashboard figure was not refreshed');
    },
  );
}

/** Empties the cache (tests). */
export function clearDashboardTotalsCache(): void {
  entries.clear();
}
