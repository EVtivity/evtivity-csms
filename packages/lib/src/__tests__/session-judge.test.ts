// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  capacityWh,
  isPlugUnknown,
  judgeRegister,
  judgeStart,
  judgeTime,
  plugLimitW,
  registerEnergyWh,
  sessionRun,
  takeBegin,
  unconfirmedFallWh,
  endsBelowEnergy,
  watchQueue,
  wrongTime,
} from '../session-judge.js';
import type { Arrival, ClockState, QueueWatch, RegisterState } from '../session-judge.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
/** Noon; every time below is in ms from it. */
const NOON = Date.parse('2026-12-23T12:00:00Z');
const d = (ms: number): Date => new Date(NOON + ms);
const rel = (at: Date): number => at.getTime() - NOON;

const live = (receivedMs: number): Arrival => ({
  receivedAt: d(receivedMs),
  queued: false,
  floorAt: d(receivedMs - HOUR),
});
const queued = (receivedMs: number, floorMs: number): Arrival => ({
  receivedAt: d(receivedMs),
  queued: true,
  floorAt: d(floorMs),
});

/** A session's messages as [station time, arrival]: start, length and mark. */
function run(messages: [number, Arrival][]) {
  const [first, ...later] = messages;
  let clock: ClockState = judgeStart(d(first![0]), first![1]);
  let doubt = false;
  let at = clock.startedAt;
  for (const [i, [stationMs, arrival]] of later.entries()) {
    const judged = judgeTime(clock, d(stationMs), arrival, i === later.length - 1);
    ({ clock, at } = judged);
    doubt ||= judged.doubt;
  }
  const start = rel(clock.startedAt);
  return { start, minutes: (rel(at) - start) / MIN, doubt };
}

