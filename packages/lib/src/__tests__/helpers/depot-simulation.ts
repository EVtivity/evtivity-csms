// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { buildPlanSlots, planDepotCharging, type PlanInput } from '../../charging-plan.js';
import { checkPlanInvariants, mulberry32 } from './charging-plan-random.js';

const HOUR_MS = 3_600_000;
const SLOT_MS = 15 * 60_000;
const STEP_MS = 5 * 60_000;

export interface SimulatedBus {
  id: string;
  arriveMs: number;
  departMs: number;
  needKwh: number;
  maxKw: number;
  minKw: number;
  circuit: string;
}

export interface DepotScenario {
  buses: SimulatedBus[];
  siteKw: number;
  /** Each circuit carries this share of the site. */
  circuitShare: number;
  bufferMinutes: number;
  /** Times with less capacity: from, to, the share that is left. */
  drops: { fromMs: number; toMs: number; share: number }[];
  pricePerKwh: (atMs: number) => number;
  /** What a charger delivers of its plan (1: all of it). */
  delivered: number;
  /** Cars without a departure that stay all day and hold their equal share of the site. */
  cars: number;
}

export interface DepotOutcome {
  /** Buses that left with their need (0.05 kWh and 0.05 percent short still counts). */
  met: number;
  shortKwh: Record<string, number>;
  /** Times a bus that still needed energy was switched on or off. */
  switches: number;
  /** Limits a plan broke (`checkPlanInvariants`); always empty. */
  problems: string[];
}

/** Ten hours of a depot: a new plan every quarter hour and whenever the capacity changes. */
export function simulateDepot(scenario: DepotScenario): DepotOutcome {
  const { buses } = scenario;
  const got = buses.map(() => 0);
  let power = buses.map(() => 0);
  let switches = 0;
  const problems: string[] = [];
  let plannedSlot = -1;
  let plannedKw = Number.NaN;
  const endMs = Math.max(...buses.map((b) => b.departMs));
  for (let now = 0; now < endMs; now += STEP_MS) {
    const drop = scenario.drops.find((d) => now >= d.fromMs && now < d.toMs);
    const siteKw = scenario.siteKw * (drop?.share ?? 1);
    const slot = Math.floor(now / SLOT_MS);
    if (slot !== plannedSlot || siteKw !== plannedKw) {
      plannedSlot = slot;
      plannedKw = siteKw;
      const before = power;
      const present = buses.flatMap((bus, i) => (bus.departMs > now ? [{ bus, i }] : []));
      const slots = buildPlanSlots(now, Math.max(...present.map(({ bus }) => bus.departMs)));
      const circuits = [...new Set(buses.map((b) => b.circuit))];
      const plugged = present.filter(({ bus }) => bus.arriveMs <= now).length;
      const held = scenario.cars === 0 ? 0 : scenario.cars / (scenario.cars + plugged);
      const capacity = (left: (slot: number) => number): Record<string, number[]> => ({
        root: slots.map((_, s) => siteKw * left(s)),
        ...Object.fromEntries(
          circuits.map((c) => [c, slots.map(() => siteKw * scenario.circuitShare)]),
        ),
      });
      const input: PlanInput = {
        nowMs: now,
        bufferMinutes: scenario.bufferMinutes,
        slots,
        pricePerKwh: slots.map((s) => scenario.pricePerKwh(s.startMs)),
        // The share of the cars is held in the first two slots of every plan (D13a).
        nodeCapacityKw: capacity((s) => (s < 2 ? 1 - held : 1)),
        ...(held > 0 ? { lastingCapacityKw: capacity(() => 1 - held) } : {}),
        rootNodeId: 'root',
        vehicles: present.map(({ bus, i }) => ({
          departureId: bus.id,
          departureMs: bus.departMs,
          priority: 5,
          neededKwh: Math.max(0, bus.needKwh - (got[i] ?? 0)),
          maxKw: bus.maxKw,
          minKw: bus.minKw,
          availableFromMs: Math.max(now, bus.arriveMs),
          chargingNow: (before[i] ?? 0) > 0,
          path: [
            { nodeId: 'root', weight: 1 },
            { nodeId: bus.circuit, weight: 1 },
          ],
        })),
      };
      const plan = planDepotCharging(input);
      problems.push(...checkPlanInvariants(input, plan));
      power = buses.map(() => 0);
      present.forEach(({ bus, i }, k) => {
        power[i] = plan.entries[k]?.powerKw[0] ?? 0;
        const open = bus.needKwh - (got[i] ?? 0) > 0.05;
        if (open && (power[i] ?? 0) > 0 !== (before[i] ?? 0) > 0) switches += 1;
      });
    }
    buses.forEach((bus, i) => {
      const from = Math.max(now, bus.arriveMs);
      const hours = Math.max(0, Math.min(now + STEP_MS, bus.departMs) - from) / HOUR_MS;
      got[i] = Math.min(bus.needKwh, (got[i] ?? 0) + (power[i] ?? 0) * hours * scenario.delivered);
    });
  }
  const shortKwh: Record<string, number> = {};
  let met = 0;
  buses.forEach((bus, i) => {
    const short = bus.needKwh - (got[i] ?? 0);
    if (short <= 0.05 + bus.needKwh * 0.0005) met += 1;
    else shortKwh[bus.id] = short;
  });
  return { met, shortKwh, switches, problems };
}

/** A random depot day: 2 to 15 buses, often more need than the site has, with drops. */
export function randomDepotScenario(seed: number, bufferMinutes = 30, cars = 0): DepotScenario {
  const rand = mulberry32(seed);
  const buses = Array.from({ length: 2 + Math.floor(rand() * 14) }, (_, i): SimulatedBus => {
    const maxKw = [11, 22, 50, 100][Math.floor(rand() * 4)] ?? 11;
    const hours = 1 + rand() * 9;
    const small = rand() < 0.2;
    return {
      id: `bus${String(i).padStart(2, '0')}`,
      arriveMs: rand() < 0.8 ? 0 : rand() * 0.4 * hours * HOUR_MS,
      departMs: hours * HOUR_MS,
      needKwh: small ? rand() * 6 : Math.min(maxKw * hours * (0.2 + rand() * 0.85), 400),
      maxKw,
      minKw: rand() < 0.7 ? Math.min(4.14, maxKw * 0.4) : 0,
      circuit: `c${String(Math.floor(rand() * 3))}`,
    };
  });
  const needKwh = buses.reduce((sum, b) => sum + b.needKwh, 0);
  const dearUntilMs = rand() * 8 * HOUR_MS;
  const twoPrices = rand() < 0.5;
  return {
    buses,
    siteKw: Math.max(20, (needKwh / 6) * (0.6 + rand() * 0.7)),
    circuitShare: 0.6,
    bufferMinutes,
    drops: Array.from({ length: Math.floor(rand() * 3) }, () => {
      const fromMs = rand() * 8 * HOUR_MS;
      return { fromMs, toMs: fromMs + 20 * 60_000, share: 0.3 + rand() * 0.4 };
    }),
    pricePerKwh: (at) => (twoPrices && at < dearUntilMs ? 0.3 : 0.2),
    delivered: rand() < 0.5 ? 1 : 0.98,
    cars,
  };
}
