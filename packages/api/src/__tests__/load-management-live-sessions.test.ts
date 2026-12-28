// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';
import type { EvseSessionInfo } from '@evtivity/load-rules/load-management-model';
import { liveSessions, loadLiveSessionNames } from '../lib/load-management-live-sessions.js';

function session(overrides: Partial<EvseSessionInfo>): EvseSessionInfo {
  return {
    sessionId: 'ses_1',
    transactionId: 'tx-1',
    evseDbId: 'evs_1',
    evseNumber: 1,
    unitId: null,
    kind: 'ac',
    ratingKw: 22,
    ratingA: 32,
    tariffId: 'trf_premium',
    tariffMaxCurrentA: 16,
    tariffLoadPriority: 8,
    phases: 'L1L2L3',
    startedAt: new Date('2026-12-02T10:00:00Z'),
    drawKw: 7.4,
    ...overrides,
  };
}

/** A tagged template `sql` answering by the table the query names. */
function fakeSql(): { sql: postgres.Sql; texts: string[] } {
  const texts: string[] = [];
  const fn = vi.fn((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    texts.push(text);
    if (text.includes('FROM tariffs')) {
      return Promise.resolve([{ id: 'trf_premium', name: 'Premium' }]);
    }
    return Promise.resolve([
      { session_id: 'ses_1', id: 'drv_1', first_name: 'Lena', last_name: 'Berg' },
      { session_id: 'ses_2', id: 'drv_2', first_name: null, last_name: null },
    ]);
  });
  return { sql: fn as unknown as postgres.Sql, texts };
}

const ALL = { pricing: true, drivers: true };
const sessions = [
  session({ sessionId: 'ses_2', evseNumber: 3, tariffId: null, drawKw: null }),
  session({}),
];

describe('Station Live View sessions', () => {
  it('names the tariff and driver of each session, in EVSE order, with the pause mark', async () => {
    const { sql } = fakeSql();
    const names = await loadLiveSessionNames(sql, sessions, ALL);
    expect(
      liveSessions(
        sessions,
        new Map([['ses_2', Date.parse('2026-12-02T10:20:00Z')]]),
        new Set(['ses_1', 'ses_2']),
        names,
        ALL,
      ),
    ).toEqual([
      {
        sessionId: 'ses_1',
        evseNumber: 1,
        startedAt: '2026-12-02T10:00:00.000Z',
        drawKw: 7.4,
        paused: false,
        waiting: true,
        pauseHeldUntil: null,
        tariff: { id: 'trf_premium', name: 'Premium', loadPriority: 8, maxCurrentA: 16 },
        driver: { id: 'drv_1', name: 'Lena Berg' },
      },
      {
        sessionId: 'ses_2',
        evseNumber: 3,
        startedAt: '2026-12-02T10:00:00.000Z',
        drawKw: null,
        paused: true,
        // A pause explains the session already.
        waiting: false,
        pauseHeldUntil: '2026-12-02T10:20:00.000Z',
        tariff: null,
        driver: { id: 'drv_2', name: null },
      },
    ]);
  });

  it('reads and returns neither tariff nor driver the caller may not see', async () => {
    const { sql, texts } = fakeSql();
    const none = { pricing: false, drivers: false };
    const names = await loadLiveSessionNames(sql, sessions, none);
    expect(texts).toEqual([]);
    const out = liveSessions(sessions, new Map(), new Set(), names, none);
    for (const s of out) {
      expect(s).not.toHaveProperty('tariff');
      expect(s).not.toHaveProperty('driver');
    }
  });

  it('reads nothing for a station without sessions', async () => {
    const { sql, texts } = fakeSql();
    await loadLiveSessionNames(sql, [], ALL);
    expect(texts).toEqual([]);
  });
});
