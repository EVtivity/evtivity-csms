// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  acceptedLimit,
  limitTransition,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '../load-limit-state.js';
import { ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS } from '../energy-supply.js';
import { LOAD_MANAGEMENT_CYCLE_MS } from '../load-management-model.js';
import {
  CREDIT_CLOCK_MARGIN_MS,
  creditClearDue,
  creditClearProfileIds,
  NO_CREDIT_LIMIT,
  UNKNOWN_CREDIT,
} from '../load-limit-credit.js';
import {
  countedUnbounded,
  unboundEvseDefaults,
  expireWaits,
  isLimitReserved,
  limitReservations,
  hasUnconfirmedLimit,
  limitSettlesOnReplies,
} from '../load-limit-reservations.js';
import {
  drawBoundKw,
  evseDefaultMightKw,
  mightEnforceInWatts,
  mightEnforceKw,
  stationCredit,
  evseReadingKw,
  evseReadingsChanged,
  withEvseReadings,
} from '../load-limit-might.js';
import { entriesAfterConfigSave, entriesAfterFailures } from '../load-limit-failures.js';
import {
  entriesForCuts,
  entriesForRaises,
  defaultReleaseKey,
  RaiseBasisChanged,
  SendClassificationChanged,
  type LimitSendCommand,
} from '../load-limit-sends.js';
import { entriesWithLimitClears, entriesWithCreditClears } from '../load-limit-clears.js';
import { parseAppliedAllocations, type AppliedAllocation } from '../load-limit-records.js';
import {
  retryStationIds,
  retryHeldForCredit,
  stationRetryInBackoff,
  evseLimitInBackoff,
  evseDefaultInBackoff,
} from '../load-limit-backoff.js';
import { stationLimitClearDue } from '../load-limit-evse-records.js';
import {
  limitRecordStatus,
  stationLimitRecordView,
  unboundLimitReasons,
} from '../load-limit-views.js';
import type { EvseSessionInfo, StationPowerInfo } from '../load-management-model.js';

const NOW = Date.parse('2026-11-24T12:00:00Z');

function accepted(kw: number, commandId = `cmd-${String(kw)}`): LimitRecord {
  return { state: 'accepted', commandId, sentKw: kw, mightKw: null };
}

function entry(
  id: string,
  limit: LimitRecord,
  extra: Partial<AppliedAllocation> = {},
): AppliedAllocation {
  return { stationId: id.toUpperCase(), stationDbId: id, allocatedKw: 10, limit, ...extra };
}

function station(id: string, extra: Partial<StationPowerInfo> = {}): StationPowerInfo {
  return {
    id,
    stationId: id.toUpperCase(),
    circuitId: 'c1',
    currentDrawKw: 0,
    maxPowerKw: 50,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: false,
    ...extra,
  } as StationPowerInfo;
}

function send(stationDbId: string, kw: number, commandId: string): LimitSendCommand {
  return { stationDbId, commandId, kw, target: 'station' };
}

describe('parseAppliedAllocations', () => {
  it('keeps the sessions that wait for a budget, and drops what is no session id', () => {
    const entry = { stationId: 'CS1', stationDbId: 's1', allocatedKw: 0, limit: UNKNOWN_LIMIT };
    const parsed = (waiting: unknown) => parseAppliedAllocations([{ ...entry, waiting }])?.[0];
    expect(parsed(['a', 7, 'b'])?.waiting).toEqual(['a', 'b']);
    for (const none of [undefined, [], 'a', [null]]) expect(parsed(none)?.waiting).toBeUndefined();
  });

  it('reads an entry without a record as unknown and keeps the refusals', () => {
    expect(
      parseAppliedAllocations([
        { stationId: 'A', stationDbId: 'a', allocatedKw: 7, rejectedUnits: ['W', 'kW'] },
      ]),
    ).toEqual([
      {
        stationId: 'A',
        stationDbId: 'a',
        allocatedKw: 7,
        rejectedUnits: ['W'],
        limit: { state: 'unknown', mightKw: null },
      },
    ]);
  });

  it('reads the EVSE records and drops a credit without a valid end', () => {
    const [parsed] =
      parseAppliedAllocations([
        {
          stationId: 'A',
          stationDbId: 'a',
          allocatedKw: 7,
          limit: accepted(7),
          credit: { limit: accepted(9), until: 'soon' },
          evses: [
            {
              sessionId: 's1',
              transactionId: 't1',
              evseNumber: 1,
              kind: 'ac',
              limitKw: 4,
              limitA: 6,
              phases: 3,
              rateUnit: 'A',
              limit: { state: 'lost', mightKw: 5 },
            },
          ],
        },
      ]) ?? [];
    expect(parsed?.credit).toBeUndefined();
    expect(parsed?.evses?.[0]?.limit).toEqual({ state: 'lost', mightKw: 5 });
  });

  it('reads a unit box default of an entry on a station limit as a retired EVSE default', () => {
    const boxDefault = (evseNumber: number, commandId: string) => ({
      evseNumber,
      unitId: 'u1',
      kind: 'ac',
      limitA: 12.8,
      limitKw: 2.944,
      rateUnit: 'A',
      limit: accepted(2.944, commandId),
    });
    const [legacy, onDefaults] =
      parseAppliedAllocations([
        {
          stationId: 'A',
          stationDbId: 'a',
          allocatedKw: 7,
          limit: accepted(7),
          evseDefaults: [boxDefault(1, 'd1'), boxDefault(2, 'd2')],
          retiredDefaults: [boxDefault(2, 'r2')],
        },
        {
          stationId: 'B',
          stationDbId: 'b',
          allocatedKw: 7,
          limit: accepted(7),
          method: 'evse_defaults',
          evseDefaults: [boxDefault(1, 'd1')],
        },
      ]) ?? [];
    expect(legacy?.evseDefaults).toBeUndefined();
    expect(legacy?.retiredDefaults?.map((d) => [d.evseNumber, d.limit?.commandId])).toEqual([
      [2, 'r2'],
      [1, 'd1'],
    ]);
    expect(legacy?.retiredDefaults?.[1]?.limit).toEqual(accepted(2.944, 'd1'));
    expect(onDefaults?.evseDefaults?.map((d) => d.evseNumber)).toEqual([1]);
    expect(onDefaults?.retiredDefaults).toBeUndefined();
  });
});

describe('mightEnforceKw', () => {
  it('is unlimited for no entry unless a stored credit profile bounds the credit (B3)', () => {
    expect(mightEnforceKw(undefined, { nowMs: NOW })).toBeNull();
    // A stored station limit alone: a credit profile whose reply was lost may hold.
    expect(
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: acceptedLimit(11) } }),
    ).toBeNull();
    const credit = { limit: acceptedLimit(9), until: new Date(NOW + 60_000).toISOString() };
    expect(
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: acceptedLimit(11), credit } }),
    ).toBe(11);
  });

  it('ignores the stored profile once the station has an entry', () => {
    const unknown = entry('a', { state: 'unknown', mightKw: null });
    expect(
      mightEnforceKw(unknown, { nowMs: NOW, storedLimit: { limit: acceptedLimit(11) } }),
    ).toBeNull();
  });

  it('counts a send in flight at the higher of what was sent and what it may hold', () => {
    const raised = limitTransition(accepted(5), { type: 'send', commandId: 'raise', kw: 11 });
    expect(mightEnforceKw(entry('a', raised), { nowMs: NOW })).toBe(11);
    // A cut back to 5 before the raise was answered: the station may still hold 11.
    const cut = limitTransition(raised, { type: 'send', commandId: 'cut', kw: 5 });
    expect(mightEnforceKw(entry('a', cut), { nowMs: NOW })).toBe(11);
    // The reply to the first send does not confirm the cut.
    const old = limitTransition(cut, { type: 'accepted', commandId: 'raise' });
    expect(mightEnforceKw(entry('a', old), { nowMs: NOW })).toBe(11);
    const done = limitTransition(cut, { type: 'accepted', commandId: 'cut' });
    expect(mightEnforceKw(entry('a', done), { nowMs: NOW })).toBe(5);
  });

  it('counts a lost send at the higher of sent and held through the next send', () => {
    // 20 accepted, 8 sent and lost, then 10 sent: the station holds one of them.
    const lost = limitTransition(
      limitTransition(accepted(20), { type: 'send', commandId: 'n', kw: 8 }),
      { type: 'timeout', commandId: 'n' },
    );
    expect(mightEnforceKw(entry('a', lost), { nowMs: NOW })).toBe(20);
    const next = limitTransition(lost, { type: 'send', commandId: 'n1', kw: 10 });
    expect(mightEnforceKw(entry('a', next), { nowMs: NOW })).toBe(20);
    const ok = limitTransition(next, { type: 'accepted', commandId: 'n1' });
    expect(mightEnforceKw(entry('a', ok), { nowMs: NOW })).toBe(10);
  });

  it('counts a credit profile that may still hold above the stack level 1 limit', () => {
    const credited = entry('a', accepted(20), {
      credit: { limit: accepted(25), until: new Date(NOW + 30_000).toISOString() },
    });
    expect(mightEnforceKw(credited, { nowMs: NOW })).toBe(25);
    // A station clock may run up to a minute behind: the credit still counts then.
    expect(mightEnforceKw(credited, { nowMs: NOW + 31_000 })).toBe(25);
    expect(mightEnforceKw(credited, { nowMs: NOW + 30_000 + CREDIT_CLOCK_MARGIN_MS + 1 })).toBe(20);
    const unknownCredit = entry('a', accepted(20), {
      credit: {
        limit: { state: 'unknown', mightKw: null },
        until: new Date(NOW + 1).toISOString(),
      },
    });
    expect(mightEnforceKw(unknownCredit, { nowMs: NOW })).toBeNull();
  });

  it('counts a refused credit profile with no bound, with a backoff', () => {
    const sent = limitTransition(NO_CREDIT_LIMIT, { type: 'send', commandId: 'c', kw: 30 });
    expect(limitTransition(sent, { type: 'rejected', commandId: 'c', atMs: NOW })).toEqual({
      state: 'refused',
      commandId: 'c',
      sentKw: 30,
      mightKw: null,
      refusals: 1,
      retryAfterMs: NOW + 30_000,
    });
  });
});

