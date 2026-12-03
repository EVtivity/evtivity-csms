// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The decisions of the per-site automatic simulation (owner decisions
// 2026-12-02), pure: the driver passes the runs, the site's simulator EVSEs,
// the free cards, the cars it drives, the clock and a random source. A run
// keeps `cars` cars charging on its site's simulator EVSEs until it ends; each
// car starts 5 to 30 s after it plugs in, charges 5 to 30 minutes, stops and
// unplugs 10 to 60 s later, and a new car takes its place. Once a run is no
// longer live no car starts, and every car it started is stopped and unplugged.

import type { PoolToken } from './chaos-tokens.js';

/** How often the driver decides, ms. */
export const SITE_SIMULATION_TICK_MS = 2_000;
/** How often the driver reads the runs and the site's EVSEs, ms. */
export const SITE_SIMULATION_REFRESH_MS = 30_000;
export const SITE_SIMULATION_START_WAIT_MS: readonly [number, number] = [5_000, 30_000];
export const SITE_SIMULATION_CHARGE_MS: readonly [number, number] = [5 * 60_000, 30 * 60_000];
export const SITE_SIMULATION_UNPLUG_WAIT_MS: readonly [number, number] = [10_000, 60_000];

export interface SiteRun {
  id: string;
  siteId: string;
  cars: number;
  /** The driver whose cards the run's cars charge with; null starts no new car. */
  driverId: string | null;
  /** The run's end, epoch ms (database clock at the read). */
  endsAtMs: number;
}

/** One EVSE of a simulator station of a run's site. */
export interface SiteEvse {
  siteId: string;
  stationId: string;
  evseId: number;
  /** The station is online and every connector of the EVSE reports Available. */
  free: boolean;
}

export type CarStep = 'plugged' | 'charging' | 'stopping';

export interface SimulatedCar {
  runId: string;
  stationId: string;
  evseId: number;
  idToken: string;
  tokenType: string;
  step: CarStep;
  dueAtMs: number;
}

export type SiteSimulationAction =
  | { action: 'plugIn'; stationId: string; evseId: number; ev?: { evPhases: 1 | 3 } }
  | {
      action: 'startCharging';
      stationId: string;
      evseId: number;
      idToken: string;
      tokenType: string;
    }
  | { action: 'stopCharging'; stationId: string; evseId: number }
  | { action: 'unplug'; stationId: string; evseId: number };

/** One action with the car it leaves: `after` once published, `before` when the publish fails. */
export interface PlannedAction {
  action: SiteSimulationAction;
  before: SimulatedCar | null;
  after: SimulatedCar | null;
}

export interface SiteSimulationStep {
  actions: SiteSimulationAction[];
  /** The cars when every action is published. */
  cars: SimulatedCar[];
  /** The cars no action touched. */
  unchanged: SimulatedCar[];
  planned: PlannedAction[];
}

/**
 * The cars after the publishes: a car whose action was published moves on, a
 * car whose publish failed stays at its step, so the next tick sends it again.
 */
export function carsAfterPublish(
  step: SiteSimulationStep,
  published: readonly boolean[],
): SimulatedCar[] {
  const cars = [...step.unchanged];
  step.planned.forEach((p, i) => {
    const car = published[i] === true ? p.after : p.before;
    if (car != null) cars.push(car);
  });
  return cars;
}

/** True while the run may start cars: it is listed (running) and its end is ahead. */
export function siteSimulationLive(run: SiteRun | undefined, nowMs: number): boolean {
  return run != null && nowMs < run.endsAtMs;
}

function waitMs(range: readonly [number, number], random: () => number): number {
  return range[0] + Math.floor(random() * (range[1] - range[0]));
}

const evseKey = (stationId: string, evseId: number): string => `${stationId}:${String(evseId)}`;

/**
 * This tick's actions and the cars after them. Only EVSEs listed in `evses`
 * (simulator stations) are ever named; a car whose station is no longer at its
 * run's site is stopped like a car of an ended run; a card is used by one car
 * at a time, and a run's cars take only its driver's cards.
 */
