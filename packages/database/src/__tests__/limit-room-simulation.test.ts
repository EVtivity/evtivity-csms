// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The money limits over time (rules R1 to R5, `features/fleet-billing.md`): seeded runs of 1 to
// 200 cars of any speed, fee and minute price, OCPP 1.6 and 2.1, with readings that come late or
// never, outages of one, some and all stations that return one after another or not at all, and
// limits saved several times, and a monthly limit over the change of the month. The rules come from limit-room.ts; the world around them (stations,
// readings, stops, the time a limit applied) is made here. No clock, no database.

import { describe, it, expect } from 'vitest';
import {
  billableCents,
  ceilingFor,
  limitedSession,
  renewedCeiling,
  startRefusedBy,
  stopsFor,
  withCost,
  type LimitState,
  type LimitedSession,
} from '../lib/limit-room.js';

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Reading {
  minute: number;
  kwh: number;
  minutes: number;
}

interface Car {
  id: string;
  ocpp21: boolean;
  feeCents: number;
  kwhCents: number;
  minuteCents: number;
  kwhPerMinute: number;
  /** Minutes between two readings. */
  every: number;
  startsAt: number;
  /** The driver unplugs with this much. */
  wantsKwh: number;
  // The station.
  kwh: number;
  minutes: number;
  phase: 'waiting' | 'refused' | 'charging' | 'ended';
  /** Offline until this minute, null while it is connected. */
  offlineUntil: number | null;
  /** The outages to come: when, and for how long. */
  outages: Array<{ at: number; minutes: number }>;
  /** The readings it kept while it was offline. */
  kept: Reading[];
  /** The end of the session at the station, when it was offline then. */
  unplugged: Reading | null;
  /** The ceiling the station holds, null for none. */
  holds: number | null;
  stopAsked: boolean;
  // The CSMS.
  storedCents: number;
  storedKwh: number;
  ceilingCents: number | null;
  sentCents: number | null;
  stopping: boolean;
  /** The minute of its last reading, and of its end. */
  judgedAt: number;
  endedAt: number | null;
  /** When a limit was last lowered while it charged. */
  loweredAt: number | null;
  /** What session() made of it last. */
  session: LimitedSession | null;
}

const SLICE = 5000;

class World {
  minute = 0;
  /** The limits before the current one, each with the last minute it applied. */
  readonly past: Array<{ until: number; limitCents: number }> = [];
  readonly stops: Array<{ free: number; allowed: number }> = [];
  readonly refusals: Array<{ free: number; needed: number }> = [];
  constructor(
    readonly cars: Car[],
    public limitCents: number,
    readonly next: () => number,
    readonly saves: boolean,
    /** The first minute of the second month, for a monthly limit. */
    readonly newMonth = Infinity,
  ) {}

  priced(car: Car, r: Omit<Reading, 'minute'>): number {
    return Math.round(car.feeCents + r.kwh * car.kwhCents + r.minutes * car.minuteCents);
  }

  /**
   * Whether the limit counts a car in the month of `minute` (countsForMonth): an ended one in the
   * month it ended in, a running one now, and before that while its last reading is from then.
   */
  counts(car: Car, minute = this.minute): boolean {
    const second = (at: number): boolean => at >= this.newMonth;
    if (car.phase === 'ended') return second(car.endedAt ?? 0) === second(minute);
    if (car.phase !== 'charging') return false;
    return second(minute) === second(this.minute) || !second(car.judgedAt);
  }

  billed(minute = this.minute): number {
    return this.cars.reduce((sum, c) => sum + (this.counts(c, minute) ? c.storedCents : 0), 0);
  }

  /** The limit a reading of this minute is billed up to: the one of its time or a higher one now. */
  limitFor(minute: number): number {
    return Math.max(this.past.find((p) => p.until >= minute)?.limitCents ?? 0, this.limitCents);
  }

  state(limitCents = this.limitCents, minute = this.minute, own?: Car): LimitState {
    const sessions = new Map<string, LimitedSession>();
    let endedCents = 0;
    for (const c of this.cars) {
      if (c.phase === 'waiting' || c.phase === 'refused') continue;
      if (c !== own && !this.counts(c, minute)) continue;
      if (c.phase === 'ended') endedCents += c.storedCents;
      else sessions.set(c.id, this.session(c));
    }
    const sessionIds = [...sessions.keys()];
    return {
      sessions,
      limits: [{ kind: 'fleet_credit', subject: 'flt', limitCents, endedCents, sessionIds }],
    };
  }

