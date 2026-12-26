// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One plain case per rule of the decision module, and the failure cases the
// safety spec lists for each. allocateSite runs the same rules end to end in
// load-management-service-reviews.test.ts.

import { describe, it, expect } from 'vitest';
import type { EvseSessionInfo, HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import type { AppliedAllocation, AppliedPause } from '../load-limit-records.js';
import {
  belowFloorsKw,
  breachInputs,
  breachWindowOpen,
  pauseHeldInForce,
  pauseInForceAtMs,
  pauseShortfalls,
  retryCreditCapKw,
  chooseSessionEnds,
  computeHierarchicalAllocation,
  cutsBeforeRaises,
  decidePauses,
  idleLimits,
  nextPause,
  PAUSE_HOLD_MS,
  pauseHeldUntilMs,
  pauseMayLift,
  pauseRecords,
  pausesForDecision,
  reservationBoundsKw,
  withPauseVerdicts,
  withPlanZeroRecords,
  pauseVerdict,
  raisesHeldBesideUnfollowed,
  reservedStationLimitsKw,
  sessionFloorsKw,
  shortfalls,
  stopReservationsKw,
  stopResendDue,
  withinFloor,
  withoutPausedSessions,
  type Shortfall,
} from '../load-management-rules.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');

const session = (
  id: string,
  startedAt: string,
  extra: Partial<EvseSessionInfo> = {},
): EvseSessionInfo => ({
  sessionId: id,
  transactionId: `tx-${id}`,
  evseDbId: `evs-${id}`,
  evseNumber: 1,
  unitId: null,
  kind: 'ac',
  ratingKw: 7.36,
  ratingA: 32,
  tariffId: null,
  tariffMaxCurrentA: null,
  tariffLoadPriority: 5,
  phases: null,
  startedAt: new Date(startedAt),
  ...extra,
});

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

const pause = (sessionId: string, pausedAtMs: number, extra: Partial<AppliedPause> = {}) => ({
  sessionId,
  pausedAtMs,
  rootSessionIds: [],
  ...extra,
});

describe('R1 current floor', () => {
  it('sends a limit below the 6 A floors as 0, at or above them as is', () => {
    const s = station('a');
    // 6 A at 230 V on one phase.
    expect(belowFloorsKw(s, 1)).toBeCloseTo(1.38, 6);
    expect(belowFloorsKw(s, 1.38)).toBeNull();
    expect(withinFloor(s, 1)).toBe(0);
    expect(withinFloor(s, 0)).toBe(0);
    expect(withinFloor(s, 1.38)).toBeCloseTo(1.38, 6);
    expect(withinFloor(s, 5)).toBe(5);
  });

  it('owes no floor without an AC session', () => {
    const dc = station('d', { sessions: [session('d-1', '2026-11-27T08:00:00Z', { kind: 'dc' })] });
    expect(withinFloor(dc, 0.5)).toBe(0.5);
    expect(withinFloor(station('i', { hasActiveSession: false, sessions: [] }), 0.5)).toBe(0.5);
  });
});

describe('R2 sharing: a paused session takes no share', () => {
  it('takes the paused sessions out of the tree, and the station out of sharing when none is left', () => {
    const s = station('a', {
      sessions: [session('a-1', '2026-11-27T08:00:00Z'), session('a-2', '2026-11-27T09:00:00Z')],
    });
    const node = {
      type: 'circuit',
      id: 'c1',
      stations: [s],
      children: [],
    } as unknown as Parameters<typeof withoutPausedSessions>[0][number];
    const one = withoutPausedSessions([node], new Set(['a-2']));
    expect(one[0]?.stations[0]?.sessions?.map((x) => x.sessionId)).toEqual(['a-1']);
    expect(one[0]?.stations[0]?.hasActiveSession).toBe(true);
    const both = withoutPausedSessions([node], new Set(['a-1', 'a-2']));
    expect(both[0]?.stations[0]?.hasActiveSession).toBe(false);
    // The input is not changed.
    expect(s.sessions).toHaveLength(2);
  });
});

/** A circuit shortfall at each station (R3). */
const at = (...ids: string[]): Shortfall[] =>
  ids.map((stationDbId) => ({ stationDbId, unitId: null, shortKw: 1 }));
/** The two views of a shortfall: the same short stations in each. */
const views = (ids: string[]) => ({ capacity: at(...ids), send: at(...ids) });