describe('session time', () => {
  it('a good session, live: the station times count as they are', () => {
    expect(
      run([
        [0, live(1000)],
        [30 * MIN, live(30 * MIN + 1000)],
        [60 * MIN, live(60 * MIN + 1000)],
      ]),
    ).toEqual({ start: 0, minutes: 60, doubt: false });
  });

  it('sent days later from the queue, or started offline and ended live', () => {
    expect(
      run([
        [0, queued(3 * DAY, -HOUR)],
        [2 * HOUR, queued(3 * DAY + 1000, -HOUR)],
      ]),
    ).toEqual({ start: 0, minutes: 120, doubt: false });
    expect(
      run([
        [0, queued(3 * DAY, -HOUR)],
        [4 * DAY, live(4 * DAY + 1000)],
      ]),
    ).toEqual({ start: 0, minutes: (4 * DAY) / MIN, doubt: false });
  });

  it.each([
    ['never set', -6 * YEAR],
    ['behind', -8 * HOUR],
    ['ahead', 9 * HOUR],
  ])('a clock that is %s all the time, live: the real length, not marked', (_name, wrong) => {
    expect(
      run([
        [wrong, live(0)],
        [wrong + 30 * MIN, live(30 * MIN)],
        [wrong + 90 * MIN, live(90 * MIN)],
      ]),
    ).toEqual({ start: 0, minutes: 90, doubt: false });
  });

  it('a start believed from a wrong clock moves to its arrival when a live message shows it', () => {
    // From the queue as far as anyone knows, then live and as far behind as before.
    const messages: [number, Arrival][] = [
      [-5 * HOUR, queued(0, -DAY)],
      [-5 * HOUR + 5 * MIN, queued(5 * MIN, -DAY)],
      [-5 * HOUR + 15 * MIN, live(15 * MIN)],
    ];
    expect(run(messages)).toEqual({ start: 0, minutes: 15, doubt: false });
    // Its clock is set right, forward by an hour or back: the arrivals count.
    for (const later of [0, -4 * HOUR, -9 * HOUR]) {
      expect(run([...messages, [later + 60 * MIN, live(60 * MIN)]]), String(later)).toMatchObject({
        start: 0,
        minutes: 60,
        doubt: true,
      });
    }
  });

  it('a replaced start is known once a live message shows the same clock', () => {
    const start = judgeStart(d(-6 * YEAR), queued(0, -DAY));
    const same = judgeTime(start, d(-6 * YEAR + 15 * MIN), live(15 * MIN));
    expect(same.clock).toMatchObject({ startedAt: d(0), floorAt: null });
    // Set right since: the session may have run before the start arrived.
    const right = judgeTime(start, d(15 * MIN), live(15 * MIN));
    expect(right.clock).toMatchObject({ startedAt: d(0), floorAt: d(-DAY) });
  });

  it('a message that arrives late on a working connection counts at its own time', () => {
    const start: [number, Arrival][] = [
      [0, live(1000)],
      [20 * MIN, live(20 * MIN)],
    ];
    expect(run([...start, [60 * MIN, live(6 * HOUR)]])).toEqual({
      start: 0,
      minutes: 60,
      doubt: false,
    });
    // Older than the last good time it cannot be right: the clock was set back.
    expect(run([...start, [5 * MIN, live(6 * HOUR)]])).toEqual({
      start: 0,
      minutes: 360,
      doubt: true,
    });
    // The clock of a replaced start, sent late too: still where the start was replaced to.
    expect(
      run([
        [-5 * HOUR, live(0)],
        [-5 * HOUR + 60 * MIN, live(6 * HOUR)],
      ]),
    ).toEqual({ start: 0, minutes: 60, doubt: false });
  });

  it('a late start with a right clock never moves', () => {
    expect(
      run([
        [-5 * HOUR, queued(0, -DAY)],
        [15 * MIN, live(15 * MIN)],
        [-40 * MIN, live(20 * MIN)],
        [60 * MIN, live(60 * MIN)],
      ]),
    ).toEqual({ start: -5 * HOUR, minutes: 360, doubt: true });
  });

  it('a wrong clock that is not the one of the start says nothing about the start', () => {
    const start: [number, Arrival] = [-5 * HOUR, queued(0, -DAY)];
    // Off by another distance, or by the same one only after the clock was right.
    expect(run([start, [15 * MIN - 2 * HOUR, live(15 * MIN)]])).toMatchObject({
      start: -5 * HOUR,
    });
    expect(run([start, [15 * MIN, live(15 * MIN)], [60 * MIN - 5 * HOUR, live(60 * MIN)]])).toEqual(
      { start: -5 * HOUR, minutes: 360, doubt: true },
    );
  });

  it('no clock for the whole session, from the queue: the real length, not marked', () => {
    const y = -6 * YEAR;
    expect(
      run([
        [y, queued(0, -5 * HOUR)],
        [y + HOUR, queued(1000, -5 * HOUR)],
        [y + 2 * HOUR, queued(2000, -5 * HOUR)],
      ]),
    ).toEqual({ start: 2000 - 2 * HOUR, minutes: 120, doubt: false });
    // Not below what the start can have waited.
    expect(
      run([
        [y, queued(0, -HOUR)],
        [y + 9 * HOUR, queued(1000, -HOUR)],
      ]),
    ).toMatchObject({ start: 0, doubt: true });
  });

  it('the clock was set after the start: from the arrival of the start, marked', () => {
    expect(
      run([
        [-6 * YEAR, live(0)],
        [30 * MIN, live(30 * MIN)],
      ]),
    ).toEqual({ start: 0, minutes: 30, doubt: true });
    // From the queue: no later than the first right time.
    expect(
      run([
        [-6 * YEAR, queued(0, -5 * HOUR)],
        [-3 * HOUR, queued(1000, -5 * HOUR)],
        [-2 * HOUR, queued(2000, -5 * HOUR)],
      ]),
    ).toEqual({ start: -3 * HOUR, minutes: 60, doubt: true });
  });

  it('a start that cannot be true is replaced by its arrival', () => {
    expect(judgeStart(d(-2 * DAY), queued(0, -DAY)).startedAt).toEqual(d(0));
    expect(judgeStart(d(-2 * HOUR), live(0)).startedAt).toEqual(d(0));
    expect(judgeStart(d(HOUR), live(0)).startedAt).toEqual(d(0));
    expect(judgeStart(d(-2 * HOUR), queued(0, -DAY))).toMatchObject({
      startedAt: d(-2 * HOUR),
      offsetMs: 0,
      floorAt: null,
    });
    expect(judgeStart(d(-2 * DAY), queued(0, -DAY)).floorAt).toEqual(d(-DAY));
  });

  it('a start behind its arrival is told by the message that settles it', () => {
    const settle = (startMs: number, start: Arrival, later: [number, Arrival][]) => {
      let clock = judgeStart(d(startMs), start);
      let late: Date | null = null;
      for (const [ms, arrival] of later) {
        const judged = judgeTime(clock, d(ms), arrival);
        ({ clock } = judged);
        late ??= judged.lateStartAt;
      }
      return late;
    };
    const right: [number, Arrival] = [5 * MIN, live(5 * MIN)];
    const start = queued(0, -DAY);
    // Behind, then right.
    expect(settle(-50 * MIN, start, [right])).toEqual(d(0));
    // The clock went on evenly for a while, or a queue after it was set right.
    expect(settle(-50 * MIN, start, [[-49 * MIN, queued(MIN, -DAY)], right])).toEqual(d(0));
    const outage: [number, Arrival] = [20 * MIN, queued(50 * MIN, -DAY)];
    expect(settle(-50 * MIN, start, [outage, [60 * MIN, live(60 * MIN)]])).toEqual(d(0));
    // It says that it waited, a queue came with it, it was in time, or its clock runs evenly.
    expect(settle(-50 * MIN, { ...start, waited: true }, [right])).toBeNull();
    expect(settle(-50 * MIN, start, [[-20 * MIN, queued(1000, -DAY)], right])).toBeNull();
    expect(settle(-9 * MIN, start, [right])).toBeNull();
    expect(settle(-50 * MIN, start, [[-35 * MIN, live(15 * MIN)]])).toBeNull();
  });

  it('a queued time that cannot be true stays at the last one, an end at the arrival', () => {
    const clock = { ...judgeStart(d(0), queued(DAY, -HOUR)), judgedAt: d(3 * HOUR) };
    expect(judgeTime(clock, d(-2 * HOUR), queued(DAY, -HOUR))).toMatchObject({
      at: d(3 * HOUR),
      doubt: true,
    });
    const ahead = judgeTime(clock, d(2 * DAY), queued(DAY, -HOUR));
    expect(ahead).toMatchObject({ at: d(3 * HOUR), doubt: true, clock });
    // The next right one is newer.
    expect(judgeTime(ahead.clock, d(4 * HOUR), queued(DAY, -HOUR))).toMatchObject({
      at: d(4 * HOUR),
      doubt: false,
    });
    expect(judgeTime(clock, d(2 * DAY), queued(DAY, -HOUR), true).at).toEqual(d(DAY));
    // An older one is only older.
    const older = judgeTime(clock, d(HOUR), queued(DAY, -HOUR));
    // Taken hours before the start arrived: the start waited too, and never moves.
    const settled = { ...clock, startReceivedAt: null };
    expect(older).toMatchObject({ at: d(HOUR), doubt: false, clock: settled });
  });

  it('a session from before the update never moves its start', () => {
    const clock: ClockState = {
      startedAt: d(0),
      floorAt: null,
      liveStartAt: null,
      startReceivedAt: null,
      offsetMs: 0,
      judgedAt: d(0),
    };
    for (const arrival of [live(HOUR), queued(HOUR, -DAY)]) {
      expect(judgeTime(clock, d(DAY), arrival, true)).toMatchObject({ at: d(HOUR), movedMs: 0 });
    }
  });

  it('no time lies before the start', () => {
    for (const arrival of [live(MIN), live(HOUR)]) {
      const judged = judgeTime(judgeStart(d(0), live(500)), d(-5 * MIN), arrival);
      expect(judged).toMatchObject({ at: d(0), doubt: false });
    }
  });
});

