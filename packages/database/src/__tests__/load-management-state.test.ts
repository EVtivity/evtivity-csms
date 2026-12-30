// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import {
  applyStationLimitEvent,
  applyStationLimitEvents,
  type StationLimitEventItem,
  stationEntryAfterEvent,
  loseUnsentCommands,
  writeLoadManagementRecords,
  allocationsAfterStationEvent,
} from '../lib/load-management-state.js';
import { runWithLoadManagementFence } from '../lib/load-management-fence.js';

interface Call {
  text: string;
  values: unknown[];
}

describe('writeLoadManagementRecords', () => {
  function lockedSql(row: Record<string, unknown> | undefined): {
    sql: postgres.Sql;
    calls: Call[];
  } {
    const calls: Call[] = [];
    const tx = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
        calls.push({ text: strings.join('?'), values });
        const locking = strings.join('?').includes('FOR UPDATE');
        return Promise.resolve(locking && row != null ? [row] : []);
      },
      { json: (v: unknown) => v },
    );
    const sql = { begin: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as postgres.Sql;
    return { sql, calls };
  }
  const locked = [{ stationDbId: 'sta_1', allocatedKw: 10 }];

  it('builds from the locked row and nulls applied_at while load management is on', async () => {
    const { sql, calls } = lockedSql({
      applied_allocations: locked,
      cycle_fence: 3,
      is_enabled: true,
    });
    const seen: unknown[] = [];
    const wrote = await writeLoadManagementRecords(
      sql,
      'sit_1',
      (row) => {
        seen.push(row);
        return [{ stationDbId: 'sta_1', allocatedKw: 5 }];
      },
      { nullAppliedAt: true },
    );
    expect(wrote).toBe(true);
    expect(seen).toEqual([locked]);
    expect(calls[0]?.text).toContain('FOR UPDATE');
    expect(calls[1]?.text).toContain('applied_at = NULL');
    expect(calls[1]?.values[0]).toEqual([{ stationDbId: 'sta_1', allocatedKw: 5 }]);
  });

  it('keeps applied_at for the record of the raises', async () => {
    const { sql, calls } = lockedSql({
      applied_allocations: locked,
      cycle_fence: 3,
      is_enabled: true,
    });
    expect(await writeLoadManagementRecords(sql, 'sit_1', () => [])).toBe(true);
    expect(calls[1]?.text).not.toContain('applied_at');
  });

  it('writes nothing once load management is off or a newer holder raised the fence', async () => {
    const off = lockedSql({ applied_allocations: locked, cycle_fence: 3, is_enabled: false });
    expect(await writeLoadManagementRecords(off.sql, 'sit_1', () => [])).toBe(false);
    expect(off.calls).toHaveLength(1);
    const gone = lockedSql(undefined);
    expect(await writeLoadManagementRecords(gone.sql, 'sit_1', () => [])).toBe(false);
    const moved = lockedSql({ applied_allocations: locked, cycle_fence: 4, is_enabled: true });
    const stale = await runWithLoadManagementFence({ siteId: 'sit_1', fence: 3 }, () =>
      writeLoadManagementRecords(moved.sql, 'sit_1', () => []),
    );
    expect(stale).toBe(false);
    expect(moved.calls).toHaveLength(1);
    const held = lockedSql({ applied_allocations: locked, cycle_fence: 3, is_enabled: true });
    const current = await runWithLoadManagementFence({ siteId: 'sit_1', fence: 3 }, () =>
      writeLoadManagementRecords(held.sql, 'sit_1', () => []),
    );
    expect(current).toBe(true);
  });
});

describe('loseUnsentCommands', () => {
  const entry = (stationDbId: string, commandId: string) => ({
    stationId: stationDbId,
    stationDbId,
    allocatedKw: 4,
    limit: { state: 'awaiting', commandId, sentKw: 4, mightKw: 11 },
  });
  function siteRow(options: { fence?: number; enabled?: boolean } = {}) {
    const calls: Call[] = [];
    const tx = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
        const text = strings.join('?');
        calls.push({ text, values });
        return Promise.resolve(
          text.includes('FOR UPDATE')
            ? [
                {
                  applied_allocations: [entry('old', 'cmd-mine'), entry('new', 'cmd-newer')],
                  cycle_fence: options.fence ?? 3,
                  is_enabled: options.enabled ?? true,
                },
              ]
            : [],
        );
      },
      { json: (v: unknown) => v },
    );
    const sql = { begin: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as postgres.Sql;
    const lose = (ids: string[], signal?: AbortSignal) =>
      runWithLoadManagementFence(
        { siteId: 'sit_1', fence: 3, ...(signal != null ? { signal } : {}) },
        () => loseUnsentCommands(sql, 'sit_1', new Set(ids)),
      );
    const states = (): unknown[] | undefined => {
      const stored = calls.find((c) => c.text.includes('SET applied_allocations'))?.values[0];
      return (stored as { limit: { state: string; mightKw: number } }[] | undefined)?.map((e) => [
        e.limit.state,
        e.limit.mightKw,
      ]);
    };
    const nulled = (): boolean => calls.some((c) => c.text.includes('applied_at = NULL'));
    return { calls, lose, states, nulled };
  }
  const corrected = [
    ['lost', 11],
    ['awaiting', 11],
  ];

  it('moves the records of these commands to lost and asks for a send at once', async () => {
    const row = siteRow();
    expect(await row.lose(['cmd-mine'])).toBe(true);
    expect(row.calls[0]?.text).toContain('FOR UPDATE');
    expect(row.states()).toEqual(corrected);
    expect(row.nulled()).toBe(true);
  });

  it('does so after a newer holder or a lost lease, and leaves what the newer holder stored', async () => {
    for (const [fence, signal] of [
      [4, undefined],
      [3, AbortSignal.abort()],
    ] as const) {
      const row = siteRow({ fence });
      expect(await row.lose(['cmd-mine'], signal)).toBe(true);
      expect(row.states()).toEqual(corrected);
      expect(row.nulled()).toBe(false);
      const settled = siteRow({ fence });
      expect(await settled.lose(['cmd-gone'], signal)).toBe(true);
      expect(settled.calls).toHaveLength(1);
    }
  });

  it('writes nothing once load management is off', async () => {
    const row = siteRow({ enabled: false });
    expect(await row.lose(['cmd-mine'])).toBe(false);
    expect(row.calls).toHaveLength(1);
  });
});

