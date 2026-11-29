// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  creditTransition,
  limitTransition,
  profiledLimit,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS } from '@evtivity/lib/energy-supply';
import { LOAD_MANAGEMENT_CYCLE_MS } from '../load-management-send.js';
import {
  CREDIT_CLOCK_MARGIN_MS,
  creditClearDue,
  creditCutAndClearRefused,
  creditClearProfileIds,
  drawBoundKw,
  isLimitReserved,
  entriesAfterConfigSave,
  entriesAfterFailures,
  entriesForCuts,
  entriesForRaises,
  limitReservations,
  defaultReleaseKey,
  evseDefaultMightKw,
  mightEnforceInWatts,
  mightEnforceKw,
  NO_CREDIT_LIMIT,
  parseAppliedAllocations,
  RaiseBasisChanged,
  retryStationIds,
  heldUntilSessionsEnd,
  limitUnbounded,
  lockedWithExpiredLimitWaits,
  SendClassificationChanged,
  stationCredit,
  retryHeldForCredit,
  stationRetryInBackoff,
  hasUnconfirmedLimit,
  evseLimitInBackoff,
  evseDefaultInBackoff,
  UNKNOWN_CREDIT,
  entriesWithCreditClears,
  withExpiredConfirmationWaits,
  withoutUnknownCredits,
  type AppliedAllocation,
  type LimitSendCommand,
  limitSettlesOnReplies,
  limitRecordStatus,
  stationLimitRecordView,
} from '../load-limit-entries.js';
import type { StationPowerInfo } from '../load-management-model.js';
import { withoutUnholdableCredits } from '../load-management-site-allocation.js';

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
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: profiledLimit(11) } }),
    ).toBeNull();
    const credit = { limit: profiledLimit(9), until: new Date(NOW + 60_000).toISOString() };
    expect(
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: profiledLimit(11), credit } }),
    ).toBe(11);
  });

  it('ignores the stored profile once the station has an entry', () => {
    const unknown = entry('a', { state: 'unknown', mightKw: null });
    expect(
      mightEnforceKw(unknown, { nowMs: NOW, storedLimit: { limit: profiledLimit(11) } }),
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

  it('keeps the limit before a lost send for the next one', () => {
    // 20 accepted, 8 sent and lost, then 10 sent: the station may hold 20.
    const lost = limitTransition(
      limitTransition(accepted(20), { type: 'send', commandId: 'n', kw: 8 }),
      { type: 'timeout', commandId: 'n' },
    );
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

  it('leaves a refused credit profile at what the station held before', () => {
    const sent = creditTransition(NO_CREDIT_LIMIT, { type: 'send', commandId: 'c', kw: 30 });
    expect(creditTransition(sent, { type: 'rejected', commandId: 'c', atMs: NOW })).toEqual({
      state: 'lost',
      mightKw: 30,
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

  it('holds every charging station no limit bounds until its sessions end, still reserved (I10)', () => {
    const charging = { hasActiveSession: true };
    const stations = [
      station('lost', charging),
      station('refused', charging),
      station('unknown', charging),
      station('fresh', charging),
      station('booted', charging),
      station('known', charging),
      station('idle'),
    ];
    const previous = [
      entry('lost', lost),
      entry('refused', { state: 'refused', mightKw: null }),
      entry('unknown', { state: 'unknown', mightKw: null }),
      entry('booted', limitTransition(accepted(5), { type: 'boot' })),
      entry('known', accepted(9), {
        credit: { limit: { state: 'unknown', mightKw: null }, until: '9999-12-31T23:59:59.000Z' },
      }),
      entry('idle', lost),
    ];
    const reserved = limitReservations(stations, previous, { nowMs: NOW });
    expect([...reserved.keys()]).toEqual([
      'lost',
      'refused',
      'unknown',
      'fresh',
      'booted',
      'known',
      'idle',
    ]);
    const held = stations
      .filter((s) =>
        heldUntilSessionsEnd(
          s,
          previous.find((e) => e.stationDbId === s.id),
        ),
      )
      .map((s) => s.id);
    expect(held).toEqual(['lost', 'refused', 'unknown', 'fresh', 'booted']);
    // A known station limit bounds the one whose credit is unknown: it is retried.
    expect(retryStationIds(stations, previous, NOW)).toEqual(['known', 'idle']);
    // Once its session ends a held station is retried in the next cycle.
    const ended = stations.map((s) => ({ ...s, hasActiveSession: false }));
    expect(retryStationIds(ended, previous, NOW)).toEqual([
      'lost',
      'refused',
      'unknown',
      'fresh',
      'booted',
      'known',
      'idle',
    ]);
    expect(heldUntilSessionsEnd({ isOnline: false, hasActiveSession: true }, undefined)).toBe(
      false,
    );
    // A lost Ended leaves the session open: every EVSE reporting Available ends the hold too.
    expect(
      heldUntilSessionsEnd(
        { isOnline: true, hasActiveSession: true, evsesAllAvailable: true },
        undefined,
      ),
    ).toBe(false);
    expect(
      heldUntilSessionsEnd(
        { isOnline: true, hasActiveSession: true, evsesAllAvailable: false },
        undefined,
      ),
    ).toBe(true);
  });

  it('counts a station on EVSE defaults bounded only while every default is in force (I10)', () => {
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
    expect(limitUnbounded(onDefaults([accepted(4.14), accepted(4.14)]))).toBe(false);
    expect(limitUnbounded(onDefaults([accepted(4.14), lost]))).toBe(true);
    expect(limitUnbounded(onDefaults([]))).toBe(true);
    expect(limitUnbounded(undefined, { limit: profiledLimit(16) })).toBe(false);
    expect(limitUnbounded(undefined, null)).toBe(true);
  });

  it('reserves a station without an entry at a stored profile alone, not with a stored credit (B3)', () => {
    const stations = [station('a')];
    const stored = new Map([['a', { limit: profiledLimit(16) }]]);
    // Its credit profile is unknown: reserved and retried, so its clear goes out.
    expect([...limitReservations(stations, null, { nowMs: NOW, storedLimits: stored })]).toEqual([
      ['a', 50],
    ]);
    expect(retryStationIds(stations, null, NOW, stored)).toEqual(['a']);
    const credit = { limit: profiledLimit(16), until: new Date(NOW + 60_000).toISOString() };
    const withCredit = new Map([['a', { limit: profiledLimit(16), credit }]]);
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
            limit: profiledLimit(16),
            credit: { limit: profiledLimit(12), until: new Date(NOW + 60_000).toISOString() },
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

  it('moves an unanswered cut to lost at what the station may hold, an unpublished one at what it held', () => {
    const sent = (kw: number, id: string): LimitRecord =>
      limitTransition(accepted(30), { type: 'send', commandId: id, kw });
    const locked = [entry('a', sent(20, 'ca')), entry('b', sent(20, 'cb'))];
    const out = entriesAfterFailures(locked, [
      { stationDbId: 'a', commandId: 'ca', target: 'station', kind: 'timeout' },
      { stationDbId: 'b', commandId: 'cb', target: 'station', kind: 'unpublished' },
    ]);
    expect(out[0]?.limit).toMatchObject({ state: 'lost', mightKw: 30 });
    expect(out[1]?.limit).toMatchObject({ state: 'lost', mightKw: 30 });
    // A failure of another command changes nothing.
    const other = entriesAfterFailures(locked, [
      { stationDbId: 'a', commandId: 'older', target: 'station', kind: 'timeout' },
    ]);
    expect(other[0]?.limit.state).toBe('awaiting');
  });

  it('counts a credit profile sent and lost at what it may hold', () => {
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
      { stationDbId: 'a', commandId: 'cr', target: 'credit', kind: 'timeout' },
    ]);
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
    expect(off?.credit).toEqual({
      ...UNKNOWN_CREDIT,
      limit: { state: 'unknown', mightKw: null, sentKw: 40 },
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
    expect(off?.limit).toEqual({ state: 'unknown', mightKw: null, sentKw: 5, ...backoff });
    expect(off?.credit?.limit).toEqual({ state: 'unknown', mightKw: null, ...backoff });
    expect(off?.evses?.[0]?.limit).toEqual({
      state: 'unknown',
      mightKw: null,
      sentKw: 4,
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

  it('moves a default whose send timed out to lost at the higher of sent and held', () => {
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
          kind: 'timeout',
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
    const stored = { limit: profiledLimit(1), credit: { limit: profiledLimit(3), until } };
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
          credit: { limit: profiledLimit(3), until },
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
        storedLimit: { limit: profiledLimit(2, true) },
      }),
    ).toBe(true);
    expect(
      mightEnforceInWatts(undefined, { nowMs: NOW, storedLimit: { limit: profiledLimit(2) } }),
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

describe('lockedWithExpiredLimitWaits', () => {
  it('moves an awaiting limit of the locked row to lost and keeps the credit record as it is', () => {
    const awaiting: LimitRecord = { state: 'awaiting', commandId: 'c-1', sentKw: 4, mightKw: 9 };
    const clearing: LimitRecord = { state: 'awaiting', commandId: 'c-2', sentKw: 3, mightKw: 9 };
    const [locked] = lockedWithExpiredLimitWaits(
      [entry('a', awaiting, { credit: { limit: clearing, until: '9999-12-31T23:59:59.000Z' } })],
      NOW,
    );
    expect(locked?.limit.state).toBe('lost');
    expect(locked?.credit?.limit).toEqual(clearing);
  });
});

describe('withExpiredConfirmationWaits', () => {
  const awaiting: LimitRecord = { state: 'awaiting', commandId: 'c-1', sentKw: 4, mightKw: 9 };

  it('moves every awaiting record to lost at the higher of sent and held once the wait has passed', () => {
    const [out] = withExpiredConfirmationWaits(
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
      true,
    );
    expect(out?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
    expect(out?.credit?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
    expect(out?.evses?.[0]?.limit).toMatchObject({ state: 'lost', mightKw: 9 });
  });

  it('keeps awaiting records while the wait still runs, and leaves other states alone', () => {
    const records = [entry('a', awaiting), entry('b', accepted(5))];
    expect(withExpiredConfirmationWaits(records, false)).toEqual(records);
    expect(withExpiredConfirmationWaits(records, true)[1]?.limit).toEqual(accepted(5));
  });

  it('reserves a station whose wait has passed, so it is retried (I5)', () => {
    const [expired] = withExpiredConfirmationWaits([entry('a', awaiting)], true);
    expect(retryStationIds([station('a')], [expired as AppliedAllocation], NOW)).toEqual(['a']);
    expect(retryStationIds([station('a')], [entry('a', awaiting)], NOW)).toEqual([]);
  });
});

describe('unknown credit profile (A2, I4)', () => {
  it('carries the credit profile an entry records, and none for an entry without one', () => {
    expect(stationCredit(entry('a', accepted(4)))).toBeUndefined();
    // An entry records the credit itself: none after a boot means none may hold
    // (review M2), and an unknown one is carried in the entry.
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
    expect(stationCredit(undefined, { limit: profiledLimit(7) })).toBe(UNKNOWN_CREDIT);
    const stored = { limit: profiledLimit(9), until: new Date(NOW + 60_000).toISOString() };
    expect(stationCredit(undefined, { limit: profiledLimit(7), credit: stored })).toBe(stored);
    // An entry records the credit itself: none after an answered clear.
    expect(stationCredit(entry('a', accepted(4)), { limit: profiledLimit(7) })).toBeUndefined();
    expect(
      mightEnforceKw(undefined, { nowMs: NOW, storedLimit: { limit: profiledLimit(7) } }),
    ).toBeNull();
  });

  it('is due one clear for a credit replacement refused once, during its backoff (cx-1b)', () => {
    const until = new Date(NOW + 300_000).toISOString();
    const refused = creditTransition(
      {
        state: 'awaiting',
        commandId: 'c1',
        sentKw: 1,
        mightKw: 18,
        sentProfileIds: [1_000_000_001],
      },
      { type: 'rejected', commandId: 'c1', atMs: NOW },
    );
    expect(creditClearDue({ limit: refused, until }, NOW + 1)).toBe(true);
    // Not after the backoff (the credit is sent again then), nor after a refused clear.
    expect(creditClearDue({ limit: refused, until }, NOW + 31_000)).toBe(false);
    expect(
      creditClearDue({ limit: { ...refused, clearRetryAfterMs: NOW + 30_000 }, until }, NOW + 1),
    ).toBe(false);
    expect(
      creditClearDue({ limit: { ...refused, clearRetryAfterMs: NOW + 1 }, until }, NOW + 1),
    ).toBe(true);
    expect(creditClearDue({ limit: { ...refused, refusals: 2 }, until }, NOW + 1)).toBe(true);
    // Nothing to clear once it ended, or when it holds nothing.
    expect(
      creditClearDue({ limit: refused, until: new Date(NOW - 120_000).toISOString() }, NOW),
    ).toBe(false);
    expect(creditClearDue({ limit: { ...refused, mightKw: 0, sentKw: 0 }, until }, NOW + 1)).toBe(
      false,
    );
    const noId = { ...refused };
    delete noId.sentProfileIds;
    expect(creditClearDue({ limit: noId, until }, NOW + 1)).toBe(false);
  });

  it('is due one clear for a credit of no known bound, none while one waits or backs off', () => {
    expect(creditClearDue(UNKNOWN_CREDIT, NOW)).toBe(true);
    const until = new Date(NOW + 300_000).toISOString();
    expect(creditClearDue({ limit: refusedFromUnknown, until }, NOW)).toBe(true);
    expect(creditClearDue({ limit: accepted(5), until }, NOW)).toBe(false);
    expect(creditClearDue(undefined, NOW)).toBe(false);
    const clearing = creditTransition(UNKNOWN_LIMIT, {
      type: 'clear',
      commandIds: ['k'],
      profileIds: [1_000_000_001],
    });
    expect(creditClearDue({ limit: clearing, until }, NOW)).toBe(false);
    const inFlight = creditTransition(UNKNOWN_LIMIT, { type: 'send', commandId: 's', kw: 3 });
    expect(creditClearDue({ limit: inFlight, until }, NOW)).toBe(false);
    const failed = creditTransition(clearing, { type: 'rejected', commandId: 'k', atMs: NOW });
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
    expect(entries[0]?.credit?.limit).toEqual({
      state: 'clearing',
      pendingClears: ['k1', 'k3'],
      pendingClearIds: [1_000_000_001, 2_000_000_001],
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
    expect(stationRetryInBackoff(clearing, NOW, null, 6)).toBe(true);
    const previous = clearing != null ? [clearing] : [];
    expect(
      retryStationIds([station('a')], previous, NOW, new Map(), { includeCreditHeld: true }),
    ).toEqual(['a']);
  });

  it('treats a clear with no answer after the wait as refused: unknown, backing off', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    const [expired] = withExpiredConfirmationWaits(clearing != null ? [clearing] : [], true, NOW);
    expect(expired?.credit?.limit).toEqual({
      state: 'unknown',
      mightKw: null,
      refusals: 1,
      retryAfterMs: NOW + 30_000,
    });
    expect(stationRetryInBackoff(expired, NOW + 1)).toBe(true);
    expect(stationRetryInBackoff(expired, NOW + 30_000)).toBe(false);
  });

  it('puts an unpublished clear back to unknown with no backoff, so the next cycle sends it', () => {
    const [clearing] = entriesWithCreditClears(
      [unknownEntry()],
      [{ stationDbId: 'a', commandIds: ['k1'], profileIds: [1_000_000_001] }],
      NOW,
    ).entries;
    const [after] = entriesAfterFailures(
      clearing != null ? [clearing] : [],
      [{ stationDbId: 'a', commandId: 'k1', target: 'credit', kind: 'unpublished' }],
      new Set(),
      NOW,
    );
    expect(after?.credit?.limit).toEqual({ state: 'unknown', mightKw: null });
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
  const refused = refuse(sent(profiledLimit(4), 'r1'), 'r1', NOW);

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
    const credit = creditTransition(
      creditTransition(profiledLimit(4), { type: 'send', commandId: 'k1', kw: 9 }),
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
  it('is true for no entry, an unknown and an awaiting limit, false for one that lasts', () => {
    const entry = (state: string) =>
      ({ stationId: 'S', stationDbId: 's', allocatedKw: 1, limit: { state } }) as never;
    expect(limitSettlesOnReplies(undefined)).toBe(true);
    expect(limitSettlesOnReplies(entry('unknown'))).toBe(true);
    expect(limitSettlesOnReplies(entry('awaiting'))).toBe(true);
    for (const state of ['accepted', 'refused', 'lost'])
      expect(limitSettlesOnReplies(entry(state))).toBe(false);
  });
});

describe('withoutUnknownCredits', () => {
  const unknownCredit = {
    limit: { state: 'unknown' as const, mightKw: null },
    until: '9999-12-31T23:59:59.000Z',
  };
  const knownCredit = { limit: accepted(4), until: '9999-12-31T23:59:59.000Z' };

  it('drops only the unknown credit of a listed station', () => {
    const entries = [
      entry('a', accepted(3), { credit: unknownCredit }),
      entry('b', accepted(3), { credit: unknownCredit }),
      entry('c', accepted(3), { credit: knownCredit }),
    ];
    const kept = withoutUnknownCredits(entries, new Set(['a', 'c']));
    expect(kept.map((e) => e.credit)).toEqual([undefined, unknownCredit, knownCredit]);
  });

  it('never reserves a station of stack level 1 for an unknown credit after a config save', () => {
    const saved = entriesAfterConfigSave([entry('one', accepted(3))], { turnsOff: false }) ?? [];
    const afterSave = [{ ...(saved[0] as AppliedAllocation), credit: unknownCredit }];
    const levelOne = station('one', { maxStackLevel: 1 });
    expect([...limitReservations([levelOne], afterSave, { nowMs: NOW }).keys()]).toEqual(['one']);
    const view = withoutUnholdableCredits(afterSave, [levelOne]);
    expect([...limitReservations([levelOne], view, { nowMs: NOW }).keys()]).toEqual([]);
    // A station that takes a credit profile stays reserved until its clear is answered.
    const levelTwo = station('one', { maxStackLevel: 2 });
    const kept = withoutUnholdableCredits(afterSave, [levelTwo]);
    expect([...limitReservations([levelTwo], kept, { nowMs: NOW }).keys()]).toEqual(['one']);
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
    [profiledLimit(11), 'accepted'],
    [{ state: 'awaiting', commandId: 'c', sentKw: 11, mightKw: null }, 'awaiting'],
    [{ state: 'refused', mightKw: null, refusals: 1 }, 'refused'],
    [{ state: 'lost', sentKw: 11, mightKw: null }, 'lost'],
    [UNKNOWN_LIMIT, 'unknown'],
    [{ state: 'clearing', commandId: 'c', mightKw: null }, 'unknown'],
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
        retiredLimit: accepted(20),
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
});

describe('credit cut and clear refused (I1 unavoidable breach, lead decision)', () => {
  const until = new Date(NOW + 300_000).toISOString();
  const lost: LimitRecord = {
    state: 'lost',
    mightKw: 18,
    refusals: 1,
    retryAfterMs: NOW + 30_000,
    clearRefusals: 1,
    clearRetryAfterMs: NOW + 35_000,
  };
  const withCredit = (limit: LimitRecord): AppliedAllocation =>
    entry('a', accepted(1), { credit: { limit, until } });

  it('holds while the credit resend and the clear are both in their backoff', () => {
    expect(creditCutAndClearRefused(withCredit(lost), NOW + 1)).toBe(true);
  });

  it('ends once the resend or the clear may go out, or with nothing held', () => {
    expect(creditCutAndClearRefused(withCredit(lost), NOW + 30_000)).toBe(false);
    expect(creditCutAndClearRefused(withCredit({ ...lost, clearRetryAfterMs: NOW }), NOW + 1)).toBe(
      false,
    );
    const noClear: LimitRecord = { ...lost };
    delete noClear.clearRetryAfterMs;
    expect(creditCutAndClearRefused(withCredit(noClear), NOW + 1)).toBe(false);
    expect(creditCutAndClearRefused(withCredit({ ...lost, mightKw: 0 }), NOW + 1)).toBe(false);
    expect(creditCutAndClearRefused(withCredit({ ...lost, state: 'refused' }), NOW + 1)).toBe(
      false,
    );
    expect(creditCutAndClearRefused(entry('a', accepted(1)), NOW + 1)).toBe(false);
  });
});