describe('reservations', () => {
  const lost = { state: 'lost', mightKw: 30 } as const;

  it('reserves offline, lost, refused and unknown stations (with or without an entry), never one awaiting', () => {
    const stations = [
      station('off', { isOnline: false, maxPowerKw: 22 }),
      station('lost'),
      station('refused', { maxPowerKw: 11, currentDrawKw: 14 }),
      station('unknown'),
      station('waiting'),
      station('fresh'),
    ];
    const previous = [
      entry('off', accepted(7)),
      entry('lost', lost),
      entry('refused', { state: 'refused', mightKw: null }),
      entry('unknown', { state: 'unknown', mightKw: null }),
      entry('waiting', limitTransition(accepted(5), { type: 'send', commandId: 'x', kw: 9 })),
    ];
    const reserved = limitReservations(stations, previous, { nowMs: NOW });
    expect([...reserved]).toEqual([
      ['off', 7],
      ['lost', 30],
      ['refused', 14],
      ['unknown', 50],
      ['fresh', 50],
    ]);
    expect(retryStationIds(stations, previous, NOW)).toEqual([
      'lost',
      'refused',
      'unknown',
      'fresh',
    ]);
  });

  it('counts a station on EVSE defaults bounded only while every default is in force', () => {
    const onDefaults = (states: LimitRecord[]): AppliedAllocation =>
      entry(
        'a',
        { state: 'unknown', mightKw: null },
        {
          method: 'evse_defaults',
          evseDefaults: states.map((limit, i) => ({
            evseNumber: i + 1,
            unitId: null,
            kind: 'ac',
            limitA: 6,
            limitKw: 4.14,
            rateUnit: 'A',
            stackLevel: 1,
            ratingKw: 11,
            reason: 'station_share',
            limit,
          })),
        },
      );
    const reserved = (e: AppliedAllocation | undefined): boolean =>
      isLimitReserved({ isOnline: true }, e, NOW);
    expect(reserved(onDefaults([accepted(4.14), accepted(4.14)]))).toBe(false);
    expect(reserved(onDefaults([accepted(4.14), lost]))).toBe(true);
    expect(reserved(onDefaults([]))).toBe(true);
    // Counted with no bound (the unavoidable breach names it) only while no default bounds an EVSE.
    const unbounded = (e: AppliedAllocation): boolean => countedUnbounded(e, NOW);
    const refused: LimitRecord = { state: 'refused', mightKw: null };
    expect(unbounded(onDefaults([refused, UNKNOWN_LIMIT]))).toBe(true);
    expect(unbounded(onDefaults([refused, accepted(4.14)]))).toBe(false);
    expect(unbounded(onDefaults([accepted(4.14), accepted(4.14)]))).toBe(false);
    const limited = { ...onDefaults([refused]), limit: accepted(5) };
    expect(unbounded(limited)).toBe(false);
    // Per EVSE: the refused default counts at its rating while the other EVSE has a bound.
    const evses = (e: AppliedAllocation): number[] =>
      unboundEvseDefaults(e, NOW).map((d) => d.evseNumber);
    expect(evses(onDefaults([refused, accepted(4.14)]))).toEqual([1]);
    expect(evses(onDefaults([accepted(4.14), accepted(4.14)]))).toEqual([]);
    expect(evses(limited)).toEqual([]);
  });

  it('reserves a station without an entry at a stored profile alone, not with a stored credit (B3)', () => {
    const stations = [station('a')];
    const stored = new Map([['a', { limit: acceptedLimit(16) }]]);
    // Its credit profile is unknown: reserved and retried, so its clear goes out.
    expect([...limitReservations(stations, null, { nowMs: NOW, storedLimits: stored })]).toEqual([
      ['a', 50],
    ]);
    expect(retryStationIds(stations, null, NOW, stored)).toEqual(['a']);
    const credit = { limit: acceptedLimit(16), until: new Date(NOW + 60_000).toISOString() };
    const withCredit = new Map([['a', { limit: acceptedLimit(16), credit }]]);
    expect([
      ...limitReservations(stations, null, { nowMs: NOW, storedLimits: withCredit }),
    ]).toEqual([]);
    expect(retryStationIds(stations, null, NOW, withCredit)).toEqual([]);
  });

  it('counts an unrated station (no maximum) at its circuit capacity, unknown or refused (review 2)', () => {
    const unrated = { maxPowerKw: 0, circuitCapacityKw: 34.5 };
    const stations = [
      station('unknown', unrated),
      station('refused', unrated),
      station('none', unrated),
      station('off', { ...unrated, isOnline: false }),
    ];
    const previous = [
      entry('unknown', { state: 'unknown', mightKw: null }, { allocatedKw: 3 }),
      entry('refused', { state: 'refused', mightKw: null }, { allocatedKw: 3 }),
      entry('off', { state: 'unknown', mightKw: null }, { allocatedKw: 3 }),
    ];
    expect([...limitReservations(stations, previous, { nowMs: NOW })]).toEqual([
      ['unknown', 34.5],
      ['refused', 34.5],
      ['none', 34.5],
      ['off', 34.5],
    ]);
    // Never the allocation of the last cycle: it says nothing about what the station holds.
    expect(
      drawBoundKw(
        { maxPowerKw: 0, currentDrawKw: 0, circuitCapacityKw: 34.5 },
        entry('u', { state: 'unknown', mightKw: null }, { allocatedKw: 3 }),
        { nowMs: NOW },
      ),
    ).toBe(34.5);
  });

  it('reserves an offline station without an entry at its stored profile, else its maximum', () => {
    const offline = [station('a', { isOnline: false }), station('b', { isOnline: false })];
    const reserved = limitReservations(offline, null, {
      nowMs: NOW,
      storedLimits: new Map([
        [
          'a',
          {
            limit: acceptedLimit(16),
            credit: { limit: acceptedLimit(12), until: new Date(NOW + 60_000).toISOString() },
          },
        ],
      ]),
    });
    expect([...reserved]).toEqual([
      ['a', 16],
      ['b', 50],
    ]);
  });

  it('never reserves less than the draw', () => {
    expect(
      drawBoundKw({ maxPowerKw: 50, currentDrawKw: 12 }, entry('a', lost), { nowMs: NOW }),
    ).toBe(30);
    expect(
      drawBoundKw({ maxPowerKw: 50, currentDrawKw: 40 }, entry('a', lost), { nowMs: NOW }),
    ).toBe(40);
  });
});

