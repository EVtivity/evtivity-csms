// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HierarchyNode,
  StationPowerInfo,
  ZoneLoad,
} from '@evtivity/load-rules/load-management-model';
import { allocateZone } from '@evtivity/load-rules/load-management-allocate';
import type { ZoneStatus } from '@evtivity/load-rules/load-management-zone';
import type { DelegatedZone } from '../local-controller-zone.js';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { acceptedLimit } from '@evtivity/load-rules/load-limit-state';
import { withSendRateUnits } from '@evtivity/load-rules/load-management-rules';
import { evenLoad } from '@evtivity/load-rules/load-management-zone';

const state = vi.hoisted(() => ({ queries: [] as string[], rows: [] as unknown[] }));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray) => {
    state.queries.push(strings.join('?'));
    return Promise.resolve(state.rows);
  },
  toDateOrNull: (v: unknown) => (v == null ? null : new Date(v as string)),
}));

const {
  readDelegatedZones,
  withDelegatedZones,
  zoneConfigOf,
  sendZoneConfig,
  zoneBudgetUnconfirmed,
} = await import('../local-controller-zone.js');

function station(id: string, over: Partial<StationPowerInfo> = {}): StationPowerInfo {
  return {
    id,
    stationId: `CS-${id}`,
    circuitId: 'c1',
    currentDrawKw: 5,
    phasePowerKw: null,
    maxPowerKw: 22,
    loadPriority: 3,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    profileId: 100,
    limitMethod: 'evse_defaults_l1',
    balancingMode: 'evse',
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
        tariffId: 'trf',
        tariffMaxCurrentA: null,
        tariffLoadPriority: 9,
        phases: null,
        startedAt: new Date(0),
      },
    ],
    ...over,
  };
}

function node(over: Partial<HierarchyNode>): HierarchyNode {
  return {
    type: 'panel',
    id: 'p',
    name: 'P',
    maxContinuousKw: 100,
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    breakerRatingAmps: 160,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    ...over,
  };
}

const STATUS: ZoneStatus = {
  schemaVersion: 2,
  configHash: null,
  budgetKw: 30,
  counted: { most: evenLoad(20), least: evenLoad(0) },
  members: [],
};

const zone = (over: Partial<DelegatedZone> = {}): DelegatedZone => ({
  panelId: 'sub',
  controllerDbId: 'lc-db',
  controllerOcppId: 'LC01',
  online: true,
  status: STATUS,
  statusAt: new Date(1_000),
  configHash: null,
  ...over,
});

function tree(): HierarchyNode[] {
  const circuit = node({
    type: 'circuit',
    id: 'c1',
    maxContinuousKw: 40,
    stations: [station('a'), station('b', { loadPriority: 7 })],
  });
  const sub = node({
    id: 'sub',
    maxContinuousKw: 50,
    safetyMarginKw: 5,
    unmanagedLoadKw: 2,
    children: [circuit],
  });
  return [node({ id: 'root', maxContinuousKw: 200, children: [sub] })];
}

describe('the unit of a DC-only member', () => {
  it('goes to the controller as W, with no field the controller does not know', () => {
    const dc = station('dc', {
      rateUnit: 'W',
      stationEvses: [
        { evseNumber: 1, unitId: null, kind: 'dc', typedKind: 'dc', ratingA: 125, ratingKw: 50 },
      ],
    });
    const panel = {
      type: 'panel',
      id: 'p',
      name: 'P',
      maxContinuousKw: 100,
      children: [],
      stations: [dc],
    } as unknown as HierarchyNode;
    const member = zoneConfigOf(panel, 'equal_share').root.stations[0];
    expect(member?.rateUnit).toBe('W');
    expect(member).toMatchObject({ stationEvses: [{ typedKind: 'dc' }] });
  });

  it('is one of them no longer with an EVSE that has no connector yet', () => {
    const evses = (['dc', 'ac'] as const).map((typedKind, i) => ({
      evseNumber: i + 1,
      unitId: null,
      kind: typedKind,
      typedKind,
      ratingA: 125,
      ratingKw: 50,
    }));
    const zone = zoneConfigOf(
      {
        type: 'panel',
        id: 'p',
        name: 'P',
        maxContinuousKw: 100,
        children: [],
        stations: [station('dc', { hasUntypedEvse: true, stationEvses: evses })],
      } as unknown as HierarchyNode,
      'equal_share',
    );
    const member = zone.root.stations[0];
    expect(member).not.toHaveProperty('hasUntypedEvse');
    expect(member).toMatchObject({ stationEvses: [{ typedKind: null }, { typedKind: 'ac' }] });
  });
});

