// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  evseReadingTimes,
  getSitePowerStatus,
  withoutEndedSessionReadings,
} from '../load-management-site-status.js';
import { buildSiteHierarchy } from '../load-management-hierarchy.js';
import {
  makeStation,
  orderedBy,
  resetLoadManagementService,
  setResult,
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

describe('getSitePowerStatus', () => {
  it('returns zero draw and empty stations when the site has no stations', async () => {
    setResult('chargingStations', []);

    const result = await getSitePowerStatus('site-empty');

    expect(result).toEqual({ totalDrawKw: 0, stations: [] });
  });

  it('reads only operator stations, never conformance test stations', async () => {
    setResult('chargingStations', []);
    const { and } = await import('drizzle-orm');
    vi.mocked(and).mockClear();

    await getSitePowerStatus('site-empty');

    expect(
      vi.mocked(and).mock.calls.some((args) => (args as unknown[]).includes('OPERATOR_STATION')),
    ).toBe(true);
  });

  it('reads the stations by their station ID, the order of the Unmanaged list', async () => {
    setResult('chargingStations', []);
    await getSitePowerStatus('site-1');
    expect(orderedBy('chargingStations')).toEqual([{ asc: 'station_id' }]);
  });

  it('aggregates connector max power, recent draw, active sessions and departures', async () => {
    setResult('chargingStations', [
      {
        id: 'sta_1',
        stationId: 'CS-001',
        isOnline: true,
        loadPriority: 7,
        circuitId: 'cir_1',
      },
    ]);
    // Two EVSEs summed for max power: 50 + 25 = 75
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '50' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: '25' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: null },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }]);
    // Most recent (desc order) overall reading wins: 7000 W -> 7 kW. Older row ignored.
    setResult('meterValues', [
      { stationId: 'sta_1', value: '7000', unit: 'W', phase: null },
      { stationId: 'sta_1', value: '3000', unit: 'W', phase: null },
      { stationId: 'sta_1', value: '2000', unit: 'W', phase: 'L1' },
    ]);
    const departure = new Date('2026-06-04T10:00:00Z');
    setResult('evChargingNeeds', [
      { stationId: 'sta_1', departureTime: new Date('2026-06-04T20:00:00Z') },
      { stationId: 'sta_1', departureTime: departure },
    ]);

    const result = await getSitePowerStatus('site-1');

    expect(result.totalDrawKw).toBe(7);
    expect(result.stations).toHaveLength(1);
    const station = result.stations[0];
    expect(station?.maxPowerKw).toBe(75);
    expect(station?.currentDrawKw).toBe(7);
    expect(station?.loadPriority).toBe(7);
    expect(station?.hasActiveSession).toBe(true);
    expect(station?.phasePowerKw).toEqual({ L1: 2, L2: 0, L3: 0 });
    // Earliest departure wins
    expect(station?.departureTime).toEqual(departure);
  });

  it('reads the open Charging Limit Check and the test profiles awaiting a clear', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: 'cir_1' },
      { id: 'sta_2', stationId: 'CS-002', isOnline: true, loadPriority: 5, circuitId: 'cir_1' },
    ]);
    setResult('stationLimitChecks', [{ stationId: 'sta_1', open: true, pending: 2 }]);
    const result = await getSitePowerStatus('site-1');
    const byId = new Map(result.stations.map((st) => [st.id, st]));
    expect(byId.get('sta_1')?.limitCheck).toEqual({ open: true, pendingTestProfiles: 2 });
    expect(byId.get('sta_2')?.limitCheck).toBeUndefined();
  });

  it('reads an open session on a station whose connectors all report Available (lost Ended)', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: 'cir_1' },
      { id: 'sta_2', stationId: 'CS-002', isOnline: true, loadPriority: 5, circuitId: 'cir_1' },
    ]);
    setResult('connectors', [
      {
        stationId: 'sta_1',
        evseDbId: 'e1',
        maxPowerKw: '22',
        status: 'available',
        statusReportedAt: new Date('2026-11-26T10:05:00Z'),
        retired: false,
      },
      {
        stationId: 'sta_2',
        evseDbId: 'e2',
        maxPowerKw: '22',
        status: 'charging',
        statusReportedAt: new Date('2026-11-26T10:05:00Z'),
        retired: false,
      },
    ]);
    setResult('chargingSessions', [
      { stationId: 'sta_1', startedAt: new Date('2026-11-26T10:00:00Z') },
      { stationId: 'sta_2', startedAt: new Date('2026-11-26T10:00:00Z') },
    ]);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);

    const result = await getSitePowerStatus('site-1');

    const byId = new Map(result.stations.map((st) => [st.id, st]));
    expect(byId.get('sta_1')?.hasActiveSession).toBe(true);
    expect(byId.get('sta_1')?.evsesAllAvailable).toBe(true);
    expect(byId.get('sta_2')?.evsesAllAvailable).toBe(false);
  });

  it('treats kW-unit readings as-is and missing readings as zero draw', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: null },
      { id: 'sta_2', stationId: 'CS-002', isOnline: false, loadPriority: 5, circuitId: null },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', []);
    // sta_1 reports 11 kW (already kW). sta_2 has no reading.
    setResult('meterValues', [{ stationId: 'sta_1', value: '11', unit: 'kW', phase: null }]);
    setResult('evChargingNeeds', []);

    const result = await getSitePowerStatus('site-2');

    const s1 = result.stations.find((s) => s.stationId === 'CS-001');
    const s2 = result.stations.find((s) => s.stationId === 'CS-002');
    expect(s1?.currentDrawKw).toBe(11);
    expect(s1?.maxPowerKw).toBe(0);
    expect(s1?.hasActiveSession).toBe(false);
    expect(s2?.currentDrawKw).toBe(0);
    expect(s2?.phasePowerKw).toBeNull();
    expect(s2?.departureTime).toBeNull();
    expect(result.totalDrawKw).toBe(11);
  });

  it('converts unit-less readings from W to kW and ignores invalid phase labels', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: null },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', []);
    setResult('meterValues', [
      { stationId: 'sta_1', value: '5000', unit: null, phase: null },
      { stationId: 'sta_1', value: '1000', unit: null, phase: 'L2' },
      { stationId: 'sta_1', value: '9999', unit: null, phase: 'L9' },
      // duplicate L2 reading is ignored (first-row-wins)
      { stationId: 'sta_1', value: '8888', unit: null, phase: 'L2' },
    ]);
    setResult('evChargingNeeds', [{ stationId: 'sta_1', departureTime: null }]);

    const result = await getSitePowerStatus('site-3');

    const s1 = result.stations[0];
    expect(s1?.currentDrawKw).toBe(5);
    expect(s1?.phasePowerKw).toEqual({ L1: 0, L2: 1, L3: 0 });
    expect(s1?.departureTime).toBeNull();
  });
});

