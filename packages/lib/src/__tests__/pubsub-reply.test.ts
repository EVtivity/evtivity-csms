// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Mock } from 'vitest';
import type { PubSubClient } from '../pubsub.js';
import { awaitPubSubReply, isSentMarker } from '../pubsub-reply.js';

type SubscribeFn = (
  channel: string,
  handler: (raw: string) => void,
) => Promise<{ unsubscribe: () => Promise<void> }>;

interface Harness {
  pubsub: PubSubClient;
  deliver: (raw: string) => void;
  unsubscribe: Mock<() => Promise<void>>;
  subscribe: Mock<SubscribeFn>;
}

function makeHarness(): Harness {
  const unsubscribe = vi.fn(async () => {});
  const ref: { handler: ((raw: string) => void) | null } = { handler: null };
  const subscribe = vi.fn<SubscribeFn>(async (_channel, handler) => {
    ref.handler = handler;
    return { unsubscribe };
  });
  const pubsub = { publish: vi.fn(), subscribe, close: vi.fn() } as unknown as PubSubClient;
  return {
    pubsub,
    subscribe,
    unsubscribe,
    deliver: (raw) => {
      ref.handler?.(raw);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('awaitPubSubReply', () => {
  it('sends after subscribing and resolves with the matching reply', async () => {
    const h = makeHarness();
    const send = vi.fn(async () => {
      expect(h.subscribe).toHaveBeenCalledWith('replies', expect.any(Function));
      h.deliver('not json');
      h.deliver('null');
      h.deliver(JSON.stringify({ commandId: 'other', value: 1 }));
      h.deliver(JSON.stringify({ commandId: 'cmd-1', value: 2 }));
    });

    const reply = await awaitPubSubReply<{ commandId: string; value: number }>(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cmd-1',
      timeoutMs: 1000,
      send,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(reply).toEqual({ commandId: 'cmd-1', value: 2 });
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  // Two OCPP server processes: the one without the station is not sure, the other one sends.
  it('ignores an overruled reply only after the sent marker', async () => {
    for (const marked of [true, false]) {
      const h = makeHarness();
      const reply = await awaitPubSubReply<{ commandId: string; offline?: boolean }>(h.pubsub, {
        replyChannel: 'replies',
        commandId: 'cmd-o',
        timeoutMs: 1000,
        overruledBySent: (r) => r['offline'] === true,
        send: async () => {
          if (marked) h.deliver(JSON.stringify({ commandId: 'cmd-o', sent: true }));
          h.deliver(JSON.stringify({ commandId: 'cmd-o', offline: true }));
          h.deliver(JSON.stringify({ commandId: 'cmd-o' }));
        },
      });
      expect(reply).toEqual(
        marked ? { commandId: 'cmd-o' } : { commandId: 'cmd-o', offline: true },
      );
    }
  });

  it('resolves null and unsubscribes when no reply arrives in time', async () => {
    vi.useFakeTimers();
    const h = makeHarness();

    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cmd-2',
      timeoutMs: 500,
      send: async () => {},
    });
    await vi.advanceTimersByTimeAsync(500);

    await expect(promise).resolves.toBeNull();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('rejects and unsubscribes when the send fails', async () => {
    const h = makeHarness();

    await expect(
      awaitPubSubReply(h.pubsub, {
        replyChannel: 'replies',
        commandId: 'cmd-3',
        timeoutMs: 1000,
        send: () => Promise.reject(new Error('redis down')),
      }),
    ).rejects.toThrow('redis down');
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('rejects when the subscription fails, without sending', async () => {
    const h = makeHarness();
    h.subscribe.mockRejectedValueOnce('no redis');
    const send = vi.fn(async () => {});

    await expect(
      awaitPubSubReply(h.pubsub, {
        replyChannel: 'replies',
        commandId: 'cmd-4',
        timeoutMs: 1000,
        send,
      }),
    ).rejects.toThrow('no redis');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when the timeout passes while subscribing', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const unsubscribe = vi.fn(async () => {});
    h.subscribe.mockImplementationOnce(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
      return { unsubscribe };
    });
    const send = vi.fn(async () => {});

    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cmd-5',
      timeoutMs: 100,
      send,
    });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(promise).resolves.toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('awaitPubSubReply measured from the sent marker (issue 76)', () => {
  const marker = (commandId: string): string => JSON.stringify({ commandId, sent: true });

  it('takes a reply 5 s after the send but 9 s after the publish', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const promise = awaitPubSubReply<{ commandId: string; ok: boolean }>(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-16',
      timeoutMs: 35_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    });
    // The CALL waits 4 s behind the station's other CALLs, then goes out.
    await vi.advanceTimersByTimeAsync(4_000);
    h.deliver(marker('cut-16'));
    await vi.advanceTimersByTimeAsync(4_900);
    h.deliver(JSON.stringify({ commandId: 'cut-16', ok: true }));
    await expect(promise).resolves.toEqual({ commandId: 'cut-16', ok: true });
  });

  it('gives up 5 s after the send when no reply came', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    let done = false;
    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-1',
      timeoutMs: 35_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    }).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    h.deliver(marker('cut-1'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    // A second marker does not restart the wait.
    h.deliver(marker('cut-1'));
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toBeNull();
    expect(h.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('ends at the total bound when the marker never comes (a stuck queue)', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    let done = false;
    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-2',
      timeoutMs: 35_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    }).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(34_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toBeNull();
  });

  it('ends at the total bound even after a late marker', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-3',
      timeoutMs: 35_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    });
    await vi.advanceTimersByTimeAsync(33_000);
    h.deliver(marker('cut-3'));
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(promise).resolves.toBeNull();
  });

  it('gives up when no marker came within the marker wait, and waits on once one came (review M3)', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    let done = false;
    const queued = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-4',
      timeoutMs: 15_000,
      sentWithinMs: 10_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    }).then((r) => {
      done = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(queued).resolves.toBeNull();
    // A marker within the wait keeps the reply wait of 5 s from it.
    const sent = awaitPubSubReply<{ commandId: string; ok: boolean }>(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cut-5',
      timeoutMs: 15_000,
      sentWithinMs: 10_000,
      replyAfterSentMs: 5_000,
      send: async () => {},
    });
    await vi.advanceTimersByTimeAsync(9_000);
    h.deliver(marker('cut-5'));
    await vi.advanceTimersByTimeAsync(4_900);
    h.deliver(JSON.stringify({ commandId: 'cut-5', ok: true }));
    await expect(sent).resolves.toEqual({ commandId: 'cut-5', ok: true });
  });

  it('never takes a sent marker as the reply, also without a wait from the send', async () => {
    vi.useFakeTimers();
    const h = makeHarness();
    const promise = awaitPubSubReply(h.pubsub, {
      replyChannel: 'replies',
      commandId: 'cmd-9',
      timeoutMs: 1_000,
      send: async () => {},
    });
    h.deliver(marker('cmd-9'));
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toBeNull();
  });
});

describe('isSentMarker (security review OE-I2)', () => {
  it('accepts only the exact marker shape', () => {
    expect(isSentMarker({ commandId: 'c', sent: true })).toBe(true);
    expect(isSentMarker({ commandId: 'c', sent: true, response: { status: 'Accepted' } })).toBe(
      false,
    );
    expect(isSentMarker({ commandId: 'c', sent: true, error: 'x' })).toBe(false);
    expect(isSentMarker({ commandId: 'c', sent: 'true' })).toBe(false);
    expect(isSentMarker({ commandId: 1, sent: true })).toBe(false);
    expect(isSentMarker({ sent: true, other: 'c' })).toBe(false);
    expect(isSentMarker({ sent: true })).toBe(false);
    expect(isSentMarker(null)).toBe(false);
    expect(isSentMarker([true, 'c'])).toBe(false);
  });

  it('a reply with extra fields and sent true is still a reply', async () => {
    const h = makeHarness();
    const reply = await awaitPubSubReply<{ commandId: string; sent: boolean; queued: boolean }>(
      h.pubsub,
      {
        replyChannel: 'replies',
        commandId: 'cmd-x',
        timeoutMs: 1000,
        send: async () => {
          h.deliver(JSON.stringify({ commandId: 'cmd-x', sent: true, queued: true }));
        },
      },
    );
    expect(reply).toEqual({ commandId: 'cmd-x', sent: true, queued: true });
  });
});