describe('the send claims', () => {
  it('records the cuts on the locked state, which wins over the state read', () => {
    const read = [entry('a', accepted(20)), entry('b', accepted(10))];
    // A refusal stored after the cycle read the row.
    const locked = [
      entry('a', accepted(20)),
      entry(
        'b',
        { state: 'refused', commandId: 'r', sentKw: 10, mightKw: null },
        {
          rejectedUnits: ['W'],
        },
      ),
    ];
    const out = entriesForCuts(read, locked, [send('b', 8, 'cut-b')], new Set(), NOW);
    expect(out[0]?.limit).toEqual(accepted(20));
    expect(out[1]).toMatchObject({
      rejectedUnits: ['W'],
      limit: { state: 'awaiting', commandId: 'cut-b', sentKw: 8, mightKw: null },
    });
  });

  it('keeps the stop ledger of the locked row when a stop writer raced the cycle (D6)', () => {
    const stop = { sessionId: 's1', transactionId: 'tx1', commandId: 'c1', sentAtMs: NOW - 1000 };
    const replied = { ...stop, reply: 'accepted' as const, repliedAtMs: NOW - 500 };
    // The stop and its reply were stored after the cycle read the row.
    const read = [entry('a', accepted(20)), entry('b', accepted(10), { sessionStops: [stop] })];
    const locked = [
      entry('a', accepted(20), { sessionStops: [replied] }),
      entry('b', accepted(10)),
    ];
    const out = entriesForCuts(read, locked, [send('b', 8, 'cut-b')], new Set(), NOW);
    expect(out[0]?.sessionStops).toEqual([replied]);
    // A ledger the locked row no longer holds is not written back.
    expect(out[1]?.sessionStops).toBeUndefined();
  });

  it('refuses a cut the locked state makes a raise, so nothing is written', () => {
    const read = [entry('a', { state: 'lost', mightKw: 30 })];
    const locked = [entry('a', accepted(10))];
    expect(() => entriesForCuts(read, locked, [send('a', 20, 'x')], new Set(), NOW)).toThrow(
      SendClassificationChanged,
    );
  });

  it('checks a station cut against the credit that may still hold, as the send classified it (I5)', () => {
    // The base holds 2 kW, a credit of 3 kW may still hold: a base of 3 kW
    // lowers nothing the station may enforce, so the claim keeps it a cut.
    const credit = { limit: accepted(3), until: new Date(NOW + 30_000).toISOString() };
    const read = [entry('a', accepted(2), { credit })];
    const out = entriesForCuts(read, read, [send('a', 3, 'base-a')], new Set(), NOW);
    expect(out[0]?.limit).toMatchObject({ state: 'awaiting', commandId: 'base-a', sentKw: 3 });
  });

  it('refuses a station cut above both the base and a credit that may still hold', () => {
    const credit = { limit: accepted(3), until: new Date(NOW + 30_000).toISOString() };
    const read = [entry('a', accepted(2), { credit })];
    expect(() => entriesForCuts(read, read, [send('a', 4, 'base-a')], new Set(), NOW)).toThrow(
      SendClassificationChanged,
    );
  });

  it('checks a cut by the kW the station enforces (review 4)', () => {
    // A station split per phase whose allocation fell but whose busiest phase
    // rose: it enforces 12 kW, above the 10 kW it holds, so it is no cut.
    expect(() =>
      entriesForCuts(
        [entry('a', accepted(10))],
        [entry('a', accepted(10))],
        [{ stationDbId: 'a', commandId: 'split', kw: 12, target: 'station' }],
        new Set(),
        NOW,
      ),
    ).toThrow(SendClassificationChanged);
  });

  it('holds the raises when another station might enforce more than the allocation counted (review 9)', () => {
    const counted = new Map([
      ['a', { countedKw: 10, reserved: false }],
      ['b', { countedKw: 20, reserved: false }],
    ]);
    const raise = [send('a', 16, 'raise')];
    // b rebooted between the claims: unknown, unlimited.
    expect(() =>
      entriesForRaises(
        [entry('a', accepted(10)), entry('b', { state: 'unknown', mightKw: null })],
        raise,
        new Set(),
        NOW,
        counted,
      ),
    ).toThrow(RaiseBasisChanged);
    // b refused a limit it was sent: reserved now, counted as a station in force.
    expect(() =>
      entriesForRaises(
        [entry('a', accepted(10)), entry('b', { state: 'refused', mightKw: 20 })],
        raise,
        new Set(),
        NOW,
        counted,
      ),
    ).toThrow(RaiseBasisChanged);
    // b accepted a lower limit: the raise goes out.
    expect(
      entriesForRaises(
        [entry('a', accepted(10)), entry('b', accepted(15))],
        raise,
        new Set(),
        NOW,
        counted,
      )[0]?.limit.state,
    ).toBe('awaiting');
  });

  it('holds a raise whose station has no entry in the locked row (review 3)', () => {
    expect(() => entriesForRaises(null, [send('a', 16, 'raise')], new Set(), NOW)).toThrow(
      RaiseBasisChanged,
    );
  });

  it('records the raises right before they go out and drops the released EVSE records', () => {
    const evse = {
      sessionId: 's1',
      transactionId: 't1',
      evseNumber: 1,
      kind: 'ac' as const,
      limitKw: 4,
      limitA: 6,
      phases: 3,
      rateUnit: 'A' as const,
      limit: accepted(4),
    };
    const locked = [entry('a', accepted(10), { evses: [evse] })];
    const out = entriesForRaises(locked, [send('a', 16, 'raise')], new Set(['a:t1']), NOW);
    expect(out[0]?.evses).toBeUndefined();
    expect(out[0]?.limit).toEqual({
      state: 'awaiting',
      commandId: 'raise',
      sentKw: 16,
      mightKw: 10,
    });
  });

  it('keeps the EVSE record of a transaction being released until its clear goes out', () => {
    const evse = {
      sessionId: 's1',
      transactionId: 't1',
      evseNumber: 1,
      kind: 'ac' as const,
      limitKw: 4,
      limitA: 6,
      phases: 3,
      rateUnit: 'A' as const,
      limit: accepted(4),
    };
    const out = entriesForCuts(
      [entry('a', accepted(10))],
      [entry('a', accepted(10), { evses: [evse] })],
      [],
      new Set(['a:t1']),
      NOW,
    );
    expect(out[0]?.evses?.map((e) => e.transactionId)).toEqual(['t1']);
  });

  it('moves an unanswered or unpublished cut to lost at the higher of sent and held', () => {
    const sent = (kw: number, id: string): LimitRecord =>
      limitTransition(accepted(30), { type: 'send', commandId: id, kw });
    const locked = [entry('a', sent(20, 'ca')), entry('b', sent(20, 'cb'))];
    const out = entriesAfterFailures(locked, [
      { stationDbId: 'a', commandId: 'ca', target: 'station' },
      { stationDbId: 'b', commandId: 'cb', target: 'station' },
    ]);
    expect(out[0]?.limit).toMatchObject({ state: 'lost', mightKw: 30 });
    expect(out[1]?.limit).toMatchObject({ state: 'lost', mightKw: 30 });
    // A failure of another command changes nothing.
    const other = entriesAfterFailures(locked, [
      { stationDbId: 'a', commandId: 'older', target: 'station' },
    ]);
    expect(other[0]?.limit.state).toBe('awaiting');
  });

  it('keeps a TxProfile refresh at the same value bound when it is lost, the car above it (review M2)', () => {
    // Accepted at 4 kW, read after the acceptance at 4.3 kW (meter overshoot).
    const held: LimitRecord = {
      state: 'accepted',
      commandId: 'e0',
      sentKw: 4,
      mightKw: 4,
      acceptedAtMs: NOW - 60_000,
      priorLimitKw: 11,
      reading: { kw: 4.3, atMs: NOW - 30_000 },
    };
    const evse = {
      sessionId: 's1',
      transactionId: 't1',
      evseNumber: 1,
      kind: 'ac' as const,
      limitKw: 4,
      limitA: 6,
      phases: 3,
      rateUnit: 'A' as const,
      limit: held,
    };
    const locked = [entry('a', accepted(10), { evses: [evse] })];
    const refresh: LimitSendCommand = {
      stationDbId: 'a',
      commandId: 'e1',
      kw: 4,
      target: 'evse',
      transactionId: 't1',
    };
    const sent = entriesForRaises(locked, [refresh], new Set(), NOW);
    expect(sent[0]?.evses?.[0]?.limit).toMatchObject({ state: 'awaiting', priorLimitKw: 4 });
    const lost = entriesAfterFailures(sent, [
      { stationDbId: 'a', commandId: 'e1', target: 'evse', transactionId: 't1' },
    ]);
    // Bounded at the higher of the refresh and what it held (4 kW); the car's
    // 4.3 kW reading still counts on top through the record's reading.
    expect(lost[0]?.evses?.[0]?.limit).toMatchObject({
      state: 'lost',
      mightKw: 4,
      reading: { kw: 4.3 },
    });
  });

  it('counts a credit cut sent and lost with no bound', () => {
    const until = new Date(NOW + 60_000).toISOString();
    const out = entriesForCuts(
      [entry('a', accepted(20), { credit: { limit: accepted(30), until } })],
      [entry('a', accepted(20), { credit: { limit: accepted(30), until } })],
      [{ stationDbId: 'a', commandId: 'cr', kw: 25, target: 'credit', validTo: until }],
      new Set(),
      NOW,
    );
    expect(out[0]?.credit?.limit).toEqual({
      state: 'awaiting',
      commandId: 'cr',
      sentKw: 25,
      mightKw: 30,
      sentUntil: until,
    });
    const lost = entriesAfterFailures(out, [
      { stationDbId: 'a', commandId: 'cr', target: 'credit' },
    ]);
    // The credit profile the station holds is the new or the earlier one.
    expect(mightEnforceKw(lost[0], { nowMs: NOW })).toBe(30);
  });
});

