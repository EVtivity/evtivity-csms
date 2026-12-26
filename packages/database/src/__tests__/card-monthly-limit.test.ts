// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';

const { getCompanyCurrency, getSystemTimezone } = vi.hoisted(() => ({
  getCompanyCurrency: vi.fn(),
  getSystemTimezone: vi.fn(),
}));
vi.mock('../lib/system-settings.js', () => ({ getCompanyCurrency, getSystemTimezone }));

const { readCardMonthlyLimit, cardsMonthSpend } = await import('../lib/card-monthly-limit.js');

interface FakeSession {
  id: string;
  tokenId: string;
  status: 'active' | 'completed';
  ceiling: number | null;
  running: number;
  finalCost: number;
}

interface FakeDb {
  limits: Map<string, number | null>;
  sessions: FakeSession[];
}

/**
 * The cards and their sessions behind a sql mock that answers the card
 * limit queries from that state, one transaction at a time like the fleet
 * row lock.
 */
function fakeDb(db: FakeDb): postgres.Sql {
  let lock: Promise<unknown> = Promise.resolve();
  const sumOf = (tokenId: string, of: (s: FakeSession) => number): string =>
    String(db.sessions.filter((s) => s.tokenId === tokenId).reduce((sum, s) => sum + of(s), 0));
  const fn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    if (text.includes('SELECT monthly_limit_cents FROM driver_tokens')) {
      const limit = db.limits.get(values[0] as string);
      return Promise.resolve(limit === undefined ? [] : [{ monthly_limit_cents: limit }]);
    }
    if (text.includes('GROUP BY cs.token_id')) {
      const ids = values[0] as string[];
      return Promise.resolve(
        ids
          .map((id) => ({
            token_id: id,
            spent: String(
              db.sessions
                .filter((s) => s.tokenId === id)
                .reduce((sum, s) => sum + (s.status === 'active' ? s.running : s.finalCost), 0),
            ),
          }))
          .filter((row) => row.spent !== '0'),
      );
    }
    if (text.includes('SUM(CASE')) {
      const tokenId = values[0] as string;
      return Promise.resolve([
        {
          spent: sumOf(tokenId, (s) => (s.status === 'active' ? s.running : s.finalCost)),
        },
      ]);
    }
    return Promise.resolve([]);
  };
  (fn as unknown as { begin: unknown }).begin = (
    work: (tx: unknown) => Promise<unknown>,
  ): Promise<unknown> => {
    const run = lock.then(() => work(fn));
    lock = run.catch(() => undefined);
    return run;
  };
  return fn as unknown as postgres.Sql;
}

function session(over: Partial<FakeSession> & { id: string }): FakeSession {
  return {
    tokenId: 'dtk_1',
    status: 'completed',
    ceiling: null,
    running: 0,
    finalCost: 0,
    ...over,
  };
}

beforeEach(() => {
  getCompanyCurrency.mockReset();
  getCompanyCurrency.mockResolvedValue('EUR');
  getSystemTimezone.mockReset();
  getSystemTimezone.mockResolvedValue('Europe/Berlin');
});

describe('readCardMonthlyLimit', () => {
  it('is null for a card without a limit or an unknown card', async () => {
    const sql = fakeDb({ limits: new Map([['dtk_1', null]]), sessions: [] });
    expect(await readCardMonthlyLimit(sql, 'dtk_1')).toBeNull();
    expect(await readCardMonthlyLimit(sql, 'dtk_missing')).toBeNull();
  });

  it('counts ended sessions at their final cost and running ones at their cost so far', async () => {
    const sql = fakeDb({
      limits: new Map([['dtk_1', 10_000]]),
      sessions: [
        session({ id: 's1', finalCost: 3_000 }),
        session({ id: 's2', status: 'active', ceiling: 2_000, running: 500 }),
        session({ id: 's3', status: 'active', running: 700 }),
        session({ id: 'other', tokenId: 'dtk_2', finalCost: 9_000 }),
      ],
    });
    expect(await readCardMonthlyLimit(sql, 'dtk_1')).toEqual({
      tokenId: 'dtk_1',
      limitCents: 10_000,
      spentCents: 4_200,
      remainingCents: 5_800,
    });
  });

  it('never has less than nothing left', async () => {
    const sql = fakeDb({
      limits: new Map([['dtk_1', 1_000]]),
      sessions: [session({ id: 's1', finalCost: 1_500 })],
    });
    expect((await readCardMonthlyLimit(sql, 'dtk_1'))?.remainingCents).toBe(0);
  });
});

describe('cardsMonthSpend', () => {
  it('reads every card in one query, running sessions at their cost so far', async () => {
    const sql = fakeDb({
      limits: new Map(),
      sessions: [
        session({ id: 's1', finalCost: 1_000 }),
        session({ id: 's2', status: 'active', running: 250, ceiling: 5_000 }),
        session({ id: 's3', tokenId: 'dtk_2', finalCost: 0 }),
      ],
    });
    const spent = await cardsMonthSpend(sql, ['dtk_1', 'dtk_2']);
    expect(spent.get('dtk_1')).toBe(1_250);
    expect(spent.has('dtk_2')).toBe(false);
    expect((await cardsMonthSpend(sql, [])).size).toBe(0);
  });
});
