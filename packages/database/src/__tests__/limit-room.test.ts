// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Rules R1 to R5 of the money limits of running sessions (`features/fleet-billing.md`). Many
// cars over time: limit-room-simulation.test.ts. The rows, the locks and the routes:
// 246-limit-while-charging, 92-fleet-credit-limit and 194-fleet-usage-limits (api).

import { describe, it, expect } from 'vitest';
import {
  billableCents,
  ceilingFor,
  firstKwhCents,
  limitedSession,
  nextKwhCents,
  renewedCeiling,
  roomCents,
  startFeeCents,
  startRefusedBy,
  startWorthCents,
  stopsFor,
  withCost,
  type LimitState,
  type MoneyLimit,
  type SessionFacts,
} from '../lib/limit-room.js';

const car = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  feeCents: 100,
  firstKwhCents: 50,
  smallCents: 50,
  storedCents: 1000,
  energyWh: 20_000,
  ceilingCents: 2000,
  online: true,
  stopping: false,
  limitLowered: false,
  ...over,
});

function stateOf(
  cars: Record<string, SessionFacts>,
  limitCents: number,
  more: Partial<MoneyLimit>[] = [],
): LimitState {
  const limit: MoneyLimit = {
    kind: 'fleet_credit',
    subject: 'flt',
    limitCents,
    endedCents: 0,
    sessionIds: Object.keys(cars),
  };
  return {
    sessions: new Map(Object.entries(cars).map(([id, facts]) => [id, limitedSession(facts)])),
    limits: [limit, ...more.map((m) => ({ ...limit, ...m }))],
  };
}

const room = (state: LimitState): number => roomCents(state, state.limits[0] as MoneyLimit);

describe('what counts (R1)', () => {
  it('is the cost, at least the session fee, never a ceiling', () => {
    expect(room(stateOf({ a: car({ ceilingCents: 9000 }) }, 5000))).toBe(4000);
    // Before the first reading the fee is owed, and the first kWh is promised.
    expect(room(stateOf({ a: car({ storedCents: 0, energyWh: 0 }) }, 5000))).toBe(4850);
  });

  it('leaves out a start whose gate has not run, or that was refused', () => {
    for (const ceilingCents of [null, 0]) {
      const pending = car({ storedCents: 0, energyWh: 0, ceilingCents });
      expect(room(stateOf({ a: car(), b: pending }, 5000))).toBe(4000);
    }
  });

  it('counts an offline station at its cost alone, not the first kWh it still misses', () => {
    const offline = car({ online: false, storedCents: 120, energyWh: 400, ceilingCents: 4000 });
    const cars = { offline, a: car() };
    expect(room(stateOf(cars, 5000))).toBe(3880);
    expect(startRefusedBy(stateOf(cars, 1270), stateOf(cars, 1270).limits, 150)).toBeNull();
    expect(stopsFor(stateOf(cars, 1171), 'a')).toBeNull();
    // Back online it still gets that first kWh.
    expect(stopsFor(stateOf(cars, 1120), 'offline')).toBeNull();
  });
});

describe('who stops (R2)', () => {
  it('nobody while a noticeable amount is left, then all', () => {
    const cars = { a: car(), b: car({ storedCents: 3000 }), c: car({ smallCents: 80 }) };
    for (const id of Object.keys(cars)) {
      expect(stopsFor(stateOf(cars, 5051), id)).toBeNull();
      expect(stopsFor(stateOf(cars, 5050), id)).toBe('fleet_credit');
    }
  });

  it('at one more kWh with a minute, not at the ten minutes a start needs (review N4)', () => {
    const tariff = { pricePerSession: null, pricePerKwh: 0.3, pricePerMinute: 0.5, taxRate: 0 };
    const a = car({
      feeCents: 0,
      firstKwhCents: firstKwhCents(tariff, 'net'),
      smallCents: nextKwhCents(tariff, 'net'),
      storedCents: 1417,
    });
    expect([a.firstKwhCents, a.smallCents]).toEqual([530, 80]);
    expect(stopsFor(stateOf({ a }, 2000), 'a')).toBeNull();
    expect(stopsFor(stateOf({ a: { ...a, storedCents: 1919 } }, 2000), 'a')).toBeNull();
    expect(stopsFor(stateOf({ a: { ...a, storedCents: 1920 } }, 2000), 'a')).toBe('fleet_credit');
    // A start still asks for ten minutes, and holds them for its first kWh.
    const fresh = { ...a, storedCents: 0, energyWh: 0 };
    expect(room(stateOf({ fresh }, 2000))).toBe(1470);
  });

  it('at the latest when less than a cent for each car is left', () => {
    const cars = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [`c${String(i)}`, car({ storedCents: 200 })]),
    );
    expect(stopsFor(stateOf(cars, 40_201), 'c0')).toBeNull();
    expect(stopsFor(stateOf(cars, 40_200), 'c0')).toBe('fleet_credit');
  });

  it('never before its first kWh, unless the limit was lowered while it charged', () => {
    const fresh = car({ storedCents: 120, energyWh: 400 });
    const used = { a: car({ storedCents: 4900 }), fresh };
    expect(stopsFor(stateOf(used, 5000), 'fresh')).toBeNull();
    // The others leave it what its first kWh needs.
    expect(stopsFor(stateOf(used, 5100), 'a')).toBe('fleet_credit');
    const lowered = { a: used.a, fresh: { ...fresh, limitLowered: true } };
    expect(stopsFor(stateOf(lowered, 5000), 'fresh')).toBe('fleet_credit');
  });

  it('for the limit that is used up, whichever covers it', () => {
    const cars = { a: car(), b: car() };
    const card = { kind: 'card_spend' as const, subject: 'dtk', limitCents: 1040 };
    const state = stateOf(cars, 90_000, [{ ...card, sessionIds: ['a'] }]);
    expect([stopsFor(state, 'a'), stopsFor(state, 'b')]).toEqual(['card_spend', null]);
  });
});

