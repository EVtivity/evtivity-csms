// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The health snapshot the cycle stores after its send: built from the cycle's
// allocation and the records the send left, never awaited, and a failure only
// logs (it never reaches the cycle).

import { describe, expect, it, vi } from 'vitest';
import type { SiteLimitHealth } from '@evtivity/load-rules/station-limit-status';
import { storeHealthAfterSend } from '../load-management-health.js';
import type { SiteLimitHealthAllocation } from '@evtivity/load-rules/load-limit-views';

const NOW = Date.UTC(2026, 11, 11, 12);

const allocation = {
  status: {
    totalDrawKw: 12,
    stations: [{ id: 'sta_a', stationId: 'CS-A', circuitId: 'cir_1', isOnline: false }],
  },
  hierarchy: [
    {
      type: 'circuit',
      id: 'cir_1',
      name: 'Circuit',
      maxContinuousKw: 40,
      safetyMarginKw: 0,
      currentDrawKw: 12,
      children: [],
      stations: [],
    },
  ],
  reservedKw: new Map([['sta_a', 11]]),
  allocations: [],
  heldStations: new Set<string>(),
} as unknown as SiteLimitHealthAllocation;

const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

describe('storeHealthAfterSend', () => {
  it('stores the health built from the records the send left', () => {
    let built: SiteLimitHealth | undefined;
    const store = vi.fn((derive: (applied: unknown) => SiteLimitHealth) => {
      built = derive([]);
      return Promise.resolve();
    });
    storeHealthAfterSend('sit_1', log(), store, { allocation, nowMs: NOW });
    expect(store).toHaveBeenCalledTimes(1);
    expect(built).toMatchObject({ drawKw: 12, capacityKw: 40, overCapacity: false });
    expect(built?.stations).toEqual([
      {
        id: 'sta_a',
        stationId: 'CS-A',
        limitStatus: [{ state: 'offline_power_kept', severity: 'warning' }],
      },
    ]);
  });

  it('stores nothing before the cycle allocated', () => {
    const store = vi.fn(() => Promise.resolve());
    storeHealthAfterSend('sit_1', log(), store, {});
    storeHealthAfterSend('sit_1', log(), undefined, { allocation, nowMs: NOW });
    expect(store).not.toHaveBeenCalled();
  });

  it('logs a failed store, thrown or rejected, and never throws', async () => {
    const rejected = log();
    expect(() =>
      storeHealthAfterSend('sit_1', rejected, () => Promise.reject(new Error('down')), {
        allocation,
        nowMs: NOW,
      }),
    ).not.toThrow();
    await vi.waitFor(() => {
      expect(rejected.warn).toHaveBeenCalledWith(
        expect.objectContaining({ siteId: 'sit_1' }),
        expect.stringContaining('health not stored'),
      );
    });
    const thrown = log();
    expect(() =>
      storeHealthAfterSend(
        'sit_1',
        thrown,
        () => {
          throw new Error('down');
        },
        { allocation, nowMs: NOW },
      ),
    ).not.toThrow();
    expect(thrown.warn).toHaveBeenCalledTimes(1);
  });
});