describe('R3 too many cars', () => {
  const low = station('low', {
    loadPriority: 1,
    sessions: [session('low-1', '2026-11-27T08:00:00Z'), session('low-2', '2026-11-27T09:00:00Z')],
  });
  const high = station('high', {
    loadPriority: 9,
    sessions: [session('high-1', '2026-11-27T10:00:00Z')],
  });

  it('pauses the lowest priority first, then the session that started last', () => {
    const pick = nextPause([low, high], at('high'), new Set(), new Set());
    expect(pick?.session.sessionId).toBe('low-2');
    const second = nextPause([low, high], at('high'), new Set(), new Set(['low-2']));
    expect(second?.session.sessionId).toBe('low-1');
  });

  it('breaks a start time tie by the higher station id', () => {
    const a = station('a', { sessions: [session('a-1', '2026-11-27T08:00:00Z')] });
    const b = station('b', { sessions: [session('b-1', '2026-11-27T08:00:00Z')] });
    expect(nextPause([a, b], at('a'), new Set(), new Set())?.station.id).toBe('b');
  });

  it('pauses only on a circuit with a short station, never at a held station', () => {
    const other = station('o', {
      circuitId: 'c2',
      loadPriority: 0,
      sessions: [session('o-1', '2026-11-27T11:00:00Z')],
    });
    expect(nextPause([low, other], at('low'), new Set(), new Set())?.station.id).toBe('low');
    expect(nextPause([low], at('low'), new Set(['low']), new Set())).toBeNull();
  });

  it('holds a pause 15 minutes unless a session under its root ended, never one being ended', () => {
    const active = new Set(['x', 'y']);
    const p = pause('y', NOW, { rootSessionIds: ['x'] });
    // The page shows the end of the hold, and nothing once it may lift.
    expect(pauseHeldUntilMs(p, NOW + 1)).toBe(NOW + PAUSE_HOLD_MS);
    expect(pauseHeldUntilMs(p, NOW + PAUSE_HOLD_MS)).toBeNull();
    expect(pauseHeldUntilMs({ ...p, held: false }, NOW + 1)).toBeNull();
    expect(pauseMayLift(p, active, NOW + PAUSE_HOLD_MS - 1)).toBe(false);
    expect(pauseMayLift(p, active, NOW + PAUSE_HOLD_MS)).toBe(true);
    expect(pauseMayLift(p, new Set(['y']), NOW + 1)).toBe(true);
    expect(pauseMayLift({ ...p, verdict: 'ignored' }, active, NOW + PAUSE_HOLD_MS)).toBe(false);
  });

  it('pauses as many sessions as the shortfall needs in one call', async () => {
    // Short until two sessions are paused, by one floor less with each pause.
    const shortWith = async (paused: ReadonlySet<string>) =>
      Promise.resolve(
        paused.size >= 2
          ? views([])
          : {
              capacity: [{ stationDbId: 'low', unitId: null, shortKw: 2 - paused.size }],
              send: [],
            },
      );
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations: [low, high],
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith,
      inForce: () => true,
      rootOf: () => 'root',
    });
    expect([...decision.paused]).toEqual(['low-2', 'low-1']);
  });

  it('lifts a held pause in the resume order only while the floors still fit', async () => {
    const old = NOW - PAUSE_HOLD_MS;
    const pauses = [pause('low-1', old), pause('high-1', old)];
    // Room for one of the two: the one that fits first is the highest priority.
    const shortWith = async (paused: ReadonlySet<string>) =>
      Promise.resolve(views(paused.size === 0 ? ['low'] : []));
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations: [low, high],
      limitCheckHeld: new Set(),
      pauses,
      nowMs: NOW,
      shortWith,
      inForce: () => true,
      rootOf: () => 'root',
    });
    expect([...decision.paused]).toEqual(['low-1']);
  });

  it('keeps a pause still in its hold and drops the pause of a session that ended', async () => {
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations: [low],
      limitCheckHeld: new Set(),
      pauses: [pause('low-2', NOW - 1_000, { rootSessionIds: ['low-1'] }), pause('gone', NOW)],
      nowMs: NOW,
      shortWith: async () => Promise.resolve(views([])),
      inForce: () => true,
      rootOf: () => 'root',
    });
    expect([...decision.paused]).toEqual(['low-2']);
  });

  it('records a new pause before its send with the time and the other sessions of its root', () => {
    const inForce = () => true;
    const records = pauseRecords([low, high], new Set(['low-2']), [], () => 'root', NOW, inForce);
    expect(records.get('low')).toEqual([
      { sessionId: 'low-2', pausedAtMs: NOW, rootSessionIds: ['low-1', 'high-1'], held: true },
    ]);
    // A held pause keeps its time (a crash or restart resends the same pause).
    const held = pause('low-2', NOW - 5_000, { verdict: 'followed' });
    const kept = pauseRecords([low], new Set(['low-2']), [held], () => 'root', NOW, inForce);
    expect(kept.get('low')).toEqual([held]);
  });
});

