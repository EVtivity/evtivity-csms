// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Item {
  stationUuid: string;
  event: { type: string };
  waitedMs: number;
}
type Result = { changed: boolean } | { error: unknown };

/** One transaction the queue asked for; the test ends it. */
interface Turn {
  items: Item[];
  end: (results?: Result[]) => void;
  fail: (err: unknown) => void;
}

const turns = vi.hoisted(() => [] as unknown[]) as Turn[];
/** Each statement transaction the queue opened, by its lock timeout. */
const lockTimeouts = vi.hoisted(() => [] as unknown[]);
const storeRecompute = vi.hoisted(() =>
  vi.fn<(sql: unknown, target: { stationOcppIds: string[] }) => Promise<string[]>>(),
);
const addJobs = vi.hoisted(() => vi.fn<(siteIds: string[], trigger: string) => Promise<void>>());
const markStale = vi.hoisted(() =>
  vi.fn<(sql: unknown, stationOcppIds: string[]) => Promise<boolean>>(),
);
vi.mock('@evtivity/database', () => ({
  markLoadManagementStale: markStale,
  isPgLockTimeout: (err: unknown) => (err as { code?: string } | null)?.code === '55P03',
  withLockTimeout: (_sql: unknown, ms: number, work: (tx: unknown) => Promise<unknown>) => {
    lockTimeouts.push(ms);
    return work('tx');
  },
  storeLoadManagementRecompute: storeRecompute,
  addLoadManagementRecomputeJobs: addJobs,
  applyStationLimitEvents: (_sql: unknown, items: Item[], options: { lockTimeoutMs?: number }) =>
    new Promise<Result[]>((resolve, reject) => {
      lockTimeouts.push(options.lockTimeoutMs);
      turns.push({
        items,
        end: (results) => {
          resolve(results ?? items.map(() => ({ changed: true })));
        },
        fail: reject,
      });
    }),
}));

const {
  MAX_EVENTS_PER_TRANSACTION,
  SITE_ROW_LOCK_TIMEOUT_MS,
  SiteRowQueue,
  messageConnections,
  siteRowConcurrency,
  warnWithoutMessageConnections,
} = await import('../server/site-row-queue.js');
const { defaultConnectionAuthConcurrency } = await import('../server/connection-auth-limiter.js');

// Station `a3` is at site `a`.
let nowMs = 0;
const lookups = {
  resolveStationUuid: vi.fn((id: string) => Promise.resolve<string | null>(id)),
  resolveSiteId: vi.fn((id: string) => Promise.resolve<string | null>(id.slice(0, 1))),
};
const boot = { type: 'boot' } as const;
/** `lock_timeout` ended the wait for the site row. */
const rowHeld = Object.assign(new Error('lock timeout'), { code: '55P03' });
const warn = vi.fn();
const tracked: Promise<unknown>[] = [];

function queueOf(maxConcurrent: number): InstanceType<typeof SiteRowQueue> {
  return new SiteRowQueue({
    sql: {} as never,
    lookups,
    logger: { warn },
    track: (work) => tracked.push(work),
    maxConcurrent,
    now: () => nowMs,
  });
}

/** Lets every promise that can go on do so (no timer runs in the queue). */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const stationsOf = (turn: Turn | undefined): string[] =>
  (turn?.items ?? []).map((i) => i.stationUuid);

beforeEach(() => {
  turns.length = 0;
  nowMs = 0;
  lockTimeouts.length = 0;
  tracked.length = 0;
  vi.clearAllMocks();
  storeRecompute.mockReset().mockResolvedValue(['sit_a']);
  addJobs.mockReset().mockResolvedValue(undefined);
  markStale.mockReset().mockResolvedValue(true);
});