describe('getSitePowerStatus per-EVSE session facts', () => {
  it('reads the unit budgets of each station and whether it uses units', async () => {
    setResult('chargingStations', [
      {
        id: 'sta_1',
        stationId: 'CS-001',
        isOnline: true,
        loadPriority: 5,
        circuitId: null,
        usesUnits: true,
      },
      {
        id: 'sta_2',
        stationId: 'CS-002',
        isOnline: true,
        loadPriority: 5,
        circuitId: null,
        usesUnits: false,
      },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', []);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);
    setResult('stationUnitLoadBudgets', [
      {
        stationId: 'sta_1',
        unitId: 'unt_1',
        unitName: 'Box 1',
        kind: 'ac',
        maxCurrentA: '32.0',
        phases: 3,
        maxPowerKw: null,
        continuousLoadPercent: null,
        siteCountry: 'DE',
      },
      {
        stationId: 'sta_1',
        unitId: 'unt_2',
        unitName: 'Box 2',
        kind: 'dc',
        maxCurrentA: null,
        phases: null,
        maxPowerKw: '50.00',
        continuousLoadPercent: 90,
        siteCountry: 'US',
      },
    ]);
    const result = await getSitePowerStatus('site-units');
    const [one, two] = result.stations;
    expect(one?.usesUnits).toBe(true);
    expect(one?.unitBudgets).toEqual([
      {
        unitId: 'unt_1',
        unitName: 'Box 1',
        kind: 'ac',
        maxCurrentA: 32,
        phases: 3,
        maxPowerKw: null,
        // No percent on the box: the site country default (Germany, IEC: 100).
        continuousLoad: { percent: 100, source: 'country' },
      },
      {
        unitId: 'unt_2',
        unitName: 'Box 2',
        kind: 'dc',
        maxCurrentA: null,
        phases: null,
        maxPowerKw: 50,
        continuousLoad: { percent: 90, source: 'set' },
      },
    ]);
    expect(two?.usesUnits).toBe(false);
    expect(two?.unitBudgets).toEqual([]);
  });

  it("reads each charging EVSE's kind, ratings, tariff limit and phases", async () => {
    setResult('chargingStations', [
      {
        id: 'sta_1',
        stationId: 'CS-001',
        isOnline: true,
        loadPriority: 5,
        circuitId: null,
        loadBalancingMode: 'evse',
      },
    ]);
    setResult('connectors', [
      {
        stationId: 'sta_1',
        evseDbId: 'evs_1',
        evseNumber: 1,
        unitId: 'unt_1',
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      },
      {
        stationId: 'sta_1',
        evseDbId: 'evs_2',
        evseNumber: 2,
        unitId: 'unt_1',
        connectorType: 'Type2',
        maxPowerKw: '11',
        maxCurrentAmps: null,
      },
      {
        stationId: 'sta_1',
        evseDbId: 'evs_3',
        evseNumber: 3,
        unitId: null,
        connectorType: 'CCS2',
        maxPowerKw: '150',
        maxCurrentAmps: null,
      },
    ]);
    setResult('chargingSessions', [
      {
        stationId: 'sta_1',
        sessionId: 'ses_2',
        transactionId: 'tx-2',
        evseDbId: 'evs_2',
        startedAt: new Date('2026-06-04T10:05:00Z'),
        chargingKind: null,
        evPhases: null,
        tariffId: 'trf_a',
        tariffMaxCurrentA: 6,
        segmentId: 7,
        segmentTariffId: 'trf_b',
        segmentMaxCurrentA: 16,
      },
      {
        stationId: 'sta_1',
        sessionId: 'ses_1',
        transactionId: 'tx-1',
        evseDbId: 'evs_1',
        startedAt: new Date('2026-06-04T10:00:00Z'),
        chargingKind: 'ac',
        evPhases: 'L1',
        tariffId: 'trf_a',
        tariffMaxCurrentA: 6,
        segmentId: null,
        segmentTariffId: null,
        segmentMaxCurrentA: null,
      },
      {
        stationId: 'sta_1',
        sessionId: 'ses_3',
        transactionId: 'tx-3',
        evseDbId: 'evs_3',
        startedAt: new Date('2026-06-04T10:10:00Z'),
        chargingKind: null,
        evPhases: null,
        tariffId: null,
        tariffMaxCurrentA: null,
        segmentId: null,
        segmentTariffId: null,
        segmentMaxCurrentA: null,
      },
    ]);
    setResult('meterValues', []);
    // The EV on EVSE 1 asks for at most 16 A on three phases (ISO 15118).
    setResult('evChargingNeeds', [
      {
        stationId: 'sta_1',
        departureTime: null,
        evseId: 1,
        chargingNeeds: {
          requestedEnergyTransfer: 'AC_three_phase',
          acChargingParameters: { evMaxCurrent: 16, evMaxVoltage: 230 },
        },
      },
    ]);

    const { stations } = await getSitePowerStatus('site-sessions');
    const station = stations[0];
    expect(station?.balancingMode).toBe('evse');
    expect(station?.hasActiveSession).toBe(true);
    expect(station?.sessions?.map((s) => s.sessionId)).toEqual(['ses_1', 'ses_2', 'ses_3']);
    expect(station?.sessions?.[0]).toEqual({
      sessionId: 'ses_1',
      transactionId: 'tx-1',
      evseDbId: 'evs_1',
      evseNumber: 1,
      unitId: 'unt_1',
      kind: 'ac',
      ratingKw: 22,
      ratingA: 32,
      tariffId: 'trf_a',
      tariffMaxCurrentA: 6,
      // No priority snapshot counts as the default.
      tariffLoadPriority: 5,
      // Two AC sessions and no reported phase rotation: the measured L1 may be
      // any phase of the circuit, so it counts on every phase.
      phases: null,
      startedAt: new Date('2026-06-04T10:00:00Z'),
      drawKw: null,
      drawAtMs: null,
      drawA: null,
      drawAAtMs: null,
      // What the station measured, before the alignment, and its phase facts.
      measuredPhases: 'L1',
      rotation: null,
      phaseSwitching: false,
      evNeedsKw: 11.04,
    });
    expect(station?.sessions?.[1]?.evNeedsKw).toBeNull();
    // The open segment's limit wins over the session snapshot.
    expect(station?.sessions?.[1]).toMatchObject({
      tariffId: 'trf_b',
      tariffMaxCurrentA: 16,
      ratingA: null,
      kind: 'ac',
    });
    expect(station?.sessions?.[2]).toMatchObject({ kind: 'dc', ratingKw: 150, unitId: null });
  });

  it('keeps the station mode by default and lists no sessions without one', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: null },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', [{ stationId: 'sta_1' }]);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);

    const { stations } = await getSitePowerStatus('site-default');
    expect(stations[0]?.balancingMode).toBe('station');
    expect(stations[0]?.sessions).toEqual([]);
    expect(stations[0]?.hasActiveSession).toBe(true);
  });
});