const NEW: RegisterState = {
  startWh: null,
  offsetWh: 0,
  lastWh: null,
  lastAt: null,
  prevWh: null,
  prevOffsetWh: 0,
};

/** Readings as [minute, Wh], then the stop: the energy, the kinds and the wrong values. */
function meter(
  startWh: number | null,
  readings: [number, number][],
  stop: [number, number] | null,
  limitW = plugLimitW(['Type2'], 22_000),
  final = true,
) {
  let register: RegisterState = { ...NEW, startWh };
  const kinds: string[] = [];
  const wrong: number[] = [];
  const take = ([minute, registerWh]: [number, number], last = false): void => {
    const most = capacityWh(limitW, minute * MIN);
    const sample = { registerWh, at: d(minute * MIN) };
    const judged = judgeRegister(register, sample, most, last, final);
    ({ register } = judged);
    if (!last) kinds.push(judged.kind);
    if (judged.wrongWh != null) wrong.push(judged.wrongWh);
  };
  for (const reading of readings) take(reading);
  if (stop != null) take(stop, true);
  const fallen = unconfirmedFallWh(register);
  if (fallen != null) wrong.push(fallen);
  return { energy: registerEnergyWh(register), kinds, wrong, above: endsBelowEnergy(register) };
}

describe('the time a doubt names', () => {
  const clock = judgeStart(d(-6 * YEAR), live(0));

  it('is the start in another year, not the right time that contradicts it', () => {
    expect(judgeTime(clock, d(5 * MIN), live(5 * MIN)).doubt).toBe(true);
    expect(rel(wrongTime(clock, d(5 * MIN), d(5 * MIN)))).toBe(-6 * YEAR);
  });

  it('is the time of the message when that one cannot be true', () => {
    expect(rel(wrongTime(clock, d(3 * YEAR), d(5 * MIN)))).toBe(3 * YEAR);
    const right = judgeStart(d(0), live(0));
    expect(rel(wrongTime(right, d(-YEAR), d(5 * MIN)))).toBe(-YEAR);
    expect(rel(wrongTime(right, d(5 * MIN), d(5 * MIN)))).toBe(5 * MIN);
  });
});