describe('what is billed (R3)', () => {
  it('is up to what the others leave, not what they might still use', () => {
    const others = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`o${String(i)}`, car({ storedCents: 110 })]),
    );
    // The reviewer's case: 47.85 delivered offline under a limit of 50.00, nine others at 1.10.
    const state = stateOf({ a: car({ storedCents: 500 }), ...others }, 5000);
    expect(billableCents(state, 'a')).toBe(4010);
  });

  it('never takes back what was stored before a lower limit', () => {
    const state = stateOf({ a: car({ storedCents: 3000 }), b: car() }, 2000);
    expect(billableCents(state, 'a')).toBe(3000);
    expect(billableCents(state, 'b')).toBe(1000);
  });

  it('has no cap without a limit', () => {
    expect(billableCents({ ...stateOf({ a: car() }, 0), limits: [] }, 'a')).toBeNull();
  });
});

describe('the ceiling a station is given (R4)', () => {
  it('is the cost and an even part of the room, at most the slice', () => {
    const cars = { a: car(), b: car({ storedCents: 3000 }) };
    expect(ceilingFor(stateOf(cars, 6000), 'a', 5000)).toBe(2000);
    expect(ceilingFor(stateOf(cars, 60_000), 'b', 5000)).toBe(8000);
  });

  it('is at least one kWh more while the room holds it, so no station gets tiny steps', () => {
    const cars = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [`c${String(i)}`, car({ storedCents: 200 })]),
    );
    expect(ceilingFor(stateOf(cars, 2060), 'c0', 5000)).toBe(250);
  });

  it('holds the first kWh of a start in full', () => {
    const fresh = car({ storedCents: 0, energyWh: 0 });
    expect(ceilingFor(stateOf({ fresh, a: car() }, 1150), 'fresh', 5000)).toBe(150);
  });

  it('is renewed when half of it is used up, a reading could pass it, or it is far too high', () => {
    const at = (costCents: number, ceilingCents: number | null) => ({ costCents, ceilingCents });
    expect(renewedCeiling(at(1000, null), 3000, 0)).toBe(3000);
    expect(renewedCeiling(at(1000, 2500), 3000, 0)).toBe(2500);
    expect(renewedCeiling(at(1000, 1900), 3000, 0)).toBe(3000);
    expect(renewedCeiling(at(1000, 2500), 3000, 800)).toBe(3000);
    expect(renewedCeiling(at(1000, 5100), 3000, 0)).toBe(3000);
    // What is left got small: a ceiling is not lowered for a little.
    expect(renewedCeiling(at(1000, 1090), 1050, 100)).toBe(1090);
  });
});

describe('a start (R5)', () => {
  const start = (state: LimitState, worth: number) =>
    startRefusedBy(state, state.limits, worth)?.kind ?? null;

  it('needs room for its fee and first kWh beside the first kWh of every running car', () => {
    // Limit 5.00, fee 1.10, a kWh 0.50: each of three cars needs 1.60.
    const fresh = car({ feeCents: 110, storedCents: 0, energyWh: 0 });
    expect(start(stateOf({}, 500), 160)).toBeNull();
    expect(start(stateOf({ a: fresh, b: fresh }, 500), 160)).toBeNull();
    expect(start(stateOf({ a: fresh, b: fresh, c: fresh }, 500), 160)).toBe('fleet_credit');
  });

  it('names the first of several limits without room', () => {
    const state = stateOf({ a: car() }, 1100, [{ kind: 'card_spend', subject: 'dtk' }]);
    expect(start(state, 160)).toBe('card_spend');
  });
});

it('prices the first kWh with ten minutes, tax included', () => {
  const tariff = {
    pricePerSession: '1.00',
    pricePerKwh: '0.50',
    pricePerMinute: '0.10',
    taxRate: '0.19',
  };
  expect(startFeeCents(tariff, 'net')).toBe(119);
  expect(firstKwhCents(tariff, 'net')).toBe(180);
  expect(startWorthCents(tariff, 'gross')).toBe(250);
  const free = { pricePerSession: null, pricePerKwh: null, pricePerMinute: null, taxRate: null };
  expect(startWorthCents(free, 'net')).toBe(1);
});

it('withCost judges a reading before the next one is stored', () => {
  const state = withCost(stateOf({ a: car() }, 5000), 'a', 4990);
  expect(room(state)).toBe(10);
  expect(stopsFor(state, 'a')).toBe('fleet_credit');
});