describe('R4 a station that ignores the pause', () => {
  const pausedAt = NOW - 60_000;
  const s = (extra: Partial<EvseSessionInfo>) =>
    station('a', { sessions: [session('a-1', '2026-11-27T08:00:00Z', extra)] });
  const entry = (limit: object, extra: object = {}): AppliedAllocation => ({
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw: 0,
    limit: { state: 'accepted', commandId: 'c', mightKw: null, ...limit },
    ...extra,
  });
  const accepted = entry({ sentKw: 0, acceptedAtMs: pausedAt + 1_000 });
  const verdictOf = (st: StationPowerInfo, e: AppliedAllocation | undefined) =>
    pauseVerdict(pause('a-1', pausedAt), e, st, st.sessions![0]!);

  it('judges an AC car over 1 A on the first reading after the acceptance as ignoring', () => {
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), accepted)).toBe('ignored');
    expect(verdictOf(s({ drawA: 1, drawAAtMs: pausedAt + 2_000 }), accepted)).toBe('followed');
  });

  it('judges a DC car over 1 kW, and an AC car read in power at 1 A on one phase', () => {
    const dc = (kw: number) => s({ kind: 'dc', drawKw: kw, drawAtMs: pausedAt + 2_000 });
    expect(verdictOf(dc(1.5), accepted)).toBe('ignored');
    expect(verdictOf(dc(0.9), accepted)).toBe('followed');
    const ac = (kw: number) => s({ drawKw: kw, drawAtMs: pausedAt + 2_000 });
    expect(verdictOf(ac(0.3), accepted)).toBe('ignored');
    expect(verdictOf(ac(0.2), accepted)).toBe('followed');
  });

  it('decides nothing without a reading after the acceptance, or before an acceptance', () => {
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 500 }), accepted)).toBeNull();
    expect(verdictOf(s({}), accepted)).toBeNull();
    // A station limit accepted before the pause and above its share (0 here) does not carry it.
    const before = entry({ sentKw: 5, acceptedAtMs: pausedAt - 1 });
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), before)).toBeNull();
    const awaiting = entry({ state: 'awaiting', sentKw: 0 });
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), awaiting)).toBeNull();
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), undefined)).toBeNull();
  });

  it('reads the session TxProfile when it has one: only an accepted 0 carries the pause', () => {
    const evse = (sentKw: number) =>
      entry(
        { sentKw: 3, acceptedAtMs: pausedAt + 1_000 },
        {
          evses: [
            {
              sessionId: 'a-1',
              transactionId: 'tx-a-1',
              limit: {
                state: 'accepted',
                commandId: 'e',
                mightKw: null,
                sentKw,
                acceptedAtMs: pausedAt + 1_000,
              },
            },
          ],
        },
      );
    const car = s({ drawA: 6, drawAAtMs: pausedAt + 2_000 });
    expect(verdictOf(car, evse(0))).toBe('ignored');
    expect(verdictOf(car, evse(1.38))).toBeNull();
  });

  it('judges on an accepted credit profile while the station limit is refused, until its end', () => {
    const untilMs = pausedAt + 30_000;
    const refused = entry(
      { state: 'refused', sentKw: 0, refusals: 1 },
      {
        credit: {
          limit: {
            state: 'accepted',
            commandId: 'cr',
            sentKw: 0,
            mightKw: 0,
            acceptedAtMs: pausedAt + 1_000,
          },
          until: new Date(untilMs).toISOString(),
        },
      },
    );
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), refused)).toBe('ignored');
    // After its end the station falls back to a limit it refused: nothing is proven.
    expect(verdictOf(s({ drawA: 6, drawAAtMs: untilMs }), refused)).toBeNull();
    const noCredit = entry({ state: 'refused', sentKw: 0, refusals: 1 });
    expect(verdictOf(s({ drawA: 6, drawAAtMs: pausedAt + 2_000 }), noCredit)).toBeNull();
  });

  it('keeps the first verdict', () => {
    const st = s({ drawA: 6, drawAAtMs: pausedAt + 2_000 });
    expect(
      pauseVerdict(pause('a-1', pausedAt, { verdict: 'followed' }), accepted, st, st.sessions![0]!),
    ).toBe('followed');
  });

  it('ends an ignored pause once, and again only after a refused or lost stop backs off', () => {
    const st = s({});
    const stations = new Map([['a', st]]);
    const pauses = new Map([['a', [pause('a-1', pausedAt, { verdict: 'ignored' as const })]]]);
    const end = [{ stationDbId: 'a', stationId: 'A', sessionId: 'a-1', transactionId: 'tx-a-1' }];
    expect(chooseSessionEnds(pauses, new Map([['a', accepted]]), stations, NOW)).toEqual(end);
    const stop = (extra: object) =>
      new Map([
        [
          'a',
          {
            ...accepted,
            sessionStops: [
              {
                sessionId: 'a-1',
                transactionId: 'tx-a-1',
                commandId: 'x',
                sentAtMs: NOW - 40_000,
                ...extra,
              },
            ],
          },
        ],
      ]);
    // In flight or accepted: no second send.
    expect(chooseSessionEnds(pauses, stop({}), stations, NOW)).toEqual([]);
    expect(chooseSessionEnds(pauses, stop({ reply: 'accepted' }), stations, NOW)).toEqual([]);
    // Refused 10 s ago: waits for its 30 s backoff; 31 s ago: sent again.
    expect(
      chooseSessionEnds(
        pauses,
        stop({ reply: 'rejected', repliedAtMs: NOW - 10_000 }),
        stations,
        NOW,
      ),
    ).toEqual([]);
    expect(
      chooseSessionEnds(
        pauses,
        stop({ reply: 'not_sent', repliedAtMs: NOW - 31_000 }),
        stations,
        NOW,
      ),
    ).toEqual(end);
    // An offline station is sent no stop; a followed pause ends nothing.
    expect(
      chooseSessionEnds(pauses, new Map(), new Map([['a', { ...st, isOnline: false }]]), NOW),
    ).toEqual([]);
    const followed = new Map([['a', [pause('a-1', pausedAt, { verdict: 'followed' as const })]]]);
    expect(chooseSessionEnds(followed, new Map(), stations, NOW)).toEqual([]);
  });

  it('doubles the stop backoff per refusal, to at most 5 minutes', () => {
    const refused = (refusals: number, ago: number) => ({
      sessionId: 'a-1',
      transactionId: 'tx-a-1',
      commandId: 'x',
      sentAtMs: NOW - ago - 1,
      reply: 'rejected' as const,
      repliedAtMs: NOW - ago,
      ...(refusals > 0 ? { refusals } : {}),
    });
    expect(stopResendDue(refused(1, 59_000), NOW)).toBe(false);
    expect(stopResendDue(refused(1, 60_000), NOW)).toBe(true);
    expect(stopResendDue(refused(20, 299_000), NOW)).toBe(false);
    expect(stopResendDue(refused(20, 300_000), NOW)).toBe(true);
  });
});

