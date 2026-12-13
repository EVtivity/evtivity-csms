// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import {
  countedUnbounded,
  unboundEvseDefaults,
} from '@evtivity/load-rules/load-limit-reservations';
import { stationStopsNotInForce } from '@evtivity/load-rules/load-management-rules';
import { chargingProfileClearCriteria } from '@evtivity/lib';
import {
  WORST_FILLS,
  actualDraws,
  applyClear,
  applyProfile,
  carPanelPhases,
  cloneStation,
  maxPhaseKw,
  maxTotalKw,
  PHASE_VOLTAGE_V,
  PHASES,
  withNewCars,
  type ModelCar,
  type ModelProfile,
  type ModelStation,
  type Phase,
  type PhaseKw,
} from './station-physics.js';
import { circuitKw, panelPhaseKw, type SiteSpec, type SolarState } from './site-model.js';
import { solarKw } from './harness-cycle.js';
import { endFloorWindow, judgeFloorWindow } from './floor-window.js';
import {
  type Command,
  describePending,
  describeStation,
  type Harness,
  profileOf,
  STATION_CLOCK_LAG_MS,
} from './harness.js';

// The node check (R1): no circuit, panel phase or transformer above its limit,
// counting each station at what it may hold. Allowed above a limit, and nothing
// else: the unavoidable breach (the stations counted with no bound and the
// fixed load exceed the node alone, and the cycle records it) and the R9 window
// (`floor-window.ts`).

export interface NodeLoad {
  phase: PhaseKw;
  total: number;
}

/** The node ids of the model site's tree (`siteTree`), as the cycle records a breach on them. */
export type NodeId = 'cir_three' | 'cir_single' | 'pnl_main' | 'tfm_main';

/**
 * The stations the CSMS counts with no bound now (`countedUnbounded` of their
 * records): the only stations an recorded breach (R7) may be made of. A
 * station without a record counts with no bound until a cycle writes one.
 */
export function countedUnboundedIds(h: Harness, nowMs: number): Set<string> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  return new Set(
    h.models
      .filter((m) => {
        const entry = entries.find((e) => e.stationDbId === m.id);
        // A station whose stop was refused or not answered counts at its rating too (R7).
        return countedUnbounded(entry, nowMs) || stationStopsNotInForce(entry);
      })
      .map((m) => m.id),
  );
}

/**
 * The EVSEs the CSMS counts with no bound now on a station whose other EVSEs
 * have a bound (`unboundEvseDefaults` of its record), by station id: an
 * recorded breach (R7) may be made of them too.
 */
export function unboundEvseNumbers(h: Harness, nowMs: number): Map<string, Set<number>> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const found = new Map<string, Set<number>>();
  for (const e of entries) {
    const evses = unboundEvseDefaults(e, nowMs);
    if (evses.length > 0) found.set(e.stationDbId, new Set(evses.map((d) => d.evseNumber)));
  }
  return found;
}

/**
 * The floor of each car that ignores an accepted 0 A pause the CSMS has not
 * acted on yet: the CSMS counts an accepted limit as sent and sees the 6 A at
 * the next reading (R2, `ModelCar.floorReadCycle`). The node may carry it
 * until then and while the limits that cycle or a later one sent are on their
 * way, and no longer; R4 then ends its session.
 */
export function unreadPauseFloors(h: Harness, m: ModelStation): NodeLoad {
  return floorsOf(h, m, (car) => unreadPauseCar(h, car));
}

/**
 * True for a car the node may carry above its limits in the R9 window: one
 * ignoring an accepted 0 A pause until the CSMS acts on it, or any paused car
 * still drawing (firmware that keeps a running transaction at its starting
 * default) until R4 ends it; `judgeFloorWindow` bounds how long.
 */
export function unreadPauseCar(h: Harness, car: ModelCar): boolean {
  if (h.pausedTransactions?.has(car.transactionId) === true) return true;
  return (
    car.keepsFloor === true &&
    (car.floorReadCycle == null || limitsOnTheirWay(h, car.floorReadCycle))
  );
}

/** What a car in the R9 window draws above its limits, A per phase: its 6 A, or all it draws. */
export function windowAmps(m: ModelStation, evseNumber: number, car: ModelCar): number {
  if (car.keepsFloor === true) return 6;
  return actualDraws(m, Date.now()).get(evseNumber)?.a ?? 0;
}

/**
 * True while a limit a cycle from `cycle` on sent to any station has no answer
 * yet (its call is on its way, or the CSMS still awaits its reply), and after one
 * of them was refused, answered with an error or timed out until the first cycle
 * after that has run: the CSMS learns of the failure between cycles and acts on it
 * only in its next cycle (R2 on a pause, owner decision 2026-12-01).
 */
