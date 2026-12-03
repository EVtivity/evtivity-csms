// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  SITE_SIMULATION_CHARGE_MS,
  SITE_SIMULATION_START_WAIT_MS,
  carsAfterPublish,
  siteSimulationLive,
  siteSimulationStep,
  type SimulatedCar,
  type SiteEvse,
  type SiteRun,
} from '../site-simulation.js';

const T0 = 1_800_000_000_000;
const run: SiteRun = {
  id: 'ssr_1',
  siteId: 'sit_a',
  cars: 2,
  driverId: 'drv_1',
  endsAtMs: T0 + 3_600_000,
};
const evses: SiteEvse[] = [
  { siteId: 'sit_a', stationId: 'SIM-1', evseId: 1, free: true },
  { siteId: 'sit_a', stationId: 'SIM-1', evseId: 2, free: true },
  { siteId: 'sit_a', stationId: 'SIM-2', evseId: 1, free: true },
  { siteId: 'sit_b', stationId: 'SIM-9', evseId: 1, free: true },
];
const tokens = [
  { idToken: 'RFID-1', tokenType: 'ISO14443', evPhases: 3 as const },
  { idToken: 'RFID-2', tokenType: 'ISO14443' },
  { idToken: 'RFID-3', tokenType: 'ISO14443' },
];
const zero = (): number => 0;

function step(
  cars: SimulatedCar[],
  nowMs: number,
  overrides: Partial<Parameters<typeof siteSimulationStep>[0]> = {},
) {
  return siteSimulationStep({
    runs: [run],
    evses,
    cars,
    tokensByDriver: new Map([['drv_1', tokens]]),
    busyTokens: new Set(),
    nowMs,
    random: zero,
    ...overrides,
  });
}