describe('R5 idle', () => {
  it('sends an idle station and a station whose sessions are all paused 0', () => {
    const idle = station('i', { hasActiveSession: false, sessions: [] });
    const paused = station('p');
    const charging = station('c');
    const reserved = station('r', { hasActiveSession: false, sessions: [] });
    const offline = station('o', { isOnline: false, hasActiveSession: false, sessions: [] });
    const limits = idleLimits(
      [idle, paused, charging, reserved, offline],
      new Map([['r', 5]]),
      new Set(['p-1']),
    );
    expect(limits.map((a) => [a.stationDbId, a.allocatedKw, a.limitedBy])).toEqual([
      ['i', 0, 'idle'],
      ['p', 0, 'ac_min_pause'],
    ]);
  });
});

describe('R7 a stop not in force', () => {
  it('counts a station with a refused or lost stop at its rating, not one with a stop in flight', () => {
    const s = station('a', { maxPowerKw: 22, currentDrawKw: 1 });
    const withStop = (extra: object): Map<string, AppliedAllocation> =>
      new Map([
        [
          'a',
          {
            stationId: 'A',
            stationDbId: 'a',
            allocatedKw: 0,
            limit: { state: 'accepted', mightKw: null },
            sessionStops: [
              {
                sessionId: 'a-1',
                transactionId: 'tx-a-1',
                commandId: 'x',
                sentAtMs: NOW,
                ...extra,
              },
            ],
          },
        ],
      ]);
    expect([...stopReservationsKw([s], withStop({ reply: 'rejected' }))]).toEqual([['a', 22]]);
    expect([...stopReservationsKw([s], withStop({ reply: 'not_sent' }))]).toEqual([['a', 22]]);
    expect([...stopReservationsKw([s], withStop({}))]).toEqual([]);
    expect([...stopReservationsKw([s], withStop({ reply: 'accepted' }))]).toEqual([]);
  });
});

describe('R8 order', () => {
  it('sends lower limits first and a limit with no known one before it as a cut', () => {
    const commands = [
      { id: 'raise', kw: 10, previousKw: 5 },
      { id: 'cut', kw: 3, previousKw: 5 },
      { id: 'same', kw: 5, previousKw: 5 },
      { id: 'unknown', kw: 50 },
    ];
    const { cuts, raises } = cutsBeforeRaises(commands, (c) => c.kw);
    expect(cuts.map((c) => c.id)).toEqual(['cut', 'same', 'unknown']);
    expect(raises.map((c) => c.id)).toEqual(['raise']);
  });
});

describe('R1 on a retry credit profile', () => {
  it('caps a credit replacement at what the held profile might enforce, 0 below the floors', () => {
    const s = station('a');
    expect(retryCreditCapKw(s, 5, new Set())).toBe(5);
    // 1 kW is below the 1.38 kW floor of the session it carries: 0, never in between.
    expect(retryCreditCapKw(s, 1, new Set())).toBe(0);
    // A paused session owes no floor.
    expect(retryCreditCapKw(s, 1, new Set(['a-1']))).toBe(1);
  });
});

