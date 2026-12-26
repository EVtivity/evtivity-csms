// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Who decides in a controller's zone (safety spec LCD-84, Z1 to Z5), on the site of matrix 227:
// a 41.4 kW main panel, below it a 20.7 kW zone with 3 kW of fixed load and three cars.

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  HierarchyNode,
  StationPowerInfo,
  ZoneLoad,
} from '@evtivity/load-rules/load-management-model';
import { evenLoad, highestLoad } from '@evtivity/load-rules/load-management-zone';
import {
  allocateZone,
  type ZoneAllocationInput,
} from '@evtivity/load-rules/load-management-allocate';
import { computeHierarchicalAllocation } from '@evtivity/load-rules/load-management-rules';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import {
  acceptedLimit,
  UNKNOWN_LIMIT,
  limitTransition,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';

vi.mock('@evtivity/database', () => ({
  client: () => Promise.resolve([]),
  toDateOrNull: (v: unknown) => (v == null ? null : new Date(v as string)),
}));

const { withDelegatedZones } = await import('../local-controller-zone.js');

const NOW = Date.parse('2026-12-26T07:32:00Z');
const MAIN_KW = 41.4;
const ZONE_FIXED_KW = 3;
const HASH = 'a'.repeat(64);

function node(over: Partial<HierarchyNode>): HierarchyNode {
  return {
    type: 'panel',
    id: 'p',
    name: 'P',
    maxContinuousKw: 20.7,
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    breakerRatingAmps: 30,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    ...over,
  };
}

/** A member station with a car that draws `kw`, read 5 s ago. */
function member(id: string, kw: number, startedAt: string): StationPowerInfo {
  return {
    id,
    stationId: `CS-${id}`,
    circuitId: 'cir',
    currentDrawKw: kw,
    drawMeasured: true,
    phasePowerKw: null,
    maxPowerKw: 22,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    circuitVoltageV: 230,
    circuitPhases: 3,
    sessions: [
      {
        sessionId: `s-${id}`,
        transactionId: `t-${id}`,
        evseDbId: `e-${id}`,
        evseNumber: 1,
        unitId: null,
        kind: 'ac',
        ratingKw: 22,
        ratingA: 32,
        tariffId: null,
        tariffMaxCurrentA: null,
        tariffLoadPriority: 5,
        phases: null,
        startedAt: new Date(startedAt),
        drawKw: kw,
        drawAtMs: NOW - 5_000,
      },
    ],
  } as StationPowerInfo;
}

/** What a status counts: `kw` on all phases evenly, `least` of it whatever the budget is. */
const counts = (kw: number, least: ZoneLoad = evenLoad(0)) => ({ most: evenLoad(kw), least });

interface SiteOptions {
  mainFixedKw: number;
  /** What each of the three cars draws, kW. */
  drawKw?: number;
  /** Changes to the delegation; null: the zone is in Proxy. */
  zone?: Record<string, unknown> | null;
  status?: Record<string, unknown> | null;
}

/** The site as the cycle sees it, with the panel of the zone delegated (`zone: null`: Proxy). */
function site(o: SiteOptions): HierarchyNode[] {
  const drawKw = o.drawKw ?? 5.4;
  const circuit = node({
    type: 'circuit',
    id: 'cir',
    stations: [
      member('m1', drawKw, '2026-12-26T07:28:00Z'),
      member('m2', drawKw, '2026-12-26T07:28:30Z'),
      member('m3', drawKw, '2026-12-26T07:29:00Z'),
    ],
  });
  const zonePanel = node({ id: 'zone', unmanagedLoadKw: ZONE_FIXED_KW, children: [circuit] });
  const main = node({
    id: 'main',
    maxContinuousKw: MAIN_KW,
    breakerRatingAmps: 60,
    unmanagedLoadKw: o.mainFixedKw,
    children: [zonePanel],
  });
  if (o.zone === null) return [main];
  const status =
    o.status === null
      ? null
      : {
          schemaVersion: 2 as const,
          configHash: HASH,
          budgetKw: 17.7,
          counted: counts(17),
          members: [],
          ...o.status,
        };
  return withDelegatedZones(
    [main],
    [
      {
        panelId: 'zone',
        controllerDbId: 'lc',
        controllerOcppId: 'LC01',
        online: true,
        status,
        statusAt: new Date(NOW - 5_000),
        configHash: HASH,
        ...o.zone,
      },
    ],
    NOW,
    () => HASH,
  ).roots;
}

/** The record of the controller: its budget of 17.7 kW accepted a minute ago. */
function lcEntry(over: Partial<AppliedAllocation> = {}): AppliedAllocation {
  const limit: LimitRecord = {
    ...acceptedLimit(17.7),
    acceptedAtMs: NOW - 60_000,
    heldLimit: { kw: 17.7, sinceMs: NOW - 60_000 },
  };
  return { stationId: 'LC01', stationDbId: 'lc', allocatedKw: 17.7, limit, ...over };
}

const pause = (sessionId: string, over: Record<string, unknown> = {}) => ({
  sessionId,
  pausedAtMs: NOW - 120_000,
  rootSessionIds: ['s-m1', 's-m2'],
  held: true,
  ...over,
});

/** Decisions from before the zone was delegated: a pause judged ignored, three refused stops. */
const EARLIER_RECORDS: Partial<AppliedAllocation> = {
  pauses: [pause('s-m3', { verdict: 'ignored' as const })],
  sessionStops: [
    {
      sessionId: 's-m3',
      transactionId: 't-m3',
      commandId: 'c1',
      sentAtMs: NOW - 60_000,
      refusals: 3,
      reply: 'not_sent',
      repliedAtMs: NOW - 59_000,
    },
  ],
};

async function cycle(o: SiteOptions, entry: AppliedAllocation | AppliedAllocation[] = lcEntry()) {
  const result = await allocateZone({
    strategy: 'equal_share',
    hierarchy: site(o),
    previous: [entry].flat(),
    storedLimits: new Map(),
    nowMs: NOW,
  });
  const sent = [...result.allocations, ...result.retries].find((a) => a.stationDbId === 'lc');
  return { ...result, budgetKw: sent?.allocatedKw ?? null };
}

/** The most the main panel carries with the budget in force, its fixed loads included. */
const mainKw = (mainFixedKw: number, budgetKw: number | null): number =>
  mainFixedKw + ZONE_FIXED_KW + (budgetKw ?? 17.7);

describe('the budget of a zone goes down whatever the records or readings say (Z1, Z3)', () => {
  it.each([
    ['a pause the CSMS kept, the car charging', { pauses: [pause('s-m3')] }],
    ['records from before the delegation', EARLIER_RECORDS],
  ])('with %s', async (_what, records) => {
    // 30 kW of new load: 30 + 3 + 17.7 kW is 50.7 kW on a panel for 41.4 kW.
    expect(mainKw(30, null)).toBeCloseTo(50.7, 6);
    const r = await cycle({ mainFixedKw: 30 }, lcEntry(records));
    expect(r.budgetKw).not.toBeNull();
    expect(mainKw(30, r.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
    expect(r.budgetKw).toBeGreaterThan(8);
    expect(r.sessionEnds).toEqual([]);
    expect(r.pauses?.size).toBe(0);
    expect(r.unboundBreaches).toEqual([]);
  });

  it.each<[string, Partial<SiteOptions>]>([
    ['without a zone status', { status: null, zone: {} }],
    ['with a status that counts nothing', { status: { counted: null } }],
    ['with a status of two minutes ago', { zone: { statusAt: new Date(NOW - 120_000) } }],
    ['with a new zone configuration on its way', { zone: { configHash: 'b'.repeat(64) } }],
    ['after a boot of the controller', { zone: { configHash: null } }],
  ])('%s', async (_what, o) => {
    const r = await cycle({ mainFixedKw: 30, ...o });
    expect(r.budgetKw).not.toBeNull();
    expect(mainKw(30, r.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
    // Z4: the rest of the site counts the zone at the most its panel carries.
    expect(r.reservedKw.get('lc')).toBeCloseTo(20.7, 6);
  });

  it('while a refused budget waits for its next try', async () => {
    // 17.7 kW in force, 8.4 kW refused a second ago: the controller still runs the 17.7 kW.
    const refused = limitTransition(
      limitTransition(lcEntry().limit, {
        type: 'send',
        kw: 8.4,
        commandId: 'c1',
        atMs: NOW - 2_000,
      }),
      { type: 'rejected', commandId: 'c1', atMs: NOW - 1_000 },
    );
    expect(refused.retryAfterMs).toBeGreaterThan(NOW);
    const r = await cycle({ mainFixedKw: 30 }, lcEntry({ limit: refused }));
    expect(r.budgetKw).not.toBeNull();
    expect(mainKw(30, r.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
  });

  it('raises a zone that is not bound as far as the site carries it at its highest', async () => {
    const low = { ...acceptedLimit(0), acceptedAtMs: NOW - 60_000 };
    for (const o of [{ status: null }, { zone: { configHash: null } }]) {
      const idle = await cycle({ mainFixedKw: 0, ...o }, lcEntry({ limit: low }));
      expect(idle.budgetKw, JSON.stringify(o)).toBeCloseTo(17.7, 6);
    }
    // One charger that never connected leaves the status without a sum: 17.7 kW fit all the same.
    const never = { status: { counted: null } };
    const r = await cycle({ mainFixedKw: 0, ...never }, lcEntry({ limit: low }));
    expect(r.budgetKw).toBeCloseTo(17.7, 6);
    expect(r.reservedKw.get('lc')).toBeCloseTo(20.7, 6);
    // With other load the budget is what is left of the main panel, never more.
    const loaded = await cycle({ mainFixedKw: 25, ...never }, lcEntry({ limit: low }));
    expect(loaded.budgetKw).toBeGreaterThan(13);
    expect(mainKw(25, loaded.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
  });

  it('sends no budget to a controller that runs no configuration, nor to one that is offline', async () => {
    const none = { status: { configHash: null }, zone: { configHash: null } };
    expect((await cycle({ mainFixedKw: 30, ...none })).budgetKw).toBeNull();
    expect((await cycle({ mainFixedKw: 30, zone: { online: false } })).budgetKw).toBeNull();
  });
});

describe('what the CSMS concludes from readings inside a zone (Z2)', () => {
  it('counts a zone above its budget at what it draws and lowers it all the same', async () => {
    // 3 x 9 kW against a budget of 17.7 kW.
    const r = await cycle({ mainFixedKw: 30, drawKw: 9 });
    expect(r.reservedKw.get('lc')).toBeCloseTo(27, 6);
    expect(mainKw(30, r.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
    expect(r.unboundBreaches?.flatMap((n) => n.stationDbIds)).toContain('lc');
    expect(r.sessionEnds).toEqual([]);
  });

  it('counts a zone within its budget at the budget, whichever cars draw', async () => {
    const r = await cycle({ mainFixedKw: 0 });
    expect(r.reservedKw.has('lc')).toBe(false);
    expect(r.budgetKw).toBeCloseTo(17.7, 6);
    expect(r.unboundBreaches).toEqual([]);
  });
});

/** A main panel with a zone for each of `leasts`, one car in each, and a station of its own. */
function twoZones(o: {
  mainKw: number;
  fixedKw: number;
  leasts: ZoneLoad[];
  /** The most the station outside the zones takes. */
  ownKw?: number;
  zonePanelKw?: number;
}): HierarchyNode[] {
  const car = (id: string, maxPowerKw = 60) => ({
    ...member(id, Math.min(5, maxPowerKw), '2026-12-26T07:28:00Z'),
    maxPowerKw,
  });
  const zones = o.leasts.map((least, i) => {
    const id = `zone${String(i)}`;
    const circuit = node({ type: 'circuit', id: `c${id}`, maxContinuousKw: 60 });
    circuit.stations = [car(`m${String(i)}`)];
    return {
      panel: node({ id, maxContinuousKw: o.zonePanelKw ?? 60, children: [circuit] }),
      least,
    };
  });
  const own = node({
    type: 'circuit',
    id: 'c-own',
    maxContinuousKw: 60,
    stations: [car('own', o.ownKw)],
  });
  const main = node({
    id: 'main',
    maxContinuousKw: o.mainKw,
    perPhaseCapacityKw: o.mainKw / 3,
    unmanagedLoadKw: o.fixedKw,
    children: [...zones.map((z) => z.panel), own],
  });
  return withDelegatedZones(
    [main],
    zones.map(({ panel, least }, i) => ({
      panelId: panel.id,
      controllerDbId: `lc${String(i)}`,
      controllerOcppId: `LC${String(i)}`,
      online: true,
      status: {
        schemaVersion: 2,
        configHash: HASH,
        budgetKw: 60,
        counted: { most: least, least },
        members: [],
      },
      statusAt: new Date(NOW - 5_000),
      configHash: HASH,
    })),
    NOW,
    () => HASH,
  ).roots;
}

/** One cycle with each zone at the budget given, the station outside at 0 kW. */
const allocateTwo = (
  hierarchy: HierarchyNode[],
  budgetsKw: number[],
  over: Partial<ZoneAllocationInput> = {},
) =>
  allocateZone({
    strategy: 'equal_share',
    hierarchy,
    previous: [
      ...budgetsKw.map((kw, i) => ({
        ...lcEntry({ limit: { ...acceptedLimit(kw), acceptedAtMs: NOW - 60_000 } }),
        stationDbId: `lc${String(i)}`,
      })),
      { stationId: 'CS-own', stationDbId: 'own', allocatedKw: 0, limit: acceptedLimit(0) },
    ],
    storedLimits: new Map(),
    nowMs: NOW,
    ...over,
  });

describe('what a zone counts at for the rest of the site (Z4)', () => {
  const budget = (kw: number): AppliedAllocation =>
    lcEntry({
      limit: {
        ...acceptedLimit(kw),
        acceptedAtMs: NOW - 60_000,
        heldLimit: { kw, sinceMs: NOW - 60_000 },
      },
    });

  it('counts the higher of the budget and what the status counts', async () => {
    // A charger that reports no stack level may draw 22 kW, the budget is 8.4 kW.
    const at = async (countedKw: number) => {
      const o = {
        mainFixedKw: 30,
        drawKw: 2,
        status: { budgetKw: 8.4, counted: counts(countedKw) },
      };
      return cycle(o, budget(8.4));
    };
    expect((await at(8.3)).reservedKw.has('lc')).toBe(false);
    // Amps are whole tenths: within a tenth of a kW it is the budget.
    expect((await at(8.45)).reservedKw.has('lc')).toBe(false);
    expect((await at(15)).reservedKw.get('lc')).toBeCloseTo(15, 6);
    // Also above the capacity of its panel: a charger draws it all the same.
    expect((await at(22)).reservedKw.get('lc')).toBeCloseTo(22, 6);
    // It keeps its budget, and the operator is told: 30 + 3 + 15 kW are above 41.4 kW.
    const above = await at(15);
    expect(above.budgetKw).toBeCloseTo(8.4, 6);
    expect(above.unboundBreaches?.flatMap((n) => n.stationDbIds)).toContain('lc');
  });

  it.each<[string, Partial<SiteOptions>]>([
    ['its status is two minutes old', { zone: { statusAt: new Date(NOW - 120_000) } }],
    ['another configuration is on its way', { zone: { configHash: 'b'.repeat(64) } }],
  ])('counts no lower than its last status when %s', async (_what, o) => {
    // 14.8 kW on L1 behind a panel that carries 6.9 kW there.
    const most = { kw: 14.8, L1: 14.8, L2: 0, L3: 0 };
    const status = { counted: { most, least: most } };
    const r = await cycle({ mainFixedKw: 0, status, ...o });
    const kw = r.reservedKw.get('lc') ?? 0;
    expect(kw).toBeCloseTo(20.7, 6);
    const share = r.managed.find((s) => s.id === 'lc')?.reservedPhaseShare;
    expect((share?.L1 ?? 0) * kw).toBeCloseTo(14.8, 6);
    expect((share?.L2 ?? 0) * kw).toBeCloseTo(6.9, 6);
  });

  const HAD_22_KW: LimitRecord = {
    ...acceptedLimit(22),
    acceptedAtMs: NOW - 299_000,
    reading: { kw: 21.5, atMs: NOW - 210_000 },
    sessionStartKw: 22,
  };
  it.each([
    ['at what it draws', HAD_22_KW, 22],
    ['at the maximum of its station without a known bound', UNKNOWN_LIMIT, null],
  ])(
    'raises beside a car that does not follow its lowered default, counted %s',
    async (_what, before, ratingKw) => {
      // Lowered to 8 kW, it still draws 22 kW.
      const limit = [
        { type: 'send', commandId: 'b', kw: 8, evse: true, atMs: NOW - 200_000 } as const,
        { type: 'accepted', commandId: 'b', atMs: NOW - 199_000 } as const,
        { type: 'read', session: true, reading: { kw: 22, atMs: NOW - 5_000 }, atMs: NOW } as const,
      ].reduce(limitTransition, before);
      const own: AppliedAllocation = {
        stationId: 'CS-own',
        stationDbId: 'own',
        allocatedKw: 8,
        method: 'evse_defaults',
        limit: { state: 'unknown', mightKw: null },
        evseDefaults: [
          {
            evseNumber: 1,
            unitId: null,
            kind: 'ac',
            limitA: 11.6,
            limitKw: 8,
            rateUnit: 'A',
            ratingKw,
            limit,
          },
        ],
      };
      const least = { kw: 29.4, L1: 14.8, L2: 7.3, L3: 7.3 };
      const hierarchy = twoZones({ mainKw: 80, fixedKw: 0, leasts: [least], ownKw: 22 });
      const circuit = hierarchy[0]?.children.at(-1);
      const station = circuit?.stations[0];
      if (circuit == null || station == null) throw new Error('no station');
      circuit.maxContinuousKw = 10;
      Object.assign(station, {
        limitMethod: 'evse_defaults_l1',
        currentDrawKw: 22,
        sessions: station.sessions?.map((s) => ({ ...s, drawKw: 22 })),
        stationEvses: [
          { evseNumber: 1, unitId: null, kind: 'ac', typedKind: 'ac', ratingA: 32, ratingKw: 22 },
        ],
      });
      const zoneEntry = {
        ...lcEntry({ limit: { ...acceptedLimit(4.2), acceptedAtMs: NOW - 60_000 } }),
        stationDbId: 'lc0',
      };
      const r = await allocateTwo(hierarchy, [], { previous: [zoneEntry, own] });
      expect(r.raiseHeld?.has('lc0') ?? false).toBe(false);
      const budgetKw = r.retries.find((a) => a.stationDbId === 'lc0')?.allocatedKw ?? 0;
      // All that is left beside the 22 kW.
      expect(budgetKw).toBeGreaterThan(50);
      expect(budgetKw).toBeLessThanOrEqual(80 - 22 + 1e-6);
    },
  );

  it('raises an idle zone with such a charger once cars start', async () => {
    const o = { mainFixedKw: 0, drawKw: 0, status: { budgetKw: 0, counted: counts(15) } };
    expect((await cycle(o, budget(0))).budgetKw).toBeCloseTo(17.7, 6);
  });

  it('counts what no budget lowers in the very cycle that lowers the budget below it', async () => {
    // 17.7 kW in force, 15 kW of it at a charger that follows no limit; the main panel gets 30 kW.
    const at = async (leastKw: number) => {
      const counted = counts(17.6, evenLoad(leastKw));
      return cycle({ mainFixedKw: 30, status: { budgetKw: 17.7, counted } });
    };
    const r = await at(15);
    expect(r.reservedKw.get('lc')).toBeCloseTo(15, 6);
    expect(mainKw(30, r.budgetKw)).toBeLessThanOrEqual(MAIN_KW + 1e-6);
    // Every charger follows its limit: the budget is what the zone will draw.
    expect((await at(0)).reservedKw.has('lc')).toBe(false);
  });

  it('raises a budget past what the zone counts at, up to its panel', async () => {
    // Two idle chargers without a limit, 22 kW on three phases and 7.4 kW on L1: 14.7 kW on L1 is
    // more than a third of any budget up to 44 kW, so the zone counts above its budget.
    const least = { kw: 29.4, L1: 22 / 3 + 7.4, L2: 22 / 3, L3: 22 / 3 };
    const raised = await allocateTwo(
      twoZones({ mainKw: 103.5, fixedKw: 0, leasts: [least] }),
      [29.4],
    );
    const budgetKw = raised.retries.find((a) => a.stationDbId === 'lc0')?.allocatedKw ?? 0;
    expect(budgetKw).toBeGreaterThan(29.4 + 10);
    expect(budgetKw).toBeLessThanOrEqual(60 + 1e-6);
  });

  it('gives two such zones no more together than the site carries', async () => {
    // 8 kW on L1 is more than a third of 12 kW: both count above their budget, both have a car.
    const least = { kw: 12, L1: 8, L2: 2, L3: 2 };
    const hierarchy = twoZones({ mainKw: 103.5, fixedKw: 6, leasts: [least, least], ownKw: 3 });
    const r = await allocateTwo(hierarchy, [12, 12]);
    const kw = new Map([...r.allocations, ...r.retries].map((a) => [a.stationDbId, a.allocatedKw]));
    const zones = ['lc0', 'lc1'].map((id) => highestLoad(evenLoad(kw.get(id) ?? 0), least));
    const rest = evenLoad(6 + (kw.get('own') ?? 0));
    for (const key of ['kw', 'L1', 'L2', 'L3'] as const) {
      const sum = zones.reduce((total, z) => total + z[key], rest[key]);
      expect(sum, key).toBeLessThanOrEqual(evenLoad(103.5)[key] + 1e-6);
    }
    expect(kw.get('lc0')).toBeGreaterThan(30);
    expect(kw.get('lc1')).toBeGreaterThan(30);
  });

  it('ends whatever it is told: loads that fit nothing cost at most one round per zone', async () => {
    // A small generator of its own, so a failing round is found again.
    let seed = 7;
    const next = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    const load = (): ZoneLoad => {
      const kw = () => (next() < 0.3 ? 0 : next() * 200 - 20);
      return { kw: kw(), L1: kw(), L2: kw(), L3: kw() };
    };
    for (let i = 0; i < 60; i++) {
      const leasts = [load(), load(), load()];
      let rounds = 0;
      const planner: ZoneAllocationInput['planner'] = (args) => {
        rounds += 1;
        return Promise.resolve(
          computeHierarchicalAllocation(args.tree, 'equal_share', args.fixedKw),
        );
      };
      const r = await allocateTwo(
        twoZones({ mainKw: 90, fixedKw: 0, leasts }),
        [next() * 60, next() * 60, next() * 60],
        { strategy: 'departure_aware', planner },
      );
      // At most four rounds, each with a few pause sets.
      expect(rounds, JSON.stringify(leasts)).toBeLessThanOrEqual(4 * 6);
      for (const [, kw] of r.reservedKw) expect(Number.isFinite(kw) && kw >= 0).toBe(true);
    }
  });

  it('returns when a plan names a zone again that already counts at its least', async () => {
    let rounds = 0;
    const planner: ZoneAllocationInput['planner'] = () => {
      rounds += 1;
      if (rounds > 50) throw new Error('no end');
      const zone = { stationId: 'LC0', stationDbId: 'lc0', allocatedKw: 0, currentDrawKw: 0 };
      return Promise.resolve([zone]);
    };
    const site = twoZones({ mainKw: 90, fixedKw: 0, leasts: [evenLoad(20)] });
    await allocateTwo(site, [30], { strategy: 'departure_aware', planner });
    expect(rounds).toBeLessThan(10);
  });

  it('tells no breach from a status of before the lower budget', async () => {
    // 17.7 kW in force for a minute, lowered to 8.4 kW and accepted 6 s ago.
    const commandId = 'c1';
    const sent = { type: 'send', kw: 8.4, commandId, atMs: NOW - 7_000 } as const;
    const accepted = { type: 'accepted', commandId, atMs: NOW - 6_000 } as const;
    const limit = [sent, accepted].reduce(limitTransition, lcEntry().limit);
    const lowered = lcEntry({ allocatedKw: 8.4, limit });
    const o = { mainFixedKw: 30, drawKw: 2, status: { budgetKw: 17.7, counted: counts(17.6) } };
    const r = await cycle(o, lowered);
    // Counted at what it still held then, for the rest of the site, but nobody is alarmed.
    expect(r.reservedKw.get('lc')).toBeCloseTo(17.6, 6);
    expect(r.unboundBreaches).toEqual([]);
  });

  it('counts chargers no limit holds on their own phase, not spread over three', async () => {
    // Two 7.4 kW chargers on L1: 14.8 kW there, 5.8 kW of other load, a station outside the zone.
    const least = { kw: 14.8, L1: 14.8, L2: 0, L3: 0 };
    const site = twoZones({ mainKw: 60, fixedKw: 5.8, leasts: [least] });
    const r = await allocateTwo(site, [20]);
    const share = r.managed.find((s) => s.id === 'lc0')?.reservedPhaseShare;
    expect((share?.L1 ?? 0) * (r.reservedKw.get('lc0') ?? 0)).toBeCloseTo(14.8, 6);
    const ownKw = r.allocations.find((a) => a.stationDbId === 'own')?.allocatedKw ?? 0;
    expect(5.8 / 3 + 14.8 + ownKw / 3).toBeLessThanOrEqual(20 + 1e-6);
    expect(ownKw).toBeGreaterThan(9);
  });

  it('counts what chargers draw on a phase past what the panel of the zone carries there', async () => {
    // 14.7 kW on L1 behind a panel with 6.9 kW a phase, 2 kW of other load: nothing is left there.
    const least = { kw: 14.72, L1: 14.72, L2: 0, L3: 0 };
    const o = { mainKw: 41.4, fixedKw: 6, leasts: [least], zonePanelKw: 20.7 };
    const r = await allocateTwo(twoZones(o), [20.7]);
    expect(r.allocations.find((a) => a.stationDbId === 'own')?.allocatedKw).toBeCloseTo(0, 6);
  });

  it('makes room on the phase in the cycle that lowers the budget below it there', async () => {
    // 48 kW in force carry 14.8 kW on L1; the new share does in all, but not on L1.
    const least = { kw: 14.8, L1: 14.8, L2: 0, L3: 0 };
    const o = { mainKw: 60, fixedKw: 5.8, leasts: [least] };
    const r = await allocateTwo(twoZones(o), [48]);
    const ownKw = r.allocations.find((a) => a.stationDbId === 'own')?.allocatedKw ?? 0;
    expect(5.8 / 3 + 14.8 + ownKw / 3).toBeLessThanOrEqual(20 + 1e-6);
  });

  it('makes room in one cycle for every zone below what no budget lowers', async () => {
    const least = evenLoad(30);
    // Each round lowers the other zones: with 2 x 30 kW counted, 0 and 7 kW are what is left.
    const site = twoZones({ mainKw: 72, fixedKw: 0, leasts: [least, evenLoad(20), evenLoad(16)] });
    const r = await allocateTwo(site, [30, 21, 20]);
    const totalKw =
      ['lc0', 'lc1', 'lc2'].reduce((sum, id, i) => {
        const budget = r.allocations.find((a) => a.stationDbId === id)?.allocatedKw;
        return sum + Math.max(budget ?? r.reservedKw.get(id) ?? 0, [30, 20, 16][i] ?? 0);
      }, 0) + (r.allocations.find((a) => a.stationDbId === 'own')?.allocatedKw ?? 0);
    expect(totalKw).toBeLessThanOrEqual(72 + 1e-6);
  });
});

describe('a charger that counts at its full power whatever its limit is (Z6)', () => {
  const run = async (mainKw: number, foreign: boolean) => {
    const at = (id: string, o: Partial<StationPowerInfo> = {}) =>
      node({
        type: 'circuit',
        id: `c-${id}`,
        maxContinuousKw: 22,
        stations: [{ ...member(id, 5, '2026-12-26T07:28:00Z'), ...o }],
      });
    const quiet = at('m1', { currentDrawKw: 0, ...(foreign ? { foreignProfile: true } : {}) });
    const entry = (id: string, kw: number): AppliedAllocation => ({
      stationId: `CS-${id}`,
      stationDbId: id,
      allocatedKw: kw,
      limit: { ...acceptedLimit(kw), acceptedAtMs: NOW - 60_000 },
    });
    const r = await allocateZone({
      strategy: 'equal_share',
      hierarchy: [node({ id: 'main', maxContinuousKw: mainKw, children: [quiet, at('m2')] })],
      // It got 0 kW while it was idle, and follows it.
      previous: [entry('m1', 0), entry('m2', 10)],
      storedLimits: new Map(),
      nowMs: NOW,
    });
    const kw = (id: string) =>
      [...r.allocations, ...r.retries].find((a) => a.stationDbId === id)?.allocatedKw ?? 0;
    return { kw, counted: r.reservedKw.get('m1') };
  };

  it('gets a higher limit again when a car starts, and counts at its full power all the time', async () => {
    const { kw, counted } = await run(50, true);
    expect(counted).toBe(22);
    expect(kw('m1')).toBeCloseTo(22, 6);
    expect(kw('m2')).toBeCloseTo(22, 6);
  });

  it('gets no more than the room beside the others, who do not get less for it', async () => {
    const { kw } = await run(30, true);
    expect(kw('m2')).toBeCloseTo(8, 6);
    expect(kw('m1')).toBeLessThanOrEqual(30 - 10 + 1e-6);
    expect(kw('m1')).toBeGreaterThan(8);
  });
});

describe('a zone switched on or off takes no decision about a car along (Z1)', () => {
  it('starts the members without the records the controller entry held', async () => {
    const own = ['m1', 'm2', 'm3'].map((id) => ({
      stationId: `CS-${id}`,
      stationDbId: id,
      allocatedKw: 5.9,
      limit: acceptedLimit(5.9),
    }));
    // Proxy again: the stations are on the tree themselves, the controller is not.
    const r = await cycle({ mainFixedKw: 0, zone: null }, [lcEntry(EARLIER_RECORDS), ...own]);
    expect(r.pauses?.size).toBe(0);
    expect(r.sessionEnds).toEqual([]);
    expect(r.allocations.find((a) => a.stationDbId === 'm3')?.allocatedKw).toBeGreaterThan(5);
  });

  it('still pauses and ends for a station of its own (R3, R4 unchanged)', async () => {
    const entries = ['m1', 'm2', 'm3'].map((id) => ({
      stationId: `CS-${id}`,
      stationDbId: id,
      allocatedKw: id === 'm3' ? 0 : 5.9,
      limit: { ...acceptedLimit(id === 'm3' ? 0 : 5.9), acceptedAtMs: NOW - 100_000 },
      ...(id === 'm3' ? { pauses: [pause('s-m3')] } : {}),
    }));
    const r = await cycle({ mainFixedKw: 0, zone: null }, entries);
    expect(r.sessionEnds?.map((s) => s.sessionId)).toEqual(['s-m3']);
  });
});

describe('every place that touches a decision about a car (Z1 guard)', () => {
  /** Who may read or write pauses, their verdicts and session stops, and why a zone is safe there. */
  const ALLOWED: Record<string, string> = {
    'load-rules/src/load-limit-records.ts': 'the types and their parsing',
    'load-rules/src/load-management-zone.ts': 'drops them for a zone',
    'load-rules/src/load-management-allocate.ts': 'reads them after ownSessionDecisions only',
    'load-rules/src/load-management-rules.ts': 'the rules, on what allocateZone hands them',
    'load-rules/src/load-limit-sends.ts': 'keeps the stops of the locked row, dropped when read',
    'load-rules/src/load-limit-failures.ts': 'keeps an entry over a config save, dropped when read',
    'services/src/load-management.service.ts': 'reads them after ownSessionDecisions only',
    'database/src/lib/load-management-state.ts': 'writes the reply to a stop the cycle chose',
    'api/src/routes/load-management.ts': 'shows them per station; a member of a zone has no entry',
  };
  const root = resolve(import.meta.dirname, '../../..');
  const files = ['load-rules', 'services', 'database', 'api', 'worker', 'ocpp'].flatMap((name) =>
    readdirSync(join(root, name, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.includes('__'))
      .map((f) => ({
        file: `${name}/src/${f}`,
        text: readFileSync(join(root, name, 'src', f), 'utf8'),
      })),
  );
  const touching = (pattern: RegExp): string[] =>
    files.filter(({ text }) => pattern.test(text)).map(({ file }) => file);

  it('is listed with the reason a zone is safe there', () => {
    const found = touching(/\bsessionStops\b|\?*\.pauses\b|\bpauses\?:|'ignored'/).filter(
      // The recorded pauses of a session for its price are another thing.
      (f) => f !== 'database/src/lib/session-pricing.ts',
    );
    expect(found.filter((f) => ALLOWED[f] == null)).toEqual([]);
  });

  it('asks one function whether the CSMS decides, and hands every cycle its own decisions only', () => {
    const readers = touching(/\.zone (===|!==) (undefined|null)|\.zone == null|\.zone != null/);
    expect(readers).toEqual(['load-rules/src/load-management-zone.ts']);
    const cycle = files.find(({ file }) => file === 'services/src/load-management.service.ts');
    expect(cycle?.text).toMatch(/withEvseReadings\(ownSessionDecisions\(read, managed\)/);
  });
});
