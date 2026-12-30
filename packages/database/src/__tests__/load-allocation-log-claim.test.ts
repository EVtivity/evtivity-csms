// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The log of a load management send goes in before its claim, in its own
// transaction with a time limit: the replies of the site's charging stations
// never wait for it, and nothing slow lies between the claim and the send.

const steps = vi.hoisted(() => [] as string[]);
const fake = vi.hoisted(() => ({
  locked: [{ appliedAllocations: [] }] as unknown[],
  failInsert: false,
  failBegin: 0,
  transactions: 0,
  failClaim: null as Error | null,
  failMark: false,
  settings: [] as unknown[],
  marked: [] as Record<string, unknown>[],
}));

vi.mock('../config.js', async () => {
  const { getTableName } = await import('drizzle-orm');
  const table = (t: unknown): string => getTableName(t as never);
  const tx = {
    execute: (query: { queryChunks: unknown[] }) => {
      fake.settings.push(query.queryChunks.filter((c) => typeof c === 'string'));
      steps.push('limits');
      return Promise.resolve();
    },
    select: () => ({
      from: () => ({
        where: () => ({
          for: () => {
            steps.push('lock');
            return Promise.resolve(fake.locked);
          },
        }),
      }),
    }),
    update: (t: unknown) => ({
      set: () => ({
        where: () => {
          steps.push(`update ${table(t)}`);
          return fake.failClaim == null ? Promise.resolve() : Promise.reject(fake.failClaim);
        },
      }),
    }),
    insert: (t: unknown) => ({
      values: () => {
        steps.push(`insert ${table(t)}`);
        if (fake.failInsert) throw new Error('insert failed');
        return Object.assign(Promise.resolve(), {
          returning: () => Promise.resolve([{ id: 1, createdAt: new Date(0) }]),
        });
      },
    }),
  };
  return {
    db: {
      update: (t: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: () => {
            steps.push(`mark ${table(t)}`);
            fake.marked.push(values);
            return fake.failMark ? Promise.reject(new Error('mark failed')) : Promise.resolve();
          },
        }),
      }),
      transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
        fake.transactions += 1;
        if (fake.transactions === fake.failBegin) throw new Error('no connection');
        steps.push('begin');
        try {
          const result = await fn(tx);
          steps.push('commit');
          return result;
        } catch (err) {
          steps.push('rollback');
          throw err;
        }
      },
    },
  };
});

const { claimAndLogAllocations } = await import('../lib/load-allocation-log.js');
const { runWithLoadManagementFence } = await import('../lib/load-management-fence.js');
type Input = Parameters<typeof claimAndLogAllocations>[0];

const input: Input = {
  siteId: 'sit_1',
  applied: [],
  header: {
    kind: 'change',
    siteLimitKw: 100,
    totalDrawKw: 0,
    availableKw: 100,
    supplyCreditKw: 0,
    strategy: 'equal_share',
  },
  entries: [
    {
      stationId: 'sta_1',
      stationOcppId: 'CS-1',
      unitId: null,
      evseNumber: null,
      scope: 'station',
      mode: 'station',
      limitKw: 8,
      limitA: null,
      phases: null,
      rateUnit: 'W',
      reason: 'station_share',
      sessionId: null,
      tariffId: null,
      tariffMaxCurrentA: null,
      profileId: 1,
      stackLevel: 1,
      purpose: 'ChargingStationMaxProfile',
      commandId: 'c1',
      refresh: false,
    },
  ],
};

const LOG = [
  'begin',
  'limits',
  'insert load_allocation_log',
  'insert load_allocation_entries',
  'commit',
];
const CLAIM = ['begin', 'lock', 'update site_load_management', 'commit'];
const NOT_SENT = 'mark load_allocation_entries';

let failures: unknown[];
const claim = (extra: Partial<Input> = {}): Promise<boolean> =>
  claimAndLogAllocations({ ...input, onLogFailure: (err) => void failures.push(err), ...extra });

beforeEach(() => {
  failures = [];
  steps.length = 0;
  Object.assign(fake, {
    locked: [{ appliedAllocations: [] }],
    failInsert: false,
    failBegin: 0,
    transactions: 0,
    failClaim: null,
    failMark: false,
    settings: [],
    marked: [],
  });
});

describe('claimAndLogAllocations', () => {
  it('writes the log first, and nothing after the claim: the caller sends next', async () => {
    expect(await claim()).toBe(true);
    expect(failures).toEqual([]);
    expect(steps).toEqual([...LOG, ...CLAIM]);
  });

  it('bounds what the log waits for, a lock and a statement', async () => {
    await claim();
    expect(fake.settings).toEqual([['1000', '3000']]);
  });

  it('claims and lets the limits go out when the log fails or gets no connection', async () => {
    for (const failure of [{ failInsert: true }, { failBegin: 1 }]) {
      steps.length = 0;
      failures = [];
      Object.assign(fake, { failInsert: false, failBegin: 0, transactions: 0 }, failure);
      expect(await claim()).toBe(true);
      expect(failures).toHaveLength(1);
      expect(steps.slice(-4)).toEqual(CLAIM);
      expect(steps).not.toContain(NOT_SENT);
    }
  });

  it('marks the entries not sent when the site was turned off or taken over', async () => {
    fake.locked = [];
    expect(await claim()).toBe(false);
    expect(steps).toEqual([...LOG, 'begin', 'lock', 'commit', NOT_SENT]);
    expect(fake.marked[0]).toMatchObject({ reply: 'not_sent' });
  });

  it('marks them when the claim throws, and the caller gets the error of the claim', async () => {
    fake.failClaim = new Error('claim failed');
    fake.failMark = true;
    await expect(claim()).rejects.toBe(fake.failClaim);
    expect(steps.slice(-2)).toEqual(['rollback', NOT_SENT]);
    // The failed mark is a failed log write, never the error of the cycle.
    expect(failures).toHaveLength(1);
  });

  it('claims nothing once the site lock is lost, also while the log was written', async () => {
    const lease = new AbortController();
    const fence = { siteId: 'sit_1', fence: 1, signal: lease.signal };
    await runWithLoadManagementFence(fence, async () => {
      const running = claim();
      lease.abort();
      expect(await running).toBe(false);
      expect(steps).toEqual([...LOG, NOT_SENT]);
      steps.length = 0;
      expect(await claim()).toBe(false);
      expect(steps).toEqual([]);
    });
  });

  it('writes no log for a send without entries, and marks none', async () => {
    expect(await claim({ entries: [] })).toBe(true);
    fake.locked = [];
    expect(await claim({ entries: [] })).toBe(false);
    expect(steps.filter((s) => /insert|mark/.test(s))).toEqual([]);
  });
});