describe('an operator save of the site config', () => {
  const held = [
    entry(
      'a',
      { state: 'lost', mightKw: 30 },
      {
        allocatedKw: 12,
        reserved: true,
        phaseWeights: { L1: 0.5, L2: 0.5, L3: 0 },
        credit: { limit: accepted(40), until: new Date(NOW + 60_000).toISOString() },
      },
    ),
  ];

  it('keeps every record and drops only the allocation', () => {
    const [kept] = entriesAfterConfigSave(held, { turnsOff: false }) ?? [];
    expect(kept).toEqual({
      stationId: 'A',
      stationDbId: 'a',
      allocatedKw: 0,
      limit: { state: 'lost', mightKw: 30 },
      credit: held[0]?.credit,
    });
    expect(mightEnforceKw(kept, { nowMs: NOW })).toBe(40);
  });

  it('makes every record unknown when the save turns load management off', () => {
    const [off] = entriesAfterConfigSave(held, { turnsOff: true }) ?? [];
    expect(off?.limit).toEqual({ state: 'unknown', mightKw: null });
    // The turn off's clears are not confirmed: the credit is unknown, cleared again (B3).
    // An unknown record keeps no sent value: it counts with no bound (five-state model).
    expect(off?.credit).toEqual({
      ...UNKNOWN_CREDIT,
      limit: { state: 'unknown', mightKw: null },
    });
    expect(creditClearDue(off?.credit, NOW)).toBe(true);
    expect(mightEnforceKw(off, { nowMs: NOW })).toBeNull();
    // Also for a station that held none.
    const [none] = entriesAfterConfigSave([entry('b', accepted(5))], { turnsOff: true }) ?? [];
    expect(none?.credit).toEqual(UNKNOWN_CREDIT);
    expect(entriesAfterConfigSave(null, { turnsOff: false })).toBeNull();
  });

  it('keeps every refusal count and backoff through a save that turns it off (L2, D3)', () => {
    const backoff = { refusals: 2, retryAfterMs: NOW + 60_000 };
    const refusedEntry = entry(
      'a',
      { state: 'refused', commandId: 'r', sentKw: 5, mightKw: null, ...backoff },
      {
        credit: {
          limit: { state: 'unknown', mightKw: null, ...backoff },
          until: '9999-12-31T23:59:59.000Z',
        },
        evses: [
          {
            sessionId: 's',
            transactionId: 't',
            evseNumber: 1,
            limitKw: 4,
            limitA: null,
            phases: null,
            rateUnit: 'W',
            kind: 'ac',
            limit: { state: 'refused', commandId: 'e', sentKw: 4, mightKw: null, ...backoff },
          } as never,
        ],
      },
    );
    const [off] = entriesAfterConfigSave([refusedEntry], { turnsOff: true }) ?? [];
    expect(off?.limit).toEqual({ state: 'unknown', mightKw: null, ...backoff });
    expect(off?.credit?.limit).toEqual({ state: 'unknown', mightKw: null, ...backoff });
    expect(off?.evses?.[0]?.limit).toEqual({
      state: 'unknown',
      mightKw: null,
      ...backoff,
    });
    expect(stationRetryInBackoff(off, NOW + 1)).toBe(true);
  });
});

describe('EVSE default records (TxDefaultProfile)', () => {
  const value = {
    evseNumber: 2,
    unitId: 'u1',
    kind: 'ac' as const,
    limitA: 12.8,
    limitKw: 2.944,
    rateUnit: 'A' as const,
  };
  const send = (kw: number, commandId = 'd1'): LimitSendCommand => ({
    stationDbId: 'a',
    commandId,
    kw,
    target: 'evseDefault',
    evseNumber: 2,
  });

  it('records a default send, keeps a cut a cut, and refuses one the locked state makes a raise', () => {
    const cycle = entry('a', accepted(10), {
      method: 'evse_defaults',
      evseDefaults: [{ ...value }],
    });
    const [first] = entriesForCuts([cycle], [cycle], [send(2.944)], new Set(), NOW);
    expect(evseDefaultMightKw(first?.evseDefaults?.[0] ?? value)).toBeNull();
    expect(first?.evseDefaults?.[0]?.limit?.state).toBe('awaiting');
    const held = entry('a', accepted(10), {
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit: accepted(1, 'd0') }],
    });
    expect(() => entriesForCuts([cycle], [held], [send(2.944)], new Set(), NOW)).toThrow(
      SendClassificationChanged,
    );
  });

  it('keeps a default the send releases until its clear goes out, then drops it', () => {
    const locked = entry('a', accepted(10), {
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit: accepted(2.944, 'd0') }],
    });
    const cycle = entry('a', accepted(10), { method: 'evse_defaults' });
    const keys = new Set([defaultReleaseKey('a', 2)]);
    const [kept] = entriesForCuts([cycle], [locked], [], keys, NOW);
    expect(kept?.evseDefaults?.[0]?.evseNumber).toBe(2);
    const [dropped] = entriesForRaises([kept], [], keys, NOW);
    expect(dropped?.evseDefaults).toBeUndefined();
  });

  it('moves a default whose raise timed out to lost at the higher of sent and held', () => {
    const locked = entry('a', accepted(10), {
      method: 'evse_defaults',
      evseDefaults: [
        {
          ...value,
          limit: limitTransition(accepted(1, 'd0'), { type: 'send', commandId: 'd1', kw: 3 }),
        },
      ],
    });
    const [after] = entriesAfterFailures(
      [locked],
      [
        {
          stationDbId: 'a',
          commandId: 'd1',
          target: 'evseDefault',
          evseNumber: 2,
        },
      ],
    );
    expect(after?.evseDefaults?.[0]?.limit).toMatchObject({ state: 'lost', mightKw: 3 });
  });

  it('makes every default unknown when a config save turns load management off', () => {
    const locked = entry('a', accepted(10), {
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit: accepted(2.944, 'd0') }],
    });
    const [off] = entriesAfterConfigSave([locked], { turnsOff: true }) ?? [];
    expect(off?.evseDefaults?.[0]?.limit?.state).toBe('unknown');
    const [kept] = entriesAfterConfigSave([locked], { turnsOff: false }) ?? [];
    expect(kept?.evseDefaults?.[0]?.limit?.state).toBe('accepted');
  });
});

describe('stored profiles a first entry starts from (I4)', () => {
  it('counts a stored credit profile until its end plus the clock margin, then the base', () => {
    const until = new Date(NOW + 60_000).toISOString();
    const stored = { limit: acceptedLimit(1), credit: { limit: acceptedLimit(3), until } };
    expect(mightEnforceKw(undefined, { nowMs: NOW, storedLimit: stored })).toBe(3);
    expect(
      mightEnforceKw(undefined, {
        nowMs: NOW + 60_000 + CREDIT_CLOCK_MARGIN_MS + 1,
        storedLimit: stored,
      }),
    ).toBe(1);
  });

  it('reserves a station whose stored profiles hold no stack level 1 limit', () => {
    const until = new Date(NOW + 60_000).toISOString();
    const stored = new Map([
      [
        'a',
        {
          limit: { state: 'unknown' as const, mightKw: null },
          credit: { limit: acceptedLimit(3), until },
        },
      ],
    ]);
    expect([
      ...limitReservations([station('a')], null, { nowMs: NOW, storedLimits: stored }).keys(),
    ]).toEqual(['a']);
  });
});

describe('a W limit counts in the unit it was held in (I1)', () => {
  it('stays a W limit while a cut in A is unanswered or lost, and not once the A limit is accepted', () => {
    const held = limitTransition(
      { state: 'awaiting', commandId: 'w', sentKw: 2, mightKw: null, sentInW: true },
      { type: 'accepted', commandId: 'w' },
    );
    expect(mightEnforceInWatts(entry('a', held), { nowMs: NOW })).toBe(true);
    const cut = limitTransition(held, { type: 'send', commandId: 'a1', kw: 0 });
    expect(mightEnforceInWatts(entry('a', cut), { nowMs: NOW })).toBe(true);
    const lost = limitTransition(cut, { type: 'timeout', commandId: 'a1' });
    expect(mightEnforceInWatts(entry('a', lost), { nowMs: NOW })).toBe(true);
    const done = limitTransition(cut, { type: 'accepted', commandId: 'a1' });
    expect(mightEnforceInWatts(entry('a', done), { nowMs: NOW })).toBe(false);
  });

  it('counts a stored W profile of a station without an entry as a W limit', () => {
    expect(
      mightEnforceInWatts(undefined, {
        nowMs: NOW,
        storedLimit: { limit: acceptedLimit(2, true) },
      }),
    ).toBe(true);
    expect(
      mightEnforceInWatts(undefined, { nowMs: NOW, storedLimit: { limit: acceptedLimit(2) } }),
    ).toBe(false);
  });
});

describe('a held raise (energy assets unknown)', () => {
  it('stores what the station may still enforce as its allocation, so the next cycle raises', () => {
    const locked = entry('a', accepted(0), { allocatedKw: 2.944, allocatedBaseKw: 2 });
    const [after] = entriesAfterFailures([locked], [], new Set(['a']), NOW);
    expect(after?.allocatedKw).toBe(0);
    expect(after?.allocatedBaseKw).toBeUndefined();
  });
});

