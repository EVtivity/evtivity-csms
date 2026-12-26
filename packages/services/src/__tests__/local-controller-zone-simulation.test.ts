// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A site with a controller's zone over an hour of random events, seeded runs (safety spec
// LCD-84, Z1 to Z4). The CSMS side is the real one: the zone as one station, the allocation, the
// records of its sends. The controller is a model of its cycle on the same rules: it divides the
// budget among its members, reports a status, and obeys nothing else. After every step the limits
// of the main panel and the zone, in all and on L1, hold for the most every car may draw.

import { describe, expect, it, vi } from 'vitest';
import type { HierarchyNode, StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { allocateZone, type ZoneAllocation } from '@evtivity/load-rules/load-management-allocate';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { limitTransition, UNKNOWN_LIMIT } from '@evtivity/load-rules/load-limit-state';
import { mightEnforceKw } from '@evtivity/load-rules/load-limit-might';
import { expireWaits } from '@evtivity/load-rules/load-limit-reservations';
import { entriesForCuts, entriesForRaises } from '@evtivity/load-rules/load-limit-sends';
import { cutsBeforeRaises, zoneLoad } from '@evtivity/load-rules/load-management-rules';
import type { ZoneStatus } from '@evtivity/load-rules/load-management-zone';

vi.mock('@evtivity/database', () => ({
  client: () => Promise.resolve([]),
  toDateOrNull: (v: unknown) => (v == null ? null : new Date(v as string)),
}));

const { withDelegatedZones, zoneBudgetUnconfirmed, zoneConfigOf } =
  await import('../local-controller-zone.js');

/** Runs 1 to 400 pass; these take about 5 s. */
const RUNS = 80;
const STEP_MS = 10_000;
const RATING_KW = 22.08;
const ZONE_FIXED_KW = 3;
const MEMBERS = ['m1', 'm2', 'm3'] as const;
const STATIONS = [...MEMBERS, 'own'] as const;
type Id = (typeof STATIONS)[number];
/** m3 is a single-phase charger on L1. */
const ratingOf = (id: Id): number => (id === 'm3' ? RATING_KW / 3 : RATING_KW);
/** Rounding of a limit to tenths of an ampere on three phases, for each station. */
const EPS_KW = 0.3;

/** A seeded generator (mulberry32): a failing run is run again by its number. */
function random(seed: number): () => number {
  let a = seed * 7919 + 13;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function node(over: Partial<HierarchyNode> & { maxContinuousKw: number }): HierarchyNode {
  return {
    type: 'panel',
    id: 'p',
    name: 'P',
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    breakerRatingAmps: Math.round(over.maxContinuousKw / 0.69),
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    ...over,
  };
}

/** A station limit as the cycles send it, with its value known. */
interface Command {
  stationDbId: string;
  commandId: string;
  kw: number;
  target: 'station';
  previousKw?: number;
}

interface Car {
  tx: string;
  startedAt: number;
  readKw: number | null;
  readAtMs: number | null;
}

class Site {
  nowMs = 1_800_000_000_000;
  mainFixedKw = 0;
  linkUp = true;
  /** Status reports, budgets, and the answers to budgets that get lost on the way. */
  readonly losing = { status: false, budget: false, reply: false };
  /** The station outside the zone answers a limit only after the cycle, and follows it then. */
  late = false;
  lateKw: number | null = null;
  /** The last CSMS cycle sent the zone a higher budget. */
  raisedZone = false;
  readonly silent = new Set<Id>();
  readonly cars = new Map<Id, Car>();
  /** The limit each station holds; none yet: its rating. */
  readonly heldKw = new Map<Id, number>();
  csmsEntries: AppliedAllocation[] = [];
  zoneEntries: AppliedAllocation[] = [];
  status: ZoneStatus | null = null;
  statusAtMs = 0;
  configHash: string | null = null;
  runningHash: string | null = null;
  budgetKw = 0;
  configChanges = 0;
  problems: string[] = [];
  private transactions = 0;

  constructor(
    readonly mainKw: number,
    readonly zoneKw: number,
    /** A charger that reports no stack level and draws what it wants. */
    readonly ignoring: Id | null,
    /** A charger that never connected. */
    readonly absent: Id | null,
  ) {}

  start(id: Id): void {
    if (id === this.absent) return;
    const tx = `t${String(++this.transactions)}`;
    this.cars.set(id, { tx, startedAt: this.nowMs, readKw: null, readAtMs: null });
  }

  /** The most the car at a station may draw now. */
  mostKw(id: Id): number {
    if (!this.cars.has(id)) return 0;
    const rating = ratingOf(id);
    return id === this.ignoring ? rating : Math.min(rating, this.heldKw.get(id) ?? rating);
  }

  private station(id: Id, forController: boolean): StationPowerInfo {
    const car = this.cars.get(id);
    const phases: number = id === 'm3' ? 1 : 3;
    const ratingKw = ratingOf(id);
    return {
      id,
      stationId: `CS-${id}`,
      circuitId: id === 'own' ? 'c-own' : id === 'm3' ? 'c-l1' : 'c-zone',
      currentDrawKw: car?.readKw ?? 0,
      drawMeasured: car?.readAtMs != null,
      phasePowerKw: null,
      maxPowerKw: ratingKw,
      loadPriority: 5,
      isOnline: id !== this.absent,
      hasActiveSession: car != null,
      departureTime: null,
      minPowerKw: 0,
      rateUnit: 'A',
      circuitVoltageV: 230,
      circuitPhases: phases,
      circuitCapacityKw: ratingKw,
      limitMethod: 'station_max',
      balancingMode: 'station',
      ...(id === this.ignoring ? forController && { foreignProfile: true as const } : {}),
      sessions:
        car == null
          ? []
          : [
              {
                sessionId: `s-${car.tx}`,
                transactionId: car.tx,
                evseDbId: `e-${id}`,
                evseNumber: 1,
                unitId: null,
                kind: 'ac' as const,
                ratingKw,
                ratingA: 32,
                tariffId: null,
                tariffMaxCurrentA: null,
                tariffLoadPriority: 5,
                phases: null,
                startedAt: new Date(car.startedAt),
                drawKw: car.readKw,
                drawAtMs: car.readAtMs,
              },
            ],
    } as StationPowerInfo;
  }

  private zonePanel(forController: boolean): HierarchyNode {
    const circuit = (id: string, stations: Id[], phase: string | null): HierarchyNode =>
      node({
        type: 'circuit',
        id,
        maxContinuousKw: phase == null ? this.zoneKw : RATING_KW / 3,
        phaseConnections: phase,
        stations: stations.map((s) => this.station(s, forController)),
      });
    return node({
      id: 'zone',
      maxContinuousKw: this.zoneKw,
      perPhaseCapacityKw: this.zoneKw / 3,
      unmanagedLoadKw: ZONE_FIXED_KW + this.configChanges / 1000,
      children: [circuit('c-zone', ['m1', 'm2'], null), circuit('c-l1', ['m3'], 'L1')],
    });
  }

  private tree(): HierarchyNode {
    const own = this.station('own', false);
    return node({
      id: 'main',
      maxContinuousKw: this.mainKw,
      perPhaseCapacityKw: this.mainKw / 3,
      unmanagedLoadKw: this.mainFixedKw,
      children: [
        this.zonePanel(false),
        node({ type: 'circuit', id: 'c-own', maxContinuousKw: RATING_KW, stations: [own] }),
      ],
    });
  }

  /** Sends an allocation as the cycles do: lowered limits and retries first, raises after. */
  private send(
    allocation: ZoneAllocation,
    previous: readonly AppliedAllocation[],
    deliver: (stationDbId: string, kw: number) => 'accepted' | 'rejected' | 'timeout',
  ): AppliedAllocation[] {
    const byId = new Map(previous.map((e) => [e.stationDbId, e]));
    const stations = new Map(allocation.managed.map((s) => [s.id, s]));
    const entry = (stationDbId: string, allocatedKw: number, reserved: boolean) => {
      const pauses = allocation.pauses?.get(stationDbId);
      return {
        stationId: stations.get(stationDbId)?.stationId ?? stationDbId,
        stationDbId,
        allocatedKw,
        limit: byId.get(stationDbId)?.limit ?? UNKNOWN_LIMIT,
        ...(reserved ? { reserved: true as const } : {}),
        ...(pauses != null && pauses.length > 0 ? { pauses } : {}),
      };
    };
    const applied: AppliedAllocation[] = [
      ...allocation.allocations.map((a) => entry(a.stationDbId, a.allocatedKw, false)),
      ...[...allocation.reservedKw].map(([id, kw]) => entry(id, kw, true)),
    ];
    const retries = new Set(allocation.retries.map((r) => r.stationDbId));
    const commands: Command[] = [];
    for (const a of [...allocation.allocations, ...allocation.retries]) {
      if (stations.get(a.stationDbId)?.isOnline !== true) continue;
      const record = byId.get(a.stationDbId)?.limit;
      const same = Math.abs((record?.sentKw ?? Number.NaN) - a.allocatedKw) < 1e-6;
      if (!retries.has(a.stationDbId) && record?.state === 'accepted' && same) continue;
      const previousKw = mightEnforceKw(byId.get(a.stationDbId), { nowMs: this.nowMs });
      commands.push({
        stationDbId: a.stationDbId,
        commandId: `c${String(this.nowMs)}-${a.stationDbId}`,
        kw: a.allocatedKw,
        target: 'station',
        ...(previousKw != null ? { previousKw } : {}),
      });
    }
    const order = cutsBeforeRaises(commands, (c) => c.kw);
    const { cuts: first, raises } = order;
    let entries = entriesForCuts(applied, previous, first, new Set(), this.nowMs);
    const unanswered = new Set<string>();
    const run = (list: readonly Command[]): void => {
      for (const c of list) {
        const type = deliver(c.stationDbId, c.kw);
        if (type !== 'accepted') unanswered.add(c.stationDbId);
        entries = entries.map((e) =>
          e.stationDbId === c.stationDbId
            ? {
                ...e,
                limit: limitTransition(e.limit, {
                  type,
                  commandId: c.commandId,
                  atMs: this.nowMs,
                }),
              }
            : e,
        );
      }
    };
    run(first);
    if (raises.length > 0 && unanswered.size === 0 && !allocation.holdRaises) {
      const counted = new Map(
        applied.map((e) => [
          e.stationDbId,
          {
            countedKw: mightEnforceKw(byId.get(e.stationDbId), { nowMs: this.nowMs }),
            reserved: e.reserved === true,
          },
        ]),
      );
      try {
        entries = entriesForRaises(entries, raises, new Set(), this.nowMs, counted);
        run(raises);
      } catch {
        // R8: a station may hold more than the cycle counted, so the raises wait for the next one.
      }
    }
    return entries;
  }

  private member(id: Id, kw: number): 'accepted' | 'timeout' {
    if (this.silent.has(id)) return 'timeout';
    this.heldKw.set(id, Math.floor((kw / 0.69) * 10) * 0.069);
    return 'accepted';
  }

  async csmsCycle(): Promise<void> {
    this.raisedZone = false;
    const main = this.tree();
    const panel = main.children[0] as HierarchyNode;
    const config = zoneConfigOf(panel, 'equal_share');
    const zone = {
      panelId: 'zone',
      controllerDbId: 'lc',
      controllerOcppId: 'LC01',
      online: this.linkUp,
      status: this.status,
      statusAt: this.status == null ? null : new Date(this.statusAtMs),
      configHash: this.configHash,
    };
    const previous = expireWaits(this.csmsEntries, this.nowMs);
    const { roots } = withDelegatedZones([main], [zone], this.nowMs, () => config.hash);
    const allocation = await allocateZone({
      strategy: 'equal_share',
      hierarchy: roots,
      previous,
      storedLimits: new Map(),
      nowMs: this.nowMs,
      holdRaises: zoneBudgetUnconfirmed(zone, previous),
    });
    if ((allocation.sessionEnds?.length ?? 0) > 0) this.problems.push('the CSMS ends a session');
    if (allocation.pauses?.has('lc') === true) this.problems.push('the CSMS pauses a zone car');
    this.csmsEntries = this.send(allocation, previous, (id, kw) => {
      if (id === 'own') {
        if (!this.late) return this.member('own', kw);
        this.lateKw = kw;
        return 'timeout';
      }
      if (!this.linkUp || this.losing.budget) return 'timeout';
      if (this.runningHash == null) return 'rejected';
      const beforeKw = this.budgetKw;
      this.budgetKw = Math.floor((kw / 0.69) * 10) * 0.069;
      this.raisedZone = this.budgetKw > beforeKw;
      return this.losing.reply ? 'timeout' : 'accepted';
    });
    if (this.linkUp && !this.losing.budget && this.configHash !== config.hash) {
      this.runningHash = config.hash;
      this.configHash = config.hash;
    }
  }

  /** The controller: its zone under its budget, the members' limits, then the status. */
  async controllerCycle(): Promise<void> {
    if (this.runningHash == null) return;
    const panel = this.zonePanel(true);
    const fixedKw = panel.unmanagedLoadKw;
    const root: HierarchyNode = {
      ...panel,
      maxContinuousKw: Math.min(this.zoneKw, this.budgetKw + fixedKw),
      perPhaseCapacityKw: Math.min(this.zoneKw, this.budgetKw + fixedKw) / 3,
    };
    const previous = expireWaits(this.zoneEntries, this.nowMs);
    const allocation = await allocateZone({
      strategy: 'equal_share',
      hierarchy: [root],
      previous,
      storedLimits: new Map(),
      nowMs: this.nowMs,
    });
    this.zoneEntries = this.send(allocation, previous, (id, kw) => this.member(id as Id, kw));
    // A charger that may ignore its limit counts at its full power, whatever limit it accepted.
    const counted = MEMBERS.map((id): [string, number | null] => {
      const entry = this.zoneEntries.find((e) => e.stationDbId === id);
      const kw = mightEnforceKw(entry, { nowMs: this.nowMs });
      return [id, kw != null && id === this.ignoring ? ratingOf(id) : kw];
    });
    const known = new Map(counted.flatMap(([id, kw]) => (kw == null ? [] : [[id, kw] as const])));
    const least = new Map([...known].filter(([id]) => id === this.ignoring));
    if (!this.linkUp || this.losing.status) return;
    this.statusAtMs = this.nowMs;
    this.status = {
      schemaVersion: 2,
      configHash: this.runningHash,
      budgetKw: this.budgetKw,
      counted:
        known.size < counted.length
          ? null
          : { most: zoneLoad(panel, known), least: zoneLoad(panel, least) },
      members: [],
    };
  }

  read(): void {
    if (this.lateKw != null) this.member('own', this.lateKw);
    this.lateKw = null;
    for (const [id, car] of this.cars) {
      const kw = this.mostKw(id);
      car.readKw = kw < (id === 'm3' ? 1.38 : 4.14) - 0.01 ? 0 : kw;
      car.readAtMs = this.nowMs;
    }
  }
}

/** What is over its limit now, each car at the most it may draw. */
function overLimits(site: Site): string[] {
  const out: string[] = [];
  const zoneKw = MEMBERS.reduce((t, id) => t + site.mostKw(id), 0);
  // What nobody can lower: the fixed loads and the car at a charger that ignores its limit.
  const ignoredKw = site.ignoring == null ? 0 : site.mostKw(site.ignoring);
  const least = site.mainFixedKw + ZONE_FIXED_KW + ignoredKw;
  const mainKw = site.mainFixedKw + ZONE_FIXED_KW + zoneKw + site.mostKw('own');
  if (mainKw > Math.max(site.mainKw, least) + EPS_KW) {
    out.push(`main panel at ${mainKw.toFixed(1)} of ${site.mainKw.toFixed(1)} kW`);
  }
  if (zoneKw > Math.max(site.budgetKw, ignoredKw) + EPS_KW) {
    out.push(`zone at ${zoneKw.toFixed(1)} of its ${site.budgetKw.toFixed(1)} kW`);
  }
  const l1Kw = (site.mostKw('m1') + site.mostKw('m2')) / 3 + site.mostKw('m3');
  const ignoredL1Kw = site.ignoring === 'm3' ? ignoredKw : ignoredKw / 3;
  const fixedL1Kw = (site.mainFixedKw + ZONE_FIXED_KW) / 3;
  const mainL1Kw = fixedL1Kw + l1Kw + site.mostKw('own') / 3;
  if (mainL1Kw > Math.max(site.mainKw / 3, fixedL1Kw + ignoredL1Kw) + EPS_KW) {
    out.push(`main L1 at ${mainL1Kw.toFixed(1)} of ${(site.mainKw / 3).toFixed(1)} kW`);
  }
  if (l1Kw > Math.max(site.budgetKw / 3, ignoredL1Kw) + EPS_KW) {
    out.push(`zone L1 at ${l1Kw.toFixed(1)} of ${(site.budgetKw / 3).toFixed(1)} kW`);
  }
  return out;
}

/** plain: every charger follows; ignoring: one may not; absent: one never connected. */
type Kind = 'plain' | 'ignoring' | 'absent';

async function run(seed: number): Promise<{ failures: string[]; zoneKwh: number }> {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const big = next() < 0.5;
  const kind = pick<Kind>(['plain', 'ignoring', 'ignoring', 'absent']);
  const site = new Site(
    big ? 82.8 : 41.4,
    big ? 69 : 20.7,
    kind === 'ignoring' ? pick(['m1', 'm3']) : null,
    kind === 'absent' ? 'm2' : null,
  );
  const failures: string[] = [];
  const trail: string[] = [];
  const clean = (): boolean => failures.length === 0;
  let zoneKwh = 0;
  /** The fixed load when a budget last reached the controller. */
  let loadAtReachKw = 0;
  const step = async (label: string): Promise<void> => {
    site.nowMs += STEP_MS;
    site.read();
    await site.csmsCycle();
    await site.controllerCycle();
    // The controller's status reaches the CSMS before its next cycle.
    zoneKwh += (MEMBERS.reduce((t, id) => t + site.mostKw(id), 0) * STEP_MS) / 3_600_000;
    // More load than when a budget last arrived, or a station that does not answer: nobody can
    // lower those limits.
    if (site.linkUp && !site.losing.budget) loadAtReachKw = site.mainFixedKw;
    const cutOff = site.mainFixedKw > loadAtReachKw;
    // While the station outside has not followed its limit yet, more load is nobody's to undo,
    // but no budget may go up beside it.
    const waiting = site.lateKw != null && !site.raisedZone;
    const over = cutOff || waiting || site.silent.size > 0 ? [] : overLimits(site);
    for (const p of [...over, ...site.problems.splice(0)]) {
      failures.push(
        `run ${String(seed)} (${kind} ${site.ignoring ?? ''}) ${p} after ${label}; ${trail.slice(-6).join(', ')}`,
      );
    }
  };
  for (let i = 0; i < 4; i++) await step('the start');
  for (let i = 0; i < 70 && clean(); i++) {
    const x = next();
    let event: string;
    if (x < 0.3) {
      site.mainFixedKw = pick(big ? [0, 10, 30, 50, 65, 75] : [0, 5, 15, 25, 30, 35]);
      event = `load ${String(site.mainFixedKw)}`;
    } else if (x < 0.65) {
      const id = pick(STATIONS);
      event = `${site.cars.has(id) ? 'stop' : 'start'} ${id}`;
      if (site.cars.has(id)) site.cars.delete(id);
      else site.start(id);
    } else if (x < 0.7) {
      site.linkUp = !site.linkUp;
      event = `link ${String(site.linkUp)}`;
    } else if (x < 0.87) {
      const what = pick(['status', 'status', 'reply', 'reply', 'budget'] as const);
      site.losing[what] = !site.losing[what];
      event = `losing ${what} ${String(site.losing[what])}`;
    } else if (x < 0.91) {
      site.late = !site.late;
      event = `late ${String(site.late)}`;
    } else if (x < 0.96) {
      site.configChanges += 1;
      event = 'new configuration';
    } else {
      const id = pick(['m2', 'm3'] as const);
      if (!site.silent.delete(id)) site.silent.add(id);
      event = `silent ${[...site.silent].join('+')}`;
    }
    trail.push(event);
    const steps = 1 + Math.floor(next() * 4);
    // What was lost needs one cycle to be known and one to be put right.
    for (let n = 0; n < steps && clean(); n++) await step(event);
  }
  // Everything well again: a car in the zone charges within a minute, whatever else is true.
  site.linkUp = true;
  Object.assign(site.losing, { status: false, budget: false, reply: false });
  site.silent.clear();
  site.late = false;
  site.cars.clear();
  site.mainFixedKw = 0;
  for (let i = 0; i < 9; i++) await step('all well');
  site.start('m3');
  for (let i = 0; i < 6; i++) await step('all well, a car starts');
  // The small zone (17.7 kW) is full with one charger that nothing limits (22 kW).
  if ((kind === 'plain' || big) && site.mostKw('m3') < 1.38) {
    failures.push(`run ${String(seed)} (${kind}) no power for a car although all is well`);
  }
  return { failures, zoneKwh };
}

describe('a controller zone over an hour of random events', () => {
  it('keeps main panel, zone and phase within their limits in every step, and gives power', async () => {
    const failures: string[] = [];
    let zoneKwh = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const result = await run(seed);
      failures.push(...result.failures);
      zoneKwh += result.zoneKwh;
    }
    expect(failures).toEqual([]);
    // Not by giving nothing.
    expect(zoneKwh / RUNS).toBeGreaterThan(2);
  }, 30_000);
});