describe('getSitePowerStatus per-EVSE draw', () => {
  it('sums the latest reading of each EVSE of a station', async () => {
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: null },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', []);
    // Two EVSEs charging: 7 kW + 11 kW. The older EVSE 1 reading is ignored.
    setResult('meterValues', [
      { stationId: 'sta_1', evseDbId: 'evse_1', value: '7000', unit: 'W', phase: null },
      { stationId: 'sta_1', evseDbId: 'evse_2', value: '11000', unit: 'W', phase: null },
      { stationId: 'sta_1', evseDbId: 'evse_1', value: '3000', unit: 'W', phase: null },
      { stationId: 'sta_1', evseDbId: null, value: '1000', unit: 'W', phase: null },
    ]);
    setResult('evChargingNeeds', []);

    const result = await getSitePowerStatus('site-evse');

    expect(result.stations[0]?.currentDrawKw).toBe(18);
  });
});

describe('buildSiteHierarchy', () => {
  it('returns empty array when the site has no panels', async () => {
    setResult('panels', []);

    const result = await buildSiteHierarchy('site-1', []);

    expect(result).toEqual([]);
  });

  it('builds a single-phase panel with a circuit and computes draw', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 200,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '40',
        safetyMarginKw: '2',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'Circuit A',
        breakerRatingAmps: 100,
        maxContinuousKw: '20',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', [
      { panelId: 'p1', circuitId: null, name: 'HVAC', estimatedDrawKw: '3' },
      { panelId: null, circuitId: 'c1', name: 'Lighting', estimatedDrawKw: '1' },
    ]);

    const station = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      currentDrawKw: 5,
    });

    const result = await buildSiteHierarchy('site-1', [station]);

    expect(result).toHaveLength(1);
    const panel = result[0];
    expect(panel?.type).toBe('panel');
    expect(panel?.safetyMarginKw).toBe(2);
    expect(panel?.children).toHaveLength(1);
    const circuit = panel?.children[0];
    expect(circuit?.type).toBe('circuit');
    // circuit currentDraw = station 5 + circuit unmanaged 1 = 6
    expect(circuit?.currentDrawKw).toBe(6);
    expect(circuit?.unmanagedLoadKw).toBe(1);
    expect(circuit?.stations).toHaveLength(1);
    // panel draw = panel unmanaged 3 + circuit draw 6 = 9
    expect(panel?.currentDrawKw).toBe(9);
    expect(panel?.phaseLoad).toBeNull();
  });

  it('computes per-phase load on a three-phase panel and distributes circuit draw', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main3P',
        breakerRatingAmps: 100,
        voltageV: 400,
        phases: 3,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'L1 only',
        breakerRatingAmps: 50,
        maxContinuousKw: '30',
        phaseConnections: 'L1',
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'All phases',
        breakerRatingAmps: 50,
        maxContinuousKw: '30',
        phaseConnections: 'L1L2L3',
      },
    ]);
    setResult('unmanagedLoads', []);

    const stationC1 = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      currentDrawKw: 9,
    });
    const stationC2 = makeStation({
      id: 'sta_2',
      stationId: 'CS-002',
      circuitId: 'c2',
      currentDrawKw: 30,
    });

    const result = await buildSiteHierarchy('site-1', [stationC1, stationC2]);

    const panel = result[0];
    // perPhaseCapacityKw = 100 * 400 * 0.8 / 1000 = 32
    expect(panel?.perPhaseCapacityKw).toBeCloseTo(32, 6);
    // c1 (9 kW) all on L1. c2 (30 kW) split across L1/L2/L3 = 10 each.
    // L1 = 9 + 10 = 19, L2 = 10, L3 = 10
    expect(panel?.phaseLoad?.L1).toBeCloseTo(19, 6);
    expect(panel?.phaseLoad?.L2).toBeCloseTo(10, 6);
    expect(panel?.phaseLoad?.L3).toBeCloseTo(10, 6);
  });

  it('wires sub-panels under their parent and propagates phase load', async () => {
    setResult('panels', [
      {
        id: 'root',
        parentPanelId: null,
        name: 'Root',
        breakerRatingAmps: 200,
        voltageV: 400,
        phases: 3,
        maxContinuousKw: '200',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
      {
        id: 'sub',
        parentPanelId: 'root',
        name: 'Sub',
        breakerRatingAmps: 100,
        voltageV: 400,
        phases: 3,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'sub',
        name: 'Sub circuit',
        breakerRatingAmps: 50,
        maxContinuousKw: '30',
        phaseConnections: 'L1L2L3',
      },
    ]);
    setResult('unmanagedLoads', []);

    const station = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      currentDrawKw: 30,
    });

    const result = await buildSiteHierarchy('site-1', [station]);

    // Only the root panel is a root node; sub is nested under it.
    expect(result).toHaveLength(1);
    const root = result[0];
    expect(root?.id).toBe('root');
    expect(root?.children).toHaveLength(1);
    expect(root?.children[0]?.id).toBe('sub');
    // root draw = sub draw = circuit 30
    expect(root?.currentDrawKw).toBe(30);
    // root phaseLoad propagated from sub: 30 split 3 ways = 10 each
    expect(root?.phaseLoad?.L1).toBeCloseTo(10, 6);
    expect(root?.phaseLoad?.L2).toBeCloseTo(10, 6);
    expect(root?.phaseLoad?.L3).toBeCloseTo(10, 6);
  });

  it('never gives a three-phase panel more per phase than a third of its continuous limit', async () => {
    setResult('panels', [
      {
        id: 'low',
        parentPanelId: null,
        name: 'Low limit',
        breakerRatingAmps: 400,
        voltageV: 230,
        phases: 3,
        maxContinuousKw: '30',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
      {
        id: 'full',
        parentPanelId: null,
        name: 'Breaker limit',
        breakerRatingAmps: 100,
        voltageV: 230,
        phases: 3,
        maxContinuousKw: '55.2',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);

    const result = await buildSiteHierarchy('site-1', []);
    const byId = new Map(result.map((n) => [n.id, n]));
    // 400 A x 230 V x 0.8 is 73.6 kW a phase, but the panel holds 30 kW in all.
    expect(byId.get('low')?.perPhaseCapacityKw).toBeCloseTo(10, 6);
    // 100 A x 230 V x 0.8 = 18.4 kW, a third of its 55.2 kW.
    expect(byId.get('full')?.perPhaseCapacityKw).toBeCloseTo(18.4, 6);
  });

  it('promotes a sub-panel to root when its parent is missing', async () => {
    setResult('panels', [
      {
        id: 'orphan',
        parentPanelId: 'ghost',
        name: 'Orphan',
        breakerRatingAmps: 100,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '50',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);

    const result = await buildSiteHierarchy('site-1', []);

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe('orphan');
  });

  it('falls back to default phases/voltage when a circuit has no parent panel', async () => {
    // A circuit referencing a panel id that is not in the panel set. parentPanel
    // is undefined so the node uses the phases=1 / voltage=240 fallbacks.
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 200,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '40',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'cOrphan',
        panelId: 'ghost-panel',
        name: 'Dangling circuit',
        breakerRatingAmps: 100,
        maxContinuousKw: '20',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', []);

    const result = await buildSiteHierarchy('site-1', []);

    // The orphan circuit is built but never wired under a panel (its panel is
    // missing), so the single real panel has no circuit children.
    const panel = result.find((n) => n.id === 'p1');
    expect(panel?.children).toHaveLength(0);
  });

  it('treats an unknown circuit phaseConnections as all three phases', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main3P',
        breakerRatingAmps: 100,
        voltageV: 400,
        phases: 3,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'Bogus phase',
        breakerRatingAmps: 50,
        maxContinuousKw: '30',
        phaseConnections: 'BOGUS',
      },
    ]);
    setResult('unmanagedLoads', []);

    const station = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      currentDrawKw: 30,
    });

    const result = await buildSiteHierarchy('site-1', [station]);

    const panel = result[0];
    // Unknown phaseConnections falls back to L1L2L3, so 30 kW splits 10 per phase.
    expect(panel?.phaseLoad?.L1).toBeCloseTo(10, 6);
    expect(panel?.phaseLoad?.L2).toBeCloseTo(10, 6);
    expect(panel?.phaseLoad?.L3).toBeCloseTo(10, 6);
  });

  it('ignores stations that have no circuit assignment', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 200,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '40',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'Circuit A',
        breakerRatingAmps: 100,
        maxContinuousKw: '20',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', []);

    const unassigned = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: null,
      currentDrawKw: 5,
    });

    const result = await buildSiteHierarchy('site-1', [unassigned]);

    expect(result[0]?.children[0]?.stations).toHaveLength(0);
    expect(result[0]?.children[0]?.currentDrawKw).toBe(0);
  });
});

