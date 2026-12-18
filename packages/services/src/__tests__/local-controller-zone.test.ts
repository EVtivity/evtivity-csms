// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyNode, StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { allocateZone } from '@evtivity/load-rules/load-management-allocate';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { withSendRateUnits } from '@evtivity/load-rules/load-management-rules';

const state = vi.hoisted(() => ({ queries: [] as string[] }));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray) => {
    state.queries.push(strings.join('?'));
    return Promise.resolve([]);
  },
  toDateOrNull: (v: unknown) => (v == null ? null : new Date(v as string)),
}));

const { withDelegatedZones, zoneConfigOf, sendZoneConfig, zoneBudgetUnconfirmed } =
  await import('../local-controller-zone.js');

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

const zone = (over: Record<string, unknown> = {}) => ({
  panelId: 'sub',
  controllerDbId: 'lc-db',
  controllerOcppId: 'LC01',
  online: true,
  zoneStatus: {
    schemaVersion: 1,
    configHash: null,
    budgetKw: 30,
    bounded: true,
    countedKw: 20,
    members: [],
  },
  zoneStatusAt: new Date(1_000),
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
    expect(lc?.foreignProfile).toBeUndefined();
    expect(lc?.limitMethod).toBe('station_max');
    expect(lc?.rateUnit).toBe('A');
  });

  it('counts the controller unbound without a fresh bounded status', () => {
    for (const z of [
      zone({ zoneStatus: null }),
      zone({ zoneStatus: { ...zone().zoneStatus, bounded: false } }),
      zone({ zoneStatusAt: new Date(-120_000) }),
    ]) {
      const { roots } = withDelegatedZones(tree(), [z], 1_000);
      expect(roots[0]?.children[0]?.children[0]?.stations[0]?.foreignProfile).toBe(true);
    }
  });

  it('counts a status of another configuration unbound (CSMS review M1)', () => {
    const z = zone({ zoneStatus: { ...zone().zoneStatus, configHash: 'old' } });
    const unbound = withDelegatedZones(tree(), [z], 1_000, () => 'current');
    expect(unbound.roots[0]?.children[0]?.children[0]?.stations[0]?.foreignProfile).toBe(true);
    const same = zone({
      configHash: 'current',
      zoneStatus: { ...zone().zoneStatus, configHash: 'current' },
    });
    const bounded = withDelegatedZones(tree(), [same], 1_000, () => 'current');
    expect(bounded.roots[0]?.children[0]?.children[0]?.stations[0]?.foreignProfile).toBeUndefined();
  });

  it('gives the controller no credit profile (CSMS review H1)', () => {
    const { roots } = withDelegatedZones(tree(), [zone()], 1_000);
    expect(roots[0]?.children[0]?.children[0]?.stations[0]?.maxStackLevel).toBe(1);
  });

  it('declares amps only, so a refused budget is sent again in A (owner decision 2026-12-16)', () => {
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

describe('zoneConfigOf', () => {
  it('carries the static tree, forces station limits and drops the live values', () => {
    const sub = tree()[0]?.children[0] as HierarchyNode;
    const config = zoneConfigOf(sub, 'priority_based');
    expect(config.schemaVersion).toBe(1);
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
  const withBudget = (budgetKw: number) => zone({ zoneStatus: { ...zone().zoneStatus, budgetKw } });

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
    expect(zoneBudgetUnconfirmed(zone({ zoneStatus: null }), entry(20))).toBe(false);
  });
});

describe('budget only after the zone configuration is accepted (owner decision 2026-12-16)', () => {
  const status = (hash: string) => ({ ...zone().zoneStatus, configHash: hash });
  const sentTo = async (z: ReturnType<typeof zone>, current: string) => {
    const { roots } = withDelegatedZones(tree(), [z], 1_000, () => current);
    const lc = roots[0]?.children[0]?.children[0]?.stations[0];
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: roots,
      previous: null,
      storedLimits: new Map(),
      nowMs: 1_000,
    });
    const sent = [...result.allocations, ...result.retries].some((a) => a.stationDbId === 'lc-db');
    return { lc, sent, reservedKw: result.reservedKw.get('lc-db') };
  };

  it('sends no budget before the controller accepted its zone configuration', async () => {
    const before = await sentTo(zone({ configHash: null, zoneStatus: status('h1') }), 'h1');
    expect(before.lc?.isOnline).toBe(false);
    expect(before.lc?.foreignProfile).toBe(true);
    expect(before.sent).toBe(false);
    // Counted at the full zone capacity meanwhile (fail closed).
    expect(before.reservedKw).toBe(45);
  });

  it('sends the budget once the controller accepted the current configuration', async () => {
    const after = await sentTo(zone({ configHash: 'h1', zoneStatus: status('h1') }), 'h1');
    expect(after.lc?.isOnline).toBe(true);
    expect(after.sent).toBe(true);
  });

  it('holds the next budget after a configuration change until it is accepted', async () => {
    const changed = await sentTo(zone({ configHash: 'h1', zoneStatus: status('h1') }), 'h2');
    expect(changed.sent).toBe(false);
    expect(changed.reservedKw).toBe(45);
    const accepted = await sentTo(zone({ configHash: 'h2', zoneStatus: status('h2') }), 'h2');
    expect(accepted.sent).toBe(true);
  });

  it('never counts an offline controller online once its configuration is accepted', async () => {
    const offline = await sentTo(
      zone({ online: false, configHash: 'h1', zoneStatus: status('h1') }),
      'h1',
    );
    expect(offline.lc?.isOnline).toBe(false);
    expect(offline.sent).toBe(false);
  });

  it('allocates an offline controller the same with the zone configuration send skipped', async () => {
    const offline = zone({ online: false, configHash: null, zoneStatus: status('h1') });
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