describe('session energy', () => {
  const good: [number, number][] = [
    [10, 5_003_000],
    [20, 5_006_000],
  ];

  it('a good session is stop minus start', () => {
    expect(meter(5_000_000, good, [30, 5_009_000])).toEqual({
      energy: 9_000,
      kinds: ['advance', 'advance'],
      wrong: [],
      above: false,
    });
    expect(meter(100, [], [60, 11_100])).toMatchObject({ energy: 11_000, wrong: [] });
  });

  it('the first reading is the start, unless the begin is named, then or later', () => {
    const readings: [number, number][] = [
      [0, 5_000.4],
      [10, 7_000],
    ];
    expect(meter(null, readings, [20, 9_000])).toMatchObject({
      energy: 4_000,
      kinds: ['first', 'advance'],
    });
    const first = judgeRegister(NEW, { registerWh: 9_000, at: d(0) }, 1000).register;
    expect(registerEnergyWh(takeBegin(first, 1_000.4, 20_000))).toBe(8_000);
    // Not more than the connector can have delivered, and not for rounding.
    expect(takeBegin(first, 0, 5_000)).toBe(first);
    expect(takeBegin(first, 8_500, 20_000)).toBe(first);
    expect(takeBegin(NEW, 1_000.4, 0).startWh).toBe(1_000);
  });

  it.each([
    ['zero', 0],
    ['far too high', 4_294_967_295],
    ['a little too high', 5_014_000],
    ['the reading of another meter', 1_234_567],
  ])('one wrong reading, %s, is taken back by the next one', (_name, wrong) => {
    const result = meter(5_000_000, [good[0]!, [20, wrong], [30, 5_009_000]], [40, 5_011_000]);
    expect(result).toMatchObject({ energy: 11_000 });
    expect(result.wrong).toContain(wrong);
  });

  it.each([
    ['zero', 0],
    ['too high', 5_106_000],
  ])('the same wrong reading several times, %s, is taken back by the next one', (_name, wrong) => {
    const repeated = [20, 21, 25].map((m): [number, number] => [m, wrong]);
    const result = meter(5_000_000, [good[0]!, ...repeated, [30, 5_009_000]], [40, 5_011_000]);
    expect(result).toMatchObject({ energy: 11_000 });
    expect(new Set(result.wrong)).toEqual(new Set([wrong]));
  });

  it('more energy than from the start to the stop is not explained: marked', () => {
    // Two different wrong readings: nothing proves which one is right.
    const readings: [number, number][] = [
      good[0]!,
      [20, 5_040_000],
      [21, 5_040_500],
      [30, 5_006_000],
    ];
    expect(meter(5_000_000, readings, [40, 5_009_000]).above).toBe(true);
    expect(meter(5_000_000, good, [40, 5_009_000]).above).toBe(false);
    // A replaced meter ends below the start: that explains it.
    expect(meter(5_000_000, [good[0]!, [20, 100]], [40, 6_100]).above).toBe(false);
  });

  it('a wrong stop: a fall and more than the connector can give do not count', () => {
    for (const wrong of [0, 90_000_000]) {
      expect(meter(5_000_000, good, [30, wrong])).toMatchObject({ energy: 6_000, wrong: [wrong] });
    }
    // Nothing says that this one is wrong.
    expect(meter(5_000_000, good, [30, 5_029_000])).toMatchObject({ energy: 29_000, wrong: [] });
  });

  it('a meter replaced or reset counts before and after, not marked', () => {
    expect(meter(5_000_000, [good[0]!, [20, 100], [30, 3_100]], [40, 6_100])).toEqual({
      energy: 9_000,
      kinds: ['advance', 'jump', 'advance'],
      wrong: [],
      above: false,
    });
    expect(meter(5_000_000, [good[0]!, [20, 100]], [40, 6_100])).toMatchObject({ energy: 9_000 });
  });

  it('a new meter that starts higher counts from there and is marked', () => {
    const readings: [number, number][] = [
      [10, 4_000],
      [20, 8_000_000],
      [30, 8_003_000],
    ];
    expect(meter(1_000, readings, [40, 8_006_000])).toMatchObject({
      energy: 9_000,
      wrong: [8_000_000],
    });
  });

  it('readings from 0 beside a lifetime start and stop: the stop counts', () => {
    const readings: [number, number][] = [
      [10, 200],
      [20, 3_000],
      [30, 6_000],
    ];
    expect(meter(5_000_000, readings, [40, 5_010_000])).toMatchObject({
      energy: 10_000,
      wrong: [],
    });
    // Unless it says less than the readings.
    expect(meter(5_000_000, readings, [40, 5_004_000])).toMatchObject({ energy: 5_800 });
  });

  it('a refusal that was not final is forgiven at the stop', () => {
    const readings: [number, number][] = [
      [1, 100_000],
      [30, 110_000],
    ];
    expect(meter(0, readings, [60, 120_000], undefined, false)).toMatchObject({ energy: 120_000 });
    // Stops are whole numbers, readings may have decimals.
    const decimals: [number, number][] = [
      [1, 100_000],
      [59, 120_000.4],
    ];
    expect(meter(0, decimals, [60, 120_000]).energy).toBeCloseTo(20_000, 0);
    // More than 1 kWh lower: the last reading was wrong.
    expect(meter(0, decimals, [60, 118_000]).energy).toBe(18_000);
  });

  it('a final refusal stays when the stop goes on from the readings', () => {
    const readings: [number, number][] = [
      [1, 100_000],
      [30, 110_000],
    ];
    expect(meter(0, readings, [60, 120_000])).toMatchObject({ energy: 20_000, wrong: [100_000] });
    // The stop of the counter of the start: the readings came from another one.
    expect(meter(0, readings, [60, 21_000])).toMatchObject({ energy: 21_000 });
  });

  it('registers in whole kWh beside Wh prove nothing wrong', () => {
    const readings: [number, number][] = [
      [1, 5_000_000],
      [10, 5_003_000],
      [20, 5_006_900],
      [21, 5_006_000],
      [30, 5_009_900],
    ];
    expect(meter(5_000_900, readings, [30, 5_009_000])).toMatchObject({ energy: 9_000, wrong: [] });
  });

  it('an older sample and a repeated one change nothing', () => {
    const readings: [number, number][] = [
      [10, 3_000],
      [5, 1_500],
      [5, 9_000],
      [10, 3_000],
    ];
    expect(meter(0, readings, [20, 5_000])).toEqual({
      energy: 5_000,
      kinds: ['advance', 'stale', 'stale', 'stale'],
      wrong: [],
      above: false,
    });
  });

  /** 20 min, a reading each minute: `peak` kW for 6 min, then `after` kW. */
  const curve = (peak: number, after: number): [number, number][] =>
    Array.from({ length: 20 }, (_, i) => [
      i + 1,
      Math.round(((Math.min(i + 1, 6) * peak + Math.max(0, i - 5) * after) * 1000) / 60),
    ]);
  /** An hour, a reading each minute, a register that moves each `step` min by `wh`. */
  const steps = (step: number, wh: number): [number, number][] =>
    Array.from({ length: 60 }, (_, i) => [i + 1, Math.floor((i + 1) / step) * wh]);
  it.each([
    ['CCS 570 kW for 6 min, then 100', curve(570, 100), 'CCS2', 80_333],
    ['CCS 700 kW for 6 min, then 100', curve(700, 100), 'CCS2', 93_333],
    ['an unknown plug, 1500 kW', curve(1500, 1500), 'Unknown', 500_000],
    ['AC 55 kW', curve(55, 55), 'Type2', 18_333],
    [
      '7 kWh within 6 s, then on',
      [
        [10, 1000],
        [10.1, 8000],
        [20, 15_000],
      ],
      'Type2',
      15_000,
    ],
    ['a register that moves each 15 min', steps(15, 5500), 'Type2', 22_000],
    ['150 kW, a register that moves each 5 min', steps(5, 12_500), 'CCS2', 150_000],
    ['21.6 kW, a register that moves each 5 min', steps(5, 1800), 'Type2', 21_600],
  ] as [string, [number, number][], string, number][])(
    'honest: %s',
    (_name, readings, plug, energy) => {
      const result = meter(0, readings.slice(0, -1), readings.at(-1)!, plugLimitW([plug], null));
      expect(result).toMatchObject({ energy, wrong: [] });
    },
  );

  it('each single reading of a good session, wrong in turn, leaves the bill', () => {
    const session: [number, number][] = [1, 2, 3, 4, 5].map((n) => [n * 10, 700_000 + n * 3_000]);
    for (const [index] of session.entries()) {
      for (const wrong of [0, 5, 698_000, 9_999_999, 4_294_967_295]) {
        const readings = session.map((r, i): [number, number] => (i === index ? [r[0], wrong] : r));
        const result = meter(700_000, readings, [60, 718_000]);
        expect(result.energy, `${String(wrong)} at ${String(index)}`).toBe(18_000);
        expect([...new Set(result.wrong)], `${String(wrong)} at ${String(index)}`).toEqual([wrong]);
      }
    }
  });
});

