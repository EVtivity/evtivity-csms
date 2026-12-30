// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/auth', () => ({ useAuth: { getState: () => ({}) } }));
vi.mock('@/components/ai/usage/usage-notices', () => ({ useAiUsageNotices: {} }));

import { InvalidationBatcher } from '../use-event-stream';

const invalidateQueries = vi.fn();
let batcher: InvalidationBatcher;

beforeEach(() => {
  vi.useFakeTimers();
  invalidateQueries.mockReset();
  batcher = new InvalidationBatcher({ invalidateQueries } as unknown as QueryClient);
});
afterEach(() => {
  batcher.destroy();
  vi.useRealTimers();
});

describe('InvalidationBatcher', () => {
  it('reads a list once for a burst of events', () => {
    batcher.add([['stations']]);
    vi.advanceTimersByTime(1_000);
    batcher.add([['stations']]);
    vi.advanceTimersByTime(60_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['stations'] });
  });

  it('reads once more for an event whose cached reply may be cleared after the running delay', () => {
    batcher.add([['stations']]);
    vi.advanceTimersByTime(4_500);
    batcher.add([['stations']]);
    vi.advanceTimersByTime(500);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  it('never reads a list more than once per delay under a steady stream of events', () => {
    for (let ms = 0; ms < 20_000; ms += 100) {
      batcher.add([['stations']]);
      vi.advanceTimersByTime(100);
    }
    expect(invalidateQueries.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('refreshes at once and only once more for 64 changes of one job', () => {
    for (let i = 0; i < 64; i++) batcher.addNow([['ai', 'insights']]);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  it('refreshes at once again for an event after the gap', () => {
    batcher.addNow([['support-cases']]);
    vi.advanceTimersByTime(1_000);
    batcher.addNow([['support-cases']]);
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
  });

  it('refreshes nothing after the page is gone', () => {
    batcher.addNow([['ai', 'insights']]);
    batcher.addNow([['ai', 'insights']]);
    batcher.destroy();
    vi.advanceTimersByTime(60_000);
    expect(invalidateQueries).toHaveBeenCalledTimes(1);
  });
});