describe('expireWaits', () => {
  const awaiting: LimitRecord = { state: 'awaiting', commandId: 'c-1', sentKw: 4, mightKw: 9 };

  it('moves every awaiting record to lost, a cut at the higher of sent and held', () => {
    const [out] = expireWaits(
      [
        entry('a', awaiting, {
          credit: { limit: { ...awaiting, commandId: 'c-2' }, until: 'soon' },
          evses: [
            {
              transactionId: 'tx-1',
              evseNumber: 1,
              kw: 4,
              limit: { ...awaiting, commandId: 'c-3' },
            },
          ],
        } as unknown as Partial<AppliedAllocation>),
      ],
      NOW,
    );
    expect(out?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
    expect(out?.credit?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
    expect(out?.evses?.[0]?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
  });

  it('leaves other states alone', () => {
    const records = [entry('a', awaiting), entry('b', accepted(5))];
    expect(expireWaits(records, NOW)[1]?.limit).toEqual(accepted(5));
  });

  it('reserves a station whose wait has passed, so it is retried (I5)', () => {
    const [expired] = expireWaits([entry('a', awaiting)], NOW);
    expect(retryStationIds([station('a')], [expired as AppliedAllocation], NOW)).toEqual(['a']);
    expect(retryStationIds([station('a')], [entry('a', awaiting)], NOW)).toEqual([]);
  });
});

describe('unknown credit profile (A2, I4)', () => {
  it('carries the credit profile an entry records, and none for an entry without one', () => {
    expect(stationCredit(entry('a', accepted(4)))).toBeUndefined();
    // An entry records the credit itself: none after a boot means none may hold,
    // and an unknown one is carried in the entry.
    expect(stationCredit(entry('a', { state: 'unknown', mightKw: null }))).toBeUndefined();
    const carried = { ...entry('a', { state: 'unknown', mightKw: null }), credit: UNKNOWN_CREDIT };
    expect(stationCredit(carried)).toBe(UNKNOWN_CREDIT);
  });

  it('counts a station whose base was accepted while its credit replacement waits as unlimited', () => {
    const read = [{ ...entry('a', { state: 'unknown', mightKw: null }), credit: UNKNOWN_CREDIT }];
    const until = new Date(NOW + 660_000).toISOString();
    const [sent] = entriesForCuts(
      read,
      [],
      [
        { stationDbId: 'a', commandId: 'credit-a', kw: 0, target: 'credit', validTo: until },
        send('a', 0, 'base-a'),
      ],
      new Set(),
      NOW,
    );
    // The end it may hold is never shortened by a send (H1); the cycle sends none from unknown.
    expect(sent?.credit).toMatchObject({
      until: UNKNOWN_CREDIT.until,
      limit: { state: 'awaiting', mightKw: null },
    });
    // The base is accepted first: the old credit profile may still hold.
    const baseAccepted = { ...sent, limit: accepted(0, 'base-a') } as AppliedAllocation;
    expect(mightEnforceKw(baseAccepted, { nowMs: NOW })).toBeNull();
    // Once the replacement is accepted, only the new limit counts.
    const both = {
      ...baseAccepted,
      credit: { until, limit: accepted(0, 'credit-a') },
    } as AppliedAllocation;
    expect(mightEnforceKw(both, { nowMs: NOW })).toBe(0);
  });
  it('reserves a station whose base is in force while a credit that may hold is not (A5, I1)', () => {
    const until = new Date(NOW + 1_000).toISOString();
    const withCredit = (credit: LimitRecord, end = until): AppliedAllocation => ({
      ...entry('a', accepted(2)),
      credit: { until: end, limit: credit },
    });
    const unknown: LimitRecord = { state: 'unknown', mightKw: null };
    const fromUnknown: LimitRecord = {
      state: 'awaiting',
      commandId: 'c',
      sentKw: 5.888,
      mightKw: null,
    };
    const lost: LimitRecord = { state: 'lost', commandId: 'c', sentKw: 1, mightKw: 3 };
    for (const credit of [unknown, fromUnknown, lost]) {
      expect(retryStationIds([station('a')], [withCredit(credit)], NOW)).toEqual(['a']);
    }
    expect(retryStationIds([station('a')], [withCredit(accepted(3))], NOW)).toEqual([]);
    // Past its end and the clock margin, a credit profile holds nowhere.
    const ended = new Date(NOW - CREDIT_CLOCK_MARGIN_MS - 1).toISOString();
    expect(retryStationIds([station('a')], [withCredit(lost, ended)], NOW)).toEqual([]);
  });
});

describe('credit reading lifetime floor (review M4)', () => {
  it('is the clock margin plus one cycle, so the CSMS warns at the lifetime the cycle gives no credit for', () => {
    expect(ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS * 1000).toBe(
      CREDIT_CLOCK_MARGIN_MS + LOAD_MANAGEMENT_CYCLE_MS,
    );
  });
});

describe('unknown credit clear (B3, review M2)', () => {
  const refusedFromUnknown: LimitRecord = { state: 'lost', mightKw: null };
  const unknownEntry = (credit = UNKNOWN_CREDIT): AppliedAllocation =>
    entry('a', accepted(4), { credit });

  it('counts a station without an entry as possibly holding a credit profile, unless one is stored', () => {
    expect(stationCredit(undefined, null)).toBe(UNKNOWN_CREDIT);
    expect(stationCredit(undefined, undefined)).toBe(UNKNOWN_CREDIT);
    // A stored station limit alone: a credit profile whose reply was lost may hold.
    expect(stationCredit(undefined, { limit: acceptedLimit(7) })).toBe(UNKNOWN_CREDIT);
    const stored = { limit: acceptedLimit(9), until: new Date(NOW + 60_000).toISOString() };
    expect(stationCredit(undefined, { limit: acceptedLimit(7), credit: stored })).toBe(stored);
    // An entry records the credit itself: none after an answered clear.
    expect(stationCredit(entry('a', accepted(4)), { limit: acceptedLimit(7) })).toBeUndefined();
    expect(
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: acceptedLimit(7) } }),
    ).toBeNull();
  });

  it('is due one clear for a credit of no known bound, none while one waits or backs off', () => {
    expect(creditClearDue(UNKNOWN_CREDIT, NOW)).toBe(true);
    const until = new Date(NOW + 300_000).toISOString();
    expect(creditClearDue({ limit: refusedFromUnknown, until }, NOW)).toBe(true);
    expect(creditClearDue({ limit: accepted(5), until }, NOW)).toBe(false);
    expect(creditClearDue(undefined, NOW)).toBe(false);
    const clearing = limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 'k' });
    expect(creditClearDue({ limit: clearing, until }, NOW)).toBe(false);
    const inFlight = limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 's', kw: 3 });
    expect(creditClearDue({ limit: inFlight, until }, NOW)).toBe(false);
    const failed = limitTransition(clearing, { type: 'rejected', commandId: 'k', atMs: NOW });
    expect(creditClearDue({ limit: failed, until }, NOW + 29_999)).toBe(false);
    expect(creditClearDue({ limit: failed, until }, NOW + 30_000)).toBe(true);
    // A credit that can no longer hold needs no clear.
    const ended = new Date(NOW - CREDIT_CLOCK_MARGIN_MS - 1).toISOString();
    expect(creditClearDue({ limit: refusedFromUnknown, until: ended }, NOW)).toBe(false);
  });

  it('records the clears in the claim only for a credit still due them', () => {
    const accepted5 = { limit: accepted(5), until: new Date(NOW + 60_000).toISOString() };
    const { entries, recorded } = entriesWithCreditClears(
      [unknownEntry(), entry('b', accepted(4), { credit: accepted5 })],
      [
        { stationDbId: 'a', commandIds: ['k1', 'k3'], profileIds: [1_000_000_001, 2_000_000_001] },
        { stationDbId: 'b', commandIds: ['k2'], profileIds: [1_000_000_001] },
      ],
      NOW,
    );
    expect([...recorded]).toEqual(['k1', 'k3']);
    // The station answers in order: the record waits on the last clear and names the others.
    expect(entries[0]?.credit?.limit).toEqual({
      state: 'awaiting',
      commandId: 'k3',
      clearCommandIds: ['k1'],
      mightKw: null,
    });
    expect(entries[1]?.credit).toEqual(accepted5);
  });

  it('clears by the id a credit was sent with, else every candidate id (M1)', () => {
    const v21 = { profileId: 1_000_000_000, ocpp2x: true, profileIdReported: true };
    const sentWith = {
      ...UNKNOWN_CREDIT,
      limit: { ...UNKNOWN_LIMIT, sentProfileIds: [2_000_000_001] },
    };
    expect(creditClearProfileIds(sentWith, v21)).toEqual([2_000_000_001]);
    // Every id the station may hold from a send (A accepted, B lost): both, no candidates.
    const both = {
      ...UNKNOWN_CREDIT,
      limit: { ...UNKNOWN_LIMIT, sentProfileIds: [1_500_000_001, 2_000_000_001] },
    };
    expect(creditClearProfileIds(both, v21)).toEqual([1_500_000_001, 2_000_000_001]);
    // No record: every id a credit profile may carry, deduplicated.
    expect(creditClearProfileIds(UNKNOWN_CREDIT, v21)).toEqual([1_000_000_001]);
    expect(creditClearProfileIds(UNKNOWN_CREDIT, { ...v21, profileId: 2_000_000_000 })).toEqual([
      1_000_000_001, 2_000_000_001,
    ]);
    // A 2.x station that never reported MaxExternalConstraintsId was only ever sent the default.
    expect(creditClearProfileIds(UNKNOWN_CREDIT, { ...v21, profileIdReported: false })).toEqual([
      1_000_000_001,
    ]);
    // The ids the allocation log recorded join the candidates, deduplicated.
    expect(
      creditClearProfileIds(
        UNKNOWN_CREDIT,
        { ...v21, profileId: 2_000_000_000 },
        [1_700_000_001, 2_000_000_001],
      ),
    ).toEqual([1_000_000_001, 2_000_000_001, 1_700_000_001]);
    // A record of the sent id needs no log.
    expect(creditClearProfileIds(sentWith, v21, [1_700_000_001])).toEqual([2_000_000_001]);
    // OCPP 1.6 has no such variable: the default id only.
    expect(
      creditClearProfileIds(UNKNOWN_CREDIT, { profileId: 1_000_000_000, ocpp2x: false }),
    ).toEqual([1_000_000_001]);
  });

  it('never shortens the end of a credit the station may hold when a credit is sent (H1)', () => {
    const until = new Date(NOW + 600_000).toISOString();
    const lost = entry('a', accepted(4), {
      credit: { limit: { state: 'lost', mightKw: 9 }, until },
    });
    const [after] = entriesForCuts(
      [lost],
      [lost],
      [
        {
          stationDbId: 'a',
          commandId: 'c2',
          kw: 5,
          target: 'credit',
          validTo: new Date(NOW + 60_000).toISOString(),
          profileId: 1_000_000_001,
        },
      ],
      new Set(),
      NOW,
    );
    expect(after?.credit?.until).toBe(until);
    expect(after?.credit?.limit).toMatchObject({
      state: 'awaiting',
      sentProfileIds: [1_000_000_001],
    });
  });

  it('keeps a clearing credit unlimited and reserved, and waits for its answer', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    expect(mightEnforceKw(clearing, { nowMs: NOW })).toBeNull();
    expect(isLimitReserved(station('a'), clearing, NOW)).toBe(true);
    expect(hasUnconfirmedLimit(clearing, NOW)).toBe(true);
    // Nothing else to send meanwhile: no retry of the accepted station limit.
    expect(stationRetryInBackoff(clearing, NOW)).toBe(true);
    expect(retryStationIds([station('a')], clearing != null ? [clearing] : [], NOW)).toEqual([]);
  });

  it('never holds a cut of the station limit for the credit profile clear (seed 1)', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    expect(retryHeldForCredit(clearing, NOW)).toBe(true);
    // A retry below the accepted 4 kW is a cut and goes out; one at or above it waits.
    expect(stationRetryInBackoff(clearing, NOW, null, 3.5)).toBe(false);
    expect(stationRetryInBackoff(clearing, NOW, null, 4)).toBe(true);
    const previous = clearing != null ? [clearing] : [];
    expect(
      retryStationIds([station('a')], previous, NOW, new Map(), { includeCreditHeld: true }),
    ).toEqual(['a']);
  });

  it('loses a clear with no answer after the wait, and clears again at once', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    const [expired] = expireWaits(clearing != null ? [clearing] : [], NOW);
    expect(expired?.credit?.limit).toEqual({ state: 'lost', commandId: 'k1', mightKw: null });
    expect(creditClearDue(expired?.credit, NOW + 1)).toBe(true);
  });

  it('loses an unpublished clear with no backoff, so the next cycle sends it', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    const [after] = entriesAfterFailures(
      clearing != null ? [clearing] : [],
      [{ stationDbId: 'a', commandId: 'k1', target: 'credit' }],
      new Set(),
      NOW,
    );
    expect(after?.credit?.limit).toEqual({ state: 'lost', commandId: 'k1', mightKw: null });
    expect(creditClearDue(after?.credit, NOW)).toBe(true);
  });

  it('reserves a station with a refused replacement only until the replacement would have ended', () => {
    const end = new Date(NOW + 300_000).toISOString();
    const withRefused = entry('a', accepted(4), {
      credit: { limit: refusedFromUnknown, until: end },
    });
    expect(isLimitReserved(station('a'), withRefused, NOW)).toBe(true);
    const past = Date.parse(end) + CREDIT_CLOCK_MARGIN_MS + 1;
    expect(isLimitReserved(station('a'), withRefused, past)).toBe(false);
  });
});