  /** Made again only when something of the car changed: most readings change one car. */
  session(car: Car): LimitedSession {
    const last = car.session;
    if (
      last?.storedCents === car.storedCents &&
      last.energyWh === car.storedKwh * 1000 &&
      last.ceilingCents === car.ceilingCents &&
      last.online === (car.offlineUntil == null) &&
      last.stopping === car.stopping &&
      last.limitLowered === (car.loweredAt != null)
    ) {
      return last;
    }
    return (car.session = limitedSession({
      feeCents: car.feeCents,
      firstKwhCents: car.kwhCents + 10 * car.minuteCents,
      smallCents: car.kwhCents + car.minuteCents,
      storedCents: car.storedCents,
      energyWh: car.storedKwh * 1000,
      ceilingCents: car.ceilingCents,
      online: car.offlineUntil == null,
      stopping: car.stopping,
      limitLowered: car.loweredAt != null,
    }));
  }

  /** What the bills leave of the limit, and what connected cars need for their first kWh. */
  left(): { free: number; first: number } {
    const online = this.cars.filter((c) => c.phase === 'charging' && c.offlineUntil == null);
    const first = online.reduce((sum, c) => sum + this.session(c).firstCents, 0);
    const running = this.cars.filter((c) => c.phase === 'charging');
    const fees = running.reduce((sum, c) => sum + Math.max(c.feeCents - c.storedCents, 0), 0);
    return { free: this.limitCents - this.billed() - fees, first };
  }

  start(car: Car): void {
    const state = this.state();
    const needed = car.feeCents + car.kwhCents + 10 * car.minuteCents;
    if (startRefusedBy(state, state.limits, needed) != null) {
      car.phase = 'refused';
      const { free, first } = this.left();
      this.refusals.push({ free, needed: needed + first });
      return;
    }
    car.phase = 'charging';
    car.ceilingCents = 1;
    car.ceilingCents = ceilingFor(this.state(), car.id, SLICE);
    this.answer(car);
  }

  /** The answer of an event: an OCPP 2.1 station gets a changed ceiling. */
  answer(car: Car): void {
    if (!car.ocpp21 || car.stopping) return;
    car.sentCents = car.ceilingCents;
    car.holds = car.ceilingCents;
  }

  reading(car: Car, r: Reading, final = false): void {
    const applied = this.limitFor(r.minute);
    const past = r.minute < this.newMonth && this.minute >= this.newMonth;
    const months = past ? [r.minute, this.minute] : [this.minute];
    const mine = (minute: number): number => (this.counts(car, minute) ? car.storedCents : 0);
    const before = months.map(mine);
    const stored = car.storedCents;
    const priced = this.priced(car, r);
    const caps = [
      ...(final || this.counts(car, r.minute) ? [this.state(applied, r.minute, car)] : []),
      ...(past && !final ? [this.state()] : []),
    ].map((state) => billableCents(state, car.id) ?? priced);
    car.storedCents = Math.max(Math.min(priced, ...caps), final ? 0 : stored);
    car.storedKwh = Math.max(r.kwh, car.storedKwh);
    car.judgedAt = Math.max(car.judgedAt, r.minute);
    if (final) {
      car.phase = 'ended';
      car.endedAt = r.minute;
    }
    // All bills of a month never pass the limit of the time of the reading and the current one,
    // or were above it before. No expect: it runs for every reading.
    for (const [i, minute] of months.entries()) {
      const billed = this.billed(minute);
      if (billed > applied && mine(minute) > (before[i] ?? 0)) {
        throw new Error(`billed ${String(billed)} of ${String(applied)}`);
      }
    }
    if (final || car.stopping) return;
    const state = this.state();
    const measuredBefore = car.loweredAt != null && r.minute <= car.loweredAt;
    if (!measuredBefore && stopsFor(state, car.id) != null) {
      this.stop(car);
      return;
    }
    const target = ceilingFor(state, car.id, SLICE) ?? 0;
    const added = Math.max(car.storedCents - stored, 0);
    car.ceilingCents = renewedCeiling(this.session(car), target, added);
  }