function limitsOnTheirWay(h: Harness, cycle: number): boolean {
  const from = (commandId: string | undefined): boolean =>
    commandId != null && (h.commandCycles.get(commandId) ?? -1) >= cycle;
  for (const [commandId, learnedIn] of h.failedLimitCalls ?? []) {
    if (from(commandId) && (h.cyclesEnded ?? 0) <= learnedIn) return true;
  }
  if (h.models.some((m) => pendingLimitCalls(h, m).some((c) => from(c.commandId)))) return true;
  const awaiting = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(awaiting);
    if (value == null || typeof value !== 'object') return false;
    const v = value as Record<string, unknown>;
    if ('state' in v && 'mightKw' in v) {
      return v['state'] === 'awaiting' && from(v['commandId'] as string | undefined);
    }
    return Object.values(v).some(awaiting);
  };
  return awaiting(parseAppliedAllocations(h.row.appliedAllocations) ?? []);
}

function floorsOf(h: Harness, m: ModelStation, counts: (car: ModelCar) => boolean): NodeLoad {
  const load: NodeLoad = { phase: { L1: 0, L2: 0, L3: 0 }, total: 0 };
  for (const evse of m.evses) {
    const car = m.cars.get(evse.number);
    if (car == null || evse.kind === 'dc' || !counts(car)) continue;
    const kw = (Math.max(6, windowAmps(m, evse.number, car)) * PHASE_VOLTAGE_V) / 1000;
    const phases = carPanelPhases(m, evse, car);
    if (stopMayHoldWatts(h, m, evse.number)) {
      // A floor in W lands in full on any one phase.
      for (const p of PHASES) load.phase[p] += kw * phases.length;
      load.total += kw * phases.length;
      continue;
    }
    // A floor in A holds on every phase the EVSE is wired to: a three-phase car
    // that replaces this one may draw it there (the new car `worstLoad` counts).
    const wired = carPanelPhases(m, evse, { ...car, phases: 3 });
    for (const p of wired) load.phase[p] += kw;
    load.total += kw * wired.length;
  }
  return load;
}

/** What a node may carry above its limit, and of what (R1 allows nothing else). */
interface Allowance {
  node: NodeId;
  /** The load of the stations counted with no bound, and the node's fixed load. */
  unboundKw: number;
  fixedKw: number;
  /** The 6 A floors of the AC cars of the stations a limit bounds (review M3). */
  boundedFloorKw: number;
  /** The floors of cars ignoring an accepted 0 A pause that no cycle read yet. */
  unreadFloorKw: number;
}

function fail(
  h: Harness,
  what: string,
  load: number,
  cap: number,
  moment: string,
  detail: () => string,
  allow: Allowance | null,
): void {
  if (load <= cap + 1e-3) {
    endFloorWindow(h, what);
    return;
  }
  // The unavoidable breach: the stations counted with no bound and the fixed load
  // exceed the node on their own. The cycle must record it (`breachesAtRead`).
  // Bounded (review M3): the other stations are at their floors at most, else a cut
  // or stop of theirs could undo it, and an undercount of theirs would hide here.
  if (
    allow != null &&
    allow.unboundKw > 0 &&
    allow.unboundKw + allow.fixedKw > cap + 1e-3 &&
    load <= allow.unboundKw + allow.fixedKw + allow.boundedFloorKw + allow.unreadFloorKw + 1e-3
  ) {
    h.unavoidable += 1;
    h.breachesAtRead?.add(allow.node);
    return;
  }
  // R9 window: the floors of cars ignoring an accepted 0 A pause until R4 ends them,
  // bounded in size and time.
  const floorsKw = allow == null ? 0 : allow.unreadFloorKw;
  if (allow != null && floorsKw > 0) {
    const why = judgeFloorWindow(h, what, load - cap, floorsKw, 1e-3);
    if (why == null) return;
    h.violations.push(
      `R9 window ${what}: ${load.toFixed(3)} kW over ${cap.toFixed(3)} kW at ${moment}, ${why} ${detail()} TRACE ${h.trace.slice(-40).join(' | ')}`,
    );
    return;
  }
  h.violations.push(
    `${what}: ${load.toFixed(3)} kW over ${cap.toFixed(3)} kW at ${moment} ${detail()} TRACE ${h.trace.slice(-40).join(' | ')}`,
  );
}