describe('refusal backoff (D3, I9)', () => {
  const sent = (record: LimitRecord, id: string): LimitRecord =>
    limitTransition(record, { type: 'send', commandId: id, kw: 6 });
  const refuse = (record: LimitRecord, id: string, atMs: number): LimitRecord =>
    limitTransition(record, { type: 'rejected', commandId: id, atMs });
  const refused = refuse(sent(acceptedLimit(4), 'r1'), 'r1', NOW);

  it('counts a refused record as unconfirmed once its backoff passed, so the retry goes at once (L1)', () => {
    const e = entry('a', refused);
    expect(hasUnconfirmedLimit(e, NOW + 29_999)).toBe(false);
    expect(hasUnconfirmedLimit(e, NOW + 30_000)).toBe(true);
  });

  it('keeps a refused station reserved, but sends no retry until its backoff passed', () => {
    const e = entry('a', refused);
    expect(isLimitReserved(station('a'), e, NOW + 1_000)).toBe(true);
    expect(stationRetryInBackoff(e, NOW + 29_999)).toBe(true);
    expect(retryStationIds([station('a')], [e], NOW + 29_999)).toEqual([]);
    expect(retryStationIds([station('a')], [e], NOW + 30_000)).toEqual(['a']);
    // The reservation holds meanwhile (fail closed).
    expect(
      limitReservations([station('a', { maxPowerKw: 22 })], [e], { nowMs: NOW + 1 }).get('a'),
    ).toBe(22);
  });

  it('doubles the wait per refusal in a row, and an accepted reply ends it', () => {
    const second = refuse(sent(refused, 'r2'), 'r2', NOW + 30_000);
    expect(retryStationIds([station('a')], [entry('a', second)], NOW + 89_999)).toEqual([]);
    expect(retryStationIds([station('a')], [entry('a', second)], NOW + 90_000)).toEqual(['a']);
    const ok = limitTransition(sent(second, 'r3'), { type: 'accepted', commandId: 'r3' });
    const third = refuse(sent(ok, 'r4'), 'r4', NOW + 100_000);
    expect(third.refusals).toBe(1);
    expect(stationRetryInBackoff(entry('a', third), NOW + 100_000 + 30_000)).toBe(false);
  });

  it('backs off a refused credit profile that may still hold', () => {
    const until = new Date(NOW + 600_000).toISOString();
    const credit = limitTransition(
      limitTransition(acceptedLimit(4), { type: 'send', commandId: 'k1', kw: 9 }),
      { type: 'rejected', commandId: 'k1', atMs: NOW },
    );
    const e = entry('a', accepted(4), { credit: { limit: credit, until } });
    expect(isLimitReserved(station('a'), e, NOW + 1)).toBe(true);
    expect(retryStationIds([station('a')], [e], NOW + 1)).toEqual([]);
    expect(hasUnconfirmedLimit(e, NOW + 1)).toBe(false);
    expect(hasUnconfirmedLimit(e, NOW + 30_000)).toBe(true);
    // A lost station limit is still retried (without the credit profile).
    const lostBase = limitTransition(sent(UNKNOWN_LIMIT, 'b'), { type: 'timeout', commandId: 'b' });
    const both = entry('a', lostBase, { credit: { limit: credit, until } });
    expect(retryStationIds([station('a')], [both], NOW + 1)).toEqual(['a']);
  });

  it('does not count a refused EVSE limit or default in backoff as unconfirmed', () => {
    const lost = limitTransition(sent(UNKNOWN_LIMIT, 'x'), { type: 'timeout', commandId: 'x' });
    const e = entry('a', accepted(5), {
      evses: [{ sessionId: 's', transactionId: 't', evseNumber: 1, limitKw: 3, limit: refused }],
      evseDefaults: [{ evseNumber: 2, limitKw: 3, limit: refused }],
    } as never);
    expect(hasUnconfirmedLimit(e, NOW + 1)).toBe(false);
    expect(evseLimitInBackoff(e.evses?.[0], NOW + 1)).toBe(true);
    expect(evseDefaultInBackoff(e.evseDefaults?.[0], NOW + 1)).toBe(true);
    expect(evseLimitInBackoff(e.evses?.[0], NOW + 30_000)).toBe(false);
    // A lost record is retried at once, as before.
    expect(hasUnconfirmedLimit(entry('a', lost), NOW)).toBe(true);
  });
});

