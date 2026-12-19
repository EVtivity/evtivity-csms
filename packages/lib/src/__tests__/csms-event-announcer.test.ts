// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubClient } from '../pubsub.js';
import { setPubSub } from '../pubsub-instance.js';
import {
  ANNOUNCE_WINDOW_MS,
  announceCsmsEvent,
  resetCsmsEventAnnouncer,
  runAfterCommit,
  setCsmsEventPublisher,
} from '../csms-event-announcer.js';

const publish = vi.fn<(channel: string, payload: string) => Promise<void>>();

function published(): unknown[] {
  return publish.mock.calls.map(([channel, payload]) => {
    expect(channel).toBe('csms_events');
    return JSON.parse(payload) as unknown;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  publish.mockReset();
  publish.mockResolvedValue(undefined);
  setPubSub({ publish, subscribe: vi.fn() } as unknown as PubSubClient);
});

afterEach(() => {
  resetCsmsEventAnnouncer();
  setCsmsEventPublisher(null);
  vi.useRealTimers();
});

describe('announceCsmsEvent', () => {
  it('publishes the first notice of a key at once', () => {
    announceCsmsEvent('audit.changed', { eventType: 'audit.changed' });
    expect(published()).toEqual([{ eventType: 'audit.changed' }]);
  });

  it('coalesces a burst into the leading notice and one trailing notice with the last payload', () => {
    for (let n = 0; n < 10; n++) announceCsmsEvent('k', { eventType: 'x.y', n });
    expect(published()).toEqual([{ eventType: 'x.y', n: 0 }]);
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS);
    expect(published()).toEqual([
      { eventType: 'x.y', n: 0 },
      { eventType: 'x.y', n: 9 },
    ]);
    // The trailing notice opened a new window that ends quietly.
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('publishes at once again after a quiet window', () => {
    announceCsmsEvent('k', { eventType: 'x.y', n: 1 });
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS);
    expect(publish).toHaveBeenCalledTimes(1);
    announceCsmsEvent('k', { eventType: 'x.y', n: 2 });
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('holds a notice announced in a transaction until it commits', async () => {
    let commit: () => void = () => undefined;
    const running = runAfterCommit(async () => {
      announceCsmsEvent('k', { eventType: 'x.y', n: 1 });
      // A transaction longer than the window: still nothing before the commit.
      vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS * 3);
      await new Promise<void>((resolve) => (commit = resolve));
      return 'done';
    });
    await vi.advanceTimersByTimeAsync(ANNOUNCE_WINDOW_MS * 3);
    expect(publish).not.toHaveBeenCalled();
    commit();
    await expect(running).resolves.toBe('done');
    expect(published()).toEqual([{ eventType: 'x.y', n: 1 }]);
  });

  it('drops the notices of a rolled back transaction', async () => {
    await expect(
      runAfterCommit(async () => {
        announceCsmsEvent('k', { eventType: 'x.y' });
        await Promise.resolve();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS);
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes at once for a callback that outlives a rolled back transaction', async () => {
    let late: Promise<void> = Promise.resolve();
    await expect(
      runAfterCommit(async () => {
        late = (async () => {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          announceCsmsEvent('late', { eventType: 'x.late' });
        })();
        await Promise.resolve();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await vi.advanceTimersByTimeAsync(10);
    await late;
    expect(published()).toEqual([{ eventType: 'x.late' }]);
  });

  it('joins a transaction begun inside another to the outer commit', async () => {
    let inner = false;
    await runAfterCommit(async () => {
      await runAfterCommit(async () => {
        announceCsmsEvent('k', { eventType: 'x.y' });
        inner = true;
        await Promise.resolve();
      });
      expect(inner).toBe(true);
      expect(publish).not.toHaveBeenCalled();
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('publishes at once for a callback that outlives its transaction', async () => {
    let late: Promise<void> = Promise.resolve();
    await runAfterCommit(async () => {
      late = (async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
        announceCsmsEvent('late', { eventType: 'x.late' });
      })();
      await Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(10);
    await late;
    expect(published()).toEqual([{ eventType: 'x.late' }]);
  });

  it('keeps each key in its own window', () => {
    announceCsmsEvent('a', { eventType: 'x.a' });
    announceCsmsEvent('b', { eventType: 'x.b' });
    expect(published()).toEqual([{ eventType: 'x.a' }, { eventType: 'x.b' }]);
  });

  it('never throws when the publish rejects or throws', async () => {
    publish.mockRejectedValueOnce(new Error('redis down'));
    expect(() => announceCsmsEvent('k1', { eventType: 'x.y' })).not.toThrow();
    publish.mockImplementationOnce(() => {
      throw new Error('sync failure');
    });
    expect(() => announceCsmsEvent('k2', { eventType: 'x.y' })).not.toThrow();
    await vi.runOnlyPendingTimersAsync();
  });

  it('holds at most two publishes per key while Redis hangs', () => {
    publish.mockImplementation(() => new Promise<void>(() => undefined));
    for (let n = 0; n < 1000; n++) announceCsmsEvent('k', { eventType: 'x.y', n });
    vi.advanceTimersByTime(ANNOUNCE_WINDOW_MS);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('publishes with the client set for the announcer before the shared one', () => {
    const own = vi.fn<(channel: string, payload: string) => Promise<void>>();
    own.mockResolvedValue(undefined);
    setCsmsEventPublisher({ publish: own } as unknown as PubSubClient);
    announceCsmsEvent('k', { eventType: 'x.y' });
    expect(own).toHaveBeenCalledWith('csms_events', '{"eventType":"x.y"}');
    expect(publish).not.toHaveBeenCalled();
  });
});