describe('site simulation step', () => {
  it("takes only the cards of the run's driver", () => {
    const other = { idToken: 'OTHER-1', tokenType: 'ISO14443' };
    const out = step([], T0, {
      tokensByDriver: new Map([
        ['drv_1', [tokens[0]!]],
        ['drv_2', [other]],
      ]),
    });
    // One card of the run's driver drives one car, even with two cars asked for.
    expect(out.cars.map((c) => c.idToken)).toEqual(['RFID-1']);
  });

  it('starts no car for a run without a driver', () => {
    const out = step([], T0, { runs: [{ ...run, driverId: null }] });
    expect(out.cars).toEqual([]);
    expect(out.actions).toEqual([]);
  });

  it('never gives one card to cars of two runs with the same driver', () => {
    const runB: SiteRun = { ...run, id: 'ssr_2', siteId: 'sit_b', cars: 1 };
    const out = step([], T0, {
      runs: [run, runB],
      tokensByDriver: new Map([['drv_1', [tokens[0]!, tokens[1]!]]]),
    });
    const cards = out.cars.map((c) => c.idToken);
    expect(cards).toHaveLength(2);
    expect(new Set(cards).size).toBe(2);
  });

  it('plugs in up to the car count on the site EVSEs, one card each', () => {
    const out = step([], T0);
    expect(out.actions.filter((a) => a.action === 'plugIn')).toHaveLength(2);
    expect(out.cars).toHaveLength(2);
    expect(new Set(out.cars.map((c) => c.idToken)).size).toBe(2);
    for (const car of out.cars) {
      expect(car.stationId).not.toBe('SIM-9');
      expect(car.dueAtMs).toBe(T0 + SITE_SIMULATION_START_WAIT_MS[0]);
    }
    expect(out.actions[0]).toEqual({
      action: 'plugIn',
      stationId: 'SIM-1',
      evseId: 1,
      ev: { evPhases: 3 },
    });
  });

  it('starts, stops and unplugs each car in turn, then a new car arrives', () => {
    let cars = step([], T0).cars;
    let out = step(cars, T0 + SITE_SIMULATION_START_WAIT_MS[0]);
    expect(out.actions.map((a) => a.action)).toEqual(['startCharging', 'startCharging']);
    cars = out.cars;
    out = step(cars, T0 + SITE_SIMULATION_START_WAIT_MS[0] + SITE_SIMULATION_CHARGE_MS[0]);
    expect(out.actions.map((a) => a.action)).toEqual(['stopCharging', 'stopCharging']);
    cars = out.cars;
    out = step(cars, T0 + 10 * 60_000);
    // The two unplug; the EVSEs they leave are not free in that tick, so one new
    // car takes the third EVSE, and the second arrives on the next tick.
    expect(out.actions.filter((a) => a.action === 'unplug')).toHaveLength(2);
    expect(out.actions.filter((a) => a.action === 'plugIn')).toHaveLength(1);
    expect(out.cars).toHaveLength(1);
    const next = step(out.cars, T0 + 10 * 60_000 + 2_000);
    expect(next.actions.map((a) => a.action)).toEqual(['plugIn']);
    expect(next.cars).toHaveLength(2);
  });

  it('never names an EVSE that is not a simulator EVSE of the run site (I-D1)', () => {
    const cars = step([], T0).cars;
    // The station left the simulator stations: its car is dropped, nothing is sent to it.
    const gone = step(cars, T0 + 60_000, { evses: evses.filter((e) => e.stationId !== 'SIM-1') });
    expect(gone.actions.every((a) => a.stationId === 'SIM-2')).toBe(true);
    for (const car of gone.cars) expect(car.stationId).toBe('SIM-2');
  });

  it('starts no car after the end and stops the running ones (I-D2)', () => {
    let cars = step([], T0).cars;
    cars = step(cars, T0 + SITE_SIMULATION_START_WAIT_MS[0]).cars;
    const ended = step(cars, run.endsAtMs);
    expect(ended.actions.map((a) => a.action)).toEqual(['stopCharging', 'stopCharging']);
    const after = step(ended.cars, run.endsAtMs + 70_000);
    expect(after.actions.map((a) => a.action)).toEqual(['unplug', 'unplug']);
    expect(after.cars).toEqual([]);
    expect(siteSimulationLive(run, run.endsAtMs)).toBe(false);
    expect(siteSimulationLive(undefined, T0)).toBe(false);
  });

  it('stops the cars of a stopped run: the run is no longer listed', () => {
    const cars = step([], T0).cars;
    const out = step(cars, T0 + 1_000, { runs: [] });
    expect(out.actions.map((a) => a.action)).toEqual(['unplug', 'unplug']);
    expect(out.cars).toEqual([]);
  });

  it('starts no new car after a failed read, while the running cars go on', () => {
    const cars = step([], T0).cars;
    const out = step(cars.slice(0, 1), T0 + SITE_SIMULATION_START_WAIT_MS[0], {
      allowStarts: false,
    });
    expect(out.actions.map((a) => a.action)).toEqual(['startCharging']);
    expect(out.cars).toHaveLength(1);
  });

  it('never takes a card charging elsewhere or an EVSE that is not free (I-D5)', () => {
    const out = step([], T0, {
      busyTokens: new Set(['RFID-1', 'RFID-2']),
      evses: evses.map((e) => (e.stationId === 'SIM-2' ? { ...e, free: false } : e)),
    });
    expect(out.cars.map((c) => c.idToken)).toEqual(['RFID-3']);
    expect(out.cars.every((c) => c.stationId === 'SIM-1')).toBe(true);
  });
});

describe('site simulation stations and publishes', () => {
  it('stops a car whose simulator station moved to another site (I-D2)', () => {
    let cars = step([], T0).cars;
    cars = step(cars, T0 + SITE_SIMULATION_START_WAIT_MS[0]).cars;
    const moved = evses.map((e) => (e.stationId === 'SIM-1' ? { ...e, siteId: 'sit_c' } : e));
    const out = step(cars, T0 + 60_000, { evses: moved });
    expect(out.actions.filter((a) => a.action === 'stopCharging')).toEqual([
      { action: 'stopCharging', stationId: 'SIM-1', evseId: 1 },
      { action: 'stopCharging', stationId: 'SIM-1', evseId: 2 },
    ]);
    expect(out.actions.some((a) => a.action === 'plugIn' && a.stationId === 'SIM-1')).toBe(false);
  });

  it('keeps a car at its step when its command was not published (I-D2)', () => {
    let cars = step([], T0).cars;
    cars = step(cars, T0 + SITE_SIMULATION_START_WAIT_MS[0]).cars;
    const ended = step(cars, run.endsAtMs);
    const kept = carsAfterPublish(ended, [false, true]);
    expect(kept.map((c) => c.step).sort()).toEqual(['charging', 'stopping']);
    const retry = step(kept, run.endsAtMs + 2_000);
    expect(retry.actions.map((a) => a.action)).toEqual(['stopCharging']);
    // A plug-in whose publish failed leaves no car behind.
    const fresh = step([], T0);
    expect(carsAfterPublish(fresh, [false, false])).toEqual([]);
  });
});