describe('withDelegatedZones (safety spec 10.6)', () => {
  it('replaces the delegated panel by one controller station on a circuit', () => {
    const { roots, members, panels } = withDelegatedZones(tree(), [zone()], 1_000);
    expect([...members].sort()).toEqual(['a', 'b']);
    expect(panels.get('sub')?.id).toBe('sub');
    const sub = roots[0]?.children[0];
    expect(sub?.id).toBe('sub');
    expect(sub?.unmanagedLoadKw).toBe(2);
    const circuit = sub?.children[0];
    expect(circuit?.type).toBe('circuit');
    expect(circuit?.maxContinuousKw).toBe(45);
    const lc = circuit?.stations[0];
    expect(lc?.id).toBe('lc-db');
    expect(lc?.stationId).toBe('LC01');
    expect(lc?.maxPowerKw).toBe(45);
    expect(lc?.loadPriority).toBe(7);
    expect(lc?.currentDrawKw).toBe(10);
    expect(lc?.sessions?.map((s) => s.tariffLoadPriority)).toEqual([5, 5]);
    expect(lc?.zone?.status).not.toBeNull();
    expect(lc?.limitMethod).toBe('station_max');
    expect(lc?.rateUnit).toBe('A');
  });

  it('counts the controller unbound without a fresh status that counts', () => {
    for (const z of [
      zone({ status: null }),
      zone({ status: { ...STATUS, counted: null } }),
      zone({ statusAt: new Date(-120_000) }),
    ]) {
      const { roots } = withDelegatedZones(tree(), [z], 1_000);
      expect(roots[0]?.children[0]?.children[0]?.stations[0]?.zone?.status).toBeNull();
    }
  });

  it('counts a status of another configuration unbound (CSMS review M1)', () => {
    const z = zone({ status: { ...STATUS, configHash: 'old' } });
    const unbound = withDelegatedZones(tree(), [z], 1_000, () => 'current');
    expect(unbound.roots[0]?.children[0]?.children[0]?.stations[0]?.zone?.status).toBeNull();
    const same = zone({
      configHash: 'current',
      status: { ...STATUS, configHash: 'current' },
    });
    const bounded = withDelegatedZones(tree(), [same], 1_000, () => 'current');
    expect(bounded.roots[0]?.children[0]?.children[0]?.stations[0]?.zone?.status).not.toBeNull();
  });

  it('gives the controller no credit profile (CSMS review H1)', () => {
    const { roots } = withDelegatedZones(tree(), [zone()], 1_000);
    expect(roots[0]?.children[0]?.children[0]?.stations[0]?.maxStackLevel).toBe(1);
  });

  it('declares amps only, so a refused budget is sent again in A', () => {
    const { roots } = withDelegatedZones(tree(), [zone()], 1_000);
    const lc = roots[0]?.children[0]?.children[0]?.stations[0];
    expect(lc?.supportedRateUnits).toEqual(['A']);
    // The controller refused an A budget it was not ready for, then accepted one in W.
    const previous = [
      {
        stationId: 'LC01',
        stationDbId: 'lc-db',
        allocatedKw: 3.84,
        limit: { state: 'accepted', sentKw: 3.84, mightKw: 3.84, sentInW: true, mightInW: true },
        acceptedUnits: ['W'],
        rejectedUnits: ['A'],
      },
    ] as unknown as AppliedAllocation[];
    const managed = lc == null ? [] : [lc];
    withSendRateUnits(managed, previous);
    expect(managed[0]?.rateUnit).toBe('A');
  });

  it('leaves the tree unchanged without zones', () => {
    const t = tree();
    const { roots, members } = withDelegatedZones(t, [], 0);
    expect(roots[0]?.children[0]?.children[0]?.stations.map((s) => s.id)).toEqual(['a', 'b']);
    expect(members.size).toBe(0);
  });
});