describe('how long a session can have run', () => {
  const TEN = 10 * MIN;
  /** The start and the messages after it as [station time, arrival]: the run at the last one. */
  function longest(messages: [number, Arrival][]) {
    const [first, ...later] = messages;
    let clock = judgeStart(d(first![0]), first![1]);
    let run = { namedMs: 0, longestMs: 0 };
    for (const [stationMs, arrival] of later) {
      const judged = judgeTime(clock, d(stationMs), arrival);
      ({ clock } = judged);
      run = sessionRun(clock, judged.at, judged.liveAt);
    }
    return { named: run.namedMs / MIN, longest: run.longestMs / MIN };
  }

  it.each([
    ['a right clock', 0, 30 * MIN, 30],
    ['a start 8 minutes ahead', 8 * MIN, 6 * MIN, 6],
    ['a clock that goes back', 0, -4 * MIN, 6],
    ['whole minutes', 0, 0, 0.9],
    ['a station ahead at the end', 0, 14 * MIN, 14],
  ])('live, %s: the arrivals or the station, whichever is longer', (_name, start, end, run) => {
    const arrives = Math.max(end === 0 ? 0.9 * MIN : 6 * MIN, end > 20 * MIN ? end : 0);
    expect(
      longest([
        [start, live(0)],
        [end, live(arrives)],
      ]),
    ).toEqual({ named: run, longest: run });
  });

  it('live, the time of the start again after 90 minutes: the arrival counts', () => {
    expect(
      longest([
        [0, live(0)],
        [0, live(90 * MIN)],
      ]),
    ).toEqual({ named: 90, longest: 90 });
  });

  it('live, sent hours late with its own time: it did not arrive as it happened', () => {
    expect(
      longest([
        [0, live(0)],
        [60 * MIN, live(6 * HOUR)],
      ]),
    ).toEqual({ named: 60, longest: 70 });
  });

  it.each([
    ['the message', live(0), queued(6 * MIN, -DAY)],
    ['the start', queued(0, -DAY), live(6 * MIN)],
    ['both', queued(0, -DAY), queued(6 * MIN, -DAY)],
  ])('%s from the queue: 10 minutes more than the station says', (_name, start, end) => {
    expect(
      longest([
        [0, start],
        [2 * MIN, end],
      ]),
    ).toEqual({ named: 2, longest: 2 + TEN / MIN });
  });

  it('a start from the queue that arrived long ago proves no waiting time', () => {
    expect(
      longest([
        [9 * MIN, queued(0, -DAY)],
        [60 * MIN, live(68 * MIN)],
      ]),
    ).toEqual({ named: 51, longest: 61 });
  });
});