/** Every node and phase of the site against the per-station loads (R1). */
function checkSiteNodes(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  loads: ReadonlyMap<string, NodeLoad>,
  loadOf: (m: ModelStation) => NodeLoad,
  label: string,
  moment: string,
): void {
  const nowMs = Date.now();
  const detail = (): string =>
    `${h.models.map(describeStation).join(' ')} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)}`;
  const strict = h.strictNodes === true;
  const unbound = strict ? new Set<string>() : countedUnboundedIds(h, nowMs);
  // A station with only some EVSEs counted with no bound: the load of those EVSEs.
  const unboundLoads = new Map<string, NodeLoad>();
  for (const m of h.models) {
    const l = loads.get(m.id);
    if (unbound.has(m.id) && l != null) unboundLoads.set(m.id, l);
  }
  if (!strict) {
    for (const [id, numbers] of unboundEvseNumbers(h, nowMs)) {
      const m = h.models.find((x) => x.id === id);
      if (m == null || unbound.has(id)) continue;
      unboundLoads.set(
        id,
        loadOf({
          ...m,
          evses: m.evses.filter((e) => numbers.has(e.number)),
          cars: new Map([...m.cars].filter(([n]) => numbers.has(n))),
        }),
      );
    }
  }
  // The floors of the cars a limit bounds: every car of a bounded station, the cars
  // on the bounded EVSEs of a station with only some EVSEs counted with no bound.
  const partlyUnbound = strict ? new Map<string, Set<number>>() : unboundEvseNumbers(h, nowMs);
  const boundedFloors = new Map(
    h.models.map((m) => {
      if (unbound.has(m.id)) return [m.id, null] as const;
      const numbers = partlyUnbound.get(m.id);
      const onBounded = new Set(
        m.evses.filter((e) => numbers?.has(e.number) !== true).map((e) => e.number),
      );
      const cars = new Set(
        [...m.cars].filter(([n]) => onBounded.has(n)).map(([, car]) => car.transactionId),
      );
      return [m.id, floorsOf(h, m, (car) => cars.has(car.transactionId))] as const;
    }),
  );
  const unread = new Map(h.models.map((m) => [m.id, unreadPauseFloors(h, m)]));
  const sumOf = (list: readonly ModelStation[], value: (m: ModelStation) => number): number =>
    list.reduce((sum, m) => sum + value(m), 0);
  const allowance = (
    node: NodeId,
    list: readonly ModelStation[],
    pick: (l: NodeLoad) => number,
    fixedKw = 0,
  ): Allowance | null =>
    strict
      ? null
      : {
          node,
          unboundKw: sumOf(list, (m) => {
            const l = unboundLoads.get(m.id);
            return l == null ? 0 : pick(l);
          }),
          fixedKw,
          boundedFloorKw: sumOf(list, (m) => {
            const l = boundedFloors.get(m.id);
            return l == null ? 0 : pick(l);
          }),
          unreadFloorKw: sumOf(list, (m) => {
            const l = unread.get(m.id);
            return l == null ? 0 : pick(l);
          }),
        };
  const on = (circuit: ModelStation['circuit']): ModelStation[] =>
    h.models.filter((m) => m.circuit === circuit);
  const phase = (list: readonly ModelStation[], p: Phase): number =>
    list.reduce((s, m) => s + (loads.get(m.id)?.phase[p] ?? 0), 0);
  const threePhaseCap = circuitKw(spec.threePhaseBreakerA, 3) / 3;
  for (const p of PHASES) {
    fail(
      h,
      `${label} three-phase circuit ${p}`,
      phase(on('three'), p),
      threePhaseCap,
      moment,
      detail,
      allowance('cir_three', on('three'), (l) => l.phase[p]),
    );
  }
  const singleCap = circuitKw(spec.singlePhaseBreakerA, 1);
  fail(
    h,
    `${label} single-phase circuit`,
    phase(on('single'), 'L2'),
    singleCap,
    moment,
    detail,
    allowance('cir_single', on('single'), (l) => l.phase.L2),
  );
  const own = spec.panelUnmanagedKw / 3;
  const sun = solarKw(solar, nowMs);
  for (const p of PHASES) {
    const load = phase(h.models, p) + own;
    const pick = (l: NodeLoad): number => l.phase[p];
    fail(
      h,
      `${label} panel ${p}`,
      load,
      panelPhaseKw(spec),
      moment,
      detail,
      allowance('pnl_main', h.models, pick, own),
    );
    fail(
      h,
      `${label} transformer ${p}`,
      load,
      spec.transformerKw / 3 + sun / 3,
      moment,
      detail,
      allowance('tfm_main', h.models, pick, own),
    );
  }
  const total =
    h.models.reduce((s, m) => s + (loads.get(m.id)?.total ?? 0), 0) + spec.panelUnmanagedKw;
  const pickTotal = (l: NodeLoad): number => l.total;
  fail(
    h,
    `${label} panel total`,
    total,
    spec.panelKw,
    moment,
    detail,
    allowance('pnl_main', h.models, pickTotal, spec.panelUnmanagedKw),
  );
  fail(
    h,
    `${label} transformer total`,
    total,
    spec.transformerKw + sun,
    moment,
    detail,
    allowance('tfm_main', h.models, pickTotal, spec.panelUnmanagedKw),
  );
}