describe('withoutEndedSessionReadings', () => {
  const at = (s: string) => new Date(`2026-12-03T05:34:${s}Z`);
  const reading = (evseDbId: string | null, s: string) => ({ evseDbId, timestamp: at(s) });

  it('drops the last reading of a session that ended, so the station draw holds the cars still charging', () => {
    const rows = [reading('evs_13', '20'), reading('evs_16', '21')];
    const kept = withoutEndedSessionReadings(
      rows,
      [{ evseDbId: 'evs_16' }],
      [{ evseDbId: 'evs_13', endedAt: at('22') }],
    );
    expect(kept.map((r) => r.evseDbId)).toEqual(['evs_16']);
  });

  it('keeps a reading taken after the session ended (a car still drawing without a session)', () => {
    const kept = withoutEndedSessionReadings(
      [reading('evs_13', '30')],
      [],
      [{ evseDbId: 'evs_13', endedAt: at('22') }],
    );
    expect(kept).toHaveLength(1);
  });

  it('keeps every reading of an EVSE whose new session already started', () => {
    const kept = withoutEndedSessionReadings(
      [reading('evs_13', '20')],
      [{ evseDbId: 'evs_13' }],
      [{ evseDbId: 'evs_13', endedAt: at('22') }],
    );
    expect(kept).toHaveLength(1);
  });

  it('keeps station readings without an EVSE and EVSEs with no ended session', () => {
    const kept = withoutEndedSessionReadings(
      [reading(null, '20'), reading('evs_4', '20')],
      [],
      [
        { evseDbId: 'evs_13', endedAt: at('22') },
        { evseDbId: null, endedAt: at('22') },
      ],
    );
    expect(kept).toHaveLength(2);
  });

  it('takes the latest end when an EVSE ended two sessions in the window', () => {
    const kept = withoutEndedSessionReadings(
      [reading('evs_13', '25')],
      [],
      [
        { evseDbId: 'evs_13', endedAt: at('22') },
        { evseDbId: 'evs_13', endedAt: '2026-12-03T05:34:28Z' },
      ],
    );
    expect(kept).toHaveLength(0);
  });
});

describe('reading times by receipt (D8, review M2)', () => {
  it('times each EVSE reading by when EVtivity received it, not the station clock', () => {
    // The station stamps whole seconds, behind the acceptance; EVtivity received it after.
    const row = {
      evseDbId: 'evs_1',
      value: '4100',
      phase: null,
      timestamp: '2026-12-08T10:00:05.000Z',
      receivedAt: '2026-12-08T10:00:05.800Z',
    };
    const current = { ...row, value: '6', phase: 'L1' };
    const { evsePowerAtMs, evseCurrentAtMs } = evseReadingTimes([row], [current]);
    expect(evsePowerAtMs.get('evs_1')).toBe(Date.parse('2026-12-08T10:00:05.800Z'));
    expect(evseCurrentAtMs.get('evs_1')).toBe(Date.parse('2026-12-08T10:00:05.800Z'));
  });
});