  /** The station stands at its ceiling and says so. */
  costLimitReached(car: Car): void {
    this.reading(car, this.now(car));
    if (car.stopping) return;
    const state = withCost(this.state(), car.id, Math.max(car.storedCents, car.sentCents ?? 0));
    if (stopsFor(state, car.id) != null) {
      // Judged at its ceiling, up to four cents above its cost.
      this.stop(car, 4);
      return;
    }
    car.ceilingCents = ceilingFor(state, car.id, SLICE);
    this.answer(car);
  }

  stop(car: Car, tolerance = 0): void {
    const { free, first } = this.left();
    const open = this.cars.filter((c) => c.phase === 'charging' && !c.stopping);
    const small = Math.min(...open.map((c) => c.kwhCents + c.minuteCents));
    this.stops.push({ free, allowed: first + tolerance + Math.max(small, open.length) });
    car.stopping = true;
    car.stopAsked = true;
  }

  save(): void {
    const before = this.limitCents;
    this.past.push({ until: this.minute - 0.5, limitCents: before });
    this.limitCents = Math.max(500, Math.round(before * (0.4 + this.next() * 1.4)));
    for (const car of this.cars) {
      if (car.phase !== 'charging') continue;
      if (this.limitCents < before) car.loweredAt = this.minute - 0.5;
      const asked = car.stopping;
      car.stopping = false;
      if (asked && stopsFor(this.state(), car.id) != null) car.stopping = true;
      if (car.stopping) continue;
      car.stopAsked = false;
      car.ceilingCents = ceilingFor(this.state(), car.id, SLICE);
      if (car.offlineUntil == null) this.answer(car);
    }
  }

  now(car: Car): Reading {
    return { minute: this.minute, kwh: car.kwh, minutes: car.minutes };
  }

  /** At its ceiling, or up to four cents below it (E16.FR.19). */
  atCeiling(car: Car): boolean {
    return car.holds != null && this.priced(car, car) >= car.holds - 4;
  }

  charge(car: Car): void {
    if (this.atCeiling(car)) return;
    car.minutes += 1;
    const most = Math.min(car.kwh + car.kwhPerMinute, car.wantsKwh);
    const others = car.feeCents + car.minutes * car.minuteCents;
    const held = car.holds == null ? Infinity : (car.holds - others) / car.kwhCents;
    car.kwh = Math.max(car.kwh, Math.min(most, held));
  }

  end(car: Car): void {
    this.reading(car, car.unplugged ?? this.now(car), true);
  }

  /** A station is back: what it kept comes late, in order, but for one that is lost. */
  back(car: Car): void {
    car.offlineUntil = null;
    const kept = car.kept.splice(0);
    for (const r of kept) if (this.next() > 0.05) this.reading(car, r);
    this.answer(car);
  }

  tick(): void {
    this.minute += 1;
    if (this.saves && this.next() < 0.01) this.save();
    for (const car of this.cars) {
      if (car.phase === 'waiting' && this.minute >= car.startsAt) this.start(car);
      if (car.phase !== 'charging') continue;
      if (car.unplugged == null) this.charge(car);
      const due = (this.minute + car.startsAt) % car.every === 0;
      const outage = car.outages[0];
      if (outage != null && this.minute >= outage.at) {
        car.outages.shift();
        car.offlineUntil = this.minute + outage.minutes;
      }
      if (car.offlineUntil != null) {
        if (due && car.unplugged == null) car.kept.push(this.now(car));
        if (car.kwh >= car.wantsKwh) car.unplugged ??= this.now(car);
        if (this.minute < car.offlineUntil) continue;
        this.back(car);
      }
      if (car.stopAsked || car.unplugged != null || car.kwh >= car.wantsKwh) {
        this.end(car);
        continue;
      }
      if (this.atCeiling(car)) {
        this.costLimitReached(car);
        continue;
      }
      // One reading in twenty is lost.
      if (due && this.next() > 0.05) {
        this.reading(car, this.now(car));
        this.answer(car);
      }
    }
  }
}

function car(i: number, over: Partial<Car>): Car {
  return {
    id: `car${String(i)}`,
    ocpp21: true,
    feeCents: 0,
    kwhCents: 30,
    minuteCents: 0,
    kwhPerMinute: 11 / 60,
    every: 1,
    startsAt: 1,
    wantsKwh: 1000,
    kwh: 0,
    minutes: 0,
    phase: 'waiting',
    offlineUntil: null,
    outages: [],
    kept: [],
    unplugged: null,
    holds: null,
    stopAsked: false,
    storedCents: 0,
    storedKwh: 0,
    ceilingCents: null,
    sentCents: null,
    stopping: false,
    judgedAt: 0,
    endedAt: null,
    loweredAt: null,
    session: null,
    ...over,
  };
}

