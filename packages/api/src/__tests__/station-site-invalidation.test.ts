// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  publish: vi.fn(),
  clearFreeVendCache: vi.fn(),
  clearAutochargeCache: vi.fn(),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({ getPubSub: () => ({ publish: m.publish }) }));
vi.mock('@evtivity/database', () => ({
  clearFreeVendCache: m.clearFreeVendCache,
  clearAutochargeCache: m.clearAutochargeCache,
}));

import {
  invalidateFreeVendCaches,
  invalidateStationSiteCaches,
} from '../lib/station-site-invalidation.js';

const log = { warn: vi.fn() };
const messages = () => m.publish.mock.calls.map((c) => [c[0], JSON.parse(c[1] as string)]);

beforeEach(() => {
  vi.clearAllMocks();
  m.publish.mockResolvedValue(undefined);
});

describe('Free Vend cache invalidation', () => {
  it('clears this process and tells the others', async () => {
    await invalidateFreeVendCaches(log);
    expect(m.clearFreeVendCache).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([['cache_invalidate', { kind: 'free_vend' }]]);
  });

  it('keeps the switch when the message is lost', async () => {
    m.publish.mockRejectedValue(new Error('redis down'));
    await expect(invalidateFreeVendCaches(log)).resolves.toBeUndefined();
    expect(m.clearFreeVendCache).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('clears Free Vend and Autocharge for a station that moved', async () => {
    await invalidateStationSiteCaches(log);
    expect(m.clearFreeVendCache).toHaveBeenCalledTimes(1);
    expect(m.clearAutochargeCache).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([
      ['cache_invalidate', { kind: 'free_vend' }],
      ['cache_invalidate', { kind: 'autocharge' }],
    ]);
  });
});
