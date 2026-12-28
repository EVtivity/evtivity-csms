// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// allocateZone, the shared cycle allocation the CSMS and the Local Controller
// both run (spec 10.6): one zone, end to end.

import { describe, expect, it } from 'vitest';
import type { EvseSessionInfo, HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import { allocateZone, zoneStations } from '../load-management-allocate.js';
import type { AppliedAllocation } from '../load-limit-records.js';
import { acceptedLimit } from '../load-limit-state.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');

function node(overrides: Partial<HierarchyNode> & { type: HierarchyNode['type'] }): HierarchyNode {
  return {
    id: overrides.type === 'circuit' ? 'cir_a' : 'pnl_a',
    name: overrides.type === 'circuit' ? 'Circuit A' : 'Panel A',
    maxContinuousKw: 100,
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    ...overrides,
  };
}

const session = (id: string): EvseSessionInfo => ({
  sessionId: id,
  transactionId: `tx-${id}`,
  evseDbId: `evs-${id}`,
  evseNumber: 1,
  unitId: null,
  kind: 'ac',
  ratingKw: 22,
  ratingA: 32,
  tariffId: null,
  tariffMaxCurrentA: null,
  tariffLoadPriority: 5,
  phases: null,
  startedAt: new Date('2026-12-15T11:00:00Z'),
});

const station = (id: string): StationPowerInfo =>
  ({
    id,
    stationId: id.toUpperCase(),
    circuitId: 'cir_a',
    currentDrawKw: 0,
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
    sessions: [session(`${id}-1`)],
  }) as StationPowerInfo;

function zone(circuitKw: number, ids: string[]): HierarchyNode[] {
  const circuit = node({ type: 'circuit', maxContinuousKw: circuitKw, stations: ids.map(station) });
  return [node({ type: 'panel', maxContinuousKw: 200, children: [circuit] })];
}

/** Last cycle's entries: each station holds an accepted limit of `kw`, no credit profile. */
function accepted(ids: string[], kw: number): AppliedAllocation[] {
  return ids.map((id) => ({
    stationId: id.toUpperCase(),
    stationDbId: id,
    allocatedKw: kw,
    limit: acceptedLimit(kw),
  }));
}

describe('allocateZone', () => {
  it('lists the managed stations of the tree', () => {
    expect(zoneStations(zone(30, ['a', 'b'])).map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('shares a circuit equally and never above its limit', async () => {
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: zone(30, ['a', 'b', 'c']),
      previous: accepted(['a', 'b', 'c'], 10),
      storedLimits: new Map(),
      nowMs: NOW,
    });
    const kw = result.allocations.map((a) => a.allocatedKw);
    expect(kw).toHaveLength(3);
    expect(kw.reduce((sum, v) => sum + v, 0)).toBeLessThanOrEqual(30 + 1e-6);
    for (const v of kw) expect(v).toBeCloseTo(10, 3);
    expect(result.managed.map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });

  it('gives each station its rating when the circuit has room', async () => {
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: zone(100, ['a', 'b']),
      previous: accepted(['a', 'b'], 22),
      storedLimits: new Map(),
      nowMs: NOW,
    });
    expect(result.allocations).toHaveLength(2);
    for (const a of result.allocations) expect(a.allocatedKw).toBeCloseTo(22, 3);
  });

  it('counts stations with no known limit at their rating and fits their retries (R7)', async () => {
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: zone(30, ['a', 'b', 'c']),
      previous: null,
      storedLimits: new Map(),
      nowMs: NOW,
    });
    expect([...result.reservedKw]).toEqual([
      ['a', 22],
      ['b', 22],
      ['c', 22],
    ]);
    expect(result.allocations).toEqual([]);
    const retryKw = result.retries.reduce((sum, r) => sum + r.allocatedKw, 0);
    expect(retryKw).toBeLessThanOrEqual(30 + 1e-6);
  });

  it('names the sessions at 0 A that wait for limits to be confirmed, without a pause', async () => {
    const zoneOf = (second: AppliedAllocation[]) =>
      allocateZone({
        strategy: 'equal_share',
        hierarchy: zone(25, ['a', 'b']),
        previous: [...accepted(['a'], 0), ...second],
        storedLimits: new Map(),
        nowMs: NOW,
      });
    // B may still draw its whole 22 kW: the 3 kW left cannot carry the 6 A of A,
    // and B itself waits until its limit is confirmed.
    const waiting = await zoneOf([]);
    expect([...(waiting.waitingSessionIds ?? [])].sort()).toEqual(['a-1', 'b-1']);
    expect([...(waiting.pauses ?? new Map()).keys()]).toEqual([]);
    // Once B confirmed its limit, nobody waits.
    expect((await zoneOf(accepted(['b'], 12.5))).waitingSessionIds).toBeUndefined();
  });

  it('allocates nothing for an empty zone', async () => {
    const result = await allocateZone({
      strategy: 'equal_share',
      hierarchy: [],
      previous: null,
      storedLimits: new Map(),
      nowMs: NOW,
    });
    expect(result.allocations).toEqual([]);
    expect(result.managed).toEqual([]);
  });
});