/** A station that never comes back by itself. */
const DEAD = Infinity;

/** Runs that once found an error, kept as they were. */
const FOUND_AN_ERROR = new Set([1, 4, 116, 10_012, 10_021]);

function world(seed: number, saves: boolean, month = false): World {
  const next = random(seed);
  const pick = <T>(...values: T[]): T => values[Math.floor(next() * values.length)] as T;
  // A reading costs time for each running car, so only every 20th run is a big one.
  const count = FOUND_AN_ERROR.has(seed)
    ? pick(1, 2, 4, 10, 30, 100, 200)
    : seed % 20 === 0
      ? pick(30, 100, 200)
      : pick(1, 2, 3, 4, 6, 10);
  const fee = pick(0, 0, 110, 200);
  const kwhCents = pick(20, 30, 55, 80);
  const minuteCents = pick(0, 0, 0, 5, 50);
  // An outage of no, one, some or all stations at one moment, and a short one here and there.
  const hit = pick(0, 1 / count, 0.3, 1);
  const outageAt = 5 + Math.floor(next() * 150);
  const cars = Array.from({ length: count }, (_, i) => {
    const outages = [];
    if (next() < hit) {
      outages.push({ at: outageAt, minutes: next() < 0.1 ? DEAD : 1 + Math.floor(next() * 300) });
    }
    if (next() < 0.2) {
      outages.push({ at: outageAt + 400, minutes: 1 + Math.floor(next() * 30) });
    }
    return car(i, {
      ocpp21: next() < 0.5,
      feeCents: fee,
      kwhCents,
      minuteCents,
      kwhPerMinute: pick(3.7, 11, 22, 50, 150) / 60,
      every: pick(1, 1, 5, 15),
      startsAt: next() < 0.5 ? 1 : 1 + Math.floor(next() * 200),
      wantsKwh: 5 + next() * 80,
      outages,
    });
  });
  const limitCents = pick(500, 2000, 5000, 30_000, 200_000);
  // The month changes during the outage of some, after it for others.
  const newMonth = month ? outageAt + 60 + Math.floor(next() * 150) : Infinity;
  return new World(cars, limitCents, next, saves, newMonth);
}

function run(seed: number, saves: boolean, w = world(seed, saves)): World {
  const moving = (c: Car): boolean =>
    c.phase === 'waiting' || (c.phase === 'charging' && c.offlineUntil !== DEAD);
  while (w.cars.some(moving) && w.minute < 20_000) w.tick();
  // Nobody waited for a dead station. Days later its readings come after all.
  for (const c of w.cars) if (c.offlineUntil === DEAD) c.offlineUntil = w.minute;
  while (w.cars.some(moving) && w.minute < 40_000) w.tick();
  return w;
}