describe('R4 a pause in force without a new send', () => {
  const pausedAt = NOW - 60_000;
  const session = station('a').sessions![0]!;
  const p = pause('a-1', pausedAt);
  const entry = (limit: object, extra: object = {}): AppliedAllocation => ({
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw: 0,
    limit: { state: 'accepted', commandId: 'c', mightKw: null, ...limit },
    ...extra,
  });

  it('counts a station limit held from before at or below the paused share as in force from the pause', () => {
    const held = entry({ sentKw: 3, acceptedAtMs: pausedAt - 10_000 });
    expect(pauseInForceAtMs(p, held, session, 3)).toBe(pausedAt);
    expect(pauseInForceAtMs(p, held, session, 2.9)).toBeNull();
    // One accepted after the pause carries it from its acceptance.
    expect(
      pauseInForceAtMs(p, entry({ sentKw: 9, acceptedAtMs: pausedAt + 1_000 }), session, 3),
    ).toBe(pausedAt + 1_000);
  });

  it('counts a TxProfile held at 0 from before as in force from the pause, any other not', () => {
    const tx = (sentKw: number, acceptedAtMs: number) =>
      entry(
        { sentKw: 9, acceptedAtMs },
        {
          evses: [
            {
              sessionId: 'a-1',
              transactionId: 'tx-a-1',
              limit: { state: 'accepted', commandId: 'e', mightKw: null, sentKw, acceptedAtMs },
            },
          ],
        },
      );
    expect(pauseInForceAtMs(p, tx(0, pausedAt - 5_000), session, 9)).toBe(pausedAt);
    expect(pauseInForceAtMs(p, tx(1.38, pausedAt - 5_000), session, 9)).toBeNull();
    expect(pauseInForceAtMs(p, tx(1.38, pausedAt + 5_000), session, 9)).toBeNull();
  });

  it('judges the first reading after the pause when the held limit carries it', () => {
    const held = entry({ sentKw: 0, acceptedAtMs: pausedAt - 10_000 });
    const st = station('a', {
      sessions: [{ ...session, drawA: 6, drawAAtMs: pausedAt + 2_000 }],
    });
    expect(pauseVerdict(p, held, st, st.sessions![0]!, 0)).toBe('ignored');
    const early = station('a', { sessions: [{ ...session, drawA: 6, drawAAtMs: pausedAt - 1 }] });
    expect(pauseVerdict(p, held, early, early.sessions![0]!, 0)).toBeNull();
  });
});

describe('R7 an EVSE default with no bound', () => {
  it('names a station with an unbound EVSE default in the breach whether or not it is reserved', () => {
    const s = station('a', { hasActiveSession: false, sessions: [] });
    const entries = new Map<string, AppliedAllocation>([
      [
        'a',
        {
          stationId: 'A',
          stationDbId: 'a',
          allocatedKw: 0,
          method: 'evse_defaults',
          limit: { state: 'unknown', mightKw: null },
          evseDefaults: [
            {
              evseNumber: 1,
              unitId: null,
              kind: 'ac',
              limitA: 0,
              limitKw: 0,
              rateUnit: 'A',
              stackLevel: 0,
              ratingKw: 3.68,
              reason: 'station_share',
              limit: { state: 'refused', mightKw: null },
            },
            {
              evseNumber: 2,
              unitId: null,
              kind: 'ac',
              limitA: 0,
              limitKw: 0,
              rateUnit: 'A',
              stackLevel: 0,
              ratingKw: 3.68,
              reason: 'station_share',
              limit: { state: 'accepted', commandId: 'd', sentKw: 0, mightKw: 0 },
            },
          ],
        } as unknown as AppliedAllocation,
      ],
    ]);
    const found = breachInputs([s], entries, new Map(), new Set(), {
      nowMs: NOW,
      storedLimits: new Map(),
    });
    expect(found.reasons.get('a')).toBe('no_answer');
    expect([...(found.partlyUnbound.get('a')?.unbound ?? [])]).toEqual([1]);
    expect(found.unboundKw.get('a')).toBeCloseTo(3.68, 6);
  });
});

describe('R9 window', () => {
  it('allows a breach first read by a cycle until the end of the next cycle', () => {
    expect(breachWindowOpen(2, 2)).toBe(true);
    expect(breachWindowOpen(2, 3)).toBe(true);
    expect(breachWindowOpen(2, 4)).toBe(false);
  });
});

