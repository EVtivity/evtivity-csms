// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createDedupMiddleware,
  clearDedupCache,
  MAX_DEDUP_ENTRIES_PER_STATION,
} from '../server/middleware/dedup.js';
import type { HandlerContext } from '../server/middleware/pipeline.js';

function createMockContext(stationId: string, messageId: string): HandlerContext {
  return {
    stationId,
    stationDbId: null,
    session: {
      stationId,
      stationDbId: null,
      connectedAt: new Date(),
      lastHeartbeat: new Date(),
      pendingMessages: new Map(),
      authenticated: true,
      ocppProtocol: 'ocpp2.1',
      bootStatus: null,
      readyAnnounced: false,
      dataPlan: 'wifi_or_wired',
      lastInboundAt: new Date(),
      answeredPing: false,
    },
    messageId,
    action: 'StatusNotification',
    protocolVersion: 'ocpp2.1',
    payload: {},
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    } as unknown as HandlerContext['logger'],
    eventBus: {
      publish: () => Promise.resolve(),
      subscribe: () => {},
      drain: () => Promise.resolve(true),
      track: <T>(work: Promise<T>) => work,
    },
    correlator: {} as unknown as HandlerContext['correlator'],
    dispatcher: {} as unknown as HandlerContext['dispatcher'],
  };
}

describe('Dedup middleware', () => {
  beforeEach(() => {
    clearDedupCache();
  });

  it('passes through unique messages', async () => {
    const middleware = createDedupMiddleware();
    const ctx = createMockContext('DEDUP-001', 'msg-1');
    let nextCalled = false;

    await middleware(ctx, async () => {
      nextCalled = true;
      ctx.response = { currentTime: '2024-01-01T00:00:00Z' };
    });

    expect(nextCalled).toBe(true);
    expect(ctx.response).toEqual({ currentTime: '2024-01-01T00:00:00Z' });
  });

  it('returns cached response for duplicate messageId from same station', async () => {
    const middleware = createDedupMiddleware();
    const expectedResponse = { currentTime: '2024-01-01T00:00:00Z' };

    // First call
    const ctx1 = createMockContext('DEDUP-002', 'msg-dup');
    await middleware(ctx1, async () => {
      ctx1.response = expectedResponse;
    });

    // Duplicate call
    const ctx2 = createMockContext('DEDUP-002', 'msg-dup');
    let nextCalled = false;
    await middleware(ctx2, async () => {
      nextCalled = true;
    });

    expect(nextCalled).toBe(false);
    expect(ctx2.response).toEqual(expectedResponse);
  });

  it('allows same messageId from different stations', async () => {
    const middleware = createDedupMiddleware();

    const ctx1 = createMockContext('DEDUP-003', 'msg-shared');
    await middleware(ctx1, async () => {
      ctx1.response = { from: 'station1' };
    });

    const ctx2 = createMockContext('DEDUP-004', 'msg-shared');
    let nextCalled = false;
    await middleware(ctx2, async () => {
      nextCalled = true;
      ctx2.response = { from: 'station2' };
    });

    expect(nextCalled).toBe(true);
    expect(ctx2.response).toEqual({ from: 'station2' });
  });

  it('does not re-cache when no response is set', async () => {
    const middleware = createDedupMiddleware();
    const ctx = createMockContext('DEDUP-006', 'msg-noresponse');

    // First call - next doesn't set response
    await middleware(ctx, async () => {
      // intentionally not setting ctx.response
    });

    // Second call with same messageId - should call next (not cached)
    let nextCalled = false;
    const ctx2 = createMockContext('DEDUP-006', 'msg-noresponse');
    await middleware(ctx2, async () => {
      nextCalled = true;
    });

    expect(nextCalled).toBe(true);
  });

  it('allows different messageIds from same station', async () => {
    const middleware = createDedupMiddleware();

    const ctx1 = createMockContext('DEDUP-005', 'msg-a');
    await middleware(ctx1, async () => {
      ctx1.response = { id: 'a' };
    });

    const ctx2 = createMockContext('DEDUP-005', 'msg-b');
    let nextCalled = false;
    await middleware(ctx2, async () => {
      nextCalled = true;
      ctx2.response = { id: 'b' };
    });

    expect(nextCalled).toBe(true);
    expect(ctx2.response).toEqual({ id: 'b' });
  });
});