describe('money limits over time', () => {
  it('keeps every rule under an unchanged limit', () => {
    let stopped = 0;
    let capped = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const w = run(seed, false);
      const at = `seed ${String(seed)}`;
      for (const car of w.cars) {
        // Nobody hangs, and every car that starts gets its first kWh.
        expect(['refused', 'ended'], at).toContain(car.phase);
        // (a slow one its first ten minutes of the minute price, less the four cents of atCeiling).
        const first = car.feeCents + car.kwhCents + 10 * car.minuteCents;
        if (car.phase === 'ended' && w.priced(car, car) < first - 4) {
          expect(car.kwh, at).toBeGreaterThanOrEqual(0.999);
        }
        // Nothing delivered is unbilled while the limit leaves it.
        if (car.phase === 'ended' && car.storedCents < w.priced(car, car)) {
          capped += 1;
          expect(w.billed(), at).toBe(w.limitCents);
        }
      }
      // Nobody stopped while a noticeable amount was left.
      stopped += w.stops.length;
      for (const { free, allowed } of w.stops) expect(free, at).toBeLessThanOrEqual(allowed);
      // Nobody refused while there was room, whatever is offline.
      for (const { free, needed } of w.refusals) expect(free, at).toBeLessThan(needed);
      expect(w.billed(), at).toBeLessThanOrEqual(w.limitCents);
    }
    // The runs reach what they test.
    expect(stopped).toBeGreaterThan(1000);
    expect(capped).toBeGreaterThan(50);
  });

  it('holds a monthly limit in each month, whatever arrives late over midnight', () => {
    let late = 0;
    let over = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const w = run(seed, false, world(seed + 20_000, false, true));
      const at = `seed ${String(seed)}`;
      // Both months hold the limit, and every end counts in one of them.
      const months = [w.newMonth - 1, w.newMonth].map((minute) => w.billed(minute));
      for (const cents of months) expect(cents, at).toBeLessThanOrEqual(w.limitCents);
      const all = w.cars.reduce((sum, c) => sum + c.storedCents, 0);
      expect((months[0] ?? 0) + (months[1] ?? 0), at).toBe(all);
      for (const { free, allowed } of w.stops) expect(free, at).toBeLessThanOrEqual(allowed);
      for (const { free, needed } of w.refusals) expect(free, at).toBeLessThan(needed);
      late += w.cars.filter((c) => c.unplugged != null && c.unplugged.minute < w.newMonth).length;
      if (all > w.limitCents) over += 1;
    }
    expect(late).toBeGreaterThan(50);
    expect(over).toBeGreaterThan(20);
  });

  // Fixed cases that random worlds seldom reach.
  const fixed = (limitCents: number, cars: Partial<Car>[]): World =>
    run(
      0,
      false,
      new World(
        cars.map((c, i) => car(i, c)),
        limitCents,
        random(7),
        false,
      ),
    );
  const many = (count: number, over: Partial<Car>): Partial<Car>[] =>
    Array.from({ length: count }, () => over);

  it.each([
    ['300.00 with readings every 15 minutes', 30_000, 15],
    ['100.00 with a reading a minute', 10_000, 1],
  ])('uses the whole limit with 2 fast and 8 slow cars: %s', (_name, limit, every) => {
    for (const ocpp21 of [false, true]) {
      const w = fixed(limit, [
        ...many(2, { kwhPerMinute: 150 / 60, every, ocpp21, kwhCents: 55 }),
        ...many(8, { every, ocpp21, kwhCents: 55 }),
      ]);
      // Less than a kWh is left when the first one stops, and in the end.
      for (const { free } of w.stops) expect(free).toBeLessThanOrEqual(55);
      expect(w.billed()).toBeGreaterThan(limit - 55);
      const delivered = w.cars.reduce((sum, c) => sum + w.priced(c, c), 0);
      expect(w.billed()).toBe(Math.min(limit, delivered));
    }
  });

  it.each([
    ['four cars for 5.00, fee 1.10', 500, 4, 110, 55, 3],
    ['100 cars at once for 20.00, fee 1.00', 2000, 100, 100, 30, 15],
  ])('starts only cars that get their first kWh: %s', (_name, limit, count, fee, kwh, started) => {
    const w = fixed(limit, many(count, { feeCents: fee, kwhCents: kwh }));
    const ended = w.cars.filter((c) => c.phase === 'ended');
    expect(ended).toHaveLength(started);
    for (const c of ended) {
      expect(c.kwh).toBeGreaterThanOrEqual(0.999);
      // Paid too, but for what the last minute of the others took past the limit.
      expect(c.storedCents).toBeGreaterThanOrEqual(fee + 0.8 * kwh);
    }
  });

  it('stops nobody because stations drop and return one after another (review N1)', () => {
    // 200.00 for ten cars, 14.40 used when all of them drop.
    for (const ocpp21 of [false, true]) {
      const w = fixed(
        20_000,
        Array.from({ length: 10 }, (_, i) => ({
          ocpp21,
          feeCents: 100,
          wantsKwh: 20,
          outages: [{ at: 9, minutes: 10 * (i + 1) }],
        })),
      );
      expect(w.stops).toEqual([]);
      for (const c of w.cars) expect([c.phase, c.storedCents]).toEqual(['ended', 700]);
    }
  });

  it('goes on or ends after every saved limit, and bills no more than the highest one', () => {
    let late = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const w = run(seed + 10_000, true);
      const at = `seed ${String(seed)}`;
      for (const car of w.cars) expect(['refused', 'ended'], at).toContain(car.phase);
      for (const { free, allowed } of w.stops) expect(free, at).toBeLessThanOrEqual(allowed);
      const highest = Math.max(w.limitCents, ...w.past.map((p) => p.limitCents));
      expect(w.billed(), at).toBeLessThanOrEqual(highest);
      if (w.past.length > 1 && w.billed() > w.limitCents) late += 1;
    }
    expect(late).toBeGreaterThan(20);
  });
});