describe('stationEntryAfterEvent', () => {
  const awaiting = { state: 'awaiting', commandId: 'c2', sentKw: 8, mightKw: 20 };
  const base = { stationId: 'CS-1', stationDbId: 'sta_1', allocatedKw: 8, limit: awaiting };

  it('accepts only the reply to the command the record waits on', () => {
    const old = stationEntryAfterEvent(base, {
      type: 'reply',
      accepted: true,
      commandId: 'c1',
      unit: 'W',
    });
    expect(old['limit']).toEqual(awaiting);
    const ok = stationEntryAfterEvent(
      { ...base, rejectedUnits: ['W'] },
      { type: 'reply', accepted: true, commandId: 'c2', unit: 'W' },
    );
    expect(ok['limit']).toEqual({
      state: 'accepted',
      commandId: 'c2',
      sentKw: 8,
      mightKw: 8,
      // The acceptance time: an EVSE counts at its earlier limit until a later reading.
      acceptedAtMs: expect.any(Number),
    });
    expect(ok['rejectedUnits']).toBeUndefined();
    // The unit refused last stands last.
    const again = stationEntryAfterEvent(
      { ...base, rejectedUnits: ['W', 'A'] },
      { type: 'reply', accepted: false, commandId: 'c2', unit: 'W' },
    );
    expect(again['rejectedUnits']).toEqual(['A', 'W']);
    // Every accepted reply records its unit: a station that accepted A stays on A limits.
    expect(ok['acceptedUnits']).toEqual(['W']);
    const both = stationEntryAfterEvent(
      { ...base, acceptedUnits: ['W'] },
      { type: 'reply', accepted: true, commandId: 'c2', unit: 'A' },
    );
    expect(both['acceptedUnits']).toEqual(['W', 'A']);
    const refused = stationEntryAfterEvent(base, {
      type: 'reply',
      accepted: false,
      commandId: 'c2',
      unit: 'A',
    });
    expect(refused['acceptedUnits']).toBeUndefined();
    // No command id (a reply of an earlier release): the record does not move.
    const none = stationEntryAfterEvent(base, {
      type: 'reply',
      accepted: true,
      commandId: null,
      unit: 'W',
    });
    expect(none['limit']).toEqual(awaiting);
  });

  it('refuses on a rejection and adds the unit', () => {
    const out = stationEntryAfterEvent(base, {
      type: 'reply',
      accepted: false,
      commandId: 'c2',
      unit: 'A',
    });
    expect(out['limit']).toMatchObject({ state: 'refused', mightKw: null });
    expect(out['rejectedUnits']).toEqual(['A']);
  });

  it('forgets a refused W at a boot of a DC-only station that reports W', () => {
    const boot = (rejectedUnits: string[], retryWatts?: boolean) =>
      stationEntryAfterEvent(
        { ...base, rejectedUnits },
        { type: 'boot', ...(retryWatts != null ? { retryWatts } : {}) },
      )['rejectedUnits'];
    expect(boot(['W'], true)).toBeUndefined();
    expect(boot(['W'])).toEqual(['W']);
    expect(boot(['A'], true)).toEqual(['A']);
    // Also when A was refused after it, or before.
    expect(boot(['W', 'A'], true)).toEqual(['A']);
    expect(boot(['A', 'W'], true)).toEqual(['A']);
    expect(boot(['W', 'A'])).toEqual(['W', 'A']);
  });

  it('loses an unanswered cut at what the station held, a raise at the raise, and leaves other commands', () => {
    // A cut the station never answered counts at the higher of sent and held
    // (replacing no bound of seeds 1 and 13).
    const lost = stationEntryAfterEvent(base, {
      type: 'notSent',
      commandId: 'c2',
      transactionId: null,
    });
    expect(lost['limit']).toMatchObject({ state: 'lost', mightKw: 20 });
    // A lost raise counts at the raise: the station may have taken it.
    const raised = stationEntryAfterEvent(
      { ...base, limit: { state: 'awaiting', commandId: 'r', sentKw: 25, mightKw: 20 } },
      { type: 'notSent', commandId: 'r', transactionId: null },
    );
    expect(raised['limit']).toMatchObject({ state: 'lost', mightKw: 25 });
    const other = stationEntryAfterEvent(base, {
      type: 'notSent',
      commandId: 'c9',
      transactionId: null,
    });
    expect(other['limit']).toEqual(awaiting);
  });

  // Issue 76, I6: a boot clears the pauses of the station's
  // sessions; a pause judged ignored stays, its session is being ended (R4, I7).
  it('clears the pauses on a boot, keeps an ignored one, and a clear keeps them all', () => {
    const followed = { sessionId: 's1', pausedAtMs: 1, rootSessionIds: [], verdict: 'followed' };
    const unjudged = { sessionId: 's2', pausedAtMs: 2, rootSessionIds: ['s1'], held: false };
    const ignored = { sessionId: 's3', pausedAtMs: 3, rootSessionIds: [], verdict: 'ignored' };
    const booted = stationEntryAfterEvent(
      { ...base, pauses: [followed, unjudged, ignored] },
      { type: 'boot' },
    );
    expect(booted['pauses']).toEqual([ignored]);
    const none = stationEntryAfterEvent({ ...base, pauses: [followed] }, { type: 'boot' });
    expect(none).not.toHaveProperty('pauses');
    const cleared = stationEntryAfterEvent({ ...base, pauses: [followed] }, { type: 'cleared' });
    expect(cleared['pauses']).toEqual([followed]);
  });

  it('makes a boot and a clear unknown; a boot also ends the EVSE records', () => {
    const evse = {
      transactionId: 't1',
      limitKw: 4,
      limit: { state: 'accepted', commandId: 'e', sentKw: 4, mightKw: null },
    };
    const booted = stationEntryAfterEvent({ ...base, evses: [evse] }, { type: 'boot' });
    expect(booted['limit']).toEqual({ state: 'unknown', mightKw: null });
    expect((booted['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
      state: 'unknown',
      mightKw: null,
    });
    const held = { state: 'accepted', commandId: 'c2', sentKw: 8, mightKw: 8 };
    const cleared = stationEntryAfterEvent(
      { ...base, limit: held, evses: [evse] },
      { type: 'cleared' },
    );
    expect(cleared['limit']).toEqual({ state: 'unknown', mightKw: null });
    // Answered in order: a send still waiting went out after the clear and decides.
    const waiting = stationEntryAfterEvent({ ...base, evses: [evse] }, { type: 'cleared' });
    expect(waiting['limit']).toEqual({ ...awaiting, mightKw: null });
    expect((cleared['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual(evse.limit);
  });

  it('moves the EVSE record of a transaction by its reply and drops a gone one, retired too', () => {
    const evse = {
      transactionId: 't1',
      limitKw: 7,
      limit: { state: 'awaiting', commandId: 'e1', sentKw: 7, mightKw: 4 },
    };
    const entry = { ...base, evses: [evse] };
    const answered = stationEntryAfterEvent(entry, {
      type: 'evseReply',
      accepted: true,
      commandId: 'e1',
      transactionId: 't1',
    });
    expect((answered['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
      state: 'accepted',
      commandId: 'e1',
      sentKw: 7,
      mightKw: 7,
      acceptedAtMs: expect.any(Number),
    });
    const gone = stationEntryAfterEvent(entry, { type: 'evseGone', transactionId: 't1' });
    expect(gone['evses']).toBeUndefined();
    // A retired TxProfile of the transaction goes with it, at TxNotFound or the transaction end.
    const retired = { ...base, retiredEvses: [evse] };
    expect(
      stationEntryAfterEvent(retired, { type: 'evseGone', transactionId: 't1' })['retiredEvses'],
    ).toBeUndefined();
    expect(
      stationEntryAfterEvent(retired, { type: 'txProfileEnded', transactionId: 't1' })[
        'retiredEvses'
      ],
    ).toBeUndefined();
    // A reply for a transaction without a record changes nothing.
    expect(
      stationEntryAfterEvent(entry, {
        type: 'evseReply',
        accepted: true,
        commandId: 'x',
        transactionId: 'tx',
      }),
    ).toEqual(entry);
  });

  it('backs off a refused TxProfile', () => {
    const evse = {
      ...base,
      evses: [
        {
          sessionId: 's',
          transactionId: 't',
          evseNumber: 1,
          kind: 'ac',
          limitKw: 4,
          rateUnit: 'A',
          limit: { state: 'awaiting', commandId: 'e1', sentKw: 4, mightKw: 4 },
        },
      ],
    };
    const limitOf = (out: Record<string, unknown>): Record<string, unknown> =>
      (out['evses'] as Array<Record<string, unknown>>)[0]?.['limit'] as Record<string, unknown>;
    const refused = stationEntryAfterEvent(
      evse,
      { type: 'evseReply', accepted: false, commandId: 'e1', transactionId: 't' },
      5_000,
    );
    expect(limitOf(refused)).toMatchObject({ state: 'refused', refusals: 1, retryAfterMs: 35_000 });
  });

  it('counts a refused credit profile with no bound, with a backoff', () => {
    const credit = {
      limit: { state: 'awaiting', commandId: 'cr', sentKw: 30, mightKw: 25 },
      until: '2026-11-24T12:00:00.000Z',
    };
    const out = stationEntryAfterEvent(
      { ...base, credit },
      { type: 'creditReply', accepted: false, commandId: 'cr' },
    );
    expect((out['credit'] as Record<string, unknown>)['limit']).toMatchObject({
      state: 'refused',
      mightKw: null,
      refusals: 1,
    });
  });

  describe('a limit method change (M1)', () => {
    const dflt = {
      evseNumber: 1,
      unitId: null,
      kind: 'ac',
      limitA: 6,
      limitKw: 4.14,
      rateUnit: 'A',
      limit: { state: 'accepted', commandId: 'd1', sentKw: 4.14, mightKw: 4.14 },
    };

    it('retires the defaults and keeps the station limit record; clears nothing', () => {
      const out = stationEntryAfterEvent(
        { ...base, evseDefaults: [dflt] },
        { type: 'methodChanged', toEvseDefaults: true },
      );
      expect(out).not.toHaveProperty('evseDefaults');
      expect(out['retiredDefaults']).toEqual([dflt]);
      expect(out).not.toHaveProperty('retiredLimit');
      expect(out['method']).toBe('evse_defaults');
      // The station limit record stays as it was: nothing is cleared at once.
      expect(out['limit']).toEqual(base['limit']);
      const back = stationEntryAfterEvent(out, {
        type: 'methodChanged',
        toEvseDefaults: false,
      });
      expect(back).not.toHaveProperty('method');
      expect(back['limit']).toEqual(base['limit']);
      expect(back['retiredDefaults']).toEqual([dflt]);
    });

    it('back to the station limit keeps a send in flight answerable (I9, seed 6)', () => {
      const awaiting = { state: 'awaiting', commandId: 's2', sentKw: 5.888, mightKw: null };
      const there = stationEntryAfterEvent(
        { ...base, limit: awaiting },
        { type: 'methodChanged', toEvseDefaults: true },
      );
      const back = stationEntryAfterEvent(there, { type: 'methodChanged', toEvseDefaults: false });
      expect(back['limit']).toEqual(awaiting);
      const refused = stationEntryAfterEvent(back, {
        type: 'reply',
        accepted: false,
        commandId: 's2',
        unit: 'W',
      });
      expect(refused['limit']).toMatchObject({ state: 'refused', refusals: 1 });
      expect((refused['limit'] as Record<string, unknown>)['retryAfterMs']).toEqual(
        expect.any(Number),
      );
    });

    it('counts the station limit with no bound once its clear went out, whatever the method', () => {
      const clearing = {
        ...base,
        method: 'evse_defaults',
        limit: { state: 'awaiting', commandId: 's1', mightKw: 8 },
      };
      const back = stationEntryAfterEvent(clearing, {
        type: 'methodChanged',
        toEvseDefaults: false,
      });
      expect(back['limit']).toEqual(clearing.limit);
      const out = stationEntryAfterEvent(clearing, {
        type: 'creditClearReply',
        resolved: true,
        commandId: 's1',
      });
      // An accepted clear: the station holds no station limit, counted with no bound.
      expect(out['limit']).toEqual({ state: 'accepted', commandId: 's1', mightKw: null });
      const refused = stationEntryAfterEvent(
        clearing,
        { type: 'creditClearReply', resolved: false, commandId: 's1' },
        5_000,
      );
      expect(refused['limit']).toEqual({
        state: 'refused',
        commandId: 's1',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
      });
    });

    it('lets an accepted default of the new method replace the retired one of its EVSE', () => {
      const awaiting = {
        ...dflt,
        limit: { state: 'awaiting', commandId: 'n1', sentKw: 2, mightKw: null },
      };
      const entry = { ...base, evseDefaults: [awaiting], retiredDefaults: [dflt] };
      const out = stationEntryAfterEvent(entry, {
        type: 'defaultReply',
        accepted: true,
        commandId: 'n1',
        evseNumber: 1,
      });
      expect(out).not.toHaveProperty('retiredDefaults');
      const refused = stationEntryAfterEvent(entry, {
        type: 'defaultReply',
        accepted: false,
        commandId: 'n1',
        evseNumber: 1,
      });
      expect(refused['retiredDefaults']).toEqual([dflt]);
    });
  });

  describe('the clear of a retired default (M1)', () => {
    const retired = {
      evseNumber: 2,
      unitId: null,
      kind: 'ac',
      limitA: 6,
      limitKw: 4.14,
      rateUnit: 'A',
      limit: { state: 'awaiting', commandId: 'd2', mightKw: 4.14 },
    };
    const entry = { ...base, retiredDefaults: [retired] };

    it('drops it only when its own clear answers Accepted or Unknown', () => {
      const out = stationEntryAfterEvent(entry, {
        type: 'creditClearReply',
        resolved: true,
        commandId: 'd2',
      });
      expect(out).not.toHaveProperty('retiredDefaults');
      expect(
        stationEntryAfterEvent(entry, { type: 'creditClearReply', resolved: true, commandId: 'x' }),
      ).toEqual(entry);
    });

    it('keeps the refusal backoff of a retired TxProfile whose clear is accepted (R7)', () => {
      const tx = {
        sessionId: 'ses-1',
        transactionId: 'tx-1',
        evseNumber: 1,
        kind: 'ac',
        limitKw: 1.5,
        limitA: 6.6,
        phases: 1,
        rateUnit: 'A',
        limit: {
          state: 'awaiting',
          commandId: 'clr-1',
          mightKw: null,
          refusals: 1,
          retryAfterMs: 50_000,
        },
      };
      const withTx = { ...base, retiredEvses: [tx] };
      const reply = { type: 'creditClearReply', resolved: true, commandId: 'clr-1' } as const;
      // Within the backoff: kept as cleared, at 0 kW, with its refusal count and backoff end.
      const kept = stationEntryAfterEvent(withTx, reply, 40_000);
      expect(kept['retiredEvses']).toEqual([
        {
          ...tx,
          cleared: true,
          limit: {
            state: 'accepted',
            commandId: 'clr-1',
            sentKw: 0,
            mightKw: 0,
            refusals: 1,
            retryAfterMs: 50_000,
          },
        },
      ]);
      // After the backoff, or without a refusal, the record ends with its clear.
      expect(stationEntryAfterEvent(withTx, reply, 50_000)).not.toHaveProperty('retiredEvses');
      const unrefused = {
        ...base,
        retiredEvses: [{ ...tx, limit: { state: 'awaiting', commandId: 'clr-1', mightKw: null } }],
      };
      expect(stationEntryAfterEvent(unrefused, reply, 40_000)).not.toHaveProperty('retiredEvses');
    });

    it('keeps a released TxProfile whose send may still be answered, and backs it off on its timeout (R7)', () => {
      // Released while its TxProfile send (at 10 s) had no answer; the clear went out after it.
      const tx = {
        sessionId: 'ses-1',
        transactionId: 'tx-1',
        evseNumber: 1,
        kind: 'ac',
        limitKw: 1.5,
        limitA: 6.6,
        phases: 1,
        rateUnit: 'A',
        answerDueUntilMs: 75_000,
        answerCommandId: 'tx-send',
        limit: { state: 'awaiting', commandId: 'clr-1', mightKw: null },
      };
      const withTx = { ...base, retiredEvses: [tx] };
      const reply = { type: 'creditClearReply', resolved: true, commandId: 'clr-1' } as const;
      // The clear accepted at 30 s: kept as cleared until the answer may no longer come.
      const kept = stationEntryAfterEvent(withTx, reply, 30_000);
      expect(kept['retiredEvses']).toEqual([
        {
          ...tx,
          cleared: true,
          limit: {
            state: 'accepted',
            commandId: 'clr-1',
            sentKw: 0,
            mightKw: 0,
            retryAfterMs: 75_000,
          },
        },
      ]);
      expect(stationEntryAfterEvent(withTx, reply, 75_000)).not.toHaveProperty('retiredEvses');
      // The TxProfile send times out at 40 s: the retired record backs off from then.
      const timedOut = stationEntryAfterEvent(
        kept,
        { type: 'notSent', commandId: 'tx-send', transactionId: 'tx-1', timedOut: true },
        40_000,
      );
      expect(
        (timedOut['retiredEvses'] as Array<Record<string, unknown>>)[0]?.['limit'],
      ).toMatchObject({
        refusals: 1,
        retryAfterMs: 75_000,
      });
      // A refusal at 60 s backs it off past the answer window.
      const refused = stationEntryAfterEvent(
        kept,
        { type: 'evseReply', accepted: false, commandId: 'tx-send', transactionId: 'tx-1' },
        60_000,
      );
      expect(
        (refused['retiredEvses'] as Array<Record<string, unknown>>)[0]?.['limit'],
      ).toMatchObject({
        refusals: 1,
        retryAfterMs: 90_000,
      });
      // The same refusal again, or an answer to another command, moves nothing.
      expect(
        stationEntryAfterEvent(
          refused,
          { type: 'evseReply', accepted: false, commandId: 'tx-send', transactionId: 'tx-1' },
          61_000,
        ),
      ).toEqual(refused);
      expect(
        stationEntryAfterEvent(
          kept,
          { type: 'evseReply', accepted: false, commandId: 'older-send', transactionId: 'tx-1' },
          60_000,
        ),
      ).toEqual(kept);
      // A live TxProfile of the transaction takes the event itself.
      const live = {
        ...kept,
        evses: [
          { ...tx, limit: { state: 'awaiting', commandId: 'tx-send', sentKw: 1.5, mightKw: 3 } },
        ],
      };
      const onLive = stationEntryAfterEvent(
        live,
        { type: 'evseReply', accepted: false, commandId: 'tx-send', transactionId: 'tx-1' },
        60_000,
      );
      expect((onLive['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toMatchObject({
        state: 'refused',
      });
    });

    it('backs off a lost clear on its late error and drops it on a late Accepted (R6)', () => {
      const lost = {
        ...base,
        retiredDefaults: [{ ...retired, limit: { state: 'lost', commandId: 'd2', mightKw: null } }],
        credit: { limit: { state: 'lost', commandId: 'c1', mightKw: null }, until: '9999-12-31' },
      };
      const late = stationEntryAfterEvent(
        lost,
        { type: 'creditClearReply', resolved: false, commandId: 'c1' },
        5_000,
      );
      expect((late['credit'] as { limit: unknown }).limit).toEqual({
        state: 'refused',
        commandId: 'c1',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
      });
      const accepted = stationEntryAfterEvent(lost, {
        type: 'creditClearReply',
        resolved: true,
        commandId: 'd2',
      });
      expect(accepted).not.toHaveProperty('retiredDefaults');
    });

    it('keeps it with a refusal backoff on an error, lost with none when unanswered', () => {
      const refused = stationEntryAfterEvent(
        entry,
        { type: 'creditClearReply', resolved: false, commandId: 'd2' },
        5_000,
      );
      expect((refused['retiredDefaults'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'refused',
        commandId: 'd2',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
      });
      const unsent = stationEntryAfterEvent(
        entry,
        { type: 'creditClearReply', resolved: false, commandId: 'd2', notSent: true },
        5_000,
      );
      expect((unsent['retiredDefaults'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'lost',
        commandId: 'd2',
        mightKw: null,
      });
    });

    it('leaves the answer to a credit clear to the credit record', () => {
      const credit = {
        limit: { state: 'awaiting', commandId: 'k1', mightKw: null },
        until: '9999-12-31T23:59:59.000Z',
      };
      const out = stationEntryAfterEvent(
        { ...entry, credit },
        { type: 'creditClearReply', resolved: true, commandId: 'k1' },
      );
      expect(out).not.toHaveProperty('credit');
      expect(out['retiredDefaults']).toEqual([retired]);
    });

    it('keeps it after a boot, to be cleared again', () => {
      const out = stationEntryAfterEvent(entry, { type: 'boot' });
      expect((out['retiredDefaults'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'unknown',
        mightKw: null,
      });
    });
  });

  describe('the clear of the station limit of an earlier method (review L3)', () => {
    // A clear sent as two commands: the record waits on the last.
    const clearing = {
      state: 'awaiting',
      commandId: 'l2',
      clearCommandIds: ['l1'],
      mightKw: null,
    };

    it('refuses the record with a backoff when the first command is refused', () => {
      const out = stationEntryAfterEvent(
        { ...base, limit: clearing },
        { type: 'creditClearReply', resolved: false, commandId: 'l1' },
        5_000,
      );
      expect(out['limit']).toEqual({
        state: 'refused',
        commandId: 'l2',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
      });
      // The last command accepted after that settles nothing: the record stays refused.
      expect(
        stationEntryAfterEvent(out, { type: 'creditClearReply', resolved: true, commandId: 'l2' })[
          'limit'
        ],
      ).toEqual(out['limit']);
    });

    it('settles on the last command and ignores an earlier one accepted or another send', () => {
      const entry = { ...base, limit: clearing };
      expect(
        stationEntryAfterEvent(entry, {
          type: 'creditClearReply',
          resolved: true,
          commandId: 'l1',
        }),
      ).toEqual(entry);
      expect(
        stationEntryAfterEvent(
          entry,
          { type: 'creditClearReply', resolved: false, commandId: 'l0' },
          5_000,
        ),
      ).toEqual(entry);
      const done = stationEntryAfterEvent(entry, {
        type: 'creditClearReply',
        resolved: true,
        commandId: 'l2',
      });
      expect((done['limit'] as Record<string, unknown>)['state']).toBe('accepted');
    });
  });

  describe('the clear of an unknown credit profile (B3, review M2)', () => {
    // Two candidate ids, one command each: the record waits on the last.
    const clearing = {
      limit: {
        state: 'awaiting',
        commandId: 'k2',
        clearCommandIds: ['k1'],
        mightKw: null,
        sentProfileIds: [7, 8],
      },
      until: '9999-12-31T23:59:59.000Z',
    };

    it('drops the credit once its last clear is answered Accepted or Unknown', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: clearing },
        { type: 'creditClearReply', resolved: true, commandId: 'k2' },
      );
      expect(out).not.toHaveProperty('credit');
      expect(out['limit']).toEqual(base['limit']);
      // An answer to an earlier clear resolves nothing yet.
      const entry = { ...base, credit: clearing };
      expect(
        stationEntryAfterEvent(entry, {
          type: 'creditClearReply',
          resolved: true,
          commandId: 'k1',
        }),
      ).toEqual(entry);
    });

    it('keeps the refusal count and backoff of a refused credit when its clear is accepted (review L2)', () => {
      const refusedClearing = {
        ...clearing,
        limit: { ...clearing.limit, refusals: 2, retryAfterMs: Date.parse('2026-01-01T00:01:00Z') },
        until: '2026-01-01T00:00:00.000Z',
      };
      const out = stationEntryAfterEvent(
        { ...base, credit: refusedClearing },
        { type: 'creditClearReply', resolved: true, commandId: 'k2' },
      );
      // No credit profile holds (0 kW), and the next one waits for the doubling backoff.
      expect(out['credit']).toEqual({
        // Its end moves to the backoff's end, so the backoff gates the next credit profile.
        until: '2026-01-01T00:01:00.000Z',
        limit: {
          state: 'accepted',
          commandId: 'k2',
          sentKw: 0,
          mightKw: 0,
          refusals: 2,
          retryAfterMs: Date.parse('2026-01-01T00:01:00Z'),
        },
      });
    });

    it('keeps the credit with no bound and starts a backoff when any clear fails', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: clearing },
        { type: 'creditClearReply', resolved: false, commandId: 'k1' },
        5_000,
      );
      expect((out['credit'] as Record<string, unknown>)['limit']).toEqual({
        state: 'refused',
        commandId: 'k2',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
        sentProfileIds: [7, 8],
      });
    });

    it('ignores a late failure of an earlier clear send (R6)', () => {
      const entry = { ...base, credit: clearing };
      expect(
        stationEntryAfterEvent(
          entry,
          { type: 'creditClearReply', resolved: false, commandId: 'k0' },
          5_000,
        ),
      ).toEqual(entry);
    });

    it('moves a clear that got no answer to lost with no backoff', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: clearing },
        { type: 'creditClearReply', resolved: false, commandId: 'k2', notSent: true },
        5_000,
      );
      // Lost keeps the commands of its send: a late failure of any of them still lands.
      expect((out['credit'] as Record<string, unknown>)['limit']).toEqual({
        state: 'lost',
        commandId: 'k2',
        clearCommandIds: ['k1'],
        mightKw: null,
        sentProfileIds: [7, 8],
      });
    });

    it('asks for no resend: the station stays reserved until the next cycle', () => {
      const result = allocationsAfterStationEvent(
        [{ ...base, credit: clearing }],
        { stationUuid: base['stationDbId'], stationId: 'CS-1' },
        { type: 'creditClearReply', resolved: true, commandId: 'k2' },
        { hasStoredLimit: false },
      );
      expect(result.changed).toBe(true);
      expect(result.resend).toBe(false);
    });
  });
});

