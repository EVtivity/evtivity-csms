// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { judgeStart, plugLimitW, watchQueue } from '@evtivity/lib/session-judge';
import type { Arrival, QueueWatch } from '@evtivity/lib/session-judge';

vi.mock('../config.js', () => ({ db: {}, client: {} }));

const { takeMessage } = await import('../lib/session-measurement.js');
type Row = Parameters<typeof takeMessage>[0];

// Random sessions (a fixed seed) with every clock error and every way a message arrives,
// through the queue watch and the measurement of the server, without a database.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** In minutes, like every clock error. */
const YEAR = 365 * 24 * 60;

let seed = 1;
const random = (from: number, to: number): number => {
  seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
  return from + (seed / 4_294_967_296) * (to - from);
};
const pick = <T>(all: readonly T[]): T => all[Math.floor(random(0, all.length))]!;

const PLUGS = [
  { type: 'Type2', kw: 22, most: 22 },
  { type: 'Type2', kw: 43, most: 43 },
  { type: 'CCS2', kw: 150, most: 150 },
  { type: 'CCS2', kw: 400, most: 350 },
  { type: null, kw: null, most: 50 },
];
type Plug = (typeof PLUGS)[number];

/** Minutes the station's clock is wrong by, at a minute of a session of a length. */
const CLOCKS = {
  right: () => () => 0,
  'wrong by up to 10 minutes': () => {
    const off = random(-10, 10);
    return () => off;
  },
  'in another time zone': () => {
    const off = pick([-480, -120, -60, 60, 120, 330]);
    return () => off;
  },
  'set right during the session, from up to 10 minutes': (length: number) => {
    const [off, when] = [random(-10, 10), random(0, length)];
    return (at: number) => (at < when ? off : 0);
  },
  'in whole minutes': () => (at: number) => Math.floor(at) - at,
  'never set': () => {
    const off = -random(1, 6) * YEAR;
    return () => off;
  },
  'set only soon after the start': (length: number) => {
    const [off, when] = [-random(1, 6) * YEAR, random(0, Math.min(length, 10))];
    return (at: number) => (at < when ? off : 0);
  },
  'set only during the session': (length: number) => {
    const [off, when] = [-random(1, 6) * YEAR, random(0, length)];
    return (at: number) => (at < when ? off : 0);
  },
  'set right soon after the start, from up to 200 minutes': (length: number) => {
    const [off, when] = [random(-200, 200), random(0, Math.min(length, 10))];
    return (at: number) => (at < when ? off : 0);
  },
  'that stands still until it is set right': (length: number) => {
    const when = random(0, length);
    return (at: number) => (at < when ? -at : 0);
  },
} satisfies Record<string, (length: number) => (at: number) => number>;
type Clock = keyof typeof CLOCKS;
const PATHS = ['live', 'queued', 'reconnected', 'started offline'] as const;
type Path = (typeof PATHS)[number];

/** A register reading: the minute and the Wh. */
type Reading = [at: number, wh: number];
interface Session {
  plug: Plug;
  length: number;
  readings: Reading[];
  realWh: number;
}

/** `gaps`: the first reading may come late, and a while without readings may follow. */
function session(gaps = false): Session {
  const plug = pick(PLUGS);
  const length = random(0, 1) < 0.3 ? random(1, 12) : random(12, 240);
  const wh = random(0.4, 1) * plug.most * 1000;
  const step = pick([0, 1, 5, 15]);
  const times = [0];
  const first = gaps ? pick([0, random(0, length)]) : 0;
  const gap = gaps ? random(0, length) : 0;
  const gapEnd = gaps ? gap + pick([0, random(0, length)]) : 0;
  for (let at = step; step > 0 && at < length; at += step) {
    if (at >= first && !(at > gap && at < gapEnd)) times.push(at);
  }
  times.push(length);
  const readings = times.map((at): Reading => [at, Math.round((wh * at) / 60)]);
  return { plug, length, readings, realWh: readings.at(-1)![1] };
}

