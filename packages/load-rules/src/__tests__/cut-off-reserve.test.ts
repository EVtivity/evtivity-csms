// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The cut-off reserve input of the Local Controller: an idle connector of a
// closed OCPP 1.6 station counts as one session at its floor, inside the rules.

import { describe, expect, it } from 'vitest';
import type {
  EvseSessionInfo,
  HierarchyNode,
  StationEvseInfo,
  StationPowerInfo,
} from '../load-management-model.js';
import {
  computeHierarchicalAllocation,
  CUT_OFF_RESERVE_SESSION_PREFIX,
  idleLimits,
  isCutOffReserveSession,
  nextPause,
  sessionFloorsKw,
  withCutOffReserve,
} from '../load-management-rules.js';

const NOW = Date.parse('2026-12-12T10:00:00Z');

function evse(evseNumber: number, overrides: Partial<StationEvseInfo> = {}): StationEvseInfo {
  return {
    evseNumber,
    unitId: null,
    kind: 'ac',
    typedKind: 'ac',
    ratingA: 32,
    ratingKw: 22,
    ...overrides,
  };
}

function session(evseNumber: number, overrides: Partial<EvseSessionInfo> = {}): EvseSessionInfo {
  return {
    sessionId: `ses_${String(evseNumber)}`,
    transactionId: String(evseNumber),
    evseDbId: `evs_${String(evseNumber)}`,
    evseNumber,
    unitId: null,
    kind: 'ac',
    ratingKw: 22,
    ratingA: 32,
    tariffId: null,
    tariffMaxCurrentA: null,
    tariffLoadPriority: 5,
    phases: null,
    startedAt: new Date('2026-12-12T09:00:00Z'),
    ...overrides,
  };
}

function station(overrides: Partial<StationPowerInfo> & { id: string }): StationPowerInfo {
  return {
    stationId: overrides.id.toUpperCase(),
    circuitId: 'cir_a',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 44,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: false,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    profileId: 1_000_000_000,
    circuitVoltageV: 230,
    circuitPhases: 3,
    ocppProtocol: 'ocpp1.6',
    stationEvses: [evse(1), evse(2)],
    ...overrides,
  };
}

function panelWithCircuit(stations: StationPowerInfo[], maxContinuousKw: number): HierarchyNode {
  const node = {
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    safetyMarginKw: 0,
    phases: 3,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
  };
  return {
    ...node,
    type: 'panel',
    id: 'pnl_a',
    name: 'Panel A',
    maxContinuousKw: 2 * maxContinuousKw,
    stations: [],
    children: [
      {
        ...node,
        type: 'circuit',
        id: 'cir_a',
        name: 'Circuit A',
        maxContinuousKw,
        stations,
        children: [],
      },
    ],
  };
}

describe('withCutOffReserve', () => {
  it('returns every station as it is without a reserve, so the CSMS cycle is unchanged', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' })];
    expect(withCutOffReserve(stations, undefined, NOW)).toEqual(stations);
    expect(withCutOffReserve(stations, new Set(), NOW)).toEqual(stations);
    const out = withCutOffReserve(stations, new Set(['b']), NOW);
    expect(out[0]).toBe(stations[0]);
  });

  it('adds one session per idle EVSE of a reserved station, at the newest start', () => {
    const [out] = withCutOffReserve(
      [station({ id: 'a', hasActiveSession: true, sessions: [session(1)] })],
      new Set(['a']),
      NOW,
    );
    expect(out?.hasActiveSession).toBe(true);
    expect(out?.evsesAllAvailable).toBe(false);
    expect(out?.sessions?.map((s) => s.sessionId)).toEqual([
      'ses_1',
      `${CUT_OFF_RESERVE_SESSION_PREFIX}a:2`,
    ]);
    const reserve = out?.sessions?.[1];
    expect(reserve).toMatchObject({
      evseNumber: 2,
      kind: 'ac',
      ratingA: 32,
      phases: null,
      tariffLoadPriority: 5,
      startedAt: new Date(NOW),
    });
    expect(isCutOffReserveSession(reserve?.sessionId ?? '')).toBe(true);
    expect(isCutOffReserveSession('ses_1')).toBe(false);
  });

  it('leaves a station with every EVSE charging, or with no EVSE list, unchanged', () => {
    const busy = station({ id: 'a', hasActiveSession: true, sessions: [session(1), session(2)] });
    const { stationEvses: _evses, ...unknown } = station({ id: 'b' });
    void _evses;
    const out = withCutOffReserve([busy, unknown], new Set(['a', 'b']), NOW);
    expect(out[0]).toBe(busy);
    expect(out[1]).toBe(unknown);
  });

  it('counts each reserved connector at its 6 A floor (R1) and keeps the station off idle (R5)', () => {
    const idle = station({ id: 'a' });
    const [reserved] = withCutOffReserve([idle], new Set(['a']), NOW);
    if (reserved == null) throw new Error('no station');
    expect(sessionFloorsKw(idle)).toBe(0);
    const oneFloor = sessionFloorsKw(
      withCutOffReserve([station({ id: 'a', stationEvses: [evse(1)] })], new Set(['a']), NOW)[0]!,
    );
    expect(oneFloor).toBeGreaterThan(0);
    expect(sessionFloorsKw(reserved)).toBeCloseTo(2 * oneFloor, 6);
    expect(idleLimits([idle], new Map(), new Set()).map((r) => r.stationDbId)).toEqual(['a']);
    expect(idleLimits([reserved], new Map(), new Set())).toEqual([]);
  });

  it('gives a reserved station at least its floors when the circuit carries them', () => {
    const [reserved] = withCutOffReserve([station({ id: 'a' })], new Set(['a']), NOW);
    if (reserved == null) throw new Error('no station');
    const [result] = computeHierarchicalAllocation(
      [panelWithCircuit([reserved], 40)],
      'equal_share',
    );
    expect(result?.stationDbId).toBe('a');
    expect(result?.allocatedKw ?? 0).toBeGreaterThanOrEqual(sessionFloorsKw(reserved) - 1e-9);
  });

  it('pauses a reserve before a running car under Equal Share (R3, newest first)', () => {
    const [reserved] = withCutOffReserve(
      [station({ id: 'a', hasActiveSession: true, sessions: [session(1)] })],
      new Set(['a']),
      NOW,
    );
    if (reserved == null) throw new Error('no station');
    const pick = nextPause(
      [reserved],
      [{ stationDbId: 'a', unitId: null, shortKw: 1 }],
      new Set(),
      new Set(),
      'equal_share',
    );
    expect(pick?.session.sessionId).toBe(`${CUT_OFF_RESERVE_SESSION_PREFIX}a:2`);
  });
});