describe('what a controller reports, held to what the CSMS knows (LCD-84 Z4)', () => {
  const log = { warn: vi.fn() };
  afterEach(() => {
    state.rows = [];
    log.warn.mockClear();
  });
  const read = async (most: ZoneLoad, least = evenLoad(0), version = '0.1.57') => {
    state.rows = [
      {
        panel_id: 'sub',
        controller_id: 'lc-db',
        controller_ocpp_id: 'LC01',
        firmware_version: version,
        is_online: true,
        zone_status: { ...STATUS, counted: { most, least } },
        zone_status_at: new Date(1_000),
        zone_config_hash: null,
      },
    ];
    const [z] = await readDelegatedZones('site', tree(), log);
    if (z == null) throw new Error('no zone');
    return z;
  };

  it('counts a report above what its stations and its panel can draw at that bound', async () => {
    // Two 22 kW stations behind a panel with 45 kW for them.
    const z = await read(evenLoad(1_000_000), evenLoad(1_000_000));
    expect(z.status?.counted?.most.kw).toBe(45);
    expect(z.status?.counted?.least).toEqual(z.status?.counted?.most);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('keeps a report within it as it is, a phase included', async () => {
    const most = { kw: 22, L1: 12, L2: 5, L3: 5 };
    const z = await read(most);
    expect(z.status?.counted?.most).toEqual(most);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('holds a single-phase station to its rating on its phase, past the panel there', async () => {
    const roots = tree();
    const circuit = roots[0]?.children[0]?.children[0] as HierarchyNode;
    circuit.phaseConnections = 'L1';
    circuit.stations = ['a', 'b', 'c'].map((id) => station(id, { maxPowerKw: 7.4 }));
    await read({ kw: 30, L1: 30, L2: 0, L3: 0 });
    const [z] = await readDelegatedZones('site', roots);
    expect(z?.status?.counted?.most).toEqual({ kw: 30, L1: expect.closeTo(22.2, 6), L2: 0, L3: 0 });
  });

  it('counts a report whose numbers do not fit together as none', async () => {
    for (const counted of [
      { most: evenLoad(10), least: evenLoad(12) },
      { most: { kw: 10, L1: 12, L2: 0, L3: 0 }, least: evenLoad(0) },
      { most: { kw: 10, L1: 1, L2: 1, L3: 1 }, least: evenLoad(0) },
      { most: { kw: 10, L1: Number.NaN, L2: 5, L3: 5 }, least: evenLoad(0) },
      { most: { kw: -1, L1: 0, L2: 0, L3: 0 }, least: evenLoad(0) },
    ]) {
      expect((await read(counted.most, counted.least)).status).toBeNull();
    }
  });

  it('takes a controller outside the compatible versions for one that is offline', async () => {
    expect((await read(evenLoad(5))).online).toBe(true);
    expect((await read(evenLoad(5), evenLoad(0), '0.1.56')).online).toBe(false);
  });
});

describe('zoneConfigOf', () => {
  it('carries the static tree, forces station limits and drops the live values', () => {
    const sub = tree()[0]?.children[0] as HierarchyNode;
    const config = zoneConfigOf(sub, 'priority_based');
    expect(config.schemaVersion).toBe(2);
    expect(config.strategy).toBe('priority_based');
    const st = config.root.children[0]?.stations[0];
    expect(st?.['limitMethod']).toBe('station_max');
    expect(st?.['balancingMode']).toBe('station');
    expect(st?.['sessions']).toBeUndefined();
    expect(st?.['currentDrawKw']).toBeUndefined();
    expect(st?.['isOnline']).toBeUndefined();
    expect(zoneConfigOf(sub, 'departure_aware').strategy).toBe('equal_share');
    expect(zoneConfigOf(sub, 'priority_based').hash).toBe(config.hash);
  });

  it('is the same configuration in whatever order the database lists stations and EVSEs', () => {
    const evse = (evseNumber: number) => ({ evseNumber, unitId: null, kind: 'ac', ratingA: 32 });
    const listed = (stations: string[], evses: number[]) => {
      const sub = tree()[0]?.children[0] as HierarchyNode;
      const circuit = sub.children[0] as HierarchyNode;
      circuit.stations = stations.map((id) =>
        station(id, {
          stationEvses: evses.map(evse) as unknown as NonNullable<StationPowerInfo['stationEvses']>,
        }),
      );
      return zoneConfigOf(sub, 'equal_share');
    };
    const config = listed(['a', 'b'], [1, 2]);
    expect(listed(['b', 'a'], [2, 1])).toEqual(config);
    expect(listed(['a', 'c'], [1, 2]).hash).not.toBe(config.hash);
  });

  it('is the same configuration whatever charges at a station with AC and DC', () => {
    const withMinimum = (minPowerKw: number, configuredMinPowerKw = 20) => {
      const sub = tree()[0]?.children[0] as HierarchyNode;
      (sub.children[0] as HierarchyNode).stations = [
        // The live value: 0 while only AC charges, else the stored minimum.
        station('a', { hasDcEvse: true, configuredMinPowerKw, minPowerKw }),
        station('b', { hasDcEvse: false, configuredMinPowerKw: 5, minPowerKw: 0 }),
      ];
      return zoneConfigOf(sub, 'equal_share');
    };
    const config = withMinimum(20);
    expect(withMinimum(0)).toEqual(config);
    const members = config.root.children[0]?.stations ?? [];
    expect(members.map((s) => s['configuredMinPowerKw'])).toEqual([20, 5]);
    expect(members.every((s) => s['minPowerKw'] === undefined)).toBe(true);
    expect(withMinimum(0, 30).hash).not.toBe(config.hash);
  });

  it('is the same configuration in whatever order loads are added up', () => {
    const summed = (loads: number[]) => {
      const sub = tree()[0]?.children[0] as HierarchyNode;
      const sum = loads.reduce((a, b) => a + b, 0);
      sub.unmanagedLoadKw = sum;
      sub.fallbackSupplyLoadKw = sum;
      return zoneConfigOf(sub, 'equal_share');
    };
    // 0.1 + 0.2 + 0.3 and 0.3 + 0.2 + 0.1 differ in the last digit.
    expect(summed([0.1, 0.2, 0.3])).toEqual(summed([0.3, 0.2, 0.1]));
  });

  it('keeps the circuits in the order of the panel schedule, which the rules read', () => {
    const sub = tree()[0]?.children[0] as HierarchyNode;
    sub.children = ['c2', 'c1'].map((id) => node({ type: 'circuit', id }));
    const config = zoneConfigOf(sub, 'equal_share');
    expect(config.root.children.map((c) => c.id)).toEqual(['c2', 'c1']);
  });
});

describe('sendZoneConfig', () => {
  beforeEach(() => {
    state.queries = [];
  });
  const log = { warn: vi.fn() };
  const config = zoneConfigOf(tree()[0]?.children[0] as HierarchyNode, 'equal_share');

  it('records the hash only after Accepted', async () => {
    const send = vi.fn().mockResolvedValue({ response: { status: 'Accepted' } });
    expect(await sendZoneConfig(send, zone(), config, log)).toBe('accepted');
    expect(send.mock.calls[0]?.[2]).toMatchObject({
      vendorId: 'com.evtivity.lc',
      messageId: 'ZoneConfig',
    });
    expect(state.queries.some((q) => q.includes('zone_config_hash'))).toBe(true);
  });

  it('records nothing on a refusal or no answer', async () => {
    const refused = vi.fn().mockResolvedValue({ response: { status: 'Rejected' } });
    expect(await sendZoneConfig(refused, zone(), config, log)).toBe('rejected');
    const lost = vi.fn().mockResolvedValue({ error: 'timeout' });
    expect(await sendZoneConfig(lost, zone(), config, log)).toBe('unreachable');
    const thrown = vi.fn().mockRejectedValue(new Error('down'));
    expect(await sendZoneConfig(thrown, zone(), config, log)).toBe('unreachable');
    expect(state.queries).toEqual([]);
  });

  it('sends nothing when the controller runs the same hash', async () => {
    const send = vi.fn();
    expect(await sendZoneConfig(send, zone({ configHash: config.hash }), config, log)).toBe(
      'unchanged',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('sends an offline controller nothing and records nothing the allocation reads', async () => {
    const send = vi.fn().mockResolvedValue({ response: { status: 'Accepted' } });
    expect(await sendZoneConfig(send, zone({ online: false }), config, log)).toBe('offline');
    expect(await sendZoneConfig(send, zone({ online: false }), config, log, true)).toBe('offline');
    expect(send).not.toHaveBeenCalled();
    // zone_config_hash is the allocation's input (configAccepted): untouched.
    expect(state.queries).toEqual([]);
  });

  it('sends a controller coming back online the current configuration once', async () => {
    const send = vi.fn().mockResolvedValue({ response: { status: 'Accepted' } });
    expect(await sendZoneConfig(send, zone({ online: false }), config, log)).toBe('offline');
    expect(send).not.toHaveBeenCalled();
    // First online cycle: the accepted boot cleared the hash, the configuration goes out.
    expect(await sendZoneConfig(send, zone({ online: true }), config, log)).toBe('accepted');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBe('LC01');
    // Next cycle reads the stored hash: nothing more.
    expect(
      await sendZoneConfig(send, zone({ online: true, configHash: config.hash }), config, log),
    ).toBe('unchanged');
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('zoneBudgetUnconfirmed (CSMS review M1)', () => {
  const entry = (sentKw: number, state: 'accepted' | 'awaiting' = 'accepted') => [
    {
      stationId: 'LC01',
      stationDbId: 'lc-db',
      allocatedKw: sentKw,
      limit: { state, sentKw, mightKw: sentKw },
    },
  ];
  const withBudget = (budgetKw: number) => zone({ status: { ...STATUS, budgetKw } });

  it('holds while the status still names a higher budget than the accepted one', () => {
    expect(zoneBudgetUnconfirmed(withBudget(40), entry(20))).toBe(true);
  });

  it('releases once the status names the accepted budget, within rounding', () => {
    expect(zoneBudgetUnconfirmed(withBudget(20), entry(20))).toBe(false);
    expect(zoneBudgetUnconfirmed(withBudget(20.1), entry(20))).toBe(false);
    expect(zoneBudgetUnconfirmed(withBudget(10), entry(20))).toBe(false);
  });

  it('leaves records not accepted and unparsable statuses to the counting rules', () => {
    expect(zoneBudgetUnconfirmed(withBudget(40), entry(20, 'awaiting'))).toBe(false);
    expect(zoneBudgetUnconfirmed(withBudget(40), null)).toBe(false);
    expect(zoneBudgetUnconfirmed(zone({ status: null }), entry(20))).toBe(false);
  });
});

describe('budgets while a zone configuration is on its way (LCD-84 Z3)', () => {
  const status = (hash: string): ZoneStatus => ({ ...STATUS, configHash: hash });
  const budgetOf = (kw: number): AppliedAllocation => ({
    stationId: 'LC01',
    stationDbId: 'lc-db',
    allocatedKw: kw,
    limit: acceptedLimit(kw),
  });
  const sentTo = async (z: ReturnType<typeof zone>, current: string, heldKw = 20) => {
    const { roots } = withDelegatedZones(tree(), [z], 1_000, () => current);
    const lc = roots[0]?.children[0]?.children[0]?.stations[0];
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: roots,
      previous: [budgetOf(heldKw)],
      storedLimits: new Map(),
      nowMs: 1_000,
    });
    const budget = [...result.allocations, ...result.retries].find(
      (a) => a.stationDbId === 'lc-db',
    );
    const sent = budget != null;
    return { lc, sent, kw: budget?.allocatedKw, reservedKw: result.reservedKw.get('lc-db') };
  };

  it('sends no budget to a controller that runs no zone configuration', async () => {
    for (const reported of [null, { ...status('h1'), configHash: null }]) {
      const before = await sentTo(zone({ configHash: null, status: reported }), 'h1');
      expect(before.lc?.isOnline).toBe(false);
      expect(before.lc?.zone?.status).toBeNull();
      expect(before.sent).toBe(false);
      // Counted at the full zone capacity meanwhile (fail closed).
      expect(before.reservedKw).toBe(45);
    }
  });

  it('gives one that runs an earlier configuration a budget that fits beside its full capacity', async () => {
    for (const configHash of [null, 'h1']) {
      const changed = await sentTo(zone({ configHash, status: status('h1') }), 'h2');
      expect(changed.lc?.zone?.status).toBeNull();
      expect(changed.reservedKw).toBe(45);
      // Its sessions may take 43 of the 45 kW the site counts for it already.
      expect(changed.kw).toBeCloseTo(43, 6);
    }
    const accepted = await sentTo(zone({ configHash: 'h2', status: status('h2') }), 'h2');
    expect(accepted.kw).toBeGreaterThan(20);
  });

  it('sends the budget once the controller accepted the current configuration', async () => {
    const after = await sentTo(zone({ configHash: 'h1', status: status('h1') }), 'h1');
    expect(after.lc?.isOnline).toBe(true);
    expect(after.sent).toBe(true);
  });

  it('never counts an offline controller online once its configuration is accepted', async () => {
    const offline = await sentTo(
      zone({ online: false, configHash: 'h1', status: status('h1') }),
      'h1',
    );
    expect(offline.lc?.isOnline).toBe(false);
    expect(offline.sent).toBe(false);
  });

  it('allocates an offline controller the same with the zone configuration send skipped', async () => {
    const offline = zone({ online: false, configHash: null, status: status('h1') });
    const before = await sentTo(offline, 'h1');
    const snapshot = structuredClone(offline);
    const send = vi.fn();
    const config = zoneConfigOf(tree()[0]?.children[0] as HierarchyNode, 'equal_share');
    expect(await sendZoneConfig(send, offline, config, { warn: vi.fn() })).toBe('offline');
    expect(offline).toEqual(snapshot);
    const after = await sentTo(offline, 'h1');
    expect(after).toEqual(before);
    // Counted offline and unbound at the panel capacity, no budget, either way.
    expect(after.sent).toBe(false);
    expect(after.reservedKw).toBe(45);
  });
});