/** What the session is billed, in Wh, and whether it is marked. */
function measure(
  s: Session,
  clock: Clock,
  path: Path,
  offline?: { wait: number; ahead: number },
): { wh: number; marked: boolean; minutes: number; arrivals: number } {
  const wrong =
    offline == null
      ? CLOCKS[clock](s.length)
      : (at: number) => (at < offline.wait ? offline.ahead : 0);
  // 2.x sends its readings in order with the other events and marks queued ones.
  const events = random(0, 1) < 0.5;
  const lost = path === 'started offline' ? -1 : random(0, s.length);
  const back =
    path === 'started offline'
      ? (offline?.wait ?? random(0, s.length))
      : Math.min(s.length, lost + random(0, s.length / 2));
  let watch: QueueWatch = { empty: true, lagMs: null, since: new Date(0) };
  let emptyAt = 0;
  let connected = path === 'live';
  let row: Row | null = null;
  let [first, lastArrival, end] = [0, 0, 0];
  const last = s.readings.length - 1;
  for (const [i, [at, registerWh]] of s.readings.entries()) {
    const waited = path === 'queued' || (path !== 'live' && at > lost && at < back);
    const arrives = path === 'queued' ? s.length + 300 + i / 100 : waited ? back + i / 1000 : at;
    if (!connected && (path === 'queued' || at > lost)) {
      connected = true;
      watch = { empty: false, lagMs: null, since: new Date(arrives * MIN) };
    }
    const receivedAt = new Date(arrives * MIN + 1000);
    const stationAt = new Date((at + wrong(at)) * MIN);
    let queued = events && waited;
    const known = watch.empty;
    if (!queued) {
      const ordered = events || i === 0 || i === last;
      ({ watch, queued } = watchQueue(watch, { stationAt, receivedAt, ordered }, HOUR));
      if (!queued && watch.empty) emptyAt = receivedAt.getTime();
    }
    const floorAt = new Date((queued ? emptyAt : receivedAt.getTime()) - HOUR);
    const arrival: Arrival = {
      receivedAt,
      queued,
      floorAt,
      first: !queued && !known,
      waited: events && waited,
    };
    if (row == null) {
      const start = judgeStart(stationAt, arrival);
      first = arrives;
      row = {
        id: 'ses',
        status: 'active',
        clock: start,
        register: {
          startWh: registerWh,
          offsetWh: 0,
          lastWh: null,
          lastAt: null,
          prevWh: null,
          prevOffsetWh: 0,
        },
        energyWh: null,
        idleStartedAt: null,
        lastRiseAt: start.startedAt,
        limitW: plugLimitW([s.plug.type], s.plug.kw == null ? null : s.plug.kw * 1000),
        ratedW: s.plug.kw == null ? null : s.plug.kw * 1000,
        plugUnknown: s.plug.type == null,
        timeCosts: true,
        stationAddedAt: new Date(-365 * DAY),
        implausible: null,
        details: {},
      };
      continue;
    }
    const samples = [{ stationAt, registerWh }];
    const { at: judgedAt } = takeMessage(
      row,
      { stationAt, arrival, samples },
      { end: i === last ? 'last' : undefined },
    );
    end = judgedAt.getTime();
    lastArrival = arrives;
  }
  return {
    wh: row?.energyWh ?? 0,
    marked: row?.implausible != null,
    minutes: (end - (row?.clock.startedAt.getTime() ?? 0)) / MIN,
    arrivals: lastArrival - first,
  };
}

const COMBINATIONS = (Object.keys(CLOCKS) as Clock[]).flatMap((clock) =>
  PATHS.map((path) => ({ clock, path })),
);

// The start of a queued session from another time zone may have waited since the queue was
// last empty, so its connector can have delivered more.
const unknownStart = (clock: Clock, path: Path): boolean =>
  clock === 'in another time zone' && path !== 'live';

/**
 * What main (f980cb283) billed the honest sessions below that are not billed in full, in Wh,
 * by the number of the session. Never less than that, and no other session.
 */
const MAIN: Partial<Record<`${Clock}, ${Path}`, Record<number, number>>> = {
  'set only soon after the start, started offline': { 56: 372_365 },
  'set only during the session, started offline': { 56: 372_365 },
  'set right soon after the start, from up to 200 minutes, queued': {
    0: 0,
    8: 78_493,
    17: 1000,
    18: 0,
    30: 862_095,
    40: 1000,
    78: 51_000,
  },
};