describe('what a connector can deliver', () => {
  it.each([
    [170_000, ['Type2']],
    [170_000, ['Type1', 'cType2', 'sType2', 's309-1P-16A', 'sCEE-7-7', 'Other1PhMax16A']],
    [1_500_000, ['Type2', 'CCS2']],
    [1_500_000, ['NACS']],
    [1_500_000, ['cCCS1', 'cG105', 'cGBT-DC', 'cTesla', 'CHAdeMO', 'GBT', 'cNACS-CCS1']],
    [3_750_000, ['Unknown']],
    [3_750_000, ['Type2', 'Unknown']],
    [3_750_000, [null]],
    [3_750_000, []],
    [3_750_000, ['cMCS']],
    [3_750_000, ['Pan']],
  ] as const)('%i W for %j', (limitW, types) => {
    expect(plugLimitW(types, null)).toBe(limitW);
    // A rating that is too low lowers nothing.
    expect(plugLimitW(types, 7_000)).toBe(limitW);
  });

  it.each([
    [true, []],
    [true, [null]],
    [true, ['']],
    [true, ['Unknown']],
    [true, ['CCS2', 'Undetermined']],
    [false, ['Type2', 'CCS2']],
    [false, ['cMCS']],
  ] as const)('unknown plug %s for %j', (unknown, types) => {
    expect(isPlugUnknown(types)).toBe(unknown);
  });

  it('a higher rating counts with 10 %', () => {
    expect(plugLimitW(['Type2'], 200_000)).toBeCloseTo(220_000);
  });
});

