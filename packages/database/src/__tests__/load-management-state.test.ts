// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import {
  applyStationLimitEvent,
  clearEvseLimitsRefused,
  EVSE_LIMIT_REFUSAL_WINDOW_MS,
  markEvseLimitsRefused,
  stationEntryAfterEvent,
  writeLoadManagementRecords,
  allocationsAfterStationEvent,
} from '../lib/load-management-state.js';
import { runWithLoadManagementFence } from '../lib/load-management-fence.js';

interface Call {
  text: string;
  values: unknown[];
}

function makeSql(result: unknown): { sql: postgres.Sql; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve(result);
  };
  return { sql: fn as unknown as postgres.Sql, calls };
}

describe('markEvseLimitsRefused', () => {
  it('counts a refusal of a live transaction in its stored EVSE limits and falls back after three', async () => {
    const { sql, calls } = makeSql([{ marked: 1 }]);
    expect(await markEvseLimitsRefused(sql, 'sta_1', 'tx-1')).toBe(true);
    const text = calls[0]?.text ?? '';
    expect(text).toContain('SET evse_limit_refusals = CASE');
    expect(text).toContain('THEN now()');
    expect(text).toContain('cs.evse_limits_refused_at IS NULL');
    expect(text).toContain("s.status = 'active'");
    expect(text).toContain("v.x ->> 'transactionId' = ?");
    expect(text).toContain('SET applied_at = NULL');
    // Only the fallback sends again at once; a counted refusal waits for its backoff.
    expect(text).toMatch(/SET applied_at = NULL\s+FROM marked/);
    // Refusals count only within the window since the last one (24 h).
    expect(text).toContain('cs.evse_limit_refusal_at < now() - make_interval');
    expect(text).toContain('evse_limit_refusal_at = now()');
    expect(EVSE_LIMIT_REFUSAL_WINDOW_MS).toBe(86_400_000);
    expect(calls[0]?.values).toEqual([86400, 3, 86400, 86400, 3, 'sta_1', 3600, 'tx-1', 'tx-1']);
  });

  it('never counts a refusal for a transaction the station no longer has (TxNotFound)', async () => {
    const { sql, calls } = makeSql([{ marked: 1 }]);
    expect(await markEvseLimitsRefused(sql, 'sta_1', 'tx-1', 'TxNotFound')).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('reports nothing marked when no row matched', async () => {
    const { sql } = makeSql([{ marked: 0 }]);
    expect(await markEvseLimitsRefused(sql, 'sta_1', 'tx-9')).toBe(false);
  });
});

describe('clearEvseLimitsRefused', () => {
  it('clears a stored refusal only', async () => {
    const { sql, calls } = makeSql({ count: 1 });
    expect(await clearEvseLimitsRefused(sql, 'sta_1')).toBe(true);
    expect(calls[0]?.text).toContain('SET evse_limits_refused_at = NULL');
    expect(calls[0]?.text).toContain('evse_limits_refused_at IS NOT NULL');
    const none = makeSql({ count: 0 });
    expect(await clearEvseLimitsRefused(none.sql, 'sta_1')).toBe(false);
  });
});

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
    expect(ok['limit']).toEqual({ state: 'accepted', commandId: 'c2', sentKw: 8, mightKw: 8 });
    expect(ok['rejectedUnits']).toBeUndefined();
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

  it('loses an unanswered send at the higher of sent and held, and leaves other commands', () => {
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

  it('makes a boot and a clear unknown; a boot also ends the EVSE records', () => {
    const evse = {
      transactionId: 't1',
      limitKw: 4,
      limit: { state: 'accepted', commandId: 'e', sentKw: 4, mightKw: null },
    };
    const booted = stationEntryAfterEvent({ ...base, evses: [evse] }, { type: 'boot' });
    // Unknown keeps the value last sent.
    expect(booted['limit']).toEqual({ state: 'unknown', mightKw: null, sentKw: 8 });
    expect((booted['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
      state: 'unknown',
      mightKw: null,
      sentKw: 4,
    });
    const held = { state: 'accepted', commandId: 'c2', sentKw: 8, mightKw: 8 };
    const cleared = stationEntryAfterEvent(
      { ...base, limit: held, evses: [evse] },
      { type: 'cleared' },
    );
    expect(cleared['limit']).toEqual({ state: 'unknown', mightKw: null, sentKw: 8 });
    // Answered in order: a send still waiting went out after the clear and decides.
    const waiting = stationEntryAfterEvent({ ...base, evses: [evse] }, { type: 'cleared' });
    expect(waiting['limit']).toEqual({ ...awaiting, mightKw: null });
    expect((cleared['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual(evse.limit);
  });

  it('moves the EVSE record of a transaction, records an ISO 15118 send and drops a gone one', () => {
    const evse = {
      transactionId: 't1',
      limitKw: 4,
      limit: { state: 'accepted', commandId: 'e1', sentKw: 4, mightKw: null },
    };
    const entry = { ...base, evses: [evse] };
    const iso = stationEntryAfterEvent(entry, {
      type: 'evseSend',
      transactionId: 't1',
      commandId: 'iso',
      kw: 7,
    });
    const isoLimit = (iso['evses'] as Array<Record<string, unknown>>)[0]?.['limit'];
    expect(isoLimit).toEqual({ state: 'awaiting', commandId: 'iso', sentKw: 7, mightKw: 4 });
    const answered = stationEntryAfterEvent(iso, {
      type: 'evseReply',
      accepted: true,
      commandId: 'iso',
      transactionId: 't1',
    });
    expect((answered['evses'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
      state: 'accepted',
      commandId: 'iso',
      sentKw: 7,
      mightKw: 7,
    });
    const gone = stationEntryAfterEvent(iso, { type: 'evseGone', transactionId: 't1' });
    expect(gone['evses']).toBeUndefined();
    // A send for a transaction without a record changes nothing.
    expect(
      stationEntryAfterEvent(entry, {
        type: 'evseSend',
        transactionId: 'tx',
        commandId: 'x',
        kw: 1,
      }),
    ).toEqual(entry);
  });

  it('backs off a refused TxProfile, but not one refused for the phase it named', () => {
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
    const phase = stationEntryAfterEvent(
      evse,
      {
        type: 'evseReply',
        accepted: false,
        commandId: 'e1',
        transactionId: 't',
        phaseRefused: true,
      },
      5_000,
    );
    expect(limitOf(phase)).toEqual({ state: 'refused', commandId: 'e1', sentKw: 4, mightKw: null });
  });

  it('keeps what a refused credit profile left the station holding', () => {
    const credit = {
      limit: { state: 'awaiting', commandId: 'cr', sentKw: 30, mightKw: 25 },
      until: '2026-11-24T12:00:00.000Z',
    };
    const out = stationEntryAfterEvent(
      { ...base, credit },
      { type: 'creditReply', accepted: false, commandId: 'cr' },
    );
    expect((out['credit'] as Record<string, unknown>)['limit']).toMatchObject({
      state: 'lost',
      mightKw: 30,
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

    it('retires the defaults and, to EVSE defaults, the station limit; clears nothing', () => {
      const out = stationEntryAfterEvent(
        { ...base, evseDefaults: [dflt] },
        { type: 'methodChanged', toEvseDefaults: true },
      );
      expect(out).not.toHaveProperty('evseDefaults');
      expect(out['retiredDefaults']).toEqual([dflt]);
      expect(out['retiredLimit']).toEqual({ state: 'unknown', mightKw: null });
      expect(out['method']).toBe('evse_defaults');
      // The station limit record stays as it was: nothing is cleared at once.
      expect(out['limit']).toEqual(base['limit']);
      const back = stationEntryAfterEvent(out, {
        type: 'methodChanged',
        toEvseDefaults: false,
      });
      expect(back).not.toHaveProperty('method');
      // The retired limit has the station limit's id: a clear of it would remove the
      // station limit again, so it goes and the limit is unknown until accepted (I4).
      expect(back).not.toHaveProperty('retiredLimit');
      expect(back['limit']).toMatchObject({ state: 'unknown', sentKw: base['limit'].sentKw });
      expect(back['retiredDefaults']).toEqual([dflt]);
    });

    it('drops the retired station limit only when its own clear resolves, the limit then unknown', () => {
      const clearing = {
        ...base,
        retiredLimit: {
          state: 'clearing',
          pendingClears: ['s1'],
          pendingClearIds: [1_000_000_000],
          mightKw: null,
        },
      };
      const out = stationEntryAfterEvent(clearing, {
        type: 'creditClearReply',
        resolved: true,
        commandId: 's1',
      });
      expect(out).not.toHaveProperty('retiredLimit');
      expect((out['limit'] as Record<string, unknown>)['state']).toBe('unknown');
      const refused = stationEntryAfterEvent(
        clearing,
        { type: 'creditClearReply', resolved: false, commandId: 's1' },
        5_000,
      );
      expect(refused['retiredLimit']).toEqual({
        state: 'unknown',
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
      limit: {
        state: 'clearing',
        pendingClears: ['d2'],
        pendingClearIds: [1_000_000_003],
        mightKw: 4.14,
      },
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

    it('keeps it with a refusal backoff on an error or a refusal, with none when unsent', () => {
      const refused = stationEntryAfterEvent(
        entry,
        { type: 'creditClearReply', resolved: false, commandId: 'd2' },
        5_000,
      );
      expect((refused['retiredDefaults'] as Array<Record<string, unknown>>)[0]?.['limit']).toEqual({
        state: 'unknown',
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
        state: 'unknown',
        mightKw: null,
      });
    });

    it('leaves the answer to a credit clear to the credit record', () => {
      const credit = {
        limit: { state: 'clearing', pendingClears: ['k1'], pendingClearIds: [7], mightKw: null },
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

  describe('the clear of an unknown credit profile (B3, review M2)', () => {
    const clearing = {
      limit: { state: 'clearing', pendingClears: ['k1'], pendingClearIds: [7], mightKw: null },
      until: '9999-12-31T23:59:59.000Z',
    };
    const two = {
      ...clearing,
      limit: { ...clearing.limit, pendingClears: ['k1', 'k2'], pendingClearIds: [7, 8] },
    };

    it('drops the credit once its last clear is answered Accepted or Unknown', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: clearing },
        { type: 'creditClearReply', resolved: true, commandId: 'k1' },
      );
      expect(out).not.toHaveProperty('credit');
      expect(out['limit']).toEqual(base['limit']);
      // With two candidate ids, one answer resolves nothing yet.
      const half = stationEntryAfterEvent(
        { ...base, credit: two },
        { type: 'creditClearReply', resolved: true, commandId: 'k2' },
      );
      expect((half['credit'] as Record<string, unknown>)['limit']).toEqual({
        state: 'clearing',
        pendingClears: ['k1'],
        pendingClearIds: [7],
        mightKw: null,
      });
      expect(
        stationEntryAfterEvent(half, { type: 'creditClearReply', resolved: true, commandId: 'k1' }),
      ).not.toHaveProperty('credit');
    });

    it('ignores an answer to another clear', () => {
      const entry = { ...base, credit: clearing };
      expect(
        stationEntryAfterEvent(entry, {
          type: 'creditClearReply',
          resolved: true,
          commandId: 'k0',
        }),
      ).toEqual(entry);
    });

    it('keeps the credit unknown and starts a backoff when any clear fails', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: two },
        { type: 'creditClearReply', resolved: false, commandId: 'k2' },
        5_000,
      );
      expect((out['credit'] as Record<string, unknown>)['limit']).toEqual({
        state: 'unknown',
        mightKw: null,
        refusals: 1,
        retryAfterMs: 35_000,
      });
    });

    it('puts a clear that never reached the station back to unknown with no backoff', () => {
      const out = stationEntryAfterEvent(
        { ...base, credit: clearing },
        { type: 'creditClearReply', resolved: false, commandId: 'k1', notSent: true },
        5_000,
      );
      expect((out['credit'] as Record<string, unknown>)['limit']).toEqual({
        state: 'unknown',
        mightKw: null,
      });
    });

    it('asks for no resend: the station stays reserved until the next cycle', () => {
      const result = allocationsAfterStationEvent(
        [{ ...base, credit: clearing }],
        { stationUuid: base['stationDbId'], stationId: 'CS-1' },
        { type: 'creditClearReply', resolved: true, commandId: 'k1' },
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
  // Unknown keeps the value last sent (I8: a lost default goes out again at it).
  const unknown = { state: 'unknown', mightKw: null, sentKw: 2.9 };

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

describe('clear of a credit replacement the station refused (cx-1b)', () => {
  const clearing = {
    stationId: 'CS-1',
    stationDbId: 'sta_1',
    allocatedKw: 1,
    limit: { state: 'accepted', commandId: 'b', sentKw: 1, mightKw: 1 },
    credit: {
      until: '2026-11-24T12:01:30.000Z',
      limit: {
        state: 'clearing',
        mightKw: 18,
        pendingClears: ['k1'],
        pendingClearIds: [1_000_000_001],
        refusals: 1,
        retryAfterMs: 30_000,
        sentProfileIds: [1_000_000_001],
      },
    },
  };

  it('keeps the cleared credit at 0 kW through the backoff of the refusal', () => {
    const out = stationEntryAfterEvent(clearing, {
      type: 'creditClearReply',
      resolved: true,
      commandId: 'k1',
    });
    const credit = out['credit'] as { limit: Record<string, unknown> };
    expect(credit.limit).toMatchObject({ state: 'profiled', mightKw: 0, retryAfterMs: 30_000 });
  });

  it('keeps the credit at its bound when the clear is refused', () => {
    const out = stationEntryAfterEvent(
      clearing,
      { type: 'creditClearReply', resolved: false, commandId: 'k1' },
      5_000,
    );
    const credit = out['credit'] as { limit: Record<string, unknown> };
    expect(credit.limit).toMatchObject({
      state: 'lost',
      mightKw: 18,
      refusals: 1,
      retryAfterMs: 30_000,
      clearRefusals: 1,
      clearRetryAfterMs: 35_000,
    });
  });
});