describe.each(COMBINATIONS)('honest with gaps, a clock $clock, $path', ({ clock, path }) => {
  it('is billed no less than before and never too much', () => {
    seed = 7;
    const main = MAIN[`${clock}, ${path}`] ?? {};
    for (let n = 0; n < 150; n++) {
      const s = session(true);
      const { wh } = measure(s, clock, path);
      const name = `${String(n)}: ${JSON.stringify(s)}`;
      expect(wh, name).toBeLessThanOrEqual(s.realWh);
      expect(wh, name).toBeGreaterThanOrEqual(main[n] ?? s.realWh);
    }
  });

  it('with readings of a second counter from 0, too', () => {
    seed = 8;
    for (let n = 0; n < 100; n++) {
      const s = session(true);
      const start = Math.round(10 ** random(5, 7.5));
      const last = s.readings.length - 1;
      const readings = s.readings.map(
        ([at, wh], i): Reading => [at, i === 0 || i === last ? start + wh : wh],
      );
      const { wh } = measure({ ...s, readings }, clock, path);
      expect(wh, `${String(n)}: ${JSON.stringify(s)}`).toBeLessThanOrEqual(s.realWh);
    }
  });
});

it('an honest start from the queue, ahead by as much as it waited, is billed in full', () => {
  seed = 9;
  for (let n = 0; n < 400; n++) {
    const s = session();
    // Nothing between the start and the first reading after the outage.
    const wait = random(60, 240);
    const length = wait + random(60, 120);
    const powerWh = random(0.4, 1) * s.plug.most * 1000;
    const readings = [0, wait + random(0, 10), wait + 30, length].map(
      (at): Reading => [at, Math.round((powerWh * at) / 60)],
    );
    const realWh = readings.at(-1)![1];
    const offline = { wait, ahead: wait + random(-10, 10) };
    const { wh } = measure({ ...s, length, readings, realWh }, 'right', 'started offline', offline);
    expect(wh, `${String(n)}: ${JSON.stringify({ ...s.plug, readings, offline })}`).toBe(realWh);
  }
});

it('a start that arrived late is judged with the first register after it, not by an event without one', () => {
  const at = (minute: number): Date => new Date(minute * MIN);
  const live = (minute: number): Arrival => ({
    receivedAt: at(minute),
    queued: false,
    floorAt: at(minute - 60),
  });
  const session = (timeCosts = true): Row => {
    const row: Row = {
      id: 'ses',
      status: 'active',
      clock: judgeStart(at(0), { ...live(50), queued: true, floorAt: at(-60) }),
      register: {
        startWh: 0,
        offsetWh: 0,
        lastWh: null,
        lastAt: null,
        prevWh: null,
        prevOffsetWh: 0,
      },
      energyWh: null,
      idleStartedAt: null,
      lastRiseAt: at(0),
      limitW: 170_000,
      ratedW: 22_000,
      plugUnknown: false,
      timeCosts,
      stationAddedAt: at(-1000),
      implausible: null,
      details: {},
    };
    takeMessage(row, { stationAt: at(55), arrival: live(55), samples: [] });
    expect(row.implausible).toBeNull();
    return row;
  };
  const marks = (registerWh: number, timeCosts = true) => {
    const row = session(timeCosts);
    const samples = [{ stationAt: at(55), registerWh }];
    takeMessage(row, { stationAt: at(55), arrival: live(55), samples });
    // The end knows what the time costs, so nothing is marked before.
    expect(row.implausible).toBeNull();
    const end = [{ stationAt: at(200), registerWh: registerWh + 1000 }];
    takeMessage(row, { stationAt: at(200), arrival: live(200), samples: end }, { end: 'last' });
    return row.details;
  };
  const late = { startArrivedAt: at(50).toISOString() };
  // 20 kWh at 22 kW took longer than the 5 minutes since the start arrived; 2 kWh did not.
  expect(marks(20_000)).toEqual({});
  expect(marks(2000)).toEqual(late);
  expect(marks(2000, false)).toEqual({});
  // Every end decides: with or without a register, live, from the queue, or by the CSMS.
  const queued: Arrival = { ...live(500), queued: true, floorAt: at(-60) };
  for (const [name, minute, arrival, registerWh, byCsms] of [
    ['live', 80, live(80), 9000, false],
    ['live, no register', 80, live(80), null, false],
    ['queued', 80, queued, 9000, false],
    ['queued, no register', 80, queued, null, false],
    ['CSMS', 55, live(500), null, true],
  ] as const) {
    const row = session();
    const samples = registerWh == null ? [] : [{ stationAt: at(minute), registerWh }];
    takeMessage(row, { stationAt: at(minute), arrival, samples }, { end: 'last', byCsms });
    expect(row.details, name).toEqual(late);
    expect(row.implausible, name).toBe('time');
    // Resent: the same.
    takeMessage(row, { stationAt: at(minute), arrival, samples }, { end: 'last', byCsms });
    expect(row.details, name).toEqual(late);
  }
  // Nothing after the arrival: the whole session may come from the queue.
  const replay = session();
  replay.clock = { ...replay.clock, judgedAt: at(40) };
  takeMessage(
    replay,
    { stationAt: at(40), arrival: queued, samples: [{ stationAt: at(40), registerWh: 9000 }] },
    { end: 'last' },
  );
  expect(replay.details).toEqual({});
});

