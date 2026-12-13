// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Public issue 76, after beta.18, on the reporter's site (discussion 64): one
// circuit of 115 A per phase at Continuous Load 100 % for the whole site, an
// OCPP 1.6 eM4 master with seven extenders (16 EVSEs, eight Station Units of
// 3 x 32 A, two EVSEs each), EVSE Default Limits, tariff current limits of
// 6 A, 12 A and 32 A. Load management pauses charging cars although the
// circuit carries every car's 6 A floor (16 x 6 A = 96 A of 115 A), and holds
// each pause 15 minutes. The cases pin the wanted behavior: no pause while
// the floors fit. Set LM_TIMELINE=1 to print each scenario cycle by cycle.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';
import {
  limitMightKw,
  limitTransition,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';
import { allocateSite, type SiteAllocation } from '../load-management-site-allocation.js';
import { PAUSE_HOLD_MS, sessionFloorsKw } from '@evtivity/load-rules/load-management-rules';
import type { AppliedAllocation, AppliedPause } from '@evtivity/load-rules/load-limit-records';
import type { AppliedEvseDefault } from '@evtivity/load-rules/evse-limit-profiles';
import { withEvseReadings } from '@evtivity/load-rules/load-limit-might';
import type {
  EvseSessionInfo,
  HierarchyNode,
  StationEvseInfo,
  StationPowerInfo,
} from '@evtivity/load-rules/load-management-model';
import {
  makeStation,
  resetLoadManagementService,
} from './helpers/load-management-service-fixtures.js';

vi.mock('postgres', () => ({
  default: vi.fn(() => vi.fn()),
}));
vi.mock('@evtivity/database', async () =>
  (await import('./helpers/load-management-service-mocks.js')).databaseMock(),
);
vi.mock('drizzle-orm', async () =>
  (await import('./helpers/load-management-service-mocks.js')).drizzleMock(),
);
vi.mock('@evtivity/lib/pubsub-instance', async () =>
  (await import('./helpers/load-management-service-mocks.js')).pubsubInstanceMock(),
);

beforeEach(resetLoadManagementService);

const V = 230;
const PER_A = (V * 3) / 1000;
/** The reporter's circuit: 115 A per phase at Continuous Load 100 %. */
const CIRCUIT_A = 115;
const CIRCUIT_KW = CIRCUIT_A * PER_A;
const EVSES = 16;
const NOW = Date.parse('2026-12-08T10:00:00Z');
const STARTED = Date.parse('2026-12-08T09:00:00Z');
const CYCLE_MS = 10_000;
/** The OCPP server drops a CALL still queued 30 s after it was made. */
const QUEUE_DROP_MS = 30_000;
/** An awaited cut answered later than this after its publish ends unconfirmed. */
const CUT_MAX_WAIT_MS = 15_000;
/** Cycles a car takes to draw after its default is raised from 0 A (30 to 60 s). */
const CAR_LAG_CYCLES = 4;
// Equal Share at 3 s only for now, by owner decision (the model also takes Priority Based and 0.9 or 2 s).
const STRATEGIES: readonly LoadAllocationStrategy[] = ['equal_share'];
const DELAYS: readonly number[] = [3_000];
const PRINT = process.env['LM_TIMELINE'] != null;

const boxOf = (n: number): string => `u${String(Math.ceil(n / 2))}`;

function evseOf(n: number): StationEvseInfo {
  return {
    evseNumber: n,
    unitId: boxOf(n),
    kind: 'ac',
    typedKind: 'ac',
    ratingA: 32,
    ratingKw: 32 * PER_A,
  };
}

interface Car {
  evse: number;
  capA: number;
  priority?: number;
}

/** A car on its EVSE, started in EVSE order, drawing `drawA` per phase (read 5 s ago). */
function session(c: Car, drawA: number, readAtMs: number): EvseSessionInfo {
  return {
    sessionId: `ses_${String(c.evse)}`,
    transactionId: `tx-${String(c.evse)}`,
    evseDbId: `evs_${String(c.evse)}`,
    evseNumber: c.evse,
    unitId: boxOf(c.evse),
    kind: 'ac',
    ratingKw: 32 * PER_A,
    ratingA: 32,
    tariffId: `trf_${String(c.capA)}`,
    tariffMaxCurrentA: c.capA >= 32 ? null : c.capA,
    tariffLoadPriority: c.priority ?? 5,
    phases: 'L1L2L3',
    startedAt: new Date(STARTED + c.evse * 60_000),
    drawKw: drawA * PER_A,
    drawA,
    drawAAtMs: readAtMs,
  };
}

/** `box`: the budget (A) and Continuous Load (%) of a unit box other than the reporter's. */
function master(
  sessions: EvseSessionInfo[],
  box: { unitId: string; maxCurrentA: number; percent: number } | null = null,
): StationPowerInfo {
  return makeStation({
    id: 'sta',
    stationId: 'EM4-MASTER',
    circuitId: 'c1',
    maxPowerKw: EVSES * 32 * PER_A,
    rateUnit: 'A',
    supportedRateUnits: [],
    circuitVoltageV: V,
    circuitPhases: 3,
    circuitCapacityKw: CIRCUIT_KW,
    limitMethod: 'evse_defaults_l0',
    usesUnits: true,
    stationEvses: Array.from({ length: EVSES }, (_, i) => evseOf(i + 1)),
    unitEvses: Array.from({ length: EVSES }, (_, i) => ({
      evseNumber: i + 1,
      unitId: boxOf(i + 1),
      kind: 'ac' as const,
      ratingA: 32,
      ratingKw: 32 * PER_A,
    })),
    unitBudgets: Array.from({ length: EVSES / 2 }, (_, i) => ({
      unitId: `u${String(i + 1)}`,
      kind: 'ac' as const,
      maxCurrentA: box?.unitId === `u${String(i + 1)}` ? box.maxCurrentA : 32,
      phases: 3,
      maxPowerKw: null,
      continuousLoad: {
        percent: box?.unitId === `u${String(i + 1)}` ? box.percent : 100,
        source: 'set' as const,
      },
    })),
    sessions,
    hasActiveSession: sessions.length > 0,
    currentDrawKw: sessions.reduce((t, s) => t + (s.drawKw ?? 0), 0),
  });
}

function hierarchy(station: StationPowerInfo): HierarchyNode[] {
  const common = {
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: station.currentDrawKw,
    phases: 3,
    voltageV: V,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
  };
  const circuit: HierarchyNode = {
    ...common,
    type: 'circuit',
    id: 'c1',
    name: 'Installation',
    maxContinuousKw: CIRCUIT_KW,
    stations: [station],
    children: [],
    breakerRatingAmps: CIRCUIT_A,
    perPhaseCapacityKw: null,
  };
  return [
    {
      ...common,
      type: 'panel',
      id: 'p1',
      name: 'Main',
      maxContinuousKw: 400 * PER_A,
      stations: [],
      children: [circuit],
      breakerRatingAmps: 400,
      perPhaseCapacityKw: (400 * PER_A) / 3,
    },
  ];
}

function accepted(a: number, atMs: number, priorA: number | null): LimitRecord {
  return {
    state: 'accepted',
    commandId: `cmd-${String(atMs)}-${String(a)}`,
    sentKw: a * PER_A,
    mightKw: a * PER_A,
    acceptedAtMs: atMs,
    sentAtMs: atMs - 1_000,
    priorLimitKw: priorA == null ? null : priorA * PER_A,
  };
}

function defaultOf(n: number, limit: LimitRecord, a: number): AppliedEvseDefault {
  return {
    evseNumber: n,
    unitId: boxOf(n),
    kind: 'ac',
    limitA: a,
    limitKw: a * PER_A,
    rateUnit: 'A',
    stackLevel: 0,
    ratingKw: 32 * PER_A,
    limit,
  };
}

function entry(defaults: AppliedEvseDefault[], pauses: AppliedPause[]): AppliedAllocation {
  return {
    stationId: 'EM4-MASTER',
    stationDbId: 'sta',
    allocatedKw: defaults.reduce((t, d) => t + d.limitKw, 0),
    limit: { state: 'unknown' },
    method: 'evse_defaults',
    evseDefaults: defaults,
    ...(pauses.length > 0 ? { pauses } : {}),
  } as unknown as AppliedAllocation;
}

/** What the station holds for one EVSE, and what its car draws. */
interface EvseState {
  record: AppliedEvseDefault;
  /** The A the station accepted last: what a following car may draw. */
  inForceA: number;
  raisedAtCycle: number | null;
}

/**
 * The reporter's master, cycle by cycle: each cycle runs `allocateSite` on the
 * stored records, then the station answers the changed defaults one CALL at a
 * time, `delayMs` apart, cuts first (the send order). An awaited cut answered
 * after 15 s ends unconfirmed: its record is lost at the higher of sent and
 * held and the send's raises do not go out. A CALL answered more than 30 s
 * after the publish is dropped by the OCPP server: lost, 30 s backoff. Cars
 * draw what is in force, a raised car only CAR_LAG_CYCLES cycles later.
 */
class MasterModel {
  readonly lines: string[] = [];
  cycle = 0;
  pauses: AppliedPause[] = [];
  readonly evses = new Map<number, EvseState>();
  last: SiteAllocation | null = null;
  pausedHistory: string[][] = [];
  limitHistory: number[] = [];

  constructor(
    readonly cars: Car[],
    readonly strategy: LoadAllocationStrategy,
    readonly delayMs: number,
    inForceA: (n: number) => number = () => 0,
  ) {
    for (let n = 1; n <= EVSES; n += 1) {
      const a = inForceA(n);
      this.evses.set(n, {
        record: defaultOf(n, accepted(a, NOW - 60_000, a), a),
        inForceA: a,
        raisedAtCycle: null,
      });
    }
  }

  nowMs(): number {
    return NOW + this.cycle * CYCLE_MS;
  }

  paused(): Set<string> {
    return new Set(this.pauses.map((p) => p.sessionId));
  }

  drawOf(car: Car): number {
    const e = this.evses.get(car.evse);
    if (e == null || this.paused().has(`ses_${String(car.evse)}`)) return 0;
    if (e.raisedAtCycle != null && this.cycle - e.raisedAtCycle < CAR_LAG_CYCLES) return 0;
    return Math.min(e.inForceA, car.capA);
  }

  /** While offline the station sends no reading and gets no limit (null: online). */
  offlineSinceMs: number | null = null;

  station(): StationPowerInfo {
    const readAt = (this.offlineSinceMs ?? this.nowMs()) - 5_000;
    const station = master(this.cars.map((c) => session(c, this.drawOf(c), readAt)));
    return this.offlineSinceMs == null ? station : { ...station, isOnline: false };
  }

  /** The connection drops (an OCPP server restart): no reading, no answer. */
  goOffline(): void {
    this.offlineSinceMs = this.nowMs();
    this.lines.push('-- the connection drops --');
  }

  /** The station connects again without a BootNotification: its sessions and records go on. */
  reconnectWithoutBoot(): void {
    this.offlineSinceMs = null;
    this.lines.push('-- reconnect, no BootNotification --');
  }

  /** A boot: every record unknown, no known bound before the next send. */
  boot(): void {
    for (const [n, e] of this.evses) {
      e.record = { ...e.record, limit: { state: 'unknown' } as LimitRecord };
      this.evses.set(n, e);
    }
    this.lines.push(`-- boot: every default unknown --`);
  }

  /** Send every default again (the 5 minute refresh), all in one queue. */
  async run(options: { refresh?: boolean } = {}): Promise<SiteAllocation> {
    this.cycle += 1;
    const nowMs = this.nowMs();
    const station = this.station();
    const out = await allocateSite({
      siteId: 'site-1',
      strategy: this.strategy,
      hierarchy: hierarchy(station),
      stations: [station],
      previous: [
        entry(
          [...this.evses.values()].map((e) => e.record),
          this.pauses,
        ),
      ],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs,
    });
    this.last = out;
    const reserved = out.reservedKw.get('sta');
    const notInForce = [...this.evses]
      .filter(([, e]) => e.record.limit?.state !== 'accepted')
      .map(([n, e]) => `${String(n)}:${e.record.limit?.state ?? '-'}`);
    this.pauses = out.pauses?.get('sta') ?? [];
    const values = new Map((out.evseDefaults.get('sta') ?? []).map((v) => [v.evseNumber, v]));
    const alloc =
      [...out.allocations, ...out.retries].find((a) => a.stationDbId === 'sta')?.allocatedKw ?? 0;
    const floorsKw = sessionFloorsKw(station);
    this.send(values, out.raiseHeld?.has('sta') === true, options.refresh === true);
    const amps = this.cars
      .map((c) => `${String(c.evse)}:${String(values.get(c.evse)?.limitA ?? '-')}`)
      .join(' ');
    const paused = [...this.paused()].map((s) => s.replace('ses_', 'EVSE ')).sort();
    this.pausedHistory.push(paused);
    const limitKw = [...values.values()].reduce((t, v) => t + v.limitKw, 0);
    this.limitHistory.push(limitKw);
    const reason =
      reserved != null
        ? `reserved at ${reserved.toFixed(1)} kW (room capped there), floors ${floorsKw.toFixed(1)} kW`
        : `not reserved, floors ${floorsKw.toFixed(1)} kW`;
    this.lines.push(
      `c${String(this.cycle)}: allocation ${alloc.toFixed(1)} kW, defaults ${limitKw.toFixed(1)} kW ` +
        `(${(limitKw / PER_A).toFixed(1)} A) [${amps}] paused [${paused.join(', ')}] ` +
        `${reason}; not in force before [${notInForce.join(' ')}]` +
        (out.raiseHeld?.has('sta') === true ? '; raises held' : ''),
    );
    return out;
  }

  /** The station answers the changed defaults in send order, one at a time. */
  private send(
    values: Map<number, { limitA: number | null; limitKw: number }>,
    raisesHeld: boolean,
    refresh: boolean,
  ): void {
    const nowMs = this.nowMs();
    const changes = [...values]
      .map(([n, v]) => ({ n, a: v.limitA ?? 0, e: this.evses.get(n) }))
      .filter((c): c is { n: number; a: number; e: EvseState } => c.e != null)
      .filter(({ a, e }) => {
        const r = e.record.limit;
        if (r?.state === 'lost' && r.retryAfterMs != null && r.retryAfterMs > nowMs) return false;
        return refresh || r?.state !== 'accepted' || Math.abs((e.record.limitA ?? 0) - a) > 1e-9;
      });
    const cuts = changes.filter(({ a, e }) => a < e.inForceA - 1e-9);
    const raises = changes.filter(({ a, e }) => !(a < e.inForceA - 1e-9));
    let index = 0;
    /** Answers one CALL; true when it is a cut that ended unconfirmed. */
    const answer = (c: { n: number; a: number; e: EvseState }, isCut: boolean): boolean => {
      index += 1;
      const atMs = index * this.delayMs;
      const priorA = c.e.record.limit?.state === 'unknown' ? null : c.e.inForceA;
      const lost = (backoff: boolean): LimitRecord => ({
        state: 'lost',
        commandId: `cmd-${String(nowMs)}-${String(c.n)}`,
        sentKw: c.a * PER_A,
        mightKw: priorA == null ? null : Math.max(c.a, priorA) * PER_A,
        priorLimitKw: priorA == null ? null : priorA * PER_A,
        sentAtMs: nowMs,
        ...(backoff ? { refusals: 1, retryAfterMs: nowMs + QUEUE_DROP_MS } : {}),
      });
      if (atMs > QUEUE_DROP_MS) {
        c.e.record = defaultOf(c.n, lost(true), c.a);
        return isCut;
      }
      if (isCut && atMs > CUT_MAX_WAIT_MS) {
        c.e.record = defaultOf(c.n, lost(false), c.a);
        return true;
      }
      if (c.a > 0 && c.e.inForceA === 0) c.e.raisedAtCycle = this.cycle;
      c.e.record = defaultOf(c.n, accepted(c.a, nowMs + atMs, priorA), c.a);
      c.e.inForceA = c.a;
      return false;
    };
    let cutUnconfirmed = false;
    for (const c of cuts) if (answer(c, true)) cutUnconfirmed = true;
    if (raisesHeld || cutUnconfirmed) return;
    for (const c of raises) answer(c, false);
  }

  print(title: string): void {
    if (PRINT) console.log(`${title}\n${this.lines.join('\n')}`);
  }
}

/** The reporter's eight cars, one per box, on 6 A, 12 A and 32 A tariffs. */
const EIGHT: Car[] = [
  { evse: 1, capA: 6 },
  { evse: 3, capA: 12 },
  { evse: 5, capA: 32 },
  { evse: 7, capA: 6 },
  { evse: 9, capA: 12 },
  { evse: 11, capA: 32 },
  { evse: 13, capA: 6 },
  { evse: 15, capA: 12 },
];

/** Runs `cycles` cycles and returns the pauses each cycle stored. */
async function runCycles(model: MasterModel, cycles: number): Promise<void> {
  for (let i = 0; i < cycles; i += 1) await model.run();
}

/** Runs cycles until every car had time to draw what it was given (the steady state). */
async function settle(model: MasterModel): Promise<void> {
  await runCycles(model, 2 * CAR_LAG_CYCLES);
  model.lines.push('-- steady --');
}

const sessionsPausedIn = (model: MasterModel, from = 0): string[] =>
  [...new Set(model.pausedHistory.slice(from).flat())].sort();

// ---------------------------------------------------------------------------
// The mechanisms, one cycle each
// ---------------------------------------------------------------------------

describe('issue 76 mechanisms on the reporter site (one cycle)', () => {
  const run = async (
    cars: Car[],
    records: (n: number) => LimitRecord,
    limitA: (n: number) => number,
    pauses: AppliedPause[] = [],
    draw: (c: Car) => number | null = (c) => limitA(c.evse),
    box: { unitId: string; maxCurrentA: number; percent: number } | null = null,
  ) => {
    const station = master(
      cars.map((c) => {
        const a = draw(c);
        if (a != null) return session(c, a, NOW - 5_000);
        // No meter value since the session started.
        const unread = session(c, 0, 0);
        delete unread.drawA;
        delete unread.drawKw;
        delete unread.drawAAtMs;
        return unread;
      }),
      box,
    );
    const defaults = Array.from({ length: EVSES }, (_, i) =>
      defaultOf(i + 1, records(i + 1), limitA(i + 1)),
    );
    const out = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: hierarchy(station),
      stations: [station],
      previous: [entry(defaults, pauses)],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: NOW,
    });
    return {
      paused: (out.pauses?.get('sta') ?? []).map((p) => p.sessionId).sort(),
      pauses: out.pauses?.get('sta') ?? [],
      reserved: out.reservedKw.has('sta'),
      defaultsA: new Map(
        (out.evseDefaults.get('sta') ?? []).map((v) => [v.evseNumber, v.limitA ?? 0]),
      ),
      breachUnits: (out.unboundBreaches ?? [])
        .filter((n) => n.nodeType === 'unit')
        .map((n) => n.nodeId),
    };
  };
  /** `run` on a circuit of `circuitA` per phase instead of 115 A. */
  const runOnCircuit = async (
    cars: Car[],
    records: (n: number) => LimitRecord,
    limitA: (n: number) => number,
    pauses: AppliedPause[],
    circuitA: number,
  ) => {
    const station = {
      ...master(cars.map((c) => session(c, limitA(c.evse), NOW - 5_000))),
      circuitCapacityKw: circuitA * PER_A,
    };
    const tree = hierarchy(station);
    const circuit = tree[0]?.children[0];
    if (circuit != null) circuit.maxContinuousKw = circuitA * PER_A;
    const out = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: tree,
      stations: [station],
      previous: [
        entry(
          Array.from({ length: EVSES }, (_, i) => defaultOf(i + 1, records(i + 1), limitA(i + 1))),
          pauses,
        ),
      ],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: NOW,
    });
    const list = out.pauses?.get('sta') ?? [];
    return { paused: list.map((p) => p.sessionId).sort(), pauses: list };
  };
  const capOf = (n: number): number => EIGHT.find((c) => c.evse === n)?.capA ?? 0;
  const shareA = (n: number): number =>
    EIGHT.some((c) => c.evse === n) ? Math.min(capOf(n), 15) : 0;
  const ok = (n: number): LimitRecord => accepted(shareA(n), NOW - 60_000, shareA(n));

  it('control: eight cars on accepted defaults that fit are not paused', async () => {
    const out = await run(EIGHT, ok, shareA);
    expect(out.reserved).toBe(false);
    expect(out.paused).toEqual([]);
  });

  // Cause A. A boot (also a refusal or a config save) leaves every default
  // with no known bound. `connectorFloorsFitBoxes` holds an unbound EVSE's
  // 32 A rating in its box (32 A), so the box "cannot carry its floors"
  // whatever is paused, and `nextPause` pauses every car of the circuit.
  it('A: a boot while eight cars charge pauses none of them', async () => {
    const out = await run(EIGHT, () => ({ state: 'unknown' }) as LimitRecord, shareA);
    expect(out.paused, 'paused by the boot').toEqual([]);
  });

  it('A: one unknown idle default pauses no car in another box', async () => {
    const out = await run(
      EIGHT,
      (n) => (n === 2 ? ({ state: 'unknown' } as LimitRecord) : ok(n)),
      shareA,
    );
    expect(
      out.paused.filter((id) => id !== 'ses_1'),
      'paused in boxes 2 to 8',
    ).toEqual([]);
  });

  // A send after a boot carries no prior bound (`priorLimitKw` null). An
  // accepted record counts at its prior bound until a reading after the
  // acceptance shows the car follows (`limitPartKw`), so a car that plugs in
  // on such an EVSE before its first reading counts with no bound: Cause A.
  it('A: a car that plugs in on a default accepted after a boot pauses no one', async () => {
    const seven = EIGHT.slice(0, 7);
    const records = (n: number): LimitRecord => (n === 15 ? accepted(0, NOW - 3_000, null) : ok(n));
    const out = await run(
      EIGHT,
      records,
      (n) => (n === 15 ? 0 : shareA(n)),
      [],
      (c) => (seven.includes(c) ? shareA(c.evse) : null),
    );
    expect(out.paused, 'paused by the plug-in').toEqual([]);
  });

  // A pause recorded before the boot is keyed by its session, which the
  // station resumes (same transaction). The boot clears it (I6, D2: the state
  // module's boot transition, database load-management-state.test.ts), so the
  // cycle after the boot reads no pause and pauses nothing while the floors fit.
  it('A: a pause held before the boot does not hold the resumed session while the floors fit', async () => {
    const out = await run(EIGHT, () => ({ state: 'unknown' }) as LimitRecord, shareA, []);
    expect(out.paused, 'held across the boot').toEqual([]);
  });

  // I3: a real box shortfall (two cars in a box of 10 A at 100 %: 12 A of
  // floors) pauses one car of that box, the one that started last, and none
  // in another box.
  it('I3: a box shortfall pauses only a car of that box', async () => {
    const cars: Car[] = [{ evse: 1, capA: 32 }, { evse: 2, capA: 32 }, ...EIGHT.slice(1)];
    const a = (n: number): number => (cars.some((c) => c.evse === n) ? 5 : 0);
    const out = await run(
      cars,
      (n) => accepted(a(n), NOW - 60_000, a(n)),
      a,
      [],
      (c) => a(c.evse),
      { unitId: 'u1', maxCurrentA: 10, percent: 100 },
    );
    expect(out.paused).toEqual(['ses_2']);
    expect(out.pauses[0]?.held, 'decided on limits in force').toBe(true);
  });

  // I2: an unbound EVSE whose rating alone passes its box (32 A in a box of
  // 25.6 A at 80 %) is a shortfall no pause clears. No session is paused; the
  // car beside it waits at 0 A with no pause record (I1), and the box is the
  // recorded unavoidable breach (R7).
  it('I2: an unbound EVSE alone over its box pauses no one; its box neighbor waits at 0 A, breach recorded', async () => {
    const out = await run(
      EIGHT,
      (n) => (n === 2 ? ({ state: 'unknown' } as LimitRecord) : ok(n)),
      shareA,
      [],
      (c) => shareA(c.evse),
      { unitId: 'u1', maxCurrentA: 32, percent: 80 },
    );
    expect(out.paused).toEqual([]);
    expect(out.defaultsA.get(1), 'EVSE 1 beside the unbound EVSE 2').toBe(0);
    expect(out.defaultsA.get(3) ?? 0).toBeGreaterThan(0);
    expect(out.breachUnits).toEqual(['u1']);
  });

  // I4: a pause decided while a limit of the station was not in force (here a
  // default lost while every 6 A tariff car cannot fit) is not held: it lifts in
  // the first cycle the floors fit; one decided on limits in force holds 15
  // minutes.
  it('I4: a pause decided beside a lost default is not held and lifts once the floors fit', async () => {
    const cars = Array.from({ length: 8 }, (_, i) => ({ evse: i * 2 + 1, capA: 6 }));
    const six = (n: number): number => (n % 2 === 1 ? 6 : 0);
    const lostOne = (n: number): LimitRecord =>
      n === 3
        ? { ...accepted(6, NOW - 60_000, 6), state: 'lost', mightKw: 6 * PER_A }
        : accepted(six(n), NOW - 60_000, six(n));
    // 40 A of circuit for 48 A of floors: a real shortage, decided while EVSE 3 is lost.
    const short = await runOnCircuit(cars, lostOne, six, [], 40);
    expect(short.paused.length).toBeGreaterThan(0);
    expect(short.pauses.every((p) => p.held === false)).toBe(true);
    // A cycle later the circuit carries the floors again (115 A): the pause lifts at once.
    const lifted = await run(
      cars,
      (n) => accepted(six(n), NOW - 50_000, six(n)),
      six,
      short.pauses,
    );
    expect(lifted.paused).toEqual([]);
    // The same pause decided on limits in force holds (`held` true) for 15 minutes.
    const held = short.pauses.map((p) => ({ ...p, held: true }));
    const kept = await run(cars, (n) => accepted(six(n), NOW - 50_000, six(n)), six, held);
    expect(kept.paused).toEqual(short.paused);
  });

  // Cause B. A default the OCPP server reports timed out is lost, so the
  // station is reserved. `shortStations` caps a reserved station's room at its
  // reservation (`reservedRoomKw`): what its records might enforce now, or its
  // draw. A car at 0 A (plugged in, or a pause that may lift) adds a 6 A floor
  // that reservation does not hold, so the station is short and R3 pauses.
  it('B: a car that plugs in beside a timed-out default pauses no one (7 cars on 6 A)', async () => {
    const six = (n: number): number => (n <= 13 && n % 2 === 1 ? 6 : 0);
    const cars = Array.from({ length: 8 }, (_, i) => ({ evse: i * 2 + 1, capA: 6 }));
    const records = (n: number): LimitRecord =>
      n === 1
        ? {
            ...accepted(6, NOW - 60_000, 6),
            state: 'lost',
            refusals: 1,
            retryAfterMs: NOW + 20_000,
          }
        : accepted(six(n), NOW - 60_000, six(n));
    const out = await run(cars, records, six);
    expect(out.reserved).toBe(true);
    expect(out.paused, 'paused beside the timed-out default').toEqual([]);
  });

  it('B: four pauses whose hold ended lift beside a timed-out default (four cars on 6 A)', async () => {
    const cars = Array.from({ length: 8 }, (_, i) => ({ evse: i * 2 + 1, capA: 6 }));
    const running = (n: number): number => (n <= 7 && n % 2 === 1 ? 6 : 0);
    const ids = cars.map((c) => `ses_${String(c.evse)}`);
    const pauses = cars.slice(4).map((c) => ({
      sessionId: `ses_${String(c.evse)}`,
      pausedAtMs: NOW - PAUSE_HOLD_MS,
      rootSessionIds: ids.filter((x) => x !== `ses_${String(c.evse)}`),
      verdict: 'followed' as const,
    }));
    const records = (n: number): LimitRecord =>
      n === 1
        ? {
            ...accepted(6, NOW - 60_000, 6),
            state: 'lost',
            refusals: 1,
            retryAfterMs: NOW + 20_000,
          }
        : accepted(running(n), NOW - 60_000, running(n));
    const out = await run(cars, records, running, pauses);
    expect(out.reserved).toBe(true);
    expect(out.paused, 'still paused beside the timed-out default').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The reporter's four scenarios, cycle by cycle, through the master model
// ---------------------------------------------------------------------------

describe('issue 76 reporter scenarios (master model, 115 A, 3 x 32 A boxes)', () => {
  for (const strategy of STRATEGIES) {
    for (const delayMs of DELAYS) {
      const tag = `${strategy}, ${String(delayMs)} ms per answer`;

      // Scenario 1: after the update or a master boot all 16 EVSEs sit at 0 A
      // though every SetChargingProfile is accepted, with no breach warning,
      // and charging resumes only after about 15 minutes. The station resumes
      // its sessions (same transactions, no end).
      it(`1: a boot with eight cars charging pauses none and every car resumes within a few cycles (${tag})`, async () => {
        const model = new MasterModel(EIGHT, strategy, delayMs);
        await settle(model);
        const from = model.pausedHistory.length;
        model.boot();
        await runCycles(model, 6);
        model.print(`scenario 1, ${tag}`);
        expect(sessionsPausedIn(model, from), model.lines.join('\n')).toEqual([]);
        for (const c of EIGHT)
          expect(model.evses.get(c.evse)?.inForceA ?? 0, model.lines.join('\n')).toBeGreaterThan(0);
      });

      // Scenario 1, continued: the boot's pauses end after 15 minutes. They lift
      // and no car is paused again (the reporter saw flapping after resuming).
      it(`1b: after a boot's pauses end, every car resumes and none pauses again (${tag})`, async () => {
        const model = new MasterModel(EIGHT, strategy, delayMs);
        await settle(model);
        model.boot();
        await runCycles(model, 3);
        model.pauses = model.pauses.map((p) => ({
          ...p,
          pausedAtMs: p.pausedAtMs - PAUSE_HOLD_MS,
        }));
        model.lines.push('-- the pauses are 15 minutes old --');
        const from = model.pausedHistory.length;
        await runCycles(model, 10);
        model.print(`scenario 1b, ${tag}`);
        expect(sessionsPausedIn(model, from + 1), model.lines.join('\n')).toEqual([]);
        for (const c of EIGHT) {
          expect(model.evses.get(c.evse)?.inForceA ?? 0, model.lines.join('\n')).toBeGreaterThan(0);
        }
      });

      // Scenario 1c (owner decision 2026-12-08): the reporter's 15 minutes at 0 A came
      // right after an update. That restarts the OCPP server: the master loses its
      // connection for 30 to 60 s and reconnects without a BootNotification, its
      // transactions going on. No car may pause while the floors fit, and every car
      // is back at its share within a few cycles.
      it(`1c: a reconnect without a boot after 50 s offline pauses no car (${tag})`, async () => {
        const model = new MasterModel(EIGHT, strategy, delayMs);
        await settle(model);
        const shares = new Map(EIGHT.map((c) => [c.evse, model.evses.get(c.evse)?.inForceA ?? 0]));
        model.goOffline();
        await runCycles(model, 5);
        model.reconnectWithoutBoot();
        await runCycles(model, 6);
        model.print(`scenario 1c, ${tag}`);
        expect(sessionsPausedIn(model), model.lines.join('\n')).toEqual([]);
        for (const c of EIGHT) {
          expect(model.evses.get(c.evse)?.inForceA ?? 0, model.lines.join('\n')).toBeCloseTo(
            shares.get(c.evse) ?? 0,
            6,
          );
        }
      });

      // Scenario 2: six cars connected, three charging. The limit is 27.6 kW
      // (40 A), a cycle raises it to 38.5 kW and the next cuts it again
      // before the paused cars draw.
      it(`2: six cars, three of them paused 15 minutes ago: they resume, nothing pauses again or is cut back before the lifted cars draw (${tag})`, async () => {
        const six = EIGHT.slice(0, 6);
        const charging = six.slice(0, 3);
        const model = new MasterModel(six, strategy, delayMs, (n) => {
          const c = charging.find((x) => x.evse === n);
          return c == null ? 0 : Math.min(c.capA, 32);
        });
        const ids = six.map((c) => `ses_${String(c.evse)}`);
        model.pauses = six.slice(3).map((c) => ({
          sessionId: `ses_${String(c.evse)}`,
          pausedAtMs: NOW - PAUSE_HOLD_MS,
          rootSessionIds: ids.filter((x) => x !== `ses_${String(c.evse)}`),
          verdict: 'followed' as const,
        }));
        await runCycles(model, 8);
        model.print(`scenario 2, ${tag}`);
        expect(sessionsPausedIn(model), model.lines.join('\n')).toEqual([]);
        // No default of a lifted car goes down while it has not started drawing.
        for (const c of six.slice(3)) {
          const e = model.evses.get(c.evse);
          expect(e?.inForceA ?? 0, model.lines.join('\n')).toBeGreaterThan(0);
        }
        const limits = model.limitHistory;
        for (let i = 1; i < limits.length; i += 1) {
          expect(
            limits[i] ?? 0,
            `cycle ${String(i + 1)} cut back\n${model.lines.join('\n')}`,
          ).toBeGreaterThanOrEqual((limits[i - 1] ?? 0) - 1e-6);
        }
      });

      // Scenario 3: eight cars, four repeatedly paused; the limit sits at
      // 27.6 kW most of the time and rises now and then. The 5 minute refresh
      // resends all 16 defaults to the slow master.
      it(`3: eight cars stay unpaused with a stable allocation across many cycles and a refresh (${tag})`, async () => {
        const model = new MasterModel(EIGHT, strategy, delayMs);
        await settle(model);
        const from = model.limitHistory.length;
        await model.run({ refresh: true });
        await runCycles(model, 10);
        model.print(`scenario 3, ${tag}`);
        expect(sessionsPausedIn(model), model.lines.join('\n')).toEqual([]);
        const steady = model.limitHistory.slice(from);
        expect(
          Math.max(...steady) - Math.min(...steady),
          `limit up and down\n${model.lines.join('\n')}`,
        ).toBeLessThan(1e-6);
      });

      // Scenario 4: every limit confirmed, then a car plugs in while the others
      // charge; the shares change, new defaults go to the slow master. Under
      // Priority Based the new car's tariff ranks higher.
      it(`4: a car joins seven charging cars from all limits confirmed and no running car pauses (${tag})`, async () => {
        const seven = EIGHT.slice(0, 7);
        const joining: Car = {
          evse: 15,
          capA: 12,
          priority: strategy === 'priority_based' ? 8 : 5,
        };
        const model = new MasterModel(seven, strategy, delayMs);
        await settle(model);
        expect([...model.evses.values()].every((e) => e.record.limit?.state === 'accepted')).toBe(
          true,
        );
        const from = model.pausedHistory.length;
        model.cars.push(joining);
        model.lines.push('-- EVSE 15 plugs in --');
        await runCycles(model, 6);
        model.print(`scenario 4, ${tag}`);
        const running = seven.map((c) => `EVSE ${String(c.evse)}`);
        expect(
          sessionsPausedIn(model, from).filter((p) => running.includes(p)),
          model.lines.join('\n'),
        ).toEqual([]);
        expect(sessionsPausedIn(model, from), model.lines.join('\n')).toEqual([]);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Scenario 5: the reporter's normal operation (issue 76, comment of 2026-12-08)
// ---------------------------------------------------------------------------

/** The refresh: an EVSE default goes out again once its send is 5 minutes old. */
const REFRESH_MS = 5 * 60_000;
/** A car given current again after 0 A draws it this much later. */
const RAMP_MS = 20_000;

/**
 * The reporter's master as it runs: it answers each CALL in 50 ms, so every send
 * is in force before the next cycle. The limit records move through the real
 * transitions (send, accepted, read, boot) and carry from cycle to cycle as the
 * database keeps them; each EVSE default goes out again once its send is
 * 5 minutes old. Cars report a meter value every `meterMs`, and a car whose
 * current changes to or from 0 A reports a status, which asks for a recompute
 * one second later.
 */
class SiteRun {
  readonly lines: string[] = [];
  nowMs = NOW;
  pauses: AppliedPause[] = [];
  readonly records = new Map<number, AppliedEvseDefault>();
  readonly inForceA = new Map<number, number>();
  readonly startedAtMs = new Map<number, number>();
  readonly meter = new Map<number, { drawA: number; atMs: number }>();
  /**
   * Each cycle: the time, the sessions paused, those held at 0 A without a pause,
   * whether a breach was recorded and whether a limit had no bound (the floors then
   * do not fit as I1 counts them).
   */
  readonly history: Array<{
    atMs: number;
    paused: number[];
    atZero: number[];
    breach: boolean;
    unbound: boolean;
  }> = [];
  private readonly lastA = new Map<number, number>();
  private sends = 0;

  constructor(
    readonly cars: Car[],
    readonly meterMs: number,
  ) {
    for (let n = 1; n <= EVSES; n += 1) {
      this.records.set(n, defaultOf(n, accepted(0, NOW - 600_000, 0), 0));
      this.inForceA.set(n, 0);
      this.lastA.set(n, 0);
    }
  }

  drawA(car: Car): number {
    const a = this.inForceA.get(car.evse) ?? 0;
    const since = this.startedAtMs.get(car.evse);
    if (a <= 0 || (since != null && this.nowMs - since < RAMP_MS)) return 0;
    return Math.min(a, car.capA);
  }

  station(): StationPowerInfo {
    return master(
      this.cars.map((c) => {
        const m = this.meter.get(c.evse) ?? { drawA: 0, atMs: this.nowMs - 60_000 };
        return session(c, m.drawA, m.atMs);
      }),
    );
  }

  /** The master boots (an OCPP server restart): every record unknown, the sessions go on. */
  boot(): void {
    for (const [n, d] of this.records) {
      if (d.limit == null) continue;
      this.records.set(n, { ...d, limit: limitTransition(d.limit, { type: 'boot' }) });
    }
    this.lines.push(`${this.clock()} -- BootNotification, the sessions go on --`);
  }

  clock(): string {
    const s = Math.round((this.nowMs - NOW) / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  /** Meter values every `meterMs` (the station's sample interval). */
  private read(): void {
    for (const c of this.cars) {
      const last = this.meter.get(c.evse);
      if (last != null && this.nowMs - last.atMs < this.meterMs) continue;
      this.meter.set(c.evse, { drawA: this.drawA(c), atMs: this.nowMs });
    }
  }

  async cycle(trigger = 'tick'): Promise<void> {
    this.read();
    const station = this.station();
    const read = withEvseReadings(
      [entry([...this.records.values()], this.pauses)],
      [station],
      this.nowMs,
    );
    for (const d of read[0]?.evseDefaults ?? []) this.records.set(d.evseNumber, d);
    const unbound = [...this.records.values()]
      .filter((d) => d.limit != null && limitMightKw(d.limit) == null)
      .map((d) => d.evseNumber);
    const out = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: hierarchy(station),
      stations: [station],
      previous: read,
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: this.nowMs,
    });
    this.pauses = out.pauses?.get('sta') ?? [];
    const values = new Map((out.evseDefaults.get('sta') ?? []).map((v) => [v.evseNumber, v]));
    const reserved = out.reservedKw.get('sta');
    const breach = (out.unboundBreaches ?? []).map((b) => `${b.nodeType} ${b.nodeId}`);
    const held = out.raiseHeld?.has('sta') === true;
    // The only station is the one whose car the held raises wait for (the views name it).
    if (out.raiseHeld != null) expect(out.raiseHeldBeside).toEqual(new Map([['sta', ['sta']]]));
    const changed = this.send(values, held);
    const paused = this.pauses
      .map((p) => Number(p.sessionId.replace('ses_', '')))
      .sort((a, b) => a - b);
    const atZero = this.cars
      .filter((c) => (this.inForceA.get(c.evse) ?? 0) <= 0 && !paused.includes(c.evse))
      .map((c) => c.evse);
    this.history.push({
      atMs: this.nowMs,
      paused,
      atZero,
      breach: breach.length > 0,
      unbound: unbound.length > 0,
    });
    const amps = this.cars
      .map((c) => `${String(c.evse)}:${String(this.inForceA.get(c.evse) ?? '-')}`)
      .join(' ');
    this.lines.push(
      `${this.clock()} ${trigger}: [${amps}] paused [${paused.join(',')}] at 0 A [${atZero.join(',')}]` +
        ` unbound [${unbound.join(',')}]` +
        (reserved != null ? ` reserved ${reserved.toFixed(1)} kW` : '') +
        (breach.length > 0 ? ` breach [${breach.join(', ')}]` : '') +
        (held ? ' raises held' : '') +
        (changed.length > 0 ? ` sent [${changed.join(',')}]` : ''),
    );
    // A car going to or from 0 A reports a status: the worker recomputes a second later.
    const statusChanged = changed.some(
      (n) =>
        this.cars.some((c) => c.evse === n) &&
        ((this.inForceA.get(n) ?? 0) === 0) !== ((this.lastA.get(n) ?? 0) === 0),
    );
    for (const n of changed) this.lastA.set(n, this.inForceA.get(n) ?? 0);
    if (statusChanged && trigger === 'tick') {
      this.nowMs += 1_000;
      await this.cycle('status');
      this.nowMs -= 1_000;
    }
  }

  /** Sends each changed default, and each whose send is 5 minutes old; 50 ms answers. */
  private send(
    values: Map<number, { limitA: number | null; limitKw: number }>,
    raisesHeld: boolean,
  ): number[] {
    const out: number[] = [];
    for (const [n, v] of values) {
      const d = this.records.get(n);
      if (d?.limit == null) continue;
      const a = v.limitA ?? 0;
      const r = d.limit;
      const same =
        r.state === 'accepted' &&
        Math.abs((r.sentKw ?? -1) - a * PER_A) < 1e-9 &&
        r.sentAtMs != null &&
        this.nowMs - r.sentAtMs < REFRESH_MS;
      if (same) continue;
      if (raisesHeld && a > (this.inForceA.get(n) ?? 0)) continue;
      this.sends += 1;
      const commandId = `cmd-${String(this.sends)}`;
      const answeredAtMs = this.nowMs + 50 * (out.length + 1);
      const sent = limitTransition(r, {
        type: 'send',
        commandId,
        kw: a * PER_A,
        evse: true,
        atMs: this.nowMs,
      });
      const limit = limitTransition(sent, { type: 'accepted', commandId, atMs: answeredAtMs });
      this.records.set(n, { ...d, limitA: a, limitKw: a * PER_A, limit });
      if ((this.inForceA.get(n) ?? 0) === 0 && a > 0) this.startedAtMs.set(n, this.nowMs);
      this.inForceA.set(n, a);
      out.push(n);
    }
    return out;
  }

  async runFor(ms: number): Promise<void> {
    const end = this.nowMs + ms;
    while (this.nowMs < end) {
      await this.cycle();
      this.nowMs += CYCLE_MS;
    }
  }

  print(title: string): void {
    if (PRINT) console.log(`${title}\n${this.lines.join('\n')}`);
  }
}

/**
 * The reporter's cars on 2026-12-08: plugged in before the CSMS update, two of
 * them sharing a box (EVSEs 3 and 4, 11 and 12), on 6 A, 12 A and 32 A tariffs.
 */
const REPORTER: Car[] = [
  { evse: 1, capA: 12 },
  { evse: 3, capA: 6 },
  { evse: 4, capA: 12 },
  { evse: 6, capA: 32 },
  { evse: 11, capA: 12 },
  { evse: 12, capA: 6 },
  { evse: 13, capA: 12 },
];

describe("issue 76 scenario 5: the reporter's normal operation, 50 ms answers", () => {
  for (const [carsName, cars] of [
    ['eight cars, one a box', EIGHT],
    ['his seven cars, two boxes shared', REPORTER],
  ] as const) {
    for (const meterMs of [60_000, 300_000]) {
      it(`5: 45 minutes after a boot, ${carsName}: no car paused or held at 0 A beyond one cycle (meter values every ${String(meterMs / 1000)} s)`, async () => {
        const run = new SiteRun([...cars], meterMs);
        // Long enough before the boot for a meter value that shows every car charging.
        await run.runFor(Math.max(3 * 60_000, meterMs + 60_000));
        run.boot();
        const from = run.history.length;
        await run.runFor(45 * 60_000);
        run.print(`scenario 5, ${carsName}, meter values every ${String(meterMs / 1000)} s`);
        const after = run.history.slice(from);
        expect(
          after.flatMap((h) => h.paused),
          run.lines.join('\n'),
        ).toEqual([]);
        // While every limit has a bound (the floors fit), a car may wait at 0 A for one
        // cycle (a limit on its way), never two in a row.
        for (let i = 1; i < after.length; i += 1) {
          if (after[i]?.unbound === true || after[i - 1]?.unbound === true) continue;
          const both = (after[i]?.atZero ?? []).filter((n) => after[i - 1]?.atZero.includes(n));
          expect(both, run.lines.join('\n')).toEqual([]);
        }
        // The boot leaves limits with no bound until the cars follow their new ones; once
        // that breach clears it never comes back (no repeated operator alert).
        const cleared = after.findIndex((h) => !h.breach);
        expect(cleared, run.lines.join('\n')).toBeGreaterThanOrEqual(0);
        expect(
          after
            .slice(cleared)
            .filter((h) => h.breach)
            .map((h) => h.atMs),
          run.lines.join('\n'),
        ).toEqual([]);
      }, 120_000);
    }
  }
});