describe('raises beside a car that may not follow its cut default (R6, R8, review M2)', () => {
  const nodeBase = {
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    phases: 1,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    safetyMarginKw: 0,
    children: [],
  };
  const circuit = (id: string, kw: number, stations: StationPowerInfo[]): HierarchyNode => ({
    ...nodeBase,
    type: 'circuit',
    id,
    name: id,
    maxContinuousKw: kw,
    stations,
  });
  // The eM4 on circuit A, the other station on circuit B, both under one panel.
  const roots = (panelKw: number): HierarchyNode[] => [
    {
      ...nodeBase,
      type: 'panel',
      id: 'pnl',
      name: 'pnl',
      maxContinuousKw: panelKw,
      stations: [],
      children: [
        circuit('a', 20, [station('em4', { circuitId: 'a' })]),
        circuit('b', 20, [station('other', { circuitId: 'b' })]),
      ],
    },
  ];
  const allocations = [
    { stationId: 'EM4', stationDbId: 'em4', allocatedKw: 10, currentDrawKw: 0 },
    { stationId: 'OTHER', stationDbId: 'other', allocatedKw: 10, currentDrawKw: 0 },
  ];

  it('holds the station whose defaults count above its allocation, not one with room beside it', () => {
    const held = raisesHeldBesideUnfollowed(
      roots(40),
      'equal_share',
      new Map(),
      allocations,
      new Map([['em4', { kw: 16, raises: true }]]),
    );
    expect([...held]).toEqual(['em4']);
  });

  it('holds a station that shares a node without room for what the eM4 counts', () => {
    const held = raisesHeldBesideUnfollowed(
      roots(22),
      'equal_share',
      new Map(),
      allocations,
      new Map([['em4', { kw: 16, raises: true }]]),
    );
    expect([...held].sort()).toEqual(['em4', 'other']);
  });

  it('holds nothing while every default counts at what it sent; a null bound counts at the maximum', () => {
    expect(
      raisesHeldBesideUnfollowed(roots(22), 'equal_share', new Map(), allocations, new Map()).size,
    ).toBe(0);
    const unbound = new Map([['em4', { kw: null, raises: true }]]);
    // The eM4 at its 22 kW maximum leaves 18 kW of the 40 kW panel: 'other' keeps its 10 kW.
    expect([
      ...raisesHeldBesideUnfollowed(roots(40), 'equal_share', new Map(), allocations, unbound),
    ]).toEqual(['em4']);
    expect(
      [
        ...raisesHeldBesideUnfollowed(roots(30), 'equal_share', new Map(), allocations, unbound),
      ].sort(),
    ).toEqual(['em4', 'other']);
  });

  it('weighs a station that raises nothing on the others, and holds every raise for an unknown maximum', () => {
    // The eM4 raises nothing: its own raises are not in question, its excess still counts.
    const held = raisesHeldBesideUnfollowed(
      roots(22),
      'equal_share',
      new Map(),
      allocations,
      new Map([['em4', { kw: 16, raises: false }]]),
    );
    expect([...held]).toEqual(['other']);
    // Compared with what each station is sent, not a plain share: 'other' sent 12 kW on a
    // 40 kW panel keeps it beside 16 kW; sent 25 kW it does not.
    const sent = (kw: number) => [allocations[0]!, { ...allocations[1]!, allocatedKw: kw }];
    const count = new Map([['em4', { kw: 16, raises: false }]]);
    const roomy = (): HierarchyNode[] => {
      const r = roots(40);
      for (const c of r[0]!.children) c.maxContinuousKw = 30;
      return r;
    };
    expect(
      raisesHeldBesideUnfollowed(roomy(), 'equal_share', new Map(), sent(12), count).size,
    ).toBe(0);
    expect([
      ...raisesHeldBesideUnfollowed(roomy(), 'equal_share', new Map(), sent(25), count),
    ]).toEqual(['other']);
    const unknown = (): HierarchyNode[] => {
      const r = roots(40);
      r[0]!.children[0]!.stations = [station('em4', { circuitId: 'a', maxPowerKw: 0 })];
      return r;
    };
    expect(
      [
        ...raisesHeldBesideUnfollowed(
          unknown(),
          'equal_share',
          new Map(),
          allocations,
          new Map([['em4', { kw: null, raises: false }]]),
        ),
      ].sort(),
    ).toEqual(['em4', 'other']);
  });

  it('does not hold the eM4 itself once its defaults fit its allocation', () => {
    const held = raisesHeldBesideUnfollowed(
      roots(40),
      'equal_share',
      new Map(),
      allocations,
      new Map([['em4', { kw: 10, raises: true }]]),
    );
    expect(held.size).toBe(0);
  });
});