describe('limitSettlesOnReplies (review C3)', () => {
  const refused: LimitRecord = { state: 'refused', mightKw: null };
  const lostLimit: LimitRecord = { state: 'lost', sentKw: 9, mightKw: null };
  const awaiting: LimitRecord = { state: 'awaiting', commandId: 'c', sentKw: 9, mightKw: null };
  const record = (evseNumber: number, limit?: LimitRecord) => ({
    evseNumber,
    unitId: null,
    kind: 'ac' as const,
    limitA: 6,
    limitKw: 4.14,
    rateUnit: 'A' as const,
    ratingKw: 11,
    ...(limit != null ? { limit } : {}),
  });
  const onDefaults = (
    defaults: Array<LimitRecord | undefined>,
    extra: Partial<AppliedAllocation> = {},
  ): AppliedAllocation =>
    // The station limit of a station on EVSE defaults stays unknown for good.
    entry('a', UNKNOWN_LIMIT, {
      method: 'evse_defaults',
      evseDefaults: defaults.map((limit, i) => record(i + 1, limit)),
      ...extra,
    });
  const settles = (e: AppliedAllocation | undefined, over: Partial<StationPowerInfo> = {}) => {
    const settling = limitSettlesOnReplies(station('a', over), e, NOW);
    // It never settles without being reserved: both read the same records.
    if (settling) expect(isLimitReserved(station('a', over), e, NOW)).toBe(true);
    return settling;
  };

  it('is true for no entry, an unknown and an awaiting limit, false for one that lasts', () => {
    expect(settles(undefined)).toBe(true);
    expect(settles(entry('a', UNKNOWN_LIMIT))).toBe(true);
    expect(settles(entry('a', awaiting))).toBe(true);
    for (const limit of [accepted(9), refused, lostLimit])
      expect(settles(entry('a', limit))).toBe(false);
    // An answer on its way that changes no reservation is nothing to wait for.
    expect(settles(entry('a', { ...awaiting, mightKw: 9 }))).toBe(false);
  });

  it('reads the EVSE defaults of a station on EVSE defaults, never its station record', () => {
    expect(settles(onDefaults([accepted(4), UNKNOWN_LIMIT]))).toBe(true);
    expect(settles(onDefaults([accepted(4), undefined]))).toBe(true);
    expect(settles(onDefaults([accepted(4), awaiting]))).toBe(true);
    expect(settles(onDefaults([]))).toBe(true);
    expect(settles(onDefaults([accepted(4), accepted(4)]))).toBe(false);
    for (const lasting of [refused, lostLimit]) {
      const e = onDefaults([lasting, UNKNOWN_LIMIT]);
      expect(isLimitReserved(station('a'), e, NOW)).toBe(true);
      expect(settles(e)).toBe(false);
    }
  });

  it('waits for the clear of a retired default, not for a refused one', () => {
    const retired = (limit: LimitRecord) =>
      onDefaults([accepted(4)], {
        retiredDefaults: [record(2, limit)],
      });
    expect(settles(retired(accepted(4)))).toBe(true);
    expect(settles(retired(refused))).toBe(false);
    expect(settles(retired({ ...accepted(4), retryAfterMs: NOW + 1_000 }))).toBe(false);
  });

  it('is false for a station a check, a foreign profile or a lost connection holds', () => {
    const e = entry('a', UNKNOWN_LIMIT);
    const holds: Array<Partial<StationPowerInfo>> = [
      { limitCheck: { open: true, pendingTestProfiles: 0 } },
      { limitCheck: { open: false, pendingTestProfiles: 1 } },
      { foreignProfile: true },
      { isOnline: false },
    ];
    for (const over of holds) {
      expect(isLimitReserved(station('a', over), e, NOW)).toBe(true);
      expect(settles(e, over)).toBe(false);
    }
  });

  it('is false while the next send waits for a refusal backoff', () => {
    const waiting = { ...UNKNOWN_LIMIT, retryAfterMs: NOW + 1_000 };
    expect(settles(entry('a', waiting))).toBe(false);
    expect(settles(entry('a', { ...waiting, retryAfterMs: NOW }))).toBe(true);
  });
});

describe('stationLimitRecordView (the Check switch-over read)', () => {
  const value = {
    evseNumber: 1,
    unitId: null,
    kind: 'ac' as const,
    limitA: 16,
    limitKw: 11,
    rateUnit: 'A' as const,
  };
  const records: Array<[LimitRecord | undefined, string]> = [
    [accepted(11), 'accepted'],
    [acceptedLimit(11), 'accepted'],
    [{ state: 'awaiting', commandId: 'c', sentKw: 11, mightKw: null }, 'awaiting'],
    [{ state: 'refused', mightKw: null, refusals: 1 }, 'refused'],
    [{ state: 'lost', sentKw: 11, mightKw: null }, 'lost'],
    [UNKNOWN_LIMIT, 'unknown'],
    [undefined, 'unknown'],
  ];

  it.each(records)('reads %o as %s', (record, status) => {
    expect(limitRecordStatus(record)).toBe(status);
  });

  it('lists each connector default with its EVSE and the retired station limit', () => {
    const view = stationLimitRecordView(
      entry('a', accepted(20), {
        method: 'evse_defaults',
        evseDefaults: [
          { ...value, limit: accepted(11) },
          { ...value, evseNumber: 2, limit: { state: 'refused', mightKw: null } },
          { ...value, evseNumber: 3 },
        ],
      }),
    );
    expect(view).toEqual({
      kind: 'evse_defaults',
      records: [
        { evseNumber: 1, status: 'accepted' },
        { evseNumber: 2, status: 'refused' },
        { evseNumber: 3, status: 'unknown' },
      ],
      retired: [{ evseNumber: 0 }],
    });
  });

  it('reads the station limit and the retired defaults still to clear', () => {
    const lost: LimitRecord = { state: 'lost', sentKw: 20, mightKw: null };
    const view = stationLimitRecordView(
      entry('a', lost, { retiredDefaults: [{ ...value, evseNumber: 4, limit: accepted(11) }] }),
    );
    expect(view).toEqual({
      kind: 'station_limit',
      records: [{ evseNumber: 0, status: 'lost' }],
      retired: [{ evseNumber: 4 }],
    });
    expect(stationLimitRecordView(entry('a', accepted(20))).retired).toEqual([]);
  });

  it('reads an accepted clear as no limit in force under the Whole-Station Limit', () => {
    const cleared: LimitRecord = { state: 'accepted', commandId: 'c', mightKw: null };
    const view = stationLimitRecordView(
      entry('a', cleared, { retiredDefaults: [{ ...value, limit: accepted(11) }] }),
    );
    expect(view.records).toEqual([{ evseNumber: 0, status: 'unknown' }]);
    expect(view.retired).toEqual([{ evseNumber: 1 }]);
    // On EVSE defaults the accepted clear is what ends the switch-over.
    const defaults = {
      method: 'evse_defaults' as const,
      evseDefaults: [{ ...value, limit: accepted(11) }],
    };
    expect(stationLimitRecordView(entry('a', cleared, defaults)).retired).toEqual([]);
  });

  it('counts a station limit of unknown state as old while its clear is owed', () => {
    const e = entry('a', UNKNOWN_LIMIT, {
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit: accepted(11) }],
    });
    expect(stationLimitClearDue(e, NOW)).toBe(true);
    expect(stationLimitRecordView(e).retired).toEqual([{ evseNumber: 0 }]);
  });

  it('counts retired defaults and retired TxProfiles as old limits in both methods', () => {
    const tx = { ...value, evseNumber: 2, transactionId: 'tx-2', limit: accepted(11) } as never;
    const retired = { retiredDefaults: [{ ...value, limit: accepted(11) }], retiredEvses: [tx] };
    expect(stationLimitRecordView(entry('a', accepted(20), retired)).retired).toEqual([
      { evseNumber: 1 },
      { evseNumber: 2 },
    ]);
    const onDefaults = entry('a', accepted(20), {
      ...retired,
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit: accepted(11) }],
    });
    expect(stationLimitRecordView(onDefaults).retired).toEqual([
      { evseNumber: 0 },
      { evseNumber: 1 },
      { evseNumber: 2 },
    ]);
  });
});

describe('EVSE readings (I13 counting rule)', () => {
  const session = (extra: Partial<EvseSessionInfo>): EvseSessionInfo =>
    ({
      sessionId: 'ses-1',
      transactionId: 'tx-1',
      evseDbId: 'e1',
      evseNumber: 1,
      unitId: null,
      kind: 'ac',
      ratingKw: 22,
      ratingA: 32,
      tariffId: null,
      startedAt: new Date(NOW - 60_000),
      ...extra,
    }) as EvseSessionInfo;
  const aDefault = {
    kind: 'ac' as const,
    limitA: 6,
    limitKw: 4.14,
    rateUnit: 'A' as const,
  };

  it('converts the highest phase current to every circuit phase of an A limit', () => {
    const reading = evseReadingKw(
      session({ drawKw: 2.3, drawAtMs: NOW, drawA: 10, drawAAtMs: NOW - 1_000 }),
      aDefault,
      3,
      230,
    );
    expect(reading?.kw).toBeCloseTo(6.9, 6);
    expect(reading?.atMs).toBe(NOW - 1_000);
  });

  it('reads the power alone for a W limit and nothing without a reading time', () => {
    const w = { ...aDefault, rateUnit: 'W' as const };
    expect(evseReadingKw(session({ drawKw: 2.3, drawAtMs: NOW, drawA: 10 }), w, 3, 230)).toEqual({
      kw: 2.3,
      atMs: NOW,
    });
    expect(evseReadingKw(session({ drawKw: 2.3, drawAtMs: null }), w, 3, 230)).toBeNull();
  });

  it('gives each EVSE record its session reading and drops the earlier limit of an idle EVSE', () => {
    const cut = limitTransition(
      limitTransition(acceptedLimit(11), { type: 'send', commandId: 'd1', kw: 4.14, evse: true }),
      { type: 'accepted', commandId: 'd1', atMs: NOW - 5_000 },
    );
    const before = [
      entry('a', UNKNOWN_LIMIT, {
        method: 'evse_defaults',
        evseDefaults: [
          { evseNumber: 1, unitId: null, ...aDefault, stackLevel: 0, ratingKw: 22, limit: cut },
          { evseNumber: 2, unitId: null, ...aDefault, stackLevel: 0, ratingKw: 22, limit: cut },
        ],
      }),
    ];
    const read = withEvseReadings(
      before,
      [
        station('a', {
          circuitPhases: 3,
          circuitVoltageV: 230,
          sessions: [session({ drawKw: 6.9, drawAtMs: NOW, drawA: 10, drawAAtMs: NOW })],
        }),
      ],
      NOW,
    );
    expect(evseReadingsChanged(before, read)).toBe(true);
    const [busy, idle] = read[0]?.evseDefaults ?? [];
    expect(busy?.limit?.reading).toEqual({ kw: 6.9, atMs: NOW });
    // The car draws 6.9 kW above its 4.14 kW cut: it does not follow it, so it counts at the
    // 11 kW it held before, not at its reading.
    expect(evseDefaultMightKw(busy!)).toBeCloseTo(11, 6);
    expect(idle?.limit?.priorLimitKw).toBeUndefined();
    expect(evseDefaultMightKw(idle!)).toBeCloseTo(4.14, 6);
    // A station the cycle did not read keeps its entries as they are.
    expect(withEvseReadings(before, [], NOW)[0]).toBe(before[0]);
    // Read before the acceptance, the idle EVSE keeps the earlier limit (seed 1).
    const early = withEvseReadings(before, [station('a', { sessions: [] })], NOW - 6_000);
    expect(early[0]?.evseDefaults?.[1]?.limit?.priorLimitKw).toBe(11);
  });
});

