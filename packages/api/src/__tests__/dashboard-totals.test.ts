// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  cachedDashboardTotals,
  clearDashboardTotalsCache,
  DASHBOARD_TOTALS_TTL_MS,
  siteScopeKey,
  UPTIME_STALE_MS,
} from '../lib/dashboard-totals.js';

describe('cachedDashboardTotals', () => {
  beforeEach(() => {
    clearDashboardTotalsCache();
  });

  it('loads once per minute and scope, shared by concurrent callers', async () => {
    const load = vi.fn().mockResolvedValue({ totalSessions: 5 });
    const [a, b] = await Promise.all([
      cachedDashboardTotals('stats:*', load, 1_000),
      cachedDashboardTotals('stats:*', load, 1_001),
    ]);
    expect(a).toEqual({ totalSessions: 5 });
    expect(b).toBe(a);
    await cachedDashboardTotals('stats:*', load, 1_000 + DASHBOARD_TOTALS_TTL_MS - 1);
    expect(load).toHaveBeenCalledTimes(1);

    await cachedDashboardTotals('stats:*', load, 1_000 + DASHBOARD_TOTALS_TTL_MS);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps each site scope apart', async () => {
    const load = vi.fn().mockResolvedValue(1);
    await cachedDashboardTotals(`stats:${siteScopeKey(['sit_b', 'sit_a'])}`, load, 0);
    await cachedDashboardTotals(`stats:${siteScopeKey(['sit_a', 'sit_b'])}`, load, 0);
    await cachedDashboardTotals(`stats:${siteScopeKey(null)}`, load, 0);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed load', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('database down')).mockResolvedValueOnce(7);
    await expect(cachedDashboardTotals('k', load, 0)).rejects.toThrow('database down');
    await expect(cachedDashboardTotals('k', load, 1)).resolves.toBe(7);
  });

  describe('with a value that may be older', () => {
    const LATER = DASHBOARD_TOTALS_TTL_MS;
    const ask = (load: () => Promise<number>, now: number) =>
      cachedDashboardTotals('uptime:*', load, now, UPTIME_STALE_MS);
    /** A load that ends when the test says so. */
    const slow = () => {
      let end: (value: number) => void = () => {};
      let fail: (reason: Error) => void = () => {};
      const load = vi.fn(
        () =>
          new Promise<number>((resolve, reject) => {
            end = resolve;
            fail = reject;
          }),
      );
      return {
        load,
        end: (v: number) => {
          end(v);
        },
        fail: () => {
          fail(new Error('database down'));
        },
      };
    };

    it('returns the last value at once and loads the new one once', async () => {
      await ask(() => Promise.resolve(1), 0);
      const next = slow();
      expect(await Promise.all([ask(next.load, LATER), ask(next.load, LATER + 1)])).toEqual([1, 1]);
      expect(next.load).toHaveBeenCalledTimes(1);
      next.end(2);
      await vi.waitFor(async () => {
        expect(await ask(next.load, LATER + 2)).toBe(2);
      });
      expect(next.load).toHaveBeenCalledTimes(1);
    });

    it('waits for a new value when the last one is too old', async () => {
      await ask(() => Promise.resolve(1), 0);
      expect(await ask(() => Promise.resolve(2), LATER + UPTIME_STALE_MS)).toBe(2);
    });

    it('shares a first load that takes longer than a minute', async () => {
      const first = slow();
      const both = Promise.all([ask(first.load, 0), ask(first.load, LATER + 5)]);
      first.end(3);
      expect(await both).toEqual([3, 3]);
      expect(first.load).toHaveBeenCalledTimes(1);
    });

    it('keeps the last value when a refresh fails, and tries again', async () => {
      await ask(() => Promise.resolve(1), 0);
      const failing = slow();
      expect(await ask(failing.load, LATER)).toBe(1);
      failing.fail();
      const again = vi.fn().mockResolvedValue(4);
      await vi.waitFor(async () => {
        expect(await ask(again, LATER + 1)).toBe(4);
      });
      expect(again).toHaveBeenCalledTimes(1);
    });

    it('drops a refresh that ends after the cache was emptied', async () => {
      await ask(() => Promise.resolve(1), 0);
      const late = slow();
      await ask(late.load, LATER);
      clearDashboardTotalsCache();
      late.end(9);
      expect(await ask(() => Promise.resolve(5), LATER + 1)).toBe(5);
      expect(await ask(() => Promise.resolve(6), LATER + 2)).toBe(5);
    });
  });
});