describe('one wrong time anywhere in a session', () => {
  // A start, readings every 10 minutes and the end after an hour: 3 kWh each time.
  const POINTS = [0, 10, 20, 30, 40, 50, 60].map((m) => m * MIN);
  const WRONG = [15 * MIN, 30 * MIN, 5 * HOUR, 3 * DAY, 5 * YEAR].flatMap((ms) => [-ms, ms]);
  const LIVE = POINTS.map((ms) => live(ms + 500));
  const REPLAYED = POINTS.map((_, i) => queued(4 * DAY + i * 1000, -HOUR));

  /** The session through the same steps as the writer. */
  function bill(times: number[], arrivals: Arrival[], shift = 0) {
    let clock = judgeStart(d(times[0]! + shift), arrivals[0]!);
    let register: RegisterState = { ...NEW, startWh: 100_000 };
    let at = clock.startedAt;
    const last = times.length - 1;
    for (let i = 1; i <= last; i++) {
      const judged = judgeTime(clock, d(times[i]! + shift), arrivals[i]!, i === last);
      ({ clock, at } = judged);
      if (register.lastAt != null) {
        register = { ...register, lastAt: new Date(register.lastAt.getTime() + judged.movedMs) };
      }
      const sample = { registerWh: 100_000 + i * 3000, at };
      ({ register } = judgeRegister(register, sample, 1e6, i === last));
    }
    return {
      minutes: (at.getTime() - clock.startedAt.getTime()) / MIN,
      energy: registerEnergyWh(register),
    };
  }
  const damaged = (index: number, ms: number): number[] =>
    POINTS.map((t, i) => (i === index ? t + ms : t));

  describe.each([
    ['live', LIVE],
    ['replayed', REPLAYED],
  ])('%s', (name, arrivals) => {
    it('is billed in full when every time is right', () => {
      expect(bill(POINTS, arrivals)).toEqual({ minutes: 60, energy: 18_000 });
    });

    it.each(WRONG.map((ms) => [ms / HOUR, ms]))('%d h at any reading changes nothing', (_h, ms) => {
      for (const index of [1, 2, 3, 4, 5]) {
        expect(bill(damaged(index, ms), arrivals), String(index)).toEqual({
          minutes: 60,
          energy: 18_000,
        });
      }
    });

    it.each(WRONG.map((ms) => [ms / HOUR, ms]))('%d h at the end keeps the energy', (_h, ms) => {
      const { minutes, energy } = bill(damaged(6, ms), arrivals);
      expect(energy).toBe(18_000);
      expect(minutes).toBeGreaterThanOrEqual(0);
      expect(minutes).toBeLessThanOrEqual(name === 'live' ? 60.01 : (4 * DAY + 6000) / MIN);
    });

    it.each(WRONG.map((ms) => [ms / HOUR, ms]))(
      '%d h at the start costs at most the time it can have waited',
      (_h, ms) => {
        const { minutes, energy } = bill(damaged(0, ms), arrivals);
        expect(energy).toBe(18_000);
        expect(minutes).toBeLessThanOrEqual(60 + 70);
      },
    );

    it.each([-8 * HOUR, 9 * HOUR, -7 * YEAR])(
      'a clock wrong by %d ms and one more wrong time',
      (shift) => {
        for (const ms of WRONG) {
          for (const index of [1, 3, 5]) {
            const { minutes, energy } = bill(damaged(index, ms), arrivals, shift);
            expect(energy).toBe(18_000);
            expect(minutes).toBeGreaterThanOrEqual(0);
            if (name === 'live') expect(minutes).toBeCloseTo(60, 0);
          }
        }
      },
    );
  });
});