describe('Dedup middleware: message identity', () => {
  beforeEach(() => {
    clearDedupCache();
  });

  async function run(
    middleware: ReturnType<typeof createDedupMiddleware>,
    ctx: HandlerContext,
    response: Record<string, unknown>,
  ): Promise<boolean> {
    let nextCalled = false;
    await middleware(ctx, async () => {
      nextCalled = true;
      ctx.response = response;
    });
    return nextCalled;
  }

  it('processes a reused message id with another action as a new message', async () => {
    const middleware = createDedupMiddleware();
    const first = createMockContext('DEDUP-ACT', 'msg-reused');
    await run(middleware, first, { currentTime: '2024-01-01T00:00:00Z' });

    const second = createMockContext('DEDUP-ACT', 'msg-reused');
    second.action = 'MeterValues';
    const called = await run(middleware, second, {});

    expect(called).toBe(true);
    expect(second.response).toEqual({});
  });

  it('processes a reused message id with another payload as a new message', async () => {
    const middleware = createDedupMiddleware();
    const first = createMockContext('DEDUP-PAY', 'msg-reused');
    first.action = 'Authorize';
    first.payload = { idToken: { idToken: 'A', type: 'ISO14443' } };
    await run(middleware, first, { idTokenInfo: { status: 'Accepted' } });

    const second = createMockContext('DEDUP-PAY', 'msg-reused');
    second.action = 'Authorize';
    second.payload = { idToken: { idToken: 'B', type: 'ISO14443' } };
    const called = await run(middleware, second, { idTokenInfo: { status: 'Invalid' } });

    expect(called).toBe(true);
    expect(second.response).toEqual({ idTokenInfo: { status: 'Invalid' } });

    // The newer message now answers its own retransmission.
    const retry = createMockContext('DEDUP-PAY', 'msg-reused');
    retry.action = 'Authorize';
    retry.payload = { idToken: { idToken: 'B', type: 'ISO14443' } };
    expect(await run(middleware, retry, {})).toBe(false);
    expect(retry.response).toEqual({ idTokenInfo: { status: 'Invalid' } });
  });

  // Finding F1: a station that lost power counts its message ids from 1 again.
  describe('a new connection of the station', () => {
    const on = (
      protocolVersion: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1',
      action: string,
      session: HandlerContext['session'] = createMockContext('DEDUP-CONN', '2').session,
    ): HandlerContext => ({
      ...createMockContext('DEDUP-CONN', '2'),
      session: { ...session, ocppProtocol: protocolVersion },
      protocolVersion,
      action,
      payload: { connectorId: 1, status: 'Available' },
    });

    it.each([
      // 1.6 message ids are unique on one WebSocket connection only (4.1.4).
      ['ocpp1.6', 'StatusNotification', true],
      ['ocpp1.6', 'MeterValues', true],
      // A transaction message sent again on a new connection counts once.
      ['ocpp1.6', 'StartTransaction', false],
      ['ocpp1.6', 'StopTransaction', false],
      // 2.x ids are unique over all connections, and a retry may keep its id.
      ['ocpp2.0.1', 'StatusNotification', false],
      ['ocpp2.1', 'TransactionEvent', false],
      ['ocpp2.1', 'NotifySettlement', false],
      // The reply carries the current time, and a boot always runs.
      ['ocpp1.6', 'BootNotification', true],
      ['ocpp2.1', 'BootNotification', true],
      ['ocpp2.1', 'Heartbeat', true],
    ] as const)(
      '%s %s with the id of the old one runs its handler: %s',
      async (v, action, runs) => {
        const middleware = createDedupMiddleware();
        await run(middleware, on(v, action), { first: true });
        expect(await run(middleware, on(v, action), { first: false })).toBe(runs);
      },
    );

    it('answers a 1.6 retry on the same connection from the cache', async () => {
      const middleware = createDedupMiddleware();
      const first = on('ocpp1.6', 'StatusNotification');
      await run(middleware, first, { first: true });
      const retry = { ...first };
      delete retry.response;
      expect(await run(middleware, retry, { first: false })).toBe(false);
      expect(retry.response).toEqual({ first: true });
    });
  });

  it('keeps at most MAX_DEDUP_ENTRIES_PER_STATION entries, dropping the oldest', async () => {
    const middleware = createDedupMiddleware();
    for (let i = 0; i <= MAX_DEDUP_ENTRIES_PER_STATION; i++) {
      await run(middleware, createMockContext('DEDUP-CAP', `msg-${String(i)}`), { n: i });
    }

    // msg-0 was evicted, so it runs again; the newest is still cached.
    expect(await run(middleware, createMockContext('DEDUP-CAP', 'msg-0'), { n: 0 })).toBe(true);
    const newest = `msg-${String(MAX_DEDUP_ENTRIES_PER_STATION)}`;
    expect(await run(middleware, createMockContext('DEDUP-CAP', newest), {})).toBe(false);
  });
});

describe('Dedup cleanup timer', () => {
  it('removes expired entries after TTL passes', async () => {
    vi.useFakeTimers({ now: 0 });
    vi.resetModules();

    const { createDedupMiddleware: freshCreate } = await import('../server/middleware/dedup.js');

    const middleware = freshCreate();

    const ctx = createMockContext('TIMER-001', 'msg-timer');
    await middleware(ctx, async () => {
      ctx.response = { ok: true };
    });

    // Advance past TTL (5 min) and one cleanup interval (60s)
    const DEDUP_TTL_MS = 5 * 60 * 1000;
    const CLEANUP_INTERVAL_MS = 60 * 1000;
    vi.advanceTimersByTime(DEDUP_TTL_MS + CLEANUP_INTERVAL_MS + 1);

    // Entry should be cleaned up, so next should be called again
    const ctx2 = createMockContext('TIMER-001', 'msg-timer');
    let nextCalled = false;
    await middleware(ctx2, async () => {
      nextCalled = true;
      ctx2.response = { ok: true };
    });

    expect(nextCalled).toBe(true);

    vi.useRealTimers();
  });

  it('startCleanup only creates one timer even when called multiple times', async () => {
    vi.useFakeTimers({ now: 0 });
    vi.resetModules();

    const { createDedupMiddleware: freshCreate } = await import('../server/middleware/dedup.js');

    // Multiple calls should only register one interval
    freshCreate();
    const spyCalls = vi.getTimerCount();
    freshCreate();
    freshCreate();
    // Timer count should not increase after first createDedupMiddleware
    expect(vi.getTimerCount()).toBe(spyCalls);

    vi.useRealTimers();
  });
});
