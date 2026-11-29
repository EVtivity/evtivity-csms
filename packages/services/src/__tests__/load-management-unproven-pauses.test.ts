// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import type { StationPowerInfo } from '../load-management-model.js';
import {
  chooseSessionStops,
  countedLimitKw,
  floorsWhileStoppingKw,
  SESSION_STOP_WINDOW_MS,
  sentAtFloorsKw,
  sessionStopInFlight,
  unprovenPauseFloorKw,
} from '../load-management-unproven-pauses.js';

const session = (id: string, startedAt: string, kind: 'ac' | 'dc' = 'ac') =>
  ({
    sessionId: id,
    transactionId: `tx-${id}`,
    evseNumber: 1,
    kind,
    ratingKw: 7.36,
    ratingA: 32,
    tariffId: null,
    tariffMaxCurrentA: null,
    phases: null,
    startedAt: new Date(startedAt),
  }) as never;

const station = (id: string, extra: Partial<StationPowerInfo> = {}): StationPowerInfo =>
  ({
    id,
    stationId: id.toUpperCase(),
    circuitId: 'c1',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 22,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    circuitVoltageV: 230,
    circuitPhases: 1,
    sessions: [session(`${id}-1`, '2026-11-27T08:00:00Z')],
    ...extra,
  }) as StationPowerInfo;

describe('unprovenPauseFloorKw', () => {
  it('raises a sub-floor allocation to the session floors', () => {
    // 6 A at 230 V on one phase.
    expect(unprovenPauseFloorKw(station('a'), 0)).toBeCloseTo(1.38, 6);
  });

  it('counts nothing for a station that holds its floors or has no AC session', () => {
    expect(unprovenPauseFloorKw(station('a'), 1.38)).toBeNull();
    expect(unprovenPauseFloorKw(station('a', { sessions: [] }), 0)).toBeNull();
  });
});

describe('countedLimitKw', () => {
  it('counts an accepted limit below the session floors at the floors', () => {
    expect(countedLimitKw(station('a'), 1)).toBeCloseTo(1.38, 6);
    expect(countedLimitKw(station('a'), 0)).toBeCloseTo(1.38, 6);
    expect(countedLimitKw(station('a'), 3)).toBe(3);
    expect(countedLimitKw(station('a', { sessions: [] }), 1)).toBe(1);
  });
});

describe('floorsWhileStoppingKw', () => {
  const mixed = station('a', {
    sessions: [session('ac', '2026-11-27T08:00:00Z'), session('dc', '2026-11-27T08:01:00Z', 'dc')],
  });

  it('keeps the full floors while no session is being ended', () => {
    // A DC session shares the limit, so it needs 6 A beside the AC one: 2 x 1.38 kW.
    expect(floorsWhileStoppingKw(mixed, new Set())).toBeCloseTo(2.76, 6);
  });

  it('keeps only the own floor of the AC session being ended (I11 bounded D6 window)', () => {
    expect(floorsWhileStoppingKw(mixed, new Set(['ac']))).toBeCloseTo(1.38, 6);
    expect(sentAtFloorsKw(mixed, 0, new Set(['ac']))).toBeCloseTo(1.38, 6);
    expect(sentAtFloorsKw(mixed, 2, new Set(['ac']))).toBe(2);
  });

  it('keeps the floors of the AC sessions that go on', () => {
    const two = station('a', {
      sessions: [session('a1', '2026-11-27T08:00:00Z'), session('a2', '2026-11-27T08:01:00Z')],
    });
    expect(floorsWhileStoppingKw(two, new Set(['a2']))).toBeCloseTo(2.76, 6);
  });
});

describe('chooseSessionStops', () => {
  const two = (id: string, priority: number) =>
    station(id, {
      loadPriority: priority,
      sessions: [
        session(`${id}-early`, '2026-11-27T08:00:00Z'),
        session(`${id}-late`, '2026-11-27T09:00:00Z'),
      ],
    });
  // Short until `n` sessions are ended.
  const shortUntil =
    (n: number, ids: string[]) =>
    (ended: ReadonlySet<string>): ReadonlySet<string> =>
      ended.size < n ? new Set(ids) : new Set();
  const none = new Set<string>();

  it('ends the lowest-priority station first, then its latest session', () => {
    const stops = chooseSessionStops(
      [two('hi', 9), two('lo', 2)],
      none,
      none,
      none,
      shortUntil(1, ['hi', 'lo']),
    );
    expect(stops).toEqual([
      { stationDbId: 'lo', stationId: 'LO', sessionId: 'lo-late', transactionId: 'tx-lo-late' },
    ]);
  });

  it('picks the latest session across stations of one priority', () => {
    const a = station('a', { sessions: [session('a-1', '2026-11-27T10:00:00Z')] });
    const b = station('b', { sessions: [session('b-1', '2026-11-27T07:00:00Z')] });
    const stops = chooseSessionStops([b, a], none, none, none, shortUntil(1, ['a', 'b']));
    expect(stops.map((s) => s.sessionId)).toEqual(['a-1']);
  });

  it('never ends a session of a held station or a DC session', () => {
    const always = (): ReadonlySet<string> => new Set(['lo', 'd']);
    expect(chooseSessionStops([two('lo', 2)], new Set(['lo']), none, none, always)).toEqual([]);
    const dc = station('d', { sessions: [session('d-1', '2026-11-27T08:00:00Z', 'dc')] });
    expect(chooseSessionStops([dc], none, none, none, always)).toEqual([]);
  });

  it('ends as many sessions in one cycle as the floors need, in order (D6)', () => {
    const stops = chooseSessionStops(
      [two('hi', 9), two('lo', 2)],
      none,
      none,
      none,
      shortUntil(3, ['hi', 'lo']),
    );
    expect(stops.map((s) => s.sessionId)).toEqual(['lo-late', 'lo-early', 'hi-late']);
  });

  it('counts a stop in flight as ended and never stops a session twice', () => {
    const short = (ended: ReadonlySet<string>): ReadonlySet<string> =>
      ended.has('lo-late') ? new Set() : new Set(['lo']);
    const late = new Set(['lo-late']);
    expect(chooseSessionStops([two('lo', 2)], none, late, late, short)).toEqual([]);
    const after = chooseSessionStops([two('lo', 2)], none, late, none, shortUntil(1, ['lo']));
    expect(after.map((s) => s.sessionId)).toEqual(['lo-early']);
  });

  it('ends sessions only on a circuit with a station whose floors do not fit', () => {
    const other = { ...two('x', 1), circuitId: 'c2' };
    const stops = chooseSessionStops(
      [two('lo', 2), other],
      none,
      none,
      none,
      shortUntil(1, ['lo']),
    );
    expect(stops.map((s) => s.sessionId)).toEqual(['lo-late']);
  });
});

describe('sessionStopInFlight', () => {
  const stop = { sessionId: 's', transactionId: 't', commandId: 'c', sentAtMs: 0 };

  it('holds a stop until the reply timeout and one cycle, unless it was refused', () => {
    expect(sessionStopInFlight(stop, SESSION_STOP_WINDOW_MS)).toBe(true);
    expect(sessionStopInFlight({ ...stop, reply: 'accepted' }, 1)).toBe(true);
    expect(sessionStopInFlight(stop, SESSION_STOP_WINDOW_MS + 1)).toBe(false);
    expect(sessionStopInFlight({ ...stop, reply: 'rejected' }, 1)).toBe(false);
    expect(sessionStopInFlight({ ...stop, reply: 'not_sent' }, 1)).toBe(false);
  });
});