describe.each(COMBINATIONS)('billed time, a clock $clock, $path', ({ clock, path }) => {
  it('is real, or no longer than between the arrivals, or marked', () => {
    seed = 10;
    for (let n = 0; n < 150; n++) {
      const s = session(true);
      const { minutes, arrivals, marked } = measure(s, clock, path);
      const name = `${String(n)}: ${JSON.stringify(s)}`;
      // An honest session never gets shorter, however long its start waited.
      if (clock === 'right') expect(minutes, name).toBeCloseTo(s.length, 0);
      // Only a clock can add time: 10 minutes at the start and 10 at the end.
      const longest = Math.max(s.length, arrivals) + 20.1;
      // A start that waited arrives long after it happened, whatever its clock.
      const live = path === 'live' || path === 'reconnected';
      if (live && !marked) expect(minutes, name).toBeLessThanOrEqual(longest);
    }
  });
});

const EARLIER: readonly Clock[] = [
  'right',
  'wrong by up to 10 minutes',
  'in another time zone',
  'set right during the session, from up to 10 minutes',
  'in whole minutes',
];

describe.each(
  COMBINATIONS.filter(({ clock, path }) => EARLIER.includes(clock) && path !== 'started offline'),
)('a clock $clock, $path', ({ clock, path }) => {
  it('an honest session is billed in full and no more', () => {
    seed = 42;
    for (let n = 0; n < 400; n++) {
      const s = session();
      const { wh, marked } = measure(s, clock, path);
      const name = `${String(n)}: ${JSON.stringify({ ...s, readings: s.readings.slice(0, 4) })}`;
      expect(wh, name).toBeLessThanOrEqual(s.realWh);
      if (unknownStart(clock, path)) continue;
      expect(wh, name).toBe(s.realWh);
      if (clock === 'right') expect(marked, name).toBe(false);
    }
  });

  it.skipIf(unknownStart(clock, path))(
    'a register that jumps is billed without a mark only for what fits the plug',
    () => {
      seed = 43;
      for (let n = 0; n < 400; n++) {
        const s = session();
        const from = Math.floor(random(1, s.readings.length));
        const { type, kw } = s.plug;
        const jumpWh = Math.round(10 ** random(3.5, 6.5));
        const jumped = s.readings.map(([at, wh], i): Reading => [at, i < from ? wh : wh + jumpWh]);
        const { wh, marked } = measure({ ...s, readings: jumped }, clock, path);
        if (marked || wh <= s.realWh + 1000) continue;
        // Neither plug nor rating: 400 kW and 10 % for the whole session.
        if (type == null) expect(wh).toBeLessThanOrEqual((440_000 * (s.length + 20)) / 60 + 1000);
        // Clock errors of 10 minutes at either end, and 1 kWh of resolution.
        const at = s.readings[from]![0];
        const plugWh = (plugLimitW([type], kw == null ? null : kw * 1000) * at) / 60;
        const slackWh = kw == null ? 10_000 : (kw * 1100 * (at + 20)) / 60;
        const clockWh = clock === 'right' ? 0 : (plugLimitW([type], null) * 20) / 60;
        expect(wh, `${String(n)}: ${String(jumpWh)} at ${String(at)}`).toBeLessThanOrEqual(
          s.readings.at(-1)![1] + 1000 + Math.max(plugWh + clockWh, slackWh),
        );
      }
    },
  );
});