describe('stationLimitClearDue (the station limit of the earlier method)', () => {
  const value = {
    evseNumber: 1,
    unitId: null,
    kind: 'ac' as const,
    limitA: 6,
    limitKw: 1.38,
    rateUnit: 'A' as const,
  };
  const onDefaults = (limit: LimitRecord): AppliedAllocation =>
    entry('a', accepted(1.38), {
      method: 'evse_defaults',
      evseDefaults: [{ ...value, limit }],
    });

  it('clears once every default is accepted and read idle after its acceptance', () => {
    expect(stationLimitClearDue(onDefaults({ ...accepted(1.38), acceptedAtMs: NOW }), NOW)).toBe(
      true,
    );
  });

  // The clear is a raise, due once every EVSE counts at its new default.
  it('clears while a session runs once what an EVSE held before fits its new default (review M1)', () => {
    const held: LimitRecord = {
      ...accepted(1.38),
      acceptedAtMs: NOW - 10_000,
      priorLimitKw: 1.38,
    };
    expect(stationLimitClearDue(onDefaults(held), NOW)).toBe(true);
    // An earlier default above the new one, or no known bound, needs room the default lacks.
    expect(stationLimitClearDue(onDefaults({ ...held, priorLimitKw: 2 }), NOW)).toBe(false);
    expect(stationLimitClearDue(onDefaults({ ...held, priorLimitKw: null }), NOW)).toBe(false);
  });

  it('counts the station at the retired limit until its clear is recorded, then at its defaults', () => {
    const station = { ...accepted(1), mightKw: 1 };
    const entryOf = (d: LimitRecord): AppliedAllocation =>
      entry('a', station, {
        method: 'evse_defaults',
        evseDefaults: [{ ...value, limitKw: 4, limit: d }],
      });
    const open = entryOf({ ...accepted(4), acceptedAtMs: NOW - 1 });
    expect(mightEnforceKw(open, { nowMs: NOW })).toBe(1);
    const { entries, recorded } = entriesWithLimitClears(
      [open],
      [{ stationDbId: 'a', commandIds: ['x1'], profileIds: [1_000_000_000] }],
      NOW,
    );
    expect([...recorded]).toEqual(['x1']);
    expect(entries[0]?.limit).toMatchObject({ state: 'awaiting', commandId: 'x1' });
    expect(mightEnforceKw(entries[0], { nowMs: NOW })).toBe(4);
    // Not due again while the clear waits for its answer.
    expect(stationLimitClearDue(entries[0], NOW)).toBe(false);
  });
});

describe('unboundLimitReasons (the CSMS breach warning, issue 76)', () => {
  const def = (evseNumber: number, limit?: LimitRecord) => ({
    evseNumber,
    unitId: null,
    kind: 'ac' as const,
    limitA: 6,
    limitKw: 4.14,
    rateUnit: 'A' as const,
    stackLevel: 0 as const,
    ratingKw: 11,
    ...(limit != null ? { limit } : {}),
  });
  const send = (record: LimitRecord, kw: number): LimitRecord =>
    limitTransition(record, { type: 'send', commandId: 'x', kw, evse: true });

  it('names each EVSE default with no bound and why, and none that is bounded', () => {
    const entry = {
      stationId: 'EM4',
      stationDbId: 'sta_em4',
      allocatedKw: 20,
      method: 'evse_defaults',
      limit: { state: 'unknown', mightKw: null },
      evseDefaults: [
        def(1, acceptedLimit(4.14)),
        def(2, send(UNKNOWN_LIMIT, 4.14)),
        def(3, { state: 'refused', mightKw: null }),
        def(4, { state: 'unknown', mightKw: null, sentProfileIds: [1000000104] }),
        def(5),
        def(
          6,
          limitTransition(
            limitTransition(send(UNKNOWN_LIMIT, 4.14), {
              type: 'accepted',
              commandId: 'x',
              atMs: 1,
            }),
            { type: 'read', session: true, reading: { kw: 9, atMs: 2 }, atMs: 3 },
          ),
        ),
        // A lost cut from a known bound stays bounded: not listed.
        def(7, limitTransition(send(acceptedLimit(6), 0), { type: 'timeout', commandId: 'x' })),
      ],
    } as unknown as AppliedAllocation;
    expect(unboundLimitReasons(entry)).toEqual([
      { evseNumber: 2, reason: 'late_answer' },
      { evseNumber: 3, reason: 'refused' },
      { evseNumber: 4, reason: 'limit_reset' },
      { evseNumber: 5, reason: 'never_sent' },
      { evseNumber: 6, reason: 'above_accepted_limit' },
    ]);
  });

  it('names the station limit (EVSE null) of a station limited as a whole', () => {
    // A cut from no known limit, not answered.
    const lost = limitTransition(
      limitTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 's', kw: 4 }),
      { type: 'timeout', commandId: 's' },
    );
    const entry = {
      stationId: 'CS',
      stationDbId: 'sta_cs',
      allocatedKw: 4,
      limit: lost,
    } as unknown as AppliedAllocation;
    expect(unboundLimitReasons(entry)).toEqual([{ evseNumber: null, reason: 'late_answer' }]);
    expect(unboundLimitReasons({ ...entry, limit: acceptedLimit(4) })).toEqual([]);
    expect(unboundLimitReasons(undefined)).toEqual([{ evseNumber: null, reason: 'never_sent' }]);
  });

  it('names an unanswered clear and a refused session stop by their own reason (review L3)', () => {
    const clearing = limitTransition(acceptedLimit(4), { type: 'send', commandId: 'clr' });
    const entry = {
      stationId: 'CS',
      stationDbId: 'sta_cs',
      allocatedKw: 4,
      limit: clearing,
    } as unknown as AppliedAllocation;
    expect(unboundLimitReasons(entry)).toEqual([
      { evseNumber: null, reason: 'clear_not_answered' },
    ]);
    const stopRefused = {
      ...entry,
      limit: acceptedLimit(4),
      sessionStops: [
        {
          sessionId: 'ses-1',
          transactionId: 'tx-1',
          commandId: 'stp',
          sentAtMs: 1,
          reply: 'rejected',
        },
      ],
    } as unknown as AppliedAllocation;
    expect(unboundLimitReasons(stopRefused)).toEqual([
      { evseNumber: null, reason: 'stop_not_answered' },
    ]);
  });
});

describe('raises beside a cut default the car may not follow (issue 76, R6)', () => {
  const def = (evseNumber: number, limit: LimitRecord) => ({
    evseNumber,
    unitId: null,
    kind: 'ac' as const,
    limitA: 8.7,
    limitKw: 6,
    rateUnit: 'A' as const,
    stackLevel: 0 as const,
    ratingKw: 22,
    limit,
  });
  // EVSE 1 was cut from 18 kW to 6 kW and accepted; EVSE 2 idles at 0 kW.
  const cut = limitTransition(
    limitTransition(acceptedLimit(18), { type: 'send', commandId: 'c1', kw: 6, evse: true }),
    { type: 'accepted', commandId: 'c1', atMs: 1_000 },
  );
  const idle = limitTransition(
    limitTransition(acceptedLimit(0), { type: 'send', commandId: 'c0', kw: 0, evse: true }),
    { type: 'accepted', commandId: 'c0', atMs: 500 },
  );
  const station = (first: LimitRecord) =>
    [
      {
        stationId: 'EM4',
        stationDbId: 'em4',
        allocatedKw: 12,
        method: 'evse_defaults',
        limit: { state: 'unknown', mightKw: null },
        evseDefaults: [def(1, first), def(2, idle)],
      },
    ] as unknown as AppliedAllocation[];
  const raise: LimitSendCommand = {
    stationDbId: 'em4',
    commandId: 'r2',
    kw: 6,
    target: 'evseDefault',
    evseNumber: 2,
  };

  it('holds the raise while the cut EVSE counts at what it held before', () => {
    expect(() => entriesForRaises(station(cut), [raise], new Set(), 2_000)).toThrow(
      RaiseBasisChanged,
    );
  });

  it('sends the raise once a reading after the acceptance shows the car follows the cut', () => {
    const followed = limitTransition(cut, {
      type: 'read',
      session: true,
      reading: { kw: 5.9, atMs: 3_000 },
      atMs: 3_000,
    });
    const sent = entriesForRaises(station(followed), [raise], new Set(), 4_000);
    expect(sent[0]?.evseDefaults?.[1]?.limit).toMatchObject({ state: 'awaiting', sentKw: 6 });
  });

  it('checks only a station that got a raise and holds no reservation', () => {
    expect(entriesForRaises(station(cut), [], new Set(), 2_000)).toHaveLength(1);
    const reserved = station(cut).map((e) => ({ ...e, reserved: true }));
    expect(entriesForRaises(reserved, [raise], new Set(), 2_000)).toHaveLength(1);
  });
});