describe('the queue of a station', () => {
  /** Messages as [arrival, station time, ordered]; whether each can come from the queue. */
  const watch = (messages: [number, number, boolean?][], empty = false) => {
    let state: QueueWatch = { empty, lagMs: null, since: d(0) };
    return messages.map(([receivedMs, stationMs, ordered = true]) => {
      const message = { stationAt: d(stationMs), receivedAt: d(receivedMs), ordered };
      const judged = watchQueue(state, message, HOUR);
      state = judged.watch;
      return judged.queued;
    });
  };

  it('is empty once a start, stop or event has the right time', () => {
    expect(watch([[0, -500]])).toEqual([false]);
    // A reading can overtake the queue, it shows nothing.
    expect(watch([[0, -500, false]])).toEqual([true]);
  });

  it('a quiet connection shows nothing: a replay after it is a replay', () => {
    const replay = Array.from({ length: 1000 }, (_, i): [number, number] => [
      HOUR + i * 1000,
      -3 * DAY + i * MIN,
    ]);
    expect(watch(replay).every(Boolean)).toBe(true);
  });

  it('a clock that is only wrong keeps its distance', () => {
    const wrong = [0, 5, 9, 10, 15].map((m): [number, number] => [m * MIN, m * MIN - 8 * HOUR]);
    expect(watch(wrong)).toEqual([true, true, true, false, false]);
    // It jumps again: not a queue, that was empty.
    expect(watch([...wrong, [20 * MIN, 20 * MIN - 5 * HOUR]]).at(-1)).toBe(false);
    expect(watch([...wrong, [20 * MIN, DAY]]).at(-1)).toBe(false);
  });

  it('after an empty queue only a repeated attempt is late', () => {
    expect(
      watch(
        [
          [0, 0],
          [HOUR, 20 * MIN],
          [HOUR + MIN, HOUR + MIN],
          [2 * HOUR, 30 * MIN],
        ],
        true,
      ),
    ).toEqual([false, true, false, false]);
  });
});