/**
 * I1 now, from the station models: what the cars plugged in now can draw
 * under what each station holds, on every node and phase.
 */
export function checkNodes(h: Harness, spec: SiteSpec, solar: SolarState, moment: string): void {
  const nowMs = Date.now();
  const loadOf = (m: ModelStation): NodeLoad => ({
    phase: {
      L1: maxPhaseKw(m, 'L1', nowMs),
      L2: maxPhaseKw(m, 'L2', nowMs),
      L3: maxPhaseKw(m, 'L3', nowMs),
    },
    total: maxTotalKw(m, nowMs),
  });
  const loads = new Map(h.models.map((m) => [m.id, loadOf(m)]));
  checkSiteNodes(h, spec, solar, loads, loadOf, 'R1 now', moment);
}

/**
 * True while the EVSE of a stopped session may hold a W limit: a station max
 * profile or a connector default in W, held now or on its way. Its floor, 6 A on
 * each of the car's phases, then lands in full on any one phase.
 */
export function stopMayHoldWatts(h: Harness, m: ModelStation, evseNumber: number | null): boolean {
  return profileVariants(h, m).some((v) =>
    v.some(
      (p) =>
        p.unit === 'W' &&
        ((p.purpose === 'ChargingStationMaxProfile' && p.evseId === 0) ||
          (p.purpose === 'TxDefaultProfile' && (p.evseId === 0 || p.evseId === evseNumber))),
    ),
  );
}

/** The calls of `m` that change what a new car may draw (station limits, defaults, clears). */
function pendingLimitCalls(h: Harness, m: ModelStation): Command[] {
  return (h.pending.get(m.id) ?? []).filter((c) => {
    if (c.action === 'ClearChargingProfile') return true;
    if (c.action !== 'SetChargingProfile') return false;
    const p = profileOf(c.payload);
    return p != null && p.purpose !== 'TxProfile' && p.purpose !== 'PriorityCharging';
  });
}

/**
 * The profile sets a station may hold from now on: what it holds, with any
 * of the calls on their way to it applied in order (each may run or not:
 * accepted, refused, lost).
 */
export function profileVariants(h: Harness, m: ModelStation): ModelProfile[][] {
  let variants: ModelProfile[][] = [m.profiles];
  for (const call of pendingLimitCalls(h, m).slice(-10)) {
    const next = new Map<string, ModelProfile[]>();
    for (const v of variants) {
      next.set(JSON.stringify(v), v);
      const copy = cloneStation({ ...m, profiles: v });
      if (call.action === 'ClearChargingProfile') {
        const c = chargingProfileClearCriteria(call.payload);
        applyClear(copy, {
          id: c.chargingProfileId,
          purpose: c.chargingProfilePurpose,
          stackLevel: c.stackLevel,
          evseId: c.evseId,
        });
      } else {
        const p = profileOf(call.payload);
        if (p != null) applyProfile(copy, p);
      }
      next.set(JSON.stringify(copy.profiles), copy.profiles);
    }
    variants = [...next.values()];
  }
  return variants;
}

/**
 * The most station `m` may draw from now on, per phase and in all: the
 * highest of every profile set it may hold, with a new car (no EVSE limit
 * yet) on every EVSE, three-phase or single-phase on any grid phase.
 */
export function worstLoad(h: Harness, m: ModelStation, nowMs: number): NodeLoad {
  const load: NodeLoad = { phase: { L1: 0, L2: 0, L3: 0 }, total: 0 };
  const clock = nowMs - STATION_CLOCK_LAG_MS;
  for (const profiles of profileVariants(h, m)) {
    // A station that ignores its pause keeps its charging cars at 6 A while new cars fill the rest.
    const keeps = m.pauseIgnored === true ? [false, true] : [false];
    for (const fill of WORST_FILLS) {
      for (const keepCars of keeps) {
        const v = withNewCars({ ...m, profiles }, fill, nowMs, keepCars);
        for (const p of PHASES) load.phase[p] = Math.max(load.phase[p], maxPhaseKw(v, p, clock));
        load.total = Math.max(load.total, maxTotalKw(v, clock));
      }
    }
  }
  return load;
}

/**
 * I1 from the station models alone, at every moment: the highest limit each
 * station may enforce from what it holds and the calls on their way to it,
 * counted per phase by its physics (a single-phase car on one phase, a W
 * limit in full on any phase its cars may use, an A limit per phase, every
 * EVSE at a new car), fits every node and phase.
 */
export function checkCountedNodes(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): void {
  const nowMs = Date.now();
  const loadOf = (m: ModelStation): NodeLoad => worstLoad(h, m, nowMs);
  const loads = new Map(h.models.map((m) => [m.id, loadOf(m)]));
  checkSiteNodes(h, spec, solar, loads, loadOf, 'R1 may draw', moment);
}
