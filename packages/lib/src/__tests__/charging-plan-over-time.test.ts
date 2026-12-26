// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The planner over a depot day: it plans again every quarter hour, the capacity drops and a
// charger delivers a little less than planned.

import { describe, expect, it } from 'vitest';
import { buildPlanSlots, planDepotCharging, type PlanVehicleInput } from '../charging-plan.js';
import {
  randomDepotScenario,
  simulateDepot,
  type DepotScenario,
} from './helpers/depot-simulation.js';

const HOUR = 3_600_000;

const bus = (id: string, hours: number, needKwh: number) => ({
  id,
  arriveMs: 0,
  departMs: hours * HOUR,
  needKwh,
  maxKw: 50,
  minKw: 0,
  circuit: 'c0',
});

const day = (over: Partial<DepotScenario>): DepotScenario => ({
  buses: [bus('early', 6, 290), bus('late', 14, 250)],
  siteKw: 50,
  circuitShare: 1,
  bufferMinutes: 30,
  drops: [],
  pricePerKwh: () => 0.2,
  delivered: 1,
  cars: 0,
  ...over,
});

const dropAt = (hours: number) => ({
  fromMs: hours * HOUR,
  toMs: hours * HOUR + 20 * 60_000,
  share: 0.6,
});

describe('a departure that falls just short', () => {
  const plan = (vehicles: Partial<PlanVehicleInput>[], hours: number, bufferMinutes = 0) => {
    const slots = buildPlanSlots(0, hours * HOUR);
    return planDepotCharging({
      nowMs: 0,
      bufferMinutes,
      slots,
      pricePerKwh: slots.map(() => 0.2),
      nodeCapacityKw: { root: slots.map(() => 50) },
      rootNodeId: 'root',
      vehicles: vehicles.map((v, i) => ({
        departureId: `v${String(i)}`,
        departureMs: 2 * HOUR,
        priority: 5,
        neededKwh: 100,
        maxKw: 50,
        minKw: 0,
        availableFromMs: 0,
        path: [{ nodeId: 'root', weight: 1 }],
        ...v,
      })),
    }).entries;
  };

  it('keeps all the power that leaves the others met', () => {
    const [short, other] = plan(
      [{ neededKwh: 100.1 }, { departureMs: 12 * HOUR, neededKwh: 100 }],
      12,
    );
    expect(short?.plannedKwh).toBeCloseTo(100);
    expect(short?.state).toBe('cannot_meet');
    expect(other?.shortfallKwh).toBe(0);
  });

  it('goes before a departure after the 48 hours of the plan', () => {
    const [short, later] = plan(
      [{ neededKwh: 100.1 }, { departureMs: 60 * HOUR, neededKwh: 2400 }],
      48,
    );
    expect(short?.plannedKwh).toBeCloseTo(100);
    expect(later?.beyondHorizon).toBe(true);
  });

  it('is met after all when it fits beside the others planned late', () => {
    // The wide one spreads over the slots the tight one needs.
    const entries = plan(
      [
        { departureMs: 8 * HOUR, neededKwh: 250 },
        { departureMs: 2 * HOUR, neededKwh: 60, maxKw: 30 },
      ],
      8,
    );
    for (const entry of entries) expect(entry.shortfallKwh).toBe(0);
  });
});

describe('a depot day', () => {
  it('meets both buses after a drop of 20 minutes', () => {
    for (const hours of [1, 3]) {
      const outcome = simulateDepot(day({ drops: [dropAt(hours)] }));
      expect(outcome.shortKwh, `drop at ${String(hours)} h`).toEqual({});
    }
  });

  it('leaves a bus that cannot make it anymore short by the energy that was missing only', () => {
    // No buffer: 50 kW for 6 hours is 300 kWh, the drop takes 13 of the 10 to spare.
    const outcome = simulateDepot(day({ bufferMinutes: 0, drops: [dropAt(3)] }));
    expect(Object.keys(outcome.shortKwh)).toEqual(['early']);
    expect(outcome.shortKwh['early']).toBeLessThan(5);
    const weak = simulateDepot(day({ delivered: 0.98 }));
    expect(weak.shortKwh['late']).toBeUndefined();
    expect(weak.shortKwh['early'] ?? 0).toBeLessThan(5);
  });

  it('does not switch a bus off and on with every new plan', () => {
    expect(simulateDepot(day({})).switches).toBeLessThanOrEqual(4);
  });

  it('starts a bus early when the cars beside it would take the cheap hours', () => {
    // 80 kW with 3 cars: 20 kW for the bus. 90 kWh in 5 hours, cheap in the last 1.5 hours.
    const outcome = simulateDepot(
      day({
        buses: [{ ...bus('bus', 5, 90), maxKw: 80 }],
        siteKw: 80,
        cars: 3,
        pricePerKwh: (at) => (at < 3.5 * HOUR ? 0.4 : 0.1),
      }),
    );
    expect(outcome.shortKwh).toEqual({});
  });

  // Bounds just beside what these days gave when the rule was made: 1025, 15129 and 2109;
  // 868, 41216 and 2719; 781, 16690 and 1925; 736, 43775 and 2472.
  it.each([
    [30, 0, 1018, 15_300, 2140],
    [30, 4, 862, 41_600, 2760],
    [0, 0, 775, 16_900, 1955],
    [0, 4, 730, 44_200, 2510],
  ])(
    'keeps its figures over 150 random days, buffer %i minutes, %i cars',
    (buffer, cars, met, short, switches) => {
      let metSum = 0;
      let shortSum = 0;
      let switchSum = 0;
      for (let seed = 0; seed < 150; seed += 1) {
        const outcome = simulateDepot(randomDepotScenario(1000 + seed, buffer, cars));
        expect(outcome.problems, `day ${String(seed)}`).toEqual([]);
        metSum += outcome.met;
        shortSum += Object.values(outcome.shortKwh).reduce((a, b) => a + b, 0);
        switchSum += outcome.switches;
      }
      expect(metSum).toBeGreaterThanOrEqual(met);
      expect(shortSum).toBeLessThanOrEqual(short);
      expect(switchSum).toBeLessThanOrEqual(switches);
    },
    // 150 simulated days: seconds on a machine that also measures coverage.
    30_000,
  );
});
