// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { writes } = vi.hoisted(() => ({ writes: [] as unknown[][] }));
vi.mock('@evtivity/database', () => ({
  client: (_strings: TemplateStringsArray, ...values: unknown[]) => {
    writes.push(values);
    return Promise.resolve([]);
  },
}));

import {
  arrivalOfEvent,
  judgedText,
  newestTimestamp,
  plainArrival,
  retryWindowMs,
  transactionArrival,
} from '../server/station-queue.js';
import type { StationQueue } from '../server/station-queue.js';
import type { HandlerContext } from '../server/middleware/pipeline.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-23T12:00:00Z');
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);

function context(queue: Partial<StationQueue> | null, messageId = 'msg-1'): HandlerContext {
  return {
    stationId: 'CS-1',
    stationDbId: 'sta_1',
    messageId,
    logger: { warn: vi.fn() },
    session: {
      queue:
        queue == null
          ? undefined
          : {
              watch: { empty: true, lagMs: 0, since: ago(HOUR) },
              emptyAt: ago(5 * HOUR),
              addedAt: ago(100 * DAY),
              relayed: false,
              retryWindowMs: HOUR,
              writtenAt: 0,
              ...queue,
            },
    },
  } as unknown as HandlerContext;
}
const WAITING = { empty: false, lagMs: null, since: ago(MIN) };
const at = (ms: number, offline?: boolean) => ({
  stationAt: ago(ms).toISOString(),
  offline,
  ordered: true,
});
const HELD = `lc-${'0'.repeat(32)}`;
const UNKNOWN = ago(130 * DAY).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  writes.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the arrival of a station message', () => {
  it('after an empty queue it is live, and a start is at most the retry time old', () => {
    expect(transactionArrival(context({}), at(1000)).arrival).toEqual({
      receivedAt: NOW.toISOString(),
      queued: false,
      floorAt: ago(HOUR).toISOString(),
    });
  });

  it('it may come from the queue until a message has the right time', () => {
    const ctx = context({ watch: WAITING });
    // Since the queue was last empty, and the time a refused message is repeated.
    expect(transactionArrival(ctx, at(DAY)).arrival).toMatchObject({
      queued: true,
      floorAt: ago(6 * HOUR).toISOString(),
    });
    expect(plainArrival(ctx).arrival?.queued).toBe(true);
    // A reading can overtake the queue.
    expect(transactionArrival(ctx, { ...at(1000), ordered: false }).arrival?.queued).toBe(true);
    expect(transactionArrival(ctx, at(1000)).arrival?.queued).toBe(false);
    expect(plainArrival(ctx).arrival?.queued).toBe(false);
    const never = context({ watch: WAITING, emptyAt: null });
    expect(transactionArrival(never, at(DAY)).arrival?.floorAt).toBe(UNKNOWN);
  });

  it('the message that shows the empty queue may itself have waited, up to the tolerance', () => {
    const ctx = context({ watch: WAITING });
    expect(transactionArrival(ctx, at(1000)).arrival).toMatchObject({ queued: false, first: true });
    expect(transactionArrival(ctx, at(1000)).arrival).not.toHaveProperty('first');
    const event = { receivedAt: NOW.toISOString(), queued: false, floorAt: UNKNOWN, first: true };
    expect(arrivalOfEvent(event, undefined).first).toBe(true);
  });

  it('a message marked offline is queued and says nothing about the queue', () => {
    const ctx = context({});
    expect(transactionArrival(ctx, at(2 * HOUR, true)).arrival).toMatchObject({
      queued: true,
      floorAt: ago(6 * HOUR).toISOString(),
    });
    expect(ctx.session.queue?.watch).toEqual({ empty: true, lagMs: 0, since: ago(HOUR) });
    expect(writes).toHaveLength(0);
  });

  it('a start that says it waited is told from one that only looks late', () => {
    const waited = (id: string, offline?: boolean) =>
      transactionArrival(context({ watch: WAITING }, id), at(DAY, offline)).arrival?.waited;
    expect(waited('msg-1')).toBeUndefined();
    expect(waited('msg-1', true)).toBe(true);
    expect(waited(HELD)).toBe(true);
    const event = { receivedAt: NOW.toISOString(), queued: true, floorAt: UNKNOWN, waited: true };
    expect(arrivalOfEvent(event, undefined).waited).toBe(true);
  });

  it('what a Local Controller held can be older than the empty queue', () => {
    for (const ctx of [context({ relayed: true }, HELD), context({ relayed: true })]) {
      const { arrival } = transactionArrival(ctx, at(DAY, true));
      expect(arrival).toMatchObject({ queued: true, floorAt: UNKNOWN });
    }
    const held = transactionArrival(context({ relayed: true }, HELD), at(1000));
    expect(held.arrival?.queued).toBe(true);
  });

  it('an empty queue is stored, at most every 10 minutes', () => {
    const ctx = context({ watch: WAITING });
    transactionArrival(ctx, at(DAY));
    expect(writes).toHaveLength(0);
    transactionArrival(ctx, at(1000));
    vi.setSystemTime(NOW.getTime() + MIN);
    transactionArrival(ctx, at(0));
    expect(writes).toEqual([[NOW.toISOString(), 'sta_1']]);
    expect(ctx.session.queue?.emptyAt).toEqual(new Date(NOW.getTime() + MIN));
    vi.setSystemTime(NOW.getTime() + 11 * MIN);
    transactionArrival(ctx, at(-11 * MIN));
    expect(writes).toHaveLength(2);
  });

  it('the time of a message is its newest reading', () => {
    const times = ['2026-12-23T10:00:00Z', '2026-12-23T12:00:00+01:00', '2026-12-23T09:00:00Z'];
    expect(newestTimestamp(times.map((timestamp) => ({ timestamp })))).toBe(times[1]);
    expect(newestTimestamp([])).toBeUndefined();
  });

  it('without a known queue the station is believed', () => {
    const none = transactionArrival(context(null), at(DAY));
    expect(none).toEqual({});
    expect(arrivalOfEvent(undefined, NOW)).toEqual({
      receivedAt: NOW,
      queued: true,
      floorAt: new Date(0),
    });
  });
});

describe('the retry time of a station', () => {
  it.each([
    ['nothing reported', 0, 0, HOUR],
    ['the example of the specification', 3, 60, HOUR],
    ['many attempts', 20, 60, 190 * 60_000],
    ['for days', 255, 60, 6 * HOUR],
    ['without an end', 1_000_000, 86_400, 6 * HOUR],
  ])('%s', (_name, attempts, interval, expected) => {
    expect(retryWindowMs(attempts, interval)).toBe(expected);
  });
});

it('keeps the text of the station while the time is the same', () => {
  expect(judgedText(NOW, '2026-12-23T13:00:00+01:00')).toBe('2026-12-23T13:00:00+01:00');
  expect(judgedText(undefined, 'x')).toBe('x');
  expect(judgedText(NOW, '2020-01-01T00:00:00Z')).toBe(NOW.toISOString());
});
