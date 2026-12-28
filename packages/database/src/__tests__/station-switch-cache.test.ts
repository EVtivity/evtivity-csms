// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The cached switches of a start (Free Vend, Autocharge): a value read before
// a clear is never stored, and no process that does not clear them reads them.

import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { StationSwitchCache } from '../lib/station-switch-cache.js';

const onError = vi.fn();

function deferred(): { promise: Promise<boolean>; resolve: (v: boolean) => void } {
  let resolve: (v: boolean) => void = () => {};
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
  onError.mockReset();
});

describe('StationSwitchCache', () => {
  it('reads once within 60 seconds and again after', async () => {
    vi.useFakeTimers();
    const cache = new StationSwitchCache();
    const load = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    expect(await cache.read('CS-1', load, onError)).toBe(true);
    vi.advanceTimersByTime(59_999);
    expect(await cache.read('CS-1', load, onError)).toBe(true);
    // A lost invalidation ends here.
    vi.advanceTimersByTime(1);
    expect(await cache.read('CS-1', load, onError)).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('never stores a read that began before the clear, and reads again', async () => {
    const cache = new StationSwitchCache();
    const old = deferred();
    const load = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue(true);
    const read = cache.read('CS-1', load, onError);
    cache.clear();
    old.resolve(false);
    expect(await read).toBe(true);
    expect(await cache.read('CS-1', load, onError)).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('stores nothing while every read meets a clear', async () => {
    const cache = new StationSwitchCache();
    const load = vi.fn(() => {
      cache.clear();
      return Promise.resolve(true);
    });
    expect(await cache.read('CS-1', load, onError)).toBe(true);
    expect(load).toHaveBeenCalledTimes(3);
    expect(await cache.read('CS-1', () => Promise.resolve(false), onError)).toBe(false);
  });

  it('keeps the cached value over a failed read, but none from before a clear', async () => {
    vi.useFakeTimers();
    const cache = new StationSwitchCache();
    const failing = vi.fn().mockRejectedValue(new Error('db down'));
    await cache.read('CS-1', () => Promise.resolve(true), onError);
    vi.advanceTimersByTime(60_000);
    expect(await cache.read('CS-1', failing, onError)).toBe(true);
    cache.clear();
    expect(await cache.read('CS-1', failing, onError)).toBe(false);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

const PACKAGES = new URL('../../../', import.meta.url);

function sources(pkg: string): { file: string; text: string }[] {
  const root = new URL(`${pkg}/src/`, PACKAGES);
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.includes('__'))
    .map((f) => ({ file: `${pkg}/src/${f}`, text: readFileSync(new URL(f, root), 'utf8') }));
}

describe('who reads the cached switches', () => {
  it('is the API and the OCPP server, the processes that clear them', () => {
    const readers = ['worker', 'services', 'ocpi', 'payments']
      .flatMap(sources)
      .filter(({ text }) => /isSiteFreeVendEnabledByStation|isAutochargeEnabled/.test(text))
      .map(({ file }) => file);
    // A new reader needs `free_vend` and `autocharge` in its cache_invalidate handler first.
    expect(readers).toEqual([]);
  });

  it('are cleared by every writer of charging_stations.site_id', () => {
    const packages = ['api', 'services', 'worker', 'ocpp', 'ocpi', 'payments', 'css'];
    const silent = [...packages.flatMap(sources), ...sources('database')]
      // The seeds run before any process serves.
      .filter(({ file }) => !/\/seed[^/]*\.ts$/.test(file))
      .flatMap(({ file, text }) =>
        text.includes('await invalidateStationSiteCaches(')
          ? []
          : stationSiteWrites(text).map((write) => `${file}: ${write}`),
      );
    expect(silent).toEqual([
      // Values gathered in a variable, read by a person: none holds the site.
      'api/src/routes/css.ts: csUpdates',
    ]);
  });

  it('the guard sees each way to write the site', () => {
    const writes = (text: string) => stationSiteWrites(text);
    expect(writes('db.update(chargingStations).set({ siteId, updatedAt }).where(x)')).toEqual([
      'siteId',
    ]);
    expect(writes('tx\n .update(chargingStations)\n .set(values)\n .where(x)')).toEqual(['values']);
    expect(
      writes('insert(chargingStations).values(v).onConflictDoUpdate({ set: { siteId: a } }).x'),
    ).toEqual(['siteId']);
    expect(writes('sql`UPDATE charging_stations SET a = 1, site_id = ${b} WHERE id = 1`')).toEqual([
      'site_id',
    ]);
    // Reads, conditions and inserts of a new station are no move.
    expect(writes('db.update(chargingStations).set({ a: 1 }).where(eq(c.siteId, d))')).toEqual([]);
    expect(writes('sql`UPDATE charging_stations SET a = 1 WHERE site_id = ${b}`')).toEqual([]);
    expect(writes('db.insert(chargingStations).values({ siteId }).returning()')).toEqual([]);
  });
});

/** The argument of the call that opens at `open` (its bracket included in the search). */
function argument(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i] ?? '')) depth++;
    if (')]}'.includes(text[i] ?? '') && --depth === 0) return text.slice(open + 1, i).trim();
  }
  return text.slice(open + 1);
}

/** Every statement that may change the site of an existing station. */
function stationSiteWrites(text: string): string[] {
  const found: string[] = [];
  const check = (value: string): void => {
    if (!value.startsWith('{')) found.push(value);
    else if (/\bsiteId\b/.test(value)) found.push('siteId');
  };
  for (const match of text.matchAll(/\bupdate\(chargingStations\)\s*\.set\(/g)) {
    check(argument(text, match.index + match[0].length - 1));
  }
  for (const match of text.matchAll(
    /\binsert\(chargingStations\)(?:(?!;\n)[\s\S])*?\.onConflictDoUpdate\(/g,
  )) {
    const conflict = argument(text, match.index + match[0].length - 1);
    const set = /\bset:\s*/.exec(conflict);
    check(set == null ? conflict : conflict.slice(set.index + set[0].length));
  }
  for (const match of text.matchAll(/UPDATE\s+charging_stations\b((?:(?!\bWHERE\b)[^`])*)/gi)) {
    if (/\bsite_id\s*=/.test(match[1] ?? '')) found.push('site_id');
  }
  return found;
}