export function siteSimulationStep(input: {
  runs: readonly SiteRun[];
  evses: readonly SiteEvse[];
  cars: readonly SimulatedCar[];
  /** The usable cards of each run driver. */
  tokensByDriver: ReadonlyMap<string, readonly PoolToken[]>;
  /** Cards charging elsewhere (chaos, a person): never taken. */
  busyTokens: ReadonlySet<string>;
  nowMs: number;
  random: () => number;
  /** False after a failed read: no new car starts, the running ones go on. */
  allowStarts?: boolean;
}): SiteSimulationStep {
  const { nowMs, random } = input;
  const runs = new Map(input.runs.map((r) => [r.id, r]));
  const known = new Map(input.evses.map((e) => [evseKey(e.stationId, e.evseId), e]));
  const planned: PlannedAction[] = [];
  const unchanged: SimulatedCar[] = [];
  const plan = (
    action: SiteSimulationAction,
    before: SimulatedCar | null,
    after: SimulatedCar | null,
  ): void => {
    planned.push({ action, before, after });
  };
  for (const car of input.cars) {
    const evse = known.get(evseKey(car.stationId, car.evseId));
    // A station that is no longer a simulator station is never sent anything again.
    if (evse == null) continue;
    const run = runs.get(car.runId);
    const live = siteSimulationLive(run, nowMs) && run?.siteId === evse.siteId;
    const at = { stationId: car.stationId, evseId: car.evseId };
    if (!live) {
      if (car.step === 'charging') {
        plan({ action: 'stopCharging', ...at }, car, {
          ...car,
          step: 'stopping',
          dueAtMs: nowMs + waitMs(SITE_SIMULATION_UNPLUG_WAIT_MS, random),
        });
      } else if (car.step === 'plugged' || nowMs >= car.dueAtMs) {
        plan({ action: 'unplug', ...at }, car, null);
      } else {
        unchanged.push(car);
      }
      continue;
    }
    if (nowMs < car.dueAtMs) {
      unchanged.push(car);
      continue;
    }
    if (car.step === 'plugged') {
      plan(
        { action: 'startCharging', ...at, idToken: car.idToken, tokenType: car.tokenType },
        car,
        { ...car, step: 'charging', dueAtMs: nowMs + waitMs(SITE_SIMULATION_CHARGE_MS, random) },
      );
    } else if (car.step === 'charging') {
      plan({ action: 'stopCharging', ...at }, car, {
        ...car,
        step: 'stopping',
        dueAtMs: nowMs + waitMs(SITE_SIMULATION_UNPLUG_WAIT_MS, random),
      });
    } else {
      plan({ action: 'unplug', ...at }, car, null);
    }
  }
  const kept = [...unchanged, ...planned.flatMap((p) => (p.after != null ? [p.after] : []))];
  const occupied = new Set(
    [...kept, ...planned.map((p) => p.action)].map((c) => evseKey(c.stationId, c.evseId)),
  );
  // A car whose publish fails keeps its card, so the card stays taken either way.
  const used = new Set([
    ...input.busyTokens,
    ...kept.map((c) => c.idToken),
    ...planned.flatMap((p) => (p.before != null ? [p.before.idToken] : [])),
  ]);
  for (const run of input.allowStarts === false ? [] : input.runs) {
    if (!siteSimulationLive(run, nowMs) || run.driverId == null) continue;
    const tokens = (input.tokensByDriver.get(run.driverId) ?? []).filter(
      (t) => !used.has(t.idToken),
    );
    let count = kept.filter((c) => c.runId === run.id).length;
    const free = input.evses.filter(
      (e) => e.siteId === run.siteId && e.free && !occupied.has(evseKey(e.stationId, e.evseId)),
    );
    while (count < run.cars && free.length > 0 && tokens.length > 0) {
      const evse = free.splice(Math.floor(random() * free.length), 1)[0] as SiteEvse;
      const token = tokens.splice(Math.floor(random() * tokens.length), 1)[0] as PoolToken;
      occupied.add(evseKey(evse.stationId, evse.evseId));
      used.add(token.idToken);
      plan(
        {
          action: 'plugIn',
          stationId: evse.stationId,
          evseId: evse.evseId,
          ...(token.evPhases != null ? { ev: { evPhases: token.evPhases } } : {}),
        },
        null,
        {
          runId: run.id,
          stationId: evse.stationId,
          evseId: evse.evseId,
          idToken: token.idToken,
          tokenType: token.tokenType,
          step: 'plugged',
          dueAtMs: nowMs + waitMs(SITE_SIMULATION_START_WAIT_MS, random),
        },
      );
      count += 1;
    }
  }
  return {
    actions: planned.map((p) => p.action),
    cars: [...unchanged, ...planned.flatMap((p) => (p.after != null ? [p.after] : []))],
    unchanged,
    planned,
  };
}