describe('R3 a reserved Whole-Station Limit station whose floors pass its retry room', () => {
  // Three 6 A floors on one 230 V phase are 4.14 kW, two are 2.76 kW.
  interface Site {
    circuitKw: number;
    reserved: Map<string, number>;
    committed: Map<string, number>;
    might: Map<string, number>;
  }
  const node = {
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    phases: 1,
    breakerRatingAmps: 500,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    safetyMarginKw: 0,
  };
  const circuit = (kw: number): HierarchyNode => ({
    ...node,
    type: 'circuit',
    id: 'c1',
    name: 'c1',
    maxContinuousKw: kw,
    children: [],
    stations: [
      station('ws', {
        sessions: [
          session('ws-1', '2026-11-27T08:00:00Z'),
          session('ws-2', '2026-11-27T09:00:00Z'),
          session('ws-3', '2026-11-27T10:00:00Z'),
        ],
      }),
      // First in the pause order, on the same circuit, with room of its own.
      station('other', { loadPriority: 1, sessions: [session('o-1', '2026-11-27T11:00:00Z')] }),
    ],
  });
  const roots = (kw: number): HierarchyNode[] => [
    {
      ...node,
      type: 'panel',
      id: 'p1',
      name: 'p1',
      maxContinuousKw: 100,
      stations: [],
      children: [circuit(kw)],
    },
  ];
  const circuitOf = (tree: HierarchyNode[]): HierarchyNode | undefined => tree[0]?.children[0];
  const fitted = (site: Site, atZero: ReadonlySet<string>) => {
    const tree = withoutPausedSessions(roots(site.circuitKw), atZero);
    const allocations = computeHierarchicalAllocation(tree, 'equal_share', site.reserved);
    const view = {
      tree,
      stations: circuitOf(tree)?.stations ?? [],
      allocations,
      allowances: [],
      reservedKw: site.reserved,
      strategy: 'equal_share' as const,
      boxedKw: (a: { allocatedKw: number }) => a.allocatedKw,
      floorsFitBoxes: () => true,
      shortBoxes: () => new Map<string, number>(),
    };
    return {
      tree,
      allocations,
      short: {
        capacity: shortfalls({ ...view, roomAtReservation: false }),
        send: shortfalls({
          ...view,
          roomAtReservation: true,
          committedKw: site.committed,
          retryBoundKw: site.might,
        }),
      },
    };
  };
  const expectOnlyLastWaits = async (site: Site): Promise<void> => {
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations: circuit(site.circuitKw).stations,
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith: async (atZero) => Promise.resolve(fitted(site, atZero).short),
      inForce: (id) => !site.reserved.has(id),
      rootOf: () => 'c1',
    });
    expect([...decision.paused]).toEqual([]);
    expect([...decision.waiting]).toEqual(['ws-3']);
    expect([...decision.records.values()].flat()).toEqual([]);
    // The retry carries the two floors left, never 0 for all three.
    const { tree, allocations } = fitted(site, decision.waiting);
    const retry = reservedStationLimitsKw(
      tree,
      'equal_share',
      site.reserved,
      allocations,
      ['ws'],
      site.committed,
      site.might,
    );
    const two = circuitOf(tree)?.stations.find((s) => s.id === 'ws');
    expect(two?.sessions?.map((s) => s.sessionId)).toEqual(['ws-1', 'ws-2']);
    expect(retry.get('ws')).toBeGreaterThanOrEqual(sessionFloorsKw(two as StationPowerInfo) - 1e-9);
  };

  it('fits the stack level 1 bound: two sessions keep their floors, only the last one waits', async () => {
    await expectOnlyLastWaits({
      circuitKw: 100,
      reserved: new Map([['ws', 22]]),
      committed: new Map(),
      might: new Map([['ws', 3.5]]),
    });
  });

  it('fits the room left beside what another station might enforce: only the last one waits', async () => {
    // The other station is allocated 5.8 kW but might still enforce 7 kW: 3 kW are left.
    await expectOnlyLastWaits({
      circuitKw: 10,
      reserved: new Map([['ws', 4.2]]),
      committed: new Map([['other', 7]]),
      might: new Map(),
    });
  });
});

describe('R3 the two pause views and the in-force rule live in the rules (review L3)', () => {
  it('counts unbound EVSE ratings in the boxes only in the send view', () => {
    const calls: boolean[] = [];
    pauseShortfalls({
      tree: [],
      stations: [station('s1')],
      allocations: [],
      allowances: [],
      reservedKw: new Map(),
      strategy: 'equal_share',
      boxedKw: (a) => a.allocatedKw,
      floorsFitBoxes: () => true,
      boxesShort: (_s, countUnbound) => {
        calls.push(countUnbound);
        return new Map(countUnbound ? [['u1', 6]] : []);
      },
      committedKw: new Map(),
      retryBoundKw: new Map(),
    });
    expect(calls).toEqual([false, true]);
  });

  it('names a box short in the send view only, so a session waits there and none pauses', () => {
    const views = pauseShortfalls({
      tree: [],
      stations: [station('s1')],
      allocations: [],
      allowances: [],
      reservedKw: new Map(),
      strategy: 'equal_share',
      boxedKw: (a) => a.allocatedKw,
      floorsFitBoxes: () => true,
      boxesShort: (_s, countUnbound) => new Map(countUnbound ? [['u1', 6]] : []),
      committedKw: new Map(),
      retryBoundKw: new Map(),
    });
    expect(views.capacity).toEqual([]);
    // A unit box binds its own station alone.
    expect(views.send).toEqual([
      { stationDbId: 's1', unitId: 'u1', shortKw: 6, node: { id: 's1', stationIds: ['s1'] } },
    ]);
  });

  it('holds a new pause only when the station is not reserved and every limit is in force', () => {
    expect(pauseHeldInForce(false, true)).toBe(true);
    expect(pauseHeldInForce(true, true)).toBe(false);
    expect(pauseHeldInForce(false, false)).toBe(false);
  });
});