describe('applyStationLimitEvent', () => {
  function stationSql(
    rows: Array<Record<string, unknown>>,
    storedLimit = false,
  ): { sql: postgres.Sql; calls: Call[] } {
    const calls: Call[] = [];
    const tx = Object.assign(
      (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
        const text = strings.join('?');
        // The stations are read before the lock; `calls` holds what runs under it.
        if (text.includes('WHERE id = ANY')) {
          return Promise.resolve([
            {
              id: 'sta_1',
              station_id: 'CS-1',
              site_id: 'sit_1',
              on_circuit: rows[0]?.['on_circuit'] ?? true,
            },
          ]);
        }
        calls.push({ text, values });
        if (text.includes('FOR UPDATE')) return Promise.resolve(rows);
        if (text.includes('FROM charging_profiles')) {
          return Promise.resolve(storedLimit ? [{ found: 1 }] : []);
        }
        return Promise.resolve({ count: 1 });
      },
      { json: (v: unknown) => v },
    );
    const sql = { begin: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as postgres.Sql;
    return { sql, calls };
  }
  const entry = {
    stationId: 'CS-1',
    stationDbId: 'sta_1',
    allocatedKw: 8,
    limit: { state: 'awaiting', commandId: 'c1', sentKw: 8, mightKw: 20 },
  };

  it('writes the moved record under the row lock and nothing when unchanged', async () => {
    const { sql, calls } = stationSql([
      { site_id: 'sit_1', applied_allocations: [entry], station_id: 'CS-1', on_circuit: true },
    ]);
    expect(
      await applyStationLimitEvent(sql, 'sta_1', {
        type: 'reply',
        accepted: true,
        commandId: 'c1',
        unit: 'W',
      }),
    ).toBe(true);
    expect(calls[0]?.text).toContain('FOR UPDATE OF slm');
    expect(calls[0]?.text).toContain('is_enabled = true');
    expect(calls[1]?.text).not.toContain('applied_at');
    calls.length = 0;
    const again = await applyStationLimitEvent(sql, 'sta_1', {
      type: 'reply',
      accepted: true,
      commandId: 'other',
      unit: 'W',
    });
    expect(again).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('sends again at once after a lost send, a boot or a clear, never after a refusal', async () => {
    const refusal = stationSql([
      { site_id: 'sit_1', applied_allocations: [entry], station_id: 'CS-1', on_circuit: true },
    ]);
    expect(
      await applyStationLimitEvent(refusal.sql, 'sta_1', {
        type: 'reply',
        accepted: false,
        commandId: 'c1',
        unit: 'W',
      }),
    ).toBe(true);
    expect(refusal.calls[1]?.text).not.toContain('applied_at');
    const events = [
      { type: 'notSent', commandId: 'c1', transactionId: null },
      { type: 'boot' },
      { type: 'cleared' },
    ] as const;
    for (const event of events) {
      const { sql, calls } = stationSql([
        { site_id: 'sit_1', applied_allocations: [entry], station_id: 'CS-1', on_circuit: true },
      ]);
      expect(await applyStationLimitEvent(sql, 'sta_1', event)).toBe(true);
      expect(calls[1]?.text).toContain('applied_at = NULL');
    }
  });

  it('stamps a refusal backoff with the database clock read under the row lock (L3)', async () => {
    const dbNowMs = Date.parse('2030-01-01T00:00:00Z');
    const { sql, calls } = stationSql([
      {
        site_id: 'sit_1',
        applied_allocations: [entry],
        station_id: 'CS-1',
        on_circuit: true,
        now_ms: dbNowMs,
      },
    ]);
    await applyStationLimitEvent(sql, 'sta_1', {
      type: 'reply',
      accepted: false,
      commandId: 'c1',
      unit: 'W',
    });
    expect(calls[0]?.text).toContain('extract(epoch FROM now())');
    const [written] = calls[1]?.values[0] as Array<{ limit: { retryAfterMs: number } }>;
    expect(written?.limit.retryAfterMs).toBe(dbNowMs + 30_000);
  });

  it('adds an unknown entry for a managed station that boots without one over a stored limit', async () => {
    const { sql, calls } = stationSql(
      [{ site_id: 'sit_1', applied_allocations: null, station_id: 'CS-1', on_circuit: true }],
      true,
    );
    expect(await applyStationLimitEvent(sql, 'sta_1', { type: 'boot' })).toBe(true);
    expect(calls[1]?.text).toContain('FROM charging_profiles');
    expect(calls[2]?.values[0]).toEqual([
      {
        stationId: 'CS-1',
        stationDbId: 'sta_1',
        allocatedKw: 0,
        limit: { state: 'unknown', mightKw: null },
      },
    ]);
    const off = stationSql(
      [{ site_id: 'sit_1', applied_allocations: null, station_id: 'CS-1', on_circuit: false }],
      true,
    );
    expect(await applyStationLimitEvent(off.sql, 'sta_1', { type: 'boot' })).toBe(false);
    // No stored limit: unlimited already, no entry.
    const none = stationSql([
      { site_id: 'sit_1', applied_allocations: null, station_id: 'CS-1', on_circuit: true },
    ]);
    expect(await applyStationLimitEvent(none.sql, 'sta_1', { type: 'boot' })).toBe(false);
  });

  it('writes nothing while load management is off (no locked row)', async () => {
    const { sql, calls } = stationSql([]);
    expect(await applyStationLimitEvent(sql, 'sta_1', { type: 'boot' })).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe('applyStationLimitEvents', () => {
  interface Site {
    site_id: string;
    applied_allocations: unknown;
    now_ms: number;
  }
  const DB_NOW = Date.parse('2030-01-01T00:00:00Z');
  const awaiting = (n: number): Record<string, unknown> => ({
    stationId: `CS-${String(n)}`,
    stationDbId: `sta_${String(n)}`,
    allocatedKw: 8,
    limit: { state: 'awaiting', commandId: `c${String(n)}`, sentKw: 8, mightKw: 20 },
  });
  const reply = (n: number, accepted = true): StationLimitEventItem => ({
    stationUuid: `sta_${String(n)}`,
    event: { type: 'reply', accepted, commandId: `c${String(n)}`, unit: 'W' },
  });

  /** Two sites: stations 1 to 4 at sit_a, 5 and up at sit_b. `begin` may fail per transaction. */
  function database(
    fail: {
      statement?: (tx: number, text: string) => Error | null;
      /** The commit of this transaction fails; `stored` when it had happened all the same. */
      commit?: (tx: number) => { error: Error; stored: boolean } | null;
    } = {},
  ) {
    const siteOf = (n: number): string => (n <= 4 ? 'sit_a' : 'sit_b');
    const stored: Record<string, Site> = {
      sit_a: { site_id: 'sit_a', applied_allocations: [1, 2, 3, 4].map(awaiting), now_ms: DB_NOW },
      sit_b: { site_id: 'sit_b', applied_allocations: [5, 6].map(awaiting), now_ms: DB_NOW },
    };
    const log: Array<{ tx: number; text: string }> = [];
    let transactions = 0;
    const begin = async (fn: (t: unknown) => Promise<unknown>): Promise<unknown> => {
      const number = ++transactions;
      const writes: Array<() => void> = [];
      const tx = Object.assign(
        (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
          const text = strings.join('?');
          log.push({ tx: number, text });
          const error = fail.statement?.(number, text);
          if (error != null) return Promise.reject(error);
          if (text.includes('WHERE id = ANY')) {
            const ids = values[0] as string[];
            return Promise.resolve(
              ids.map((id) => ({
                id,
                station_id: id.replace('sta_', 'CS-'),
                site_id: siteOf(Number(id.slice(4))),
                on_circuit: true,
              })),
            );
          }
          if (text.includes('FOR UPDATE')) {
            return Promise.resolve((values[0] as string[]).map((id) => ({ ...stored[id] })));
          }
          if (text.includes('set_config')) return Promise.resolve([]);
          const siteId = values[1] as string;
          writes.push(() => {
            (stored[siteId] as Site).applied_allocations = values[0];
          });
          return Promise.resolve({ count: 1 });
        },
        { json: (v: unknown) => v },
      );
      const result = await fn(tx);
      const lost = fail.commit?.(number) ?? null;
      if (lost?.stored !== false) for (const write of writes) write();
      if (lost != null) throw lost.error;
      return result;
    };
    const states = (siteId: string): unknown[] =>
      (stored[siteId]?.applied_allocations as Array<{ limit: { state: string } }>).map(
        (e) => e.limit.state,
      );
    return {
      sql: { begin } as unknown as postgres.Sql,
      log,
      states,
      stored,
      transactions: () => transactions,
    };
  }

  it('applies the events of a site in order, in one transaction with one write', async () => {
    const db = database();
    const results = await applyStationLimitEvents(db.sql, [
      reply(1),
      reply(2, false),
      // The boot comes after the reply of the same station: the station is unknown in the end.
      { stationUuid: 'sta_1', event: { type: 'boot' } },
      reply(3),
      // An answer to another command changes nothing.
      { ...reply(4), event: { type: 'reply', accepted: true, commandId: 'other', unit: 'W' } },
    ]);
    expect(results.map((r) => ('changed' in r ? r.changed : r))).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(db.states('sit_a')).toEqual(['unknown', 'refused', 'accepted', 'awaiting']);
    expect(db.transactions()).toBe(1);
    const writes = db.log.filter((l) => l.text.includes('SET applied_allocations'));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.text).toContain('applied_at = NULL');
  });

  it('gives the same record whichever way the order says: a reply after the boot is not lost', async () => {
    const db = database();
    await applyStationLimitEvents(db.sql, [
      { stationUuid: 'sta_1', event: { type: 'boot' } },
      reply(1),
    ]);
    const one = database();
    await applyStationLimitEvent(one.sql, 'sta_1', { type: 'boot' });
    await applyStationLimitEvent(one.sql, 'sta_1', reply(1).event);
    expect(db.stored).toEqual(one.stored);
  });

  it('locks several sites in one order and writes each its own events', async () => {
    const db = database();
    await applyStationLimitEvents(db.sql, [reply(5), reply(1)]);
    expect(db.states('sit_a')[0]).toBe('accepted');
    expect(db.states('sit_b')[0]).toBe('accepted');
    const lock = db.log.find((l) => l.text.includes('FOR UPDATE'));
    expect(lock?.text).toMatch(/ORDER BY slm\.site_id\s+FOR UPDATE OF slm/);
  });

  it('dates an event by its arrival, not by its turn', async () => {
    const db = database();
    await applyStationLimitEvents(db.sql, [{ ...reply(1, false), waitedMs: 4_000 }]);
    const [first] = db.stored['sit_a']?.applied_allocations as Array<{
      limit: { retryAfterMs: number };
    }>;
    expect(first?.limit.retryAfterMs).toBe(DB_NOW - 4_000 + 30_000);
  });

  it('applies each event on its own when the shared transaction fails, so one costs no other', async () => {
    const refused = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    // The first transaction fails, and the one of the second event (the third in all).
    const db = database({
      statement: (tx, text) =>
        (tx === 1 || tx === 3) && text.includes('FOR UPDATE') ? refused : null,
    });
    const results = await applyStationLimitEvents(db.sql, [reply(1), reply(2), reply(3)]);
    expect(results).toEqual([{ changed: true }, { error: refused }, { changed: true }]);
    expect(db.states('sit_a')).toEqual(['accepted', 'awaiting', 'accepted', 'awaiting']);
  });

  it('gives up at the first lost connection instead of waiting once per event', async () => {
    const lost = Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
    const db = database({ statement: () => lost });
    const results = await applyStationLimitEvents(db.sql, [reply(1), reply(2), reply(3)]);
    expect(results).toEqual([{ error: lost }, { error: lost }, { error: lost }]);
    expect(db.transactions()).toBe(2);
  });

  describe('after a commit with an unknown result', () => {
    const lost = Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
    const boot = (n: number): StationLimitEventItem => ({
      stationUuid: `sta_${String(n)}`,
      event: { type: 'boot' },
    });

    it('never applies an answer twice', async () => {
      const db = database({ commit: () => ({ error: lost, stored: false }) });
      await expect(applyStationLimitEvents(db.sql, [reply(1), reply(2)])).rejects.toBe(lost);
      expect(db.transactions()).toBe(1);
    });

    it.each([true, false])('applies a boot and the clears again (stored: %s)', async (stored) => {
      const db = database({
        commit: (tx) => (tx === 1 ? { error: lost, stored } : null),
      });
      const site = db.stored['sit_a'] as Site;
      const entries = site.applied_allocations as Record<string, unknown>[];
      const accepted = { state: 'accepted', commandId: 'd', sentKw: 4, mightKw: 4 };
      entries[2] = { ...entries[2], limit: accepted };
      entries[3] = { ...entries[3], evseDefaults: [{ evseNumber: 1, limit: accepted }] };
      const results = await applyStationLimitEvents(db.sql, [
        reply(1),
        reply(2),
        boot(2),
        { stationUuid: 'sta_3', event: { type: 'cleared' } },
        { stationUuid: 'sta_4', event: { type: 'defaultsCleared', evseNumbers: 'all' } },
      ]);
      // Changed, also when the first try had stored it: the caller asks for a recompute.
      expect(results).toEqual([
        { error: lost },
        { error: lost },
        { changed: true },
        { changed: true },
        { changed: true },
      ]);
      expect(db.states('sit_a').slice(1, 3)).toEqual(['unknown', 'unknown']);
      expect(site.applied_allocations).toMatchObject([
        {},
        {},
        {},
        { evseDefaults: [{ limit: { state: 'unknown' } }] },
      ]);
      expect(db.transactions()).toBe(2);
    });

    it('tries once more, not for ever', async () => {
      const db = database({ commit: () => ({ error: lost, stored: false }) });
      await expect(applyStationLimitEvent(db.sql, 'sta_1', { type: 'boot' })).rejects.toBe(lost);
      expect(db.transactions()).toBe(2);
      expect(await applyStationLimitEvents(db.sql, [reply(1), boot(2)])).toEqual([
        { error: lost },
        { error: lost },
      ]);
    });
  });

  describe('with a time limit for a held row', () => {
    const heldRow = Object.assign(new Error('lock timeout'), { code: '55P03' });
    const lockTimeoutMs = 1_000;

    it('sets it for the transaction, and gives up at once with nothing stored', async () => {
      const db = database({ statement: (_tx, text) => (/FOR UPDATE/.test(text) ? heldRow : null) });
      await expect(
        applyStationLimitEvents(db.sql, [reply(1), reply(2)], { lockTimeoutMs }),
      ).rejects.toBe(heldRow);
      // Not once per event: each would wait as long again.
      expect(db.transactions()).toBe(1);
      expect(db.log[0]?.text).toContain("set_config('lock_timeout'");
      expect(db.states('sit_a')).toEqual(['awaiting', 'awaiting', 'awaiting', 'awaiting']);
    });

    it('applies nothing behind the event that met the held row, so the order stays', async () => {
      const refused = Object.assign(new Error('deadlock detected'), { code: '40P01' });
      const db = database({
        statement: (tx, text) =>
          !text.includes('FOR UPDATE') ? null : tx === 1 ? refused : tx === 3 ? heldRow : null,
      });
      expect(
        await applyStationLimitEvents(db.sql, [reply(1), reply(2), reply(3)], { lockTimeoutMs }),
      ).toEqual([{ changed: true }, { error: heldRow }, { error: heldRow }]);
      expect(db.transactions()).toBe(3);
    });
  });

  it('opens no transaction without events', async () => {
    const db = database();
    expect(await applyStationLimitEvents(db.sql, [])).toEqual([]);
    expect(db.transactions()).toBe(0);
  });
});

describe('allocationsAfterStationEvent', () => {
  const station = { stationUuid: 'sta_1', stationId: 'CS-1' };
  const awaiting = (commandId: string) => [
    {
      stationId: 'CS-1',
      stationDbId: 'sta_1',
      allocatedKw: 7,
      rejectedUnits: ['W'],
      limit: { state: 'awaiting', commandId, sentKw: 7, mightKw: 9 },
    },
  ];

  it('asks for no resend after a refusal: the record waits for its backoff (D3)', () => {
    const out = allocationsAfterStationEvent(
      awaiting('c2'),
      station,
      { type: 'reply', accepted: false, commandId: 'c2', unit: 'W' },
      { hasStoredLimit: false, atMs: 1_000 },
    );
    expect(out.changed).toBe(true);
    expect(out.resend).toBe(false);
    const limit = (out.next[0] as Record<string, unknown>)['limit'];
    expect(limit).toMatchObject({ state: 'refused', refusals: 1, retryAfterMs: 31_000 });
  });

  it('backs a timed-out send off and asks for no resend (review L1)', () => {
    const out = allocationsAfterStationEvent(
      awaiting('c4'),
      station,
      { type: 'notSent', commandId: 'c4', transactionId: null, timedOut: true },
      { hasStoredLimit: false, atMs: 1_000 },
    );
    expect(out.changed).toBe(true);
    expect(out.resend).toBe(false);
    const limit = (out.next[0] as Record<string, unknown>)['limit'];
    // A cut never answered: the higher of sent and held, backed off.
    expect(limit).toMatchObject({
      state: 'lost',
      mightKw: 9,
      refusals: 1,
      retryAfterMs: 31_000,
    });
    // A send that never went out (offline) is sent again at once.
    const offline = allocationsAfterStationEvent(
      awaiting('c5'),
      station,
      { type: 'notSent', commandId: 'c5', transactionId: null },
      { hasStoredLimit: false, atMs: 1_000 },
    );
    expect(offline.resend).toBe(true);
    expect((offline.next[0] as Record<string, unknown>)['limit']).not.toHaveProperty(
      'retryAfterMs',
    );
  });

  it('does not ask for a resend after an accepted reply', () => {
    const out = allocationsAfterStationEvent(
      awaiting('c3'),
      station,
      { type: 'reply', accepted: true, commandId: 'c3', unit: 'A' },
      { hasStoredLimit: false },
    );
    expect(out.resend).toBe(false);
  });

  it('adds an unknown entry for a boot only over a stored station limit', () => {
    expect(
      allocationsAfterStationEvent([], station, { type: 'boot' }, { hasStoredLimit: true }).next,
    ).toEqual([
      {
        stationId: 'CS-1',
        stationDbId: 'sta_1',
        allocatedKw: 0,
        limit: { state: 'unknown', mightKw: null },
      },
    ]);
    expect(
      allocationsAfterStationEvent([], station, { type: 'boot' }, { hasStoredLimit: false })
        .changed,
    ).toBe(false);
  });
});

describe('unit box default records (TxDefaultProfile)', () => {
  const awaiting = { state: 'awaiting', commandId: 'd1', sentKw: 2.9, mightKw: 1 };
  const entry = {
    stationId: 'CS-1',
    stationDbId: 'sta',
    allocatedKw: 10,
    limit: { state: 'accepted', commandId: 'c', sentKw: 10, mightKw: 10 },
    evseDefaults: [
      { evseNumber: 1, limit: awaiting },
      { evseNumber: 2, limit: { ...awaiting, commandId: 'd2' } },
    ],
  };
  const defaultOf = (e: Record<string, unknown>, n: number): Record<string, unknown> | undefined =>
    (e['evseDefaults'] as Array<Record<string, unknown>>).find((d) => d['evseNumber'] === n);
  const unknown = { state: 'unknown', mightKw: null };

  it('applies a reply only to the default of its EVSE and command', () => {
    const next = stationEntryAfterEvent(entry, {
      type: 'defaultReply',
      accepted: true,
      commandId: 'd1',
      evseNumber: 1,
    });
    expect(defaultOf(next, 1)?.['limit']).toMatchObject({ state: 'accepted', sentKw: 2.9 });
    expect(defaultOf(next, 2)?.['limit']).toEqual(entry.evseDefaults[1]?.limit);
    const other = stationEntryAfterEvent(entry, {
      type: 'defaultReply',
      accepted: false,
      commandId: 'd9',
      evseNumber: 1,
    });
    expect(other).toEqual(entry);
    const refused = stationEntryAfterEvent(entry, {
      type: 'defaultReply',
      accepted: false,
      commandId: 'd2',
      evseNumber: 2,
    });
    expect(defaultOf(refused, 2)?.['limit']).toMatchObject({ state: 'refused', mightKw: null });
  });

  it('moves a default never decided on to lost', () => {
    const next = stationEntryAfterEvent(entry, {
      type: 'notSent',
      commandId: 'd1',
      transactionId: null,
      evseDefault: 1,
    });
    expect(defaultOf(next, 1)?.['limit']).toMatchObject({ state: 'lost', mightKw: 2.9 });
    expect(next['limit']).toEqual(entry.limit);
  });

  it('moves every default to unknown on a boot, and the cleared ones on a clear', () => {
    const booted = stationEntryAfterEvent(entry, { type: 'boot' });
    expect(defaultOf(booted, 1)?.['limit']).toEqual(unknown);
    expect(defaultOf(booted, 2)?.['limit']).toEqual(unknown);
    const held = { state: 'accepted', commandId: 'd1', sentKw: 2.9, mightKw: 2.9 };
    const decided = {
      ...entry,
      evseDefaults: [
        { evseNumber: 1, limit: held },
        { evseNumber: 2, limit: { ...held, commandId: 'd2' } },
      ],
    };
    const cleared = stationEntryAfterEvent(decided, { type: 'defaultsCleared', evseNumbers: [2] });
    expect(defaultOf(cleared, 1)?.['limit']).toEqual(held);
    expect(defaultOf(cleared, 2)?.['limit']).toEqual(unknown);
    expect(cleared['limit']).toEqual(entry.limit);
    const all = stationEntryAfterEvent(decided, { type: 'defaultsCleared', evseNumbers: 'all' });
    expect(defaultOf(all, 1)?.['limit']).toEqual(unknown);
    // A default still waiting went out after the answered clear and decides.
    const waiting = stationEntryAfterEvent(entry, { type: 'defaultsCleared', evseNumbers: [2] });
    expect(defaultOf(waiting, 2)?.['limit']).toEqual({
      ...awaiting,
      commandId: 'd2',
      mightKw: null,
    });
  });

  it('sends again at once after a clear of a default, never after a refused one', () => {
    const station = { stationUuid: 'sta', stationId: 'CS-1' };
    const refused = allocationsAfterStationEvent(
      [entry],
      station,
      { type: 'defaultReply', accepted: false, commandId: 'd1', evseNumber: 1 },
      { hasStoredLimit: false },
    );
    expect(refused.resend).toBe(false);
    const cleared = allocationsAfterStationEvent(
      [entry],
      station,
      { type: 'defaultsCleared', evseNumbers: 'all' },
      { hasStoredLimit: false },
    );
    expect(cleared).toMatchObject({ changed: true, resend: true });
  });
});

describe('session stop ledger (D6)', () => {
  const entry = { stationId: 'S1', stationDbId: 's1', allocatedKw: 0 };
  const sent = (sessionId: string, commandId: string) =>
    ({ type: 'sessionStopSent', sessionId, transactionId: `tx-${sessionId}`, commandId }) as const;

  it('records one stop per session, never a second', () => {
    const once = stationEntryAfterEvent(entry, sent('a', 'c1'), 1000);
    expect(once['sessionStops']).toEqual([
      { sessionId: 'a', transactionId: 'tx-a', commandId: 'c1', sentAtMs: 1000 },
    ]);
    expect(stationEntryAfterEvent(once, sent('a', 'c2'), 2000)).toBe(once);
  });

  it('lands a reply only on the record of its command, once', () => {
    const once = stationEntryAfterEvent(entry, sent('a', 'c1'), 1000);
    const reply = (commandId: string, value: 'accepted' | 'rejected') =>
      ({ type: 'sessionStopReply', sessionId: 'a', commandId, reply: value }) as const;
    expect(stationEntryAfterEvent(once, reply('other', 'accepted'), 1500)).toBe(once);
    const answered = stationEntryAfterEvent(once, reply('c1', 'rejected'), 1500);
    expect(answered['sessionStops']).toEqual([
      {
        sessionId: 'a',
        transactionId: 'tx-a',
        commandId: 'c1',
        sentAtMs: 1000,
        reply: 'rejected',
        repliedAtMs: 1500,
      },
    ]);
    expect(stationEntryAfterEvent(answered, reply('c1', 'accepted'), 1600)).toBe(answered);
  });

  it('changes no limit record', () => {
    const limited = {
      ...entry,
      limit: { state: 'accepted', commandId: 'x', sentKw: 3, mightKw: null },
    };
    expect(stationEntryAfterEvent(limited, sent('a', 'c1'), 1)['limit']).toBe(limited.limit);
  });
});