describe('SiteRowQueue', () => {
  it('holds one connection for a site and applies what waited together, in order', async () => {
    const queue = queueOf(5);
    const done: string[] = [];
    const events = ['a1', 'a2', 'a3', 'a2'].map((id, i) =>
      queue.applyLimitEvent(id, boot).then(() => done.push(`${id}#${String(i)}`)),
    );
    await flush();
    expect(turns).toHaveLength(1);
    expect(stationsOf(turns[0])).toEqual(['a1']);
    turns[0]?.end();
    await flush();
    expect(turns).toHaveLength(2);
    expect(stationsOf(turns[1])).toEqual(['a2', 'a3', 'a2']);
    turns[1]?.end();
    await Promise.all(events);
    expect(done).toEqual(['a1#0', 'a2#1', 'a3#2', 'a2#3']);
  });

  it('lets another site go on while the row of one is held', async () => {
    const queue = queueOf(2);
    void queue.applyLimitEvent('a1', boot);
    void queue.applyLimitEvent('a2', boot);
    const other = queue.applyLimitEvent('b1', boot);
    await flush();
    expect(turns.map(stationsOf)).toEqual([['a1'], ['b1']]);
    turns[1]?.end();
    await expect(other).resolves.toBe(true);
  });

  it('never uses more connections than its bound, and gives waiting sites their turn first', async () => {
    const queue = queueOf(2);
    for (const id of ['a1', 'b1', 'c1', 'd1', 'a2']) void queue.applyLimitEvent(id, boot);
    await flush();
    expect(turns.map(stationsOf)).toEqual([['a1'], ['b1']]);
    turns[0]?.end();
    await flush();
    expect(turns.map(stationsOf)).toEqual([['a1'], ['b1'], ['c1']]);
    turns[1]?.end();
    turns[2]?.end();
    await flush();
    // Site a came back behind d.
    expect(turns.slice(3).map(stationsOf)).toEqual([['d1'], ['a2']]);
  });

  it('counts statements in the bound and keeps their place between the events', async () => {
    const queue = queueOf(1);
    const order: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = queue.run('a1', async () => {
      order.push('statement 1');
      await held;
      return 7;
    });
    await flush();
    void queue.applyLimitEvent('a2', boot);
    await flush();
    void queue.run('a3', () => Promise.resolve(order.push('statement 2')));
    await flush();
    void queue.applyLimitEvent('a4', boot);
    void queue.applyLimitEvent('b1', boot);
    await flush();
    expect(order).toEqual(['statement 1']);
    expect(turns).toHaveLength(0);
    release();
    await expect(first).resolves.toBe(7);
    await flush();
    // One connection: site a and site b take turns.
    expect(stationsOf(turns[0])).toEqual(['b1']);
    turns[0]?.end();
    await flush();
    expect(stationsOf(turns[1])).toEqual(['a2']);
    expect(order).toEqual(['statement 1']);
    turns[1]?.end();
    await flush();
    expect(order).toEqual(['statement 1', 'statement 2']);
    expect(stationsOf(turns[2])).toEqual(['a4']);
  });

  it('bounds one transaction, so a cycle gets the row in between', async () => {
    const queue = queueOf(1);
    void queue.applyLimitEvent('a0', boot);
    await flush();
    for (let i = 1; i <= MAX_EVENTS_PER_TRANSACTION + 1; i++) {
      void queue.applyLimitEvent(`a${String(i)}`, boot);
    }
    await flush();
    turns[0]?.end();
    await flush();
    expect(turns[1]?.items).toHaveLength(MAX_EVENTS_PER_TRANSACTION);
    turns[1]?.end();
    await flush();
    expect(turns[2]?.items).toHaveLength(1);
  });

  it('gives each event its own result or error, and goes on after a failure', async () => {
    const queue = queueOf(1);
    const first = queue.applyLimitEvent('a1', boot);
    const settled = Promise.allSettled(
      ['a2', 'a3', 'a4'].map((s) => queue.applyLimitEvent(s, boot)),
    );
    await flush();
    const lost = new Error('lost');
    turns[0]?.fail(lost);
    await expect(first).rejects.toBe(lost);
    await flush();
    const bad = new Error('bad');
    turns[1]?.end([{ changed: true }, { error: bad }, { changed: false }]);
    expect(await settled).toEqual([
      { status: 'fulfilled', value: true },
      { status: 'rejected', reason: bad },
      { status: 'fulfilled', value: false },
    ]);
    const thrown = queue.run('a1', () => {
      throw bad;
    });
    await expect(thrown).rejects.toBe(bad);
    await expect(queue.run('a1', () => Promise.resolve('on'))).resolves.toBe('on');
  });

  it('tells how long each event waited for its turn', async () => {
    const queue = queueOf(1);
    void queue.applyLimitEvent('a1', boot);
    await flush();
    nowMs = 1_000;
    void queue.applyLimitEvent('a2', boot);
    await flush();
    nowMs = 3_500;
    void queue.applyLimitEvent('a3', boot);
    await flush();
    nowMs = 4_000;
    turns[0]?.end();
    await flush();
    expect(turns[0]?.items[0]?.waitedMs).toBe(0);
    expect(turns[1]?.items.map((i) => i.waitedMs)).toEqual([3_000, 500]);
  });

  it('still writes for a station whose site is unknown or cannot be read', async () => {
    const queue = queueOf(4);
    lookups.resolveSiteId.mockResolvedValueOnce(null);
    void queue.applyLimitEvent('a1', boot);
    lookups.resolveSiteId.mockRejectedValueOnce(new Error('down'));
    void queue.applyLimitEvent('a2', boot);
    await flush();
    expect(turns.map(stationsOf)).toEqual([['a1'], ['a2']]);
    lookups.resolveStationUuid.mockResolvedValueOnce(null);
    await expect(queue.run('gone', () => Promise.resolve(1))).resolves.toBe(1);
    lookups.resolveStationUuid.mockRejectedValueOnce(new Error('down'));
    await expect(queue.run('a9', () => Promise.resolve(2))).resolves.toBe(2);
  });

  describe('a held row', () => {
    it('gives its connection to the next site and keeps the order of its own events', async () => {
      const queue = queueOf(1);
      const done: string[] = [];
      const event = (id: string) =>
        queue.applyLimitEvent(id, boot).then((changed) => done.push(`${id}:${String(changed)}`));
      const all = ['a1', 'b1'].map(event);
      await flush();
      all.push(event('a2'), event('a1'));
      await flush();
      turns[0]?.fail(rowHeld);
      await flush();
      // The bound is 1 and the row of site a is held: site b goes on.
      expect(turns.map(stationsOf)).toEqual([['a1'], ['b1']]);
      nowMs = 1_500;
      turns[1]?.end();
      await flush();
      // First again, before what came later, dated by its arrival.
      expect(stationsOf(turns[2])).toEqual(['a1', 'a2', 'a1']);
      expect(turns[2]?.items[0]?.waitedMs).toBe(1_500);
      turns[2]?.end();
      await Promise.all(all);
      expect(done).toEqual(['b1:true', 'a1:true', 'a2:true', 'a1:true']);
      expect(new Set(lockTimeouts)).toEqual(new Set([SITE_ROW_LOCK_TIMEOUT_MS]));
    });

    it('runs again only the events that were not applied', async () => {
      const queue = queueOf(1);
      void queue.applyLimitEvent('a0', boot);
      await flush();
      const all = ['a1', 'a2', 'a3'].map((id) => queue.applyLimitEvent(id, boot));
      await flush();
      turns[0]?.end();
      await flush();
      turns[1]?.end([{ changed: false }, { error: rowHeld }, { error: rowHeld }]);
      await flush();
      expect(stationsOf(turns[2])).toEqual(['a2', 'a3']);
      turns[2]?.end();
      expect(await Promise.all(all)).toEqual([false, true, true]);
    });

    it('runs a statement again until the row is free, and its caller sees one result', async () => {
      const queue = queueOf(1);
      const statement = vi
        .fn<(tx: unknown) => Promise<string>>()
        .mockRejectedValueOnce(rowHeld)
        .mockRejectedValueOnce(rowHeld)
        .mockResolvedValue('done');
      await expect(queue.run('a1', statement)).resolves.toBe('done');
      expect(statement).toHaveBeenCalledTimes(3);
      expect(statement).toHaveBeenCalledWith('tx');
    });
  });

  describe('resend marks', () => {
    const marked = (): string[][] => markStale.mock.calls.map((c) => c[1]);

    it('are one statement per site, so a boot elsewhere waits two turns after a reconnect wave', async () => {
      const queue = queueOf(1);
      // Site h is held: every try of its event ends at the lock timeout.
      void queue.applyLimitEvent('h1', boot);
      await flush();
      const wave = Array.from({ length: 100 }, (_, i) => queue.markForResend(`a${String(i)}`));
      await flush();
      const other = queue.applyLimitEvent('b1', boot);
      await flush();
      expect(markStale).not.toHaveBeenCalled();
      turns[0]?.fail(rowHeld);
      await Promise.all(wave);
      await flush();
      expect(marked()).toHaveLength(1);
      expect(new Set(marked()[0]).size).toBe(100);
      expect(markStale.mock.calls[0]?.[0]).toBe('tx');
      // Turns: the held site, the wave, then the healthy site.
      expect(turns.map(stationsOf)).toEqual([['h1'], ['b1']]);
      turns[1]?.end();
      await expect(other).resolves.toBe(true);
    });

    it('come back as one when the row was held, before the later events', async () => {
      const queue = queueOf(1);
      let end!: (err: unknown) => void;
      markStale.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            end = reject;
          }),
      );
      const all = [queue.markForResend('a1')];
      await flush();
      void queue.applyLimitEvent('a2', boot);
      await flush();
      all.push(queue.markForResend('a3'));
      await flush();
      end(rowHeld);
      await Promise.all(all);
      await flush();
      expect(marked()).toEqual([['a1'], ['a1', 'a3']]);
      expect(turns.map(stationsOf)).toEqual([['a2']]);
    });

    it('give every caller the error', async () => {
      const queue = queueOf(1);
      const down = new Error('down');
      markStale.mockRejectedValue(down);
      const all = await Promise.allSettled([
        queue.markForResend('a1'),
        queue.markForResend('a2'),
        queue.markForResend('a3'),
      ]);
      expect(all.map((r) => r.status === 'rejected' && r.reason === down)).toEqual([
        true,
        true,
        true,
      ]);
    });
  });

  describe('a row held for long', () => {
    it('is logged once per site with the events that wait, and again after it was free', async () => {
      const queue = queueOf(1);
      const waiting = ['a1', 'a2', 'a3'].map((id) => queue.applyLimitEvent(id, boot));
      await flush();
      const holdUntil = async (atMs: number): Promise<void> => {
        nowMs = atMs;
        turns.at(-1)?.fail(rowHeld);
        await flush();
      };
      await holdUntil(1_000);
      await holdUntil(29_999);
      expect(warn).not.toHaveBeenCalled();
      await holdUntil(30_000);
      await holdUntil(31_000);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toEqual({ siteId: 'a', waitingEvents: 3, heldMs: 30_000 });
      turns.at(-1)?.end();
      await Promise.all(waiting);
      // A new hold counts from its own start.
      void queue.applyLimitEvent('a1', boot);
      await flush();
      await holdUntil(40_000);
      expect(warn).toHaveBeenCalledTimes(1);
      await holdUntil(61_000);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('is logged too when only a mark or a recompute request waits', async () => {
      for (const only of ['mark', 'recompute'] as const) {
        warn.mockClear();
        nowMs = 0;
        const queue = queueOf(1);
        const mock = only === 'mark' ? markStale : storeRecompute;
        let tries = 0;
        mock.mockImplementation((() => {
          nowMs += 10_000;
          return ++tries < 5 ? Promise.reject(rowHeld) : Promise.resolve([]);
        }) as never);
        if (only === 'mark') await queue.markForResend('a1');
        else queue.requestRecompute('a1', 'status_changed');
        await Promise.all(tracked);
        await flush();
        expect(tries).toBe(5);
        expect(warn).toHaveBeenCalledTimes(1);
      }
    });
  });

  describe('recompute requests', () => {
    const asked = (): string[][] => storeRecompute.mock.calls.map((c) => c[1].stationOcppIds);

    it('makes 100 requests of one site one statement and one job', async () => {
      const queue = queueOf(2);
      void queue.applyLimitEvent('a1', boot);
      await flush();
      for (let i = 0; i < 100; i++) queue.requestRecompute(`a${String(i % 40)}`, 'status_changed');
      await flush();
      for (let i = 0; i < 100; i++) queue.requestRecompute(`a${String(i % 40)}`, 'session_started');
      await flush();
      expect(storeRecompute).not.toHaveBeenCalled();
      turns[0]?.end();
      await Promise.all(tracked);
      expect(storeRecompute).toHaveBeenCalledTimes(1);
      expect(storeRecompute.mock.calls[0]?.[0]).toBe('tx');
      expect(new Set(asked()[0]).size).toBe(40);
      expect(asked()[0]).toHaveLength(40);
      expect(addJobs.mock.calls).toEqual([[['sit_a'], 'status_changed']]);
    });

    it('looks the site of a station up once for all requests that wait for it', async () => {
      const queue = queueOf(1);
      for (let i = 0; i < 5; i++) queue.requestRecompute('a1', 'status_changed');
      expect(lookups.resolveStationUuid).toHaveBeenCalledTimes(1);
      await flush();
      expect(asked()).toEqual([['a1']]);
      queue.requestRecompute('a1', 'status_changed');
      await flush();
      expect(asked()).toEqual([['a1'], ['a1']]);
    });

    it('goes behind the events of its site and of every other site', async () => {
      const queue = queueOf(1);
      const first = queue.applyLimitEvent('c1', boot);
      await flush();
      queue.requestRecompute('d1', 'status_changed');
      await flush();
      queue.requestRecompute('a1', 'status_changed');
      await flush();
      void queue.applyLimitEvent('a2', boot);
      void queue.applyLimitEvent('b1', boot);
      await flush();
      turns[0]?.end();
      await first;
      await flush();
      expect(stationsOf(turns[1])).toEqual(['a2']);
      turns[1]?.end();
      await flush();
      expect(stationsOf(turns[2])).toEqual(['b1']);
      expect(storeRecompute).not.toHaveBeenCalled();
      turns[2]?.end();
      await flush();
      expect(asked()).toEqual([['d1'], ['a1']]);
    });

    it('comes back as one with what was asked while the row was held', async () => {
      const queue = queueOf(1);
      let end!: (err: unknown) => void;
      storeRecompute.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            end = reject;
          }),
      );
      queue.requestRecompute('a1', 'status_changed');
      await flush();
      queue.requestRecompute('a2', 'session_ended');
      await flush();
      end(rowHeld);
      await Promise.all(tracked);
      expect(asked()).toEqual([['a1'], ['a1', 'a2']]);
      expect(addJobs).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });

    it('holds up no site while Redis does not answer, and logs a failure once', async () => {
      const queue = queueOf(1);
      let end!: (err: Error) => void;
      addJobs.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            end = reject;
          }),
      );
      queue.requestRecompute('a1', 'status_changed');
      await flush();
      void queue.applyLimitEvent('a2', boot);
      await flush();
      expect(turns.map(stationsOf)).toEqual([['a2']]);
      end(new Error('redis down'));
      await Promise.all(tracked);
      expect(warn).toHaveBeenCalledTimes(1);
      storeRecompute.mockRejectedValueOnce(new Error('no database'));
      turns[0]?.end();
      queue.requestRecompute('a1', 'status_changed');
      await flush();
      await Promise.all(tracked);
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    // pool, authentications, site rows, left for messages
    [1, 1, 1, -1],
    [2, 1, 1, 0],
    [3, 1, 1, 1],
    [4, 2, 1, 1],
    [5, 2, 2, 1],
    [6, 3, 2, 1],
    [7, 3, 2, 2],
    [8, 4, 2, 2],
    [10, 5, 2, 3],
    [20, 10, 5, 5],
    [50, 25, 12, 13],
  ])('shares a pool of %i: %i, %i and %i for messages', (pool, auth, rows, left) => {
    expect(defaultConnectionAuthConcurrency(pool)).toBe(auth);
    expect(siteRowConcurrency(pool)).toBe(rows);
    expect(messageConnections(pool, auth)).toBe(left);
    warnWithoutMessageConnections({ warn }, pool);
    expect(warn).toHaveBeenCalledTimes(left >= 1 ? 0 : 1);
  });

  it('warns when OCPP_AUTH_MAX_CONCURRENT takes the connections of the messages', () => {
    warnWithoutMessageConnections({ warn }, 20, 14);
    expect(warn).not.toHaveBeenCalled();
    warnWithoutMessageConnections({ warn }, 20, 15);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('site row writers of the OCPP server', () => {
  const packages = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const WRITERS = [
    'applyStationLimitEvent',
    'applyStationLimitEvents',
    'claimAndLogAllocations',
    'clearUnitLoadBudget',
    'markLoadManagementRecomputeRequested',
    'markLoadManagementStale',
    'recordPhaseToUseRefused',
    'recordSiteLimitHealth',
    'recordUnboundBreach',
    'requestLoadManagementRecompute',
    'setStationLoadBalancingMode',
    'setStationLoadLimitMethod',
    'setStationLoadSettings',
    'setUnitLoadBudget',
    'storeLoadManagementRecompute',
    'takeLoadManagementFence',
    'writeLoadManagementRecords',
  ];
  const named = WRITERS.join('|');
  // A call, an import under another name, a namespace access, or a statement of its own.
  const writer = new RegExp(
    [
      `\\b(?:${named})\\s*\\(`,
      `\\b(?:${named})\\s+as\\b`,
      `\\.(?:${named})\\b`,
      '\\bUPDATE\\s+site_load_management\\b',
      '\\bINTO\\s+site_load_management\\b',
      '\\bFROM\\s+site_load_management\\b[^`]*\\bFOR\\s+(?:NO\\s+KEY\\s+)?UPDATE\\b',
      '\\.(?:update|insert|delete)\\(\\s*siteLoadManagement\\b',
      '\\.from\\(\\s*siteLoadManagement\\s*\\)[^;]*\\.for\\(',
    ].join('|'),
    'g',
  );
  const writesIn = (text: string): string[] =>
    [...text.matchAll(writer)]
      .filter((m) => !/siteRows\.run\([\w.]+, \(tx\) =>\s*$/.test(text.slice(0, m.index)))
      .map((m) => m[0].replaceAll(/\s+/g, ' ').slice(0, 60));

  /** The module file an import names, or null outside these packages. */
  const moduleFile = (from: string, name: string): string | null => {
    const service = /^@evtivity\/services\/(.+)$/.exec(name)?.[1];
    const base =
      service != null
        ? join(packages, 'services', 'src', service)
        : name.startsWith('.')
          ? join(dirname(from), name.replace(/\.js$/, ''))
          : null;
    if (base == null) return null;
    return [`${base}.ts`, join(base, 'index.ts')].find((f) => existsSync(f)) ?? null;
  };
  const importsOf = (text: string): string[] =>
    [
      ...text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'([^']+)'/gm),
      ...text.matchAll(/\bimport\(\s*'([^']+)'/g),
      ...text.matchAll(/^import\s+'([^']+)'/gm),
    ].map((m) => m[1] ?? '');

  /** Every file the OCPP server can run: its own, and what it imports of the services. */
  function reachedFiles(): string[] {
    const root = join(packages, 'ocpp', 'src');
    const open = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !/__tests__|__integration__/.test(f))
      .map((f) => join(root, f));
    const seen = new Set(open);
    for (let file = open.pop(); file != null; file = open.pop()) {
      for (const name of importsOf(readFileSync(file, 'utf8'))) {
        const next = moduleFile(file, name);
        if (next == null || seen.has(next)) continue;
        seen.add(next);
        open.push(next);
      }
    }
    return [...seen];
  }

  it('go through the queue: a direct write would take one connection per station again', () => {
    const files = reachedFiles();
    // It follows the services too.
    expect(files.some((f) => f.includes(join('services', 'src')))).toBe(true);
    const direct = files
      .filter((f) => !f.endsWith(join('server', 'site-row-queue.ts')))
      .flatMap((f) =>
        writesIn(readFileSync(f, 'utf8')).map(
          (w) => `${relative(packages, f).replaceAll('\\', '/')}: ${w}`,
        ),
      );
    expect(direct).toEqual([]);
  });

  it.each([
    'await requestLoadManagementRecompute(sql, target, trigger)',
    "import { applyStationLimitEvent as move } from '@evtivity/database';",
    'await database.writeLoadManagementRecords (sql, siteId, build)',
    'const write = database.recordUnboundBreach;',
    'await recordSiteLimitHealth(sql, siteId)',
    'await markLoadManagementRecomputeRequested(sql, siteId)',
    'await db.update(siteLoadManagement).set({ appliedAt: null })',
    'await sql`UPDATE site_load_management SET applied_at = NULL`',
    'await sql`SELECT 1 FROM site_load_management WHERE site_id = ${id} FOR UPDATE`',
    "await tx.select().from(siteLoadManagement).where(x).for('update')",
    'await siteRows.run(id, () => other(markLoadManagementStale(sql, id)))',
  ])('are found: %s', (line) => {
    expect(writesIn(line)).not.toEqual([]);
  });

  it('finds the writers of the services', () => {
    const check = join(packages, 'services', 'src', 'station-limit-check.service.ts');
    expect(writesIn(readFileSync(check, 'utf8'))).not.toEqual([]);
    expect(writesIn('siteRows.run(id, (tx) => markLoadManagementStale(tx, id))')).toEqual([]);
  });
});