describe('LM-L1 a session the depot plan holds at 0 kW gets the R4 follow check', () => {
  const zeroAt = NOW - 60_000;
  const a = (extra: Partial<EvseSessionInfo> = {}) =>
    station('a', {
      sessions: [
        session('a-1', '2026-11-27T08:00:00Z', extra),
        session('a-2', '2026-11-27T08:10:00Z', { evseNumber: 2 }),
      ],
    });
  // The station limit carries a-2 only (its share 1.38 kW), accepted after the plan zero.
  const entry: AppliedAllocation = {
    stationId: 'A',
    stationDbId: 'a',
    allocatedKw: 1.38,
    limit: {
      state: 'accepted',
      commandId: 'c',
      mightKw: null,
      sentKw: 1.38,
      acceptedAtMs: zeroAt + 1_000,
    },
  };
  const judged = (st: StationPowerInfo, previous: AppliedPause[], nowMs = NOW) => {
    const records = withPlanZeroRecords(new Map(), [st], new Set(['a-1']), previous, nowMs);
    const pauses = withPauseVerdicts(
      records,
      new Map([['a', entry]]),
      new Map([['a', st]]),
      new Map([['a', 1.38]]),
    );
    return {
      pauses,
      ends: chooseSessionEnds(pauses, new Map([['a', entry]]), new Map([['a', st]]), nowMs),
    };
  };

  it('LM-L1 ignored: ends a plan-zero car that still draws after its 0 is in force', () => {
    const { pauses, ends } = judged(a({ drawA: 6, drawAAtMs: zeroAt + 2_000 }), [
      pause('a-1', zeroAt, { held: false, plan: true }),
    ]);
    expect(pauses.get('a')).toEqual([
      {
        sessionId: 'a-1',
        pausedAtMs: zeroAt,
        rootSessionIds: [],
        held: false,
        plan: true,
        verdict: 'ignored',
      },
    ]);
    expect(ends.map((e) => e.sessionId)).toEqual(['a-1']);
  });

  it('LM-L1 follows: records a new plan zero, keeps a follower, and judges no reading before the 0', () => {
    const fresh = judged(a(), []);
    expect(fresh.pauses.get('a')).toEqual([
      { sessionId: 'a-1', pausedAtMs: NOW, rootSessionIds: [], held: false, plan: true },
    ]);
    expect(fresh.ends).toEqual([]);
    const early = judged(a({ drawA: 6, drawAAtMs: zeroAt + 500 }), [
      pause('a-1', zeroAt, { held: false, plan: true }),
    ]);
    expect(early.pauses.get('a')?.[0]?.verdict).toBeUndefined();
    expect(early.ends).toEqual([]);
    const follows = judged(a({ drawA: 0.5, drawAAtMs: zeroAt + 2_000 }), [
      pause('a-1', zeroAt, { held: false, plan: true }),
    ]);
    expect(follows.pauses.get('a')?.[0]?.verdict).toBe('followed');
    expect(follows.ends).toEqual([]);
  });

  it('LM-L1 a plan record is no R3 pause, an R3 pause of the same session wins', () => {
    const plan = pause('a-1', zeroAt, { held: false, plan: true });
    const r3 = pause('a-2', zeroAt);
    expect(pausesForDecision([plan, r3])).toEqual([r3]);
    const records = withPlanZeroRecords(
      new Map([['a', [pause('a-1', zeroAt - 5_000)]]]),
      [a()],
      new Set(['a-1']),
      [plan],
      NOW,
    );
    expect(records.get('a')).toEqual([pause('a-1', zeroAt - 5_000)]);
    // The plan gives the car power again: its record goes.
    expect(withPlanZeroRecords(new Map(), [a()], new Set(), [plan], NOW).size).toBe(0);
  });

  it('LM-L1 ignored stays: the car stays at 0 A while it is ended, whatever the plan gives', async () => {
    const ignored = pause('a-1', zeroAt, { held: false, plan: true, verdict: 'ignored' });
    expect(pausesForDecision([ignored])).toEqual([ignored]);
    const decision = await decidePauses({
      stations: [a()],
      limitCheckHeld: new Set(),
      pauses: pausesForDecision([ignored]),
      nowMs: NOW + 60 * 60_000,
      shortWith: () => Promise.resolve({ capacity: [], send: [] }),
      strategy: 'equal_share',
      inForce: () => true,
      rootOf: () => 'root',
    });
    expect([...decision.paused]).toEqual(['a-1']);
    expect(decision.records.get('a')).toEqual([ignored]);
  });
});

describe('LM-L2 the reservations the depot plan compares capacity on count no live draw', () => {
  it('keeps each reserved station at its bound, never at a higher draw', () => {
    const lost = (id: string, sentKw: number): AppliedAllocation => ({
      stationId: id.toUpperCase(),
      stationDbId: id,
      allocatedKw: sentKw,
      limit: { state: 'lost', commandId: `c-${id}`, sentKw, mightKw: sentKw },
    });
    // a draws 9 kW above its lost 5 kW limit; b's stop was refused and it draws 30 kW.
    const a = station('a', { currentDrawKw: 9 });
    const b = station('b', { currentDrawKw: 30 });
    const previous = [
      lost('a', 5),
      {
        ...lost('b', 4),
        sessionStops: [
          {
            sessionId: 'b-1',
            transactionId: 'tx-b-1',
            commandId: 's1',
            sentAtMs: NOW - 5_000,
            reply: 'rejected' as const,
          },
        ],
      },
    ];
    const entries = new Map(previous.map((e) => [e.stationDbId, e]));
    const bounds = reservationBoundsKw([a, b], previous, entries, {
      nowMs: NOW,
      storedLimits: new Map(),
    });
    expect(bounds.get('a')).toBeCloseTo(5, 6);
    expect(bounds.get('b')).toBeCloseTo(22, 6);
  });
});
