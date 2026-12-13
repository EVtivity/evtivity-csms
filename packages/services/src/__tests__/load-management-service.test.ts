// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { creditLogState, dbState, pubsubState } from './helpers/load-management-service-mocks.js';
import { LOAD_MANAGEMENT_CUT_CONFIRM_MS } from '../load-management-send.js';
import { allocateSite } from '../load-management-site-allocation.js';
import { reservedStationLimitsKw } from '@evtivity/load-rules/load-management-rules';
import { runLoadManagementCycle } from '../load-management.service.js';
import {
  buildLoadManagementProfile,
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_REFRESH_MS,
} from '@evtivity/load-rules/load-management-profiles';
import { type AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { mightEnforceKw } from '@evtivity/load-rules/load-limit-might';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/load-rules/load-management-model';
import {
  limitTransition,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';
import { CREDIT_PROFILE_MAX_HOLD_MS } from '@evtivity/load-rules/load-limit-credit';
import { limitReservations } from '@evtivity/load-rules/load-limit-reservations';
import {
  storedAcceptedRecord,
  makeLogger,
  makeStation,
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

describe('runLoadManagementCycle', () => {
  function panelRow(overrides: Record<string, unknown> & { id: string }): Record<string, unknown> {
    return {
      parentPanelId: null,
      name: 'Panel',
      breakerRatingAmps: 200,
      voltageV: 240,
      phases: 1,
      maxContinuousKw: '100',
      safetyMarginKw: '0',
      oversubscriptionRatio: '1.0',
      ...overrides,
    };
  }

  // Idle unless `charging`.
  function oneCircuitSite(
    stations: Array<Record<string, unknown>>,
    options: { charging?: boolean } = {},
  ): void {
    setResult('chargingStations', stations);
    setResult('connectors', [{ stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' }]);
    setResult('chargingSessions', options.charging === true ? [{ stationId: 'sta_1' }] : []);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);
    setResult('panels', [panelRow({ id: 'p1', maxContinuousKw: '50' })]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'Circuit A',
        breakerRatingAmps: 100,
        maxContinuousKw: '40',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', []);
  }

  const station1 = {
    id: 'sta_1',
    stationId: 'CS-001',
    isOnline: true,
    loadPriority: 5,
    circuitId: 'c1',
  };
  // The station accepted 40 kW.
  const applied40 = [
    {
      stationId: 'CS-001',
      stationDbId: 'sta_1',
      allocatedKw: 40,
      limit: { state: 'accepted', commandId: 'cmd-0', sentKw: 40, mightKw: null },
    },
  ];

  // A send of 40 kW to a station with no known limit: awaiting its reply,
  // counted at its maximum meanwhile (reserved, an unknown station).
  const applied40Sent = [
    {
      stationId: 'CS-001',
      stationDbId: 'sta_1',
      allocatedKw: 100,
      reserved: true,
      limit: {
        state: 'awaiting',
        commandId: expect.any(String) as unknown as string,
        sentKw: 40,
        mightKw: null,
        // The station reports no unit: its limit goes out in W.
        sentInW: true,
        sentProfileIds: [LOAD_MANAGEMENT_PROFILE_ID],
      },
      // It may hold a credit profile nothing records: cleared by every id it may hold (B3).
      credit: {
        limit: {
          state: 'awaiting',
          commandId: expect.any(String) as unknown as string,
          mightKw: null,
        },
        until: '9999-12-31T23:59:59.000Z',
      },
    },
  ];

  interface PublishedCommand {
    stationId: string;
    action: string;
    commandId?: string;
    payload: {
      chargingProfileId?: number;
      chargingProfile: {
        chargingSchedule: Array<{ chargingSchedulePeriod: Array<{ limit: number }> }>;
      };
    };
  }

  function ocppPublishes(): PublishedCommand[] {
    return pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as PublishedCommand);
  }

  it('sends a charging station no limit bounds its limit at once, at least its floors (R3)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1], { charging: true });

    await runLoadManagementCycle(makeLogger(), 'site-1', { templatesDirs: ['/templates'] });

    const limits = ocppPublishes().filter(
      (c) => c.action === 'SetChargingProfile' && c.stationId === 'CS-001',
    );
    expect(limits).toHaveLength(1);
    const [period] =
      limits[0]?.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod ?? [];
    // Its room on the 40 kW circuit, above its floors, at once while it charges.
    expect(period?.limit).toBe(40_000);
  });

  it('sends an idle station no limit bounds its limit (R3)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    expect(ocppPublishes().some((c) => c.action === 'SetChargingProfile')).toBe(true);
  });

  it('applies allocations for an enabled site, records them, and logs the cycle', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1], { charging: true });
    setResult('meterValues', [
      { stationId: 'sta_1', evseDbId: null, value: '4000', unit: 'W', phase: null },
    ]);
    const log = makeLogger();

    await runLoadManagementCycle(log, 'site-1');

    expect(dbState.insertCalls.some((c) => c.table === 'loadAllocationLog')).toBe(true);
    // Circuit available = 40, single station capped by maxPower 100 -> allocated 40 -> 40000 W
    // The base, and one clear of the credit profile it may hold (B3), never a
    // stack level 2 replacement.
    const all = ocppPublishes();
    expect(all).toHaveLength(2);
    const sent = all.filter((c) => c.action === 'SetChargingProfile');
    expect(sent).toHaveLength(1);
    const clear = all.find((c) => c.action === 'ClearChargingProfile');
    expect(clear?.payload.chargingProfileId).toBe(LOAD_MANAGEMENT_PROFILE_ID + 1);
    const claimedCredit = (
      dbState.updateCalls.find((c) => c.table === 'siteLoadManagement')?.values[
        'appliedAllocations'
      ] as Array<{ credit?: { limit: { commandId?: string } } }>
    )[0]?.credit;
    expect(claimedCredit?.limit.commandId).toBe(clear?.commandId);
    expect((sent[0]?.payload.chargingProfile as unknown as { stackLevel: number }).stackLevel).toBe(
      1,
    );
    expect(
      sent[0]?.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit,
    ).toBe(40000);
    // Recorded before sending, shared by every worker.
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement');
    expect(claim?.values['appliedAllocations']).toEqual(applied40Sent);
    expect(claim?.values['appliedAt']).toBeInstanceOf(Date);
    // An unknown station: counted at its maximum and sent a fitted retry.
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        siteId: 'site-1',
        strategy: 'equal_share',
        reservedCount: 1,
        retryCount: 1,
      }),
      'Load management cycle applied',
    );
  });

  it('sends a station that takes no stack level 2 no credit profile, only one clear of its unknown credit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    setResult('stationConfigurations', [
      { stationId: 'sta_1', variable: 'ChargeProfileMaxStackLevel', value: '1' },
    ]);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The narrowed rule: no stack level 2 profile goes out; an unknown credit still counts
    // with no bound until one clear of it is accepted (the station answers Unknown).
    const levels = ocppPublishes()
      .filter((c) => c.action === 'SetChargingProfile')
      .map((c) => (c.payload.chargingProfile as unknown as { stackLevel: number }).stackLevel);
    expect(levels).toEqual([1]);
    const clears = ocppPublishes().filter((c) => c.action === 'ClearChargingProfile');
    expect(clears.map((c) => c.payload.chargingProfileId)).toEqual([
      LOAD_MANAGEMENT_PROFILE_ID + 1,
    ]);
  });

  it('logs every limit sent with its command id, in the claim, before publishing', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1], { charging: true });
    const order: string[] = [];
    const database = await import('@evtivity/database');
    const claimMock = vi.mocked(database.claimAndLogAllocations);
    const realClaim = claimMock.getMockImplementation();
    if (realClaim == null) throw new Error('claimAndLogAllocations has no implementation');
    claimMock.mockImplementationOnce(async (input) => {
      order.push('log');
      return realClaim(input);
    });
    pubsubState.publish.mockImplementation((channel: string) => {
      if (channel === 'ocpp_commands') order.push('publish');
      return Promise.resolve();
    });

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The limit and the clear of the unknown credit profile, both after the log.
    expect(order).toEqual(['log', 'publish', 'publish']);
    const sent = ocppPublishes().find((c) => c.action === 'SetChargingProfile');
    const logged = dbState.insertCalls[0]?.values as Record<string, unknown>;
    expect(logged['kind']).toBe('change');
    expect(logged['strategy']).toBe('equal_share');
    expect(logged['entries']).toEqual([
      {
        stationId: 'sta_1',
        stationOcppId: 'CS-001',
        unitId: null,
        evseNumber: null,
        scope: 'station',
        mode: 'station',
        limitKw: 40,
        limitA: null,
        phases: null,
        rateUnit: 'W',
        reason: 'reserved',
        sessionId: null,
        tariffId: null,
        tariffMaxCurrentA: null,
        profileId: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 1,
        purpose: 'ChargingStationMaxProfile',
        commandId: sent?.commandId,
        refresh: false,
      },
    ]);
    expect(sent?.commandId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sends the limits and counts the log failure when the log write fails', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    const database = await import('@evtivity/database');
    vi.mocked(database.claimAndLogAllocations).mockImplementationOnce(async (input) => {
      input.onLogFailure?.(new Error('insert failed'));
      return true;
    });
    const log = makeLogger();

    await expect(runLoadManagementCycle(log, 'site-1')).resolves.toEqual({
      failedSites: 0,
      logFailures: 1,
    });

    expect(ocppPublishes().length).toBeGreaterThan(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Load allocation log write failed, the limits go out unlogged',
    );
  });

  it('stores the reply state of the row it locks over the state it read', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 5 }],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    const database = await import('@evtivity/database');
    let stored: unknown = null;
    vi.mocked(database.claimAndLogAllocations).mockImplementationOnce(async (input) => {
      // A rejection stored after the cycle read the row.
      stored = input.mergeLocked?.([
        {
          stationId: 'CS-001',
          stationDbId: 'sta_1',
          allocatedKw: 5,
          limit: { state: 'refused', commandId: 'cmd-1', sentKw: 5, mightKw: null },
          rejectedUnits: ['W'],
        },
      ]);
      return true;
    });

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The refusal stays, and the send moves the locked record, not the one read.
    expect(stored).toEqual([
      expect.objectContaining({
        stationDbId: 'sta_1',
        rejectedUnits: ['W'],
        limit: expect.objectContaining({ state: 'awaiting', mightKw: null }) as unknown,
      }),
    ]);
  });

  it('sends nothing and counts a failed site when the claim fails', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    const database = await import('@evtivity/database');
    vi.mocked(database.claimAndLogAllocations).mockRejectedValueOnce(new Error('claim failed'));
    const log = makeLogger();

    await expect(runLoadManagementCycle(log, 'site-1')).resolves.toEqual({
      failedSites: 1,
      logFailures: 0,
    });

    expect(ocppPublishes()).toHaveLength(0);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Load management cycle failed',
    );
  });

  it('sends no TxProfile whose refusal backoff runs, and the other EVSE its limit (D3)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-evse',
        strategy: 'equal_share',
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 100,
            limit: storedAcceptedRecord(100),
            evses: [
              {
                sessionId: 'ses_1',
                transactionId: 'tx-1',
                evseNumber: 1,
                kind: 'ac',
                limitKw: 2.3,
                limitA: 10,
                phases: 1,
                rateUnit: 'A',
                limit: {
                  state: 'refused',
                  commandId: 'tx-r',
                  sentKw: 2.3,
                  mightKw: null,
                  refusals: 1,
                  retryAfterMs: Date.now() + 20_000,
                },
              },
            ],
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, loadBalancingMode: 'evse' }]);
    setResult('connectors', [
      {
        stationId: 'sta_1',
        evseDbId: 'evs_1',
        evseNumber: 1,
        unitId: null,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      },
      {
        stationId: 'sta_1',
        evseDbId: 'evs_2',
        evseNumber: 2,
        unitId: null,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      },
    ]);
    const sessionRow = (n: number) => ({
      stationId: 'sta_1',
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      startedAt: new Date(`2026-06-04T10:0${String(n)}:00Z`),
      chargingKind: 'ac',
      evPhases: null,
      tariffId: null,
      tariffMaxCurrentA: n === 1 ? 16 : null,
      segmentId: null,
      segmentTariffId: null,
      segmentMaxCurrentA: null,
    });
    setResult('chargingSessions', [sessionRow(1), sessionRow(2)]);

    await runLoadManagementCycle(makeLogger(), 'site-evse');

    const tx = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as { payload: { chargingProfile: Record<string, unknown> } })
      .filter((c) => c.payload.chargingProfile['chargingProfilePurpose'] === 'TxProfile')
      .map((c) => c.payload.chargingProfile['transactionId']);
    expect(tx).toEqual(['tx-2']);
    // Its record stays refused and is not released (no clear of tx-1).
    const clears = pubsubState.publish.mock.calls.filter(
      (c) => c[0] === 'ocpp_commands' && c[1].includes('ClearChargingProfile'),
    );
    expect(clears).toHaveLength(0);
    // The stored entry keeps what was sent last for tx-1 (L4): its kW, A and record,
    // never this cycle's unsent value, so the box bound and the session cap read it.
    // The claim is the write that records the send of tx-2 (the EVSE readings,
    // with the session start bound, are stored first).
    const claim = dbState.updateCalls.find(
      (c) =>
        c.table === 'siteLoadManagement' &&
        (c.values['appliedAllocations'] as AppliedAllocation[] | undefined)?.[0]?.evses?.some(
          (e) => e.transactionId === 'tx-2',
        ) === true,
    );
    const stored = (claim?.values['appliedAllocations'] as AppliedAllocation[])[0]?.evses?.find(
      (e) => e.transactionId === 'tx-1',
    );
    expect(stored).toMatchObject({ limitKw: 2.3, limitA: 10, limit: { state: 'refused' } });
  });

  it('sends each charging EVSE of a per-EVSE station its TxProfile after the station limit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-evse',
        strategy: 'equal_share',
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 100,
            limit: storedAcceptedRecord(100),
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, loadBalancingMode: 'evse' }]);
    setResult('connectors', [
      {
        stationId: 'sta_1',
        evseDbId: 'evs_1',
        evseNumber: 1,
        unitId: null,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      },
      {
        stationId: 'sta_1',
        evseDbId: 'evs_2',
        evseNumber: 2,
        unitId: null,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      },
    ]);
    const sessionRow = (n: number) => ({
      stationId: 'sta_1',
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      startedAt: new Date(`2026-06-04T10:0${String(n)}:00Z`),
      chargingKind: 'ac',
      evPhases: null,
      tariffId: null,
      tariffMaxCurrentA: n === 1 ? 16 : null,
      segmentId: null,
      segmentTariffId: null,
      segmentMaxCurrentA: null,
    });
    setResult('chargingSessions', [sessionRow(1), sessionRow(2)]);

    await runLoadManagementCycle(makeLogger(), 'site-evse');

    const sent = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map(
        (c) =>
          JSON.parse(c[1]) as {
            payload: {
              evseId: number;
              chargingProfile: {
                chargingProfilePurpose: string;
                transactionId?: string;
                chargingSchedule: Array<{
                  chargingRateUnit: string;
                  chargingSchedulePeriod: Array<{ limit: number }>;
                }>;
              };
            };
          },
      );
    expect(sent.map((c) => c.payload.chargingProfile.chargingProfilePurpose)).toEqual([
      'ChargingStationMaxProfile',
      'TxProfile',
      'TxProfile',
    ]);
    expect(sent[0]?.payload.chargingProfile.chargingSchedule[0]?.chargingRateUnit).toBe('A');
    const tx = sent.slice(1).map((c) => ({
      evseId: c.payload.evseId,
      transactionId: c.payload.chargingProfile.transactionId,
      unit: c.payload.chargingProfile.chargingSchedule[0]?.chargingRateUnit,
      limit: c.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit,
    }));
    // The 16 A tariff session is held to its tariff, the other to its 32 A rating.
    expect(tx).toEqual([
      { evseId: 1, transactionId: 'tx-1', unit: 'A', limit: 16 },
      { evseId: 2, transactionId: 'tx-2', unit: 'A', limit: 32 },
    ]);
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement');
    const stored = claim?.values['appliedAllocations'] as Array<{ evses?: unknown[] }>;
    expect(stored[0]?.evses).toEqual([
      expect.objectContaining({ transactionId: 'tx-1', limitA: 16, rateUnit: 'A' }),
      expect.objectContaining({ transactionId: 'tx-2', limitA: 32, rateUnit: 'A' }),
    ]);
    const entries = (dbState.insertCalls[0]?.values as { entries: Array<Record<string, unknown>> })
      .entries;
    expect(
      entries.map((e) => [e['scope'], e['mode'], e['evseNumber'], e['limitA'], e['reason']]),
    ).toEqual([
      // AC EVSEs and no reported unit: the station limit goes out in A too.
      ['station', 'evse', null, 107.6, 'tariff_limit'],
      ['evse', 'evse', 1, 16, 'tariff_limit'],
      ['evse', 'evse', 2, 32, 'connector_max'],
    ]);
    expect(entries[1]).toEqual(
      expect.objectContaining({ purpose: 'TxProfile', tariffMaxCurrentA: 16, rateUnit: 'A' }),
    );
  });

  it('skips a site whose stored allocations match and were sent within the refresh interval', async () => {
    // Another worker process applied these: the decision reads the shared row,
    // not a per-process cache.
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-stable',
        strategy: 'equal_share',
        appliedAllocations: applied40,
        appliedAt: new Date(Date.now() - 30_000),
      },
    ]);
    oneCircuitSite([station1], { charging: true });

    await runLoadManagementCycle(makeLogger(), 'site-stable');

    expect(dbState.insertCalls).toHaveLength(0);
    expect(dbState.updateCalls).toHaveLength(0);
    expect(pubsubState.publish).not.toHaveBeenCalled();
  });

  it('sends an unconfirmed station its retry limit every cycle until it answers (seed 20261125, I5)', async () => {
    // The same unchanged state a minute later: a lost limit is sent again at once.
    const lost = applied40.map((a) => ({
      ...a,
      reserved: true,
      limit: { state: 'lost', commandId: 'c-old', sentKw: 40, mightKw: 40 },
    }));
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-lost',
        strategy: 'equal_share',
        appliedAllocations: lost,
        appliedAt: new Date(Date.now() - 30_000),
      },
    ]);
    oneCircuitSite([station1]);

    await runLoadManagementCycle(makeLogger(), 'site-lost');

    expect(ocppPublishes()).toHaveLength(1);
  });

  it.each(['awaiting', 'lost'] as const)(
    'sends a %s limit with a known bound again once the confirmation wait has passed (I5)',
    async (state) => {
      const unconfirmed = applied40.map((a) => ({
        ...a,
        limit: { state, commandId: 'c-old', sentKw: 40, mightKw: 40 },
      }));
      setResult('siteLoadManagement', [
        {
          isEnabled: true,
          siteId: 'site-unconfirmed',
          strategy: 'equal_share',
          appliedAllocations: unconfirmed,
          appliedAt: new Date(Date.now() - 10_000),
        },
      ]);
      oneCircuitSite([station1]);

      await runLoadManagementCycle(makeLogger(), 'site-unconfirmed');

      expect(ocppPublishes()).toHaveLength(1);
    },
  );

  it('does not send an awaiting limit again while its confirmation wait runs (I5)', async () => {
    const awaiting = applied40.map((a) => ({
      ...a,
      limit: { state: 'awaiting', commandId: 'c-old', sentKw: 40, mightKw: 40 },
    }));
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-in-flight',
        strategy: 'equal_share',
        appliedAllocations: awaiting,
        appliedAt: new Date(Date.now() - 1_000),
      },
    ]);
    oneCircuitSite([station1], { charging: true });

    await runLoadManagementCycle(makeLogger(), 'site-in-flight');

    expect(ocppPublishes()).toHaveLength(0);
  });

  it('sends unchanged allocations again after the refresh interval, logged as a refresh', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-stale',
        strategy: 'equal_share',
        appliedAllocations: applied40,
        appliedAt: new Date(Date.now() - LOAD_MANAGEMENT_REFRESH_MS - 1000),
      },
    ]);
    oneCircuitSite([station1], { charging: true });

    await runLoadManagementCycle(makeLogger(), 'site-stale');

    expect(ocppPublishes()).toHaveLength(1);
    const logged = dbState.insertCalls.map((c) => c.values as Record<string, unknown>);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.['kind']).toBe('refresh');
    expect(logged[0]?.['entries']).toEqual([expect.objectContaining({ refresh: true })]);
  });

  it('sends again when the previous send failed (appliedAt null)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-retry',
        strategy: 'equal_share',
        appliedAllocations: applied40,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);

    await runLoadManagementCycle(makeLogger(), 'site-retry');

    expect(ocppPublishes()).toHaveLength(1);
  });

  it('sends no held raise while the cut it waits on is unanswered, across cycles (review item 1)', async () => {
    const twoStations = (applied: unknown): void => {
      setResult('siteLoadManagement', [
        {
          isEnabled: true,
          siteId: 'site-held',
          strategy: 'equal_share',
          appliedAllocations: applied,
          appliedAt: null,
        },
      ]);
      oneCircuitSite([station1, { ...station1, id: 'sta_2', stationId: 'CS-002' }]);
      setResult('connectors', [
        { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
        { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
      ]);
      setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    };
    const held = (id: string, ocppId: string, kw: number) => ({
      stationId: ocppId,
      stationDbId: id,
      allocatedKw: kw,
      limit: storedAcceptedRecord(kw),
    });
    const limitsTo = (stationId: string): number[] =>
      ocppPublishes()
        .filter((c) => c.stationId === stationId)
        .map(
          (c) =>
            c.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit ?? 0,
        );
    // CS-001 holds 30 kW and CS-002 10 kW; the 40 kW circuit now gives each 20 kW.
    twoStations([held('sta_1', 'CS-001', 30), held('sta_2', 'CS-002', 10)]);
    pubsubState.reply = (command) =>
      command.stationId === 'CS-001' ? null : { response: { status: 'Accepted' } };
    vi.useFakeTimers();
    try {
      const first = runLoadManagementCycle(makeLogger(), 'site-held');
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await first;
    } finally {
      vi.useRealTimers();
    }
    expect(limitsTo('CS-001')).toEqual([20000]);
    expect(limitsTo('CS-002')).toEqual([]);
    const stored = dbState.outcome.stored.at(-1) as Array<Record<string, unknown>>;
    // The unanswered cut is lost at the 30 kW the station held before (it holds
    // the cut or that); the held raise left the other record as it was.
    expect(stored.find((e) => e['stationDbId'] === 'sta_1')).toMatchObject({
      limit: { state: 'lost', mightKw: 30 },
    });
    expect(stored.find((e) => e['stationDbId'] === 'sta_2')).toMatchObject({
      limit: storedAcceptedRecord(10),
    });
    expect(dbState.outcome.notSent.map((n) => n.stationDbId)).toEqual(['sta_2']);

    // The next cycle, CS-001 still silent: it counts at the 30 kW it held, so
    // CS-002 is given no more than its 10 kW.
    pubsubState.publish.mockClear();
    twoStations(stored);
    vi.useFakeTimers();
    try {
      const second = runLoadManagementCycle(makeLogger(), 'site-held');
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await second;
    } finally {
      vi.useRealTimers();
    }
    expect(limitsTo('CS-002').every((w) => w <= 10000)).toBe(true);
  });

  it('completes a send with raises only at its raise claim, so a held raise goes out next cycle', async () => {
    const twoStations = (): void => {
      setResult('siteLoadManagement', [
        {
          isEnabled: true,
          siteId: 'site-applied',
          strategy: 'equal_share',
          appliedAllocations: [
            {
              stationId: 'CS-001',
              stationDbId: 'sta_1',
              allocatedKw: 30,
              limit: storedAcceptedRecord(30),
            },
            {
              stationId: 'CS-002',
              stationDbId: 'sta_2',
              allocatedKw: 10,
              limit: storedAcceptedRecord(10),
            },
          ],
          appliedAt: null,
        },
      ]);
      oneCircuitSite([station1, { ...station1, id: 'sta_2', stationId: 'CS-002' }]);
      setResult('connectors', [
        { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
        { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
      ]);
      setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    };
    const appliedAtWrites = (): unknown[] =>
      dbState.updateCalls
        .filter((c) => c.table === 'siteLoadManagement' && 'appliedAt' in c.values)
        .map((c) => c.values['appliedAt']);
    const run = async (): Promise<void> => {
      vi.useFakeTimers();
      try {
        const cycle = runLoadManagementCycle(makeLogger(), 'site-applied');
        await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
        await cycle;
      } finally {
        vi.useRealTimers();
      }
    };

    // The cut of CS-001 is accepted, so the raise of CS-002 goes out and completes the send.
    twoStations();
    pubsubState.reply = () => ({ response: { status: 'Accepted' } });
    await run();
    expect(ocppPublishes().map((c) => c.stationId)).toEqual(['CS-001', 'CS-002']);
    expect(appliedAtWrites()[0]).toBeNull();
    expect(appliedAtWrites().at(-1)).toBeInstanceOf(Date);

    // The cut is not answered: the raise is held and the send stays incomplete.
    dbState.updateCalls.length = 0;
    pubsubState.publish.mockClear();
    twoStations();
    pubsubState.reply = (command) =>
      command.stationId === 'CS-001' ? null : { response: { status: 'Accepted' } };
    await run();
    expect(ocppPublishes().map((c) => c.stationId)).toEqual(['CS-001']);
    expect(appliedAtWrites().every((v) => v === null)).toBe(true);
  });

  it('raises from what a reserved station accepted, not from its reservation (review item 2)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-reserved',
        strategy: 'equal_share',
        // CS-001 was sent 11 of its 22 kW reservation and accepted; CS-002 holds 30 kW.
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 22,
            reserved: true,
            limit: storedAcceptedRecord(11),
          },
          {
            stationId: 'CS-002',
            stationDbId: 'sta_2',
            allocatedKw: 30,
            limit: storedAcceptedRecord(30),
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1, { ...station1, id: 'sta_2', stationId: 'CS-002' }]);
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
      { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    vi.useFakeTimers();
    try {
      const cycle = runLoadManagementCycle(makeLogger(), 'site-reserved');
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await cycle;
    } finally {
      vi.useRealTimers();
    }
    // 20 kW raises CS-001 from the 11 it holds: it waits for CS-002's cut, which is unanswered.
    expect(ocppPublishes().map((c) => c.stationId)).toEqual(['CS-002']);
  });

  it('keeps a held raise of a station without an entry at its stored profile (review 4, items 3 and 4)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-profile',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1, { ...station1, id: 'sta_2', stationId: 'CS-002' }]);
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
      { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    // After a save cleared the entries, the stations hold 11 and 30 kW profiles.
    const profile = (stationId: string, watts: number) => ({
      stationId,
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: watts }] }],
      },
    });
    // Each also holds a stored credit profile at its limit, so its credit is known
    // (without one it would be unknown: reserved and cleared, B3).
    const credit = (stationId: string, watts: number) => ({
      stationId,
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        validTo: new Date(Date.now() + 600_000).toISOString(),
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: watts }] }],
      },
    });
    setResult('chargingProfiles', [
      profile('sta_1', 11000),
      profile('sta_2', 30000),
      credit('sta_1', 11000),
      credit('sta_2', 30000),
    ]);
    // The 40 kW circuit gives each 20 kW: CS-001 is raised, CS-002 cut and silent.
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    vi.useFakeTimers();
    try {
      const cycle = runLoadManagementCycle(makeLogger(), 'site-profile');
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await cycle;
    } finally {
      vi.useRealTimers();
    }
    // CS-002's station limit and credit profile are cut; no clear goes out.
    expect(ocppPublishes().map((c) => `${c.action}:${c.stationId}`)).toEqual([
      'SetChargingProfile:CS-002',
      'SetChargingProfile:CS-002',
    ]);
    const stored = dbState.outcome.stored.at(-1) as AppliedAllocation[];
    const a = stored.find((e) => e.stationDbId === 'sta_1');
    const b = stored.find((e) => e.stationDbId === 'sta_2');
    expect(mightEnforceKw(a, { nowMs: Date.now() })).toBe(11);
    expect(b).toMatchObject({ limit: { state: 'lost', mightKw: 30 } });
    // The unanswered cut keeps the station at what it held (owner decision 2026-12-07):
    // reserved at that bound, never at its 100 kW maximum.
    const stations = [
      makeStation({ id: 'sta_2', stationId: 'CS-002', maxPowerKw: 100, isOnline: true }),
    ];
    const reservedKw = limitReservations(stations, stored, { nowMs: Date.now() }).get('sta_2');
    expect(reservedKw).toBe(mightEnforceKw(b, { nowMs: Date.now() }));
    expect(reservedKw).toBeLessThan(100);
  });

  it('sends nothing when load management was turned off during the cycle', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-off',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    dbState.updateReturning.rows = [];

    await runLoadManagementCycle(makeLogger(), 'site-off');

    expect(pubsubState.publish).not.toHaveBeenCalled();
    expect(dbState.insertCalls).toHaveLength(0);
  });

  it('marks the send for retry when a publish fails', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-fail',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1], { charging: true });
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') throw new Error('redis down');
    });

    await runLoadManagementCycle(makeLogger(), 'site-fail');

    const last = dbState.updateCalls[dbState.updateCalls.length - 1];
    expect(last?.values['appliedAt']).toBeNull();
    // The cut never reached the station: it is a lost send, at its maximum
    // (no limit was known before).
    expect(last?.values['appliedAllocations']).toEqual([
      // Not published: lost at what it held before (nothing known: unlimited, and a W
      // send may hold as W), and the clear lost with no bound and no backoff, so the next
      // cycle sends both again.
      {
        ...applied40Sent[0],
        limit: { ...applied40Sent[0]?.limit, state: 'lost', mightInW: true },
        credit: {
          ...applied40Sent[0]?.credit,
          limit: {
            state: 'lost',
            commandId: expect.any(String),
            mightKw: null,
          },
        },
      },
    ]);
  });

  it('sends nothing after the claim once the site lock moved to another worker', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    dbState.fence.holds = false;

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The claim ran, but a newer lock holder owns the site: no limit goes out.
    expect(dbState.lastClaim.input).not.toBeNull();
    expect(ocppPublishes()).toHaveLength(0);
  });

  it('clears the limit of a station that left its circuit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-moved',
        strategy: 'equal_share',
        appliedAllocations: [
          ...applied40,
          { stationId: 'CS-OLD', stationDbId: 'sta_old', allocatedKw: 10 },
        ],
        appliedAt: new Date(),
      },
    ]);
    oneCircuitSite([
      station1,
      { id: 'sta_old', stationId: 'CS-OLD', isOnline: true, loadPriority: 5, circuitId: null },
    ]);

    await runLoadManagementCycle(makeLogger(), 'site-moved');

    const clears = ocppPublishes().filter((c) => c.action === 'ClearChargingProfile');
    expect(clears).toHaveLength(2);
    expect(clears[0]).toMatchObject({
      stationId: 'CS-OLD',
      action: 'ClearChargingProfile',
      payload: { chargingProfileId: LOAD_MANAGEMENT_PROFILE_ID },
    });
    expect(clears[1]).toMatchObject({
      stationId: 'CS-OLD',
      payload: { chargingProfileId: LOAD_MANAGEMENT_PROFILE_ID + 1 },
    });
  });

  it('keeps the last limit of an offline station with an active session out of the circuit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-offline',
        strategy: 'equal_share',
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 20,
            limit: storedAcceptedRecord(20),
          },
          {
            stationId: 'CS-002',
            stationDbId: 'sta_2',
            allocatedKw: 20,
            limit: storedAcceptedRecord(20),
          },
        ],
        appliedAt: new Date(),
      },
    ]);
    oneCircuitSite([
      station1,
      { id: 'sta_2', stationId: 'CS-002', isOnline: false, loadPriority: 5, circuitId: 'c1' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);

    await runLoadManagementCycle(makeLogger(), 'site-offline');

    // CS-002 is offline and holds its accepted 20 kW: CS-001 gets 40 - 20 = 20, not 40.
    const sent = ocppPublishes();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.stationId).toBe('CS-001');
    expect(
      sent[0]?.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit,
    ).toBe(20000);
  });

  it('sends the limit in A per phase to a station that supports only A', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-amps',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1], { charging: true });
    setResult('panels', [panelRow({ id: 'p1', maxContinuousKw: '500', phases: 3, voltageV: 230 })]);
    setResult('stationConfigurations', [{ stationId: 'sta_1', value: 'A' }]);

    await runLoadManagementCycle(makeLogger(), 'site-amps');

    const schedule = ocppPublishes().find((c) => c.action === 'SetChargingProfile')?.payload
      .chargingProfile.chargingSchedule[0] as unknown as {
      chargingRateUnit: string;
      chargingSchedulePeriod: Array<{ limit: number }>;
    };
    // 40 kW on a three-phase 230 V circuit: 40000 / (230 x 3) = 57.97 A, rounded down.
    expect(schedule.chargingRateUnit).toBe('A');
    expect(schedule.chargingSchedulePeriod[0]?.limit).toBe(57.9);
  });

  it('sends its profile with an id above the station MaxExternalConstraintsId', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-maxext',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, ocppProtocol: 'ocpp2.1' }]);
    setResult('stationConfigurations', [
      { stationId: 'sta_1', variable: 'MaxExternalConstraintsId', value: '2147400000' },
    ]);

    await runLoadManagementCycle(makeLogger(), 'site-maxext');

    const ids = ocppPublishes()
      .filter((c) => c.action === 'SetChargingProfile')
      .map(
        (c) =>
          (c as unknown as { payload: { chargingProfile: { id: number } } }).payload.chargingProfile
            .id,
      );
    expect(ids).toEqual([2147400001]);
    // With no record of the credit id, the clears name every id it may carry:
    // the default and the one above the reported MaxExternalConstraintsId (M1).
    const clears = ocppPublishes()
      .filter((c) => c.action === 'ClearChargingProfile')
      .map((c) => c.payload.chargingProfileId);
    expect(clears.sort()).toEqual([LOAD_MANAGEMENT_PROFILE_ID + 1, 2147400002]);
  });

  it('clears the default id of an OCPP 2.x station without a MaxExternalConstraintsId report, plus the ids the allocation log recorded (M1)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-noreport',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, ocppProtocol: 'ocpp2.1' }]);
    creditLogState.ids.set('sta_1', [1_500_000_001, LOAD_MANAGEMENT_PROFILE_ID + 1]);

    await runLoadManagementCycle(makeLogger(), 'site-noreport');

    const clears = ocppPublishes()
      .filter((c) => c.action === 'ClearChargingProfile')
      .map((c) => c.payload.chargingProfileId);
    expect(clears.sort()).toEqual([LOAD_MANAGEMENT_PROFILE_ID + 1, 1_500_000_001]);
    // The log is read for the stations due a clear, over the longest a credit can hold.
    expect(creditLogState.calls).toHaveLength(1);
    expect(creditLogState.calls[0]).toMatchObject({
      stationDbIds: ['sta_1'],
    });
    const sinceMs = creditLogState.calls[0]?.since.getTime() ?? 0;
    expect(Date.now() - sinceMs).toBeGreaterThanOrEqual(CREDIT_PROFILE_MAX_HOLD_MS - 1_000);
    expect(Date.now() - sinceMs).toBeLessThanOrEqual(CREDIT_PROFILE_MAX_HOLD_MS + 5_000);
  });

  it('keeps an unknown credit counted and clears nothing when the allocation log cannot be read (M1)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-logfail',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, ocppProtocol: 'ocpp2.1' }]);
    creditLogState.fails = true;

    await runLoadManagementCycle(makeLogger(), 'site-logfail');

    expect(ocppPublishes().filter((c) => c.action === 'ClearChargingProfile')).toHaveLength(0);
    const stored = dbState.outcome.stored.at(-1) as AppliedAllocation[] | undefined;
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement')?.values[
      'appliedAllocations'
    ] as AppliedAllocation[];
    const entry = (stored ?? claim).find((e) => e.stationDbId === 'sta_1');
    expect(entry?.credit?.limit.state).toBe('unknown');
    expect(mightEnforceKw(entry, { nowMs: Date.now() })).toBeNull();
  });

  it('never queues a limit for an offline station (noQueue)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-noqueue',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);

    await runLoadManagementCycle(makeLogger(), 'site-noqueue');

    const set = pubsubState.publish.mock.calls.find(
      (c) => c[0] === 'ocpp_commands' && c[1].includes('SetChargingProfile'),
    );
    expect(JSON.parse(set?.[1] ?? '{}')).toMatchObject({ noQueue: true });
  });

  it('clears the stations just sent when load management was turned off meanwhile', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-raced',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([station1]);
    // The PUT turns it off right after the claim: the re-read finds it off.
    const realUpdate = dbState.db.update.getMockImplementation();
    if (realUpdate == null) throw new Error('db.update has no implementation');
    dbState.db.update.mockImplementationOnce((table: { __table?: string }) => {
      setResult('siteLoadManagement', [{ isEnabled: false }]);
      return realUpdate(table);
    });

    await runLoadManagementCycle(makeLogger(), 'site-raced');

    const actions = ocppPublishes().map((c) => `${c.action}:${c.stationId}`);
    // The clear of the unknown credit profile, the limit, then the clears of the turn off.
    expect(actions).toEqual([
      'ClearChargingProfile:CS-001',
      'SetChargingProfile:CS-001',
      'ClearChargingProfile:CS-001',
      'ClearChargingProfile:CS-001',
    ]);
  });

  describe('refusal backoff (D3, I9)', () => {
    function backoffSite(retryAfterMs: number, appliedAt: Date | null): void {
      setResult('siteLoadManagement', [
        {
          isEnabled: true,
          siteId: 'site-backoff',
          strategy: 'equal_share',
          appliedAllocations: [
            {
              stationId: 'CS-001',
              stationDbId: 'sta_1',
              allocatedKw: 40,
              reserved: true,
              limit: {
                state: 'refused',
                commandId: 'cmd-r',
                sentKw: 20,
                mightKw: null,
                refusals: 1,
                retryAfterMs,
              },
            },
          ],
          appliedAt,
        },
      ]);
      oneCircuitSite([station1]);
    }

    it('sends a refused station nothing while its backoff runs, and keeps it reserved', async () => {
      backoffSite(Date.now() + 20_000, new Date(Date.now() - 6_000));
      const log = makeLogger();

      await runLoadManagementCycle(log, 'site-backoff');

      expect(ocppPublishes()).toHaveLength(0);
    });

    it('sends nothing even on the refresh or a null applied_at while the backoff runs', async () => {
      backoffSite(Date.now() + 20_000, null);

      await runLoadManagementCycle(makeLogger(), 'site-backoff');

      expect(
        ocppPublishes().filter(
          (c) => c.stationId === 'CS-001' && c.action === 'SetChargingProfile',
        ),
      ).toHaveLength(0);
    });

    it('sends the retry once the backoff passed', async () => {
      backoffSite(Date.now() - 1, new Date(Date.now() - 6_000));

      await runLoadManagementCycle(makeLogger(), 'site-backoff');

      expect(
        ocppPublishes().filter(
          (c) => c.stationId === 'CS-001' && c.action === 'SetChargingProfile',
        ),
      ).toHaveLength(1);
    });
  });

  describe('unknown credit clear (B3, review M2)', () => {
    function creditSite(
      credit: Record<string, unknown>,
      appliedAt: Date | null,
      charging = false,
    ): void {
      setResult('siteLoadManagement', [
        {
          isEnabled: true,
          siteId: 'site-credit',
          strategy: 'equal_share',
          appliedAllocations: [
            {
              stationId: 'CS-001',
              stationDbId: 'sta_1',
              allocatedKw: 40,
              reserved: true,
              limit: storedAcceptedRecord(40),
              credit: { limit: credit, until: '9999-12-31T23:59:59.000Z' },
            },
          ],
          appliedAt,
        },
      ]);
      oneCircuitSite([station1], { charging });
    }
    const clears = (): PublishedCommand[] =>
      ocppPublishes().filter((c) => c.action === 'ClearChargingProfile');
    const storedCredit = (): Record<string, unknown> | undefined =>
      (dbState.outcome.stored.at(-1) as Array<{ credit?: { limit: Record<string, unknown> } }>)[0]
        ?.credit?.limit;

    it('sends one clear for an unknown credit and records it as clearing', async () => {
      creditSite({ state: 'unknown', mightKw: null }, new Date(Date.now() - 6_000));

      await runLoadManagementCycle(makeLogger(), 'site-credit');

      expect(clears()).toHaveLength(1);
      expect(clears()[0]?.payload.chargingProfileId).toBe(LOAD_MANAGEMENT_PROFILE_ID + 1);
      // Never a stack level 2 replacement of no known bound.
      expect(
        ocppPublishes().filter(
          (c) =>
            c.action === 'SetChargingProfile' &&
            (c.payload.chargingProfile as unknown as { stackLevel: number }).stackLevel === 2,
        ),
      ).toHaveLength(0);
    });

    it('sends nothing while its clear waits for an answer within the wait', async () => {
      // Charging: an idle station's 40 kW would be cut to 0 (no start allowance).
      creditSite(
        { state: 'awaiting', commandId: 'k1', mightKw: null },
        new Date(Date.now() - 1_000),
        true,
      );

      await runLoadManagementCycle(makeLogger(), 'site-credit');

      expect(ocppPublishes()).toHaveLength(0);
    });

    it('loses a clear with no answer after the wait and sends it again', async () => {
      creditSite(
        { state: 'awaiting', commandId: 'k1', mightKw: null },
        new Date(Date.now() - LOAD_MANAGEMENT_CUT_CONFIRM_MS - 1_000),
      );

      await runLoadManagementCycle(makeLogger(), 'site-credit');

      expect(clears()).toHaveLength(1);
    });

    const failed = { state: 'refused', commandId: 'k1', mightKw: null, refusals: 1 };

    it('sends no clear while the backoff runs', async () => {
      creditSite({ ...failed, retryAfterMs: Date.now() + 20_000 }, null);
      await runLoadManagementCycle(makeLogger(), 'site-credit');
      expect(clears()).toHaveLength(0);
    });

    it('sends the clear again once the backoff passed', async () => {
      creditSite({ ...failed, retryAfterMs: Date.now() - 1 }, null);
      await runLoadManagementCycle(makeLogger(), 'site-credit');
      expect(clears()).toHaveLength(1);
      expect(storedCredit()).toMatchObject({ state: 'awaiting', refusals: 1 });
    });
  });

  it('treats a station with an unconfirmed limit as a fixed load and retries in the other unit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-pending',
        strategy: 'equal_share',
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 20,
            limit: storedAcceptedRecord(20),
          },
          {
            stationId: 'CS-002',
            stationDbId: 'sta_2',
            allocatedKw: 20,
            limit: { state: 'refused', commandId: 'cmd-r', sentKw: 20, mightKw: null },
            rejectedUnits: ['W'],
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([
      station1,
      { id: 'sta_2', stationId: 'CS-002', isOnline: true, loadPriority: 5, circuitId: 'c1' },
    ]);
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
      // A typed AC connector: a station reporting no unit takes A only with one (review M1).
      {
        stationId: 'sta_2',
        evseDbId: 'evse_2',
        evseNumber: 1,
        maxPowerKw: '11',
        connectorType: 'Type2',
      },
    ]);
    // CS-002 is idle: retried at 0, since a station with no session holds nothing.
    setResult('chargingSessions', [{ stationId: 'sta_1' }]);

    await runLoadManagementCycle(makeLogger(), 'site-pending');

    const sent = ocppPublishes() as unknown as Array<{
      stationId: string;
      payload: {
        chargingProfile: {
          chargingSchedule: Array<{
            chargingRateUnit: string;
            chargingSchedulePeriod: Array<{ limit: number }>;
          }>;
        };
      };
    }>;
    const byStation = new Map(sent.map((c) => [c.stationId, c.payload.chargingProfile]));
    // CS-002 keeps its 11 kW maximum: CS-001 gets 40 - 11 = 29 kW.
    expect(byStation.get('CS-001')?.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit).toBe(
      29000,
    );
    // CS-002 rejected W: its retry goes out in A, at 0 A (owner decision 2026-12-01).
    const retry = byStation.get('CS-002')?.chargingSchedule[0];
    expect(retry?.chargingRateUnit).toBe('A');
    expect(retry?.chargingSchedulePeriod[0]?.limit).toBe(0);
    // The raise of CS-001 is recorded by the second claim; the claim of the
    // cuts records the retry of the refused station.
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement');
    expect(claim?.values['appliedAllocations']).toEqual([
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 29,
        limit: storedAcceptedRecord(20),
      },
      {
        stationId: 'CS-002',
        stationDbId: 'sta_2',
        allocatedKw: 11,
        reserved: true,
        rejectedUnits: ['W'],
        limit: {
          state: 'awaiting',
          commandId: expect.any(String) as unknown,
          // Its 0 A retry: an idle station holds nothing.
          sentKw: 0,
          mightKw: null,
          sentProfileIds: [LOAD_MANAGEMENT_PROFILE_ID],
        },
      },
    ]);
    const raised = dbState.outcome.stored.at(-1) as Array<Record<string, unknown>>;
    expect(raised[0]).toMatchObject({ limit: { state: 'awaiting', sentKw: 29, mightKw: 20 } });
  });

  it('reserves the last accepted limit of an offline station when it is higher', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-accepted',
        strategy: 'equal_share',
        // CS-002 has no entry (load management just took it on).
        appliedAllocations: [
          {
            stationId: 'CS-001',
            stationDbId: 'sta_1',
            allocatedKw: 30,
            limit: storedAcceptedRecord(30),
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([
      station1,
      { id: 'sta_2', stationId: 'CS-002', isOnline: false, loadPriority: 5, circuitId: 'c1' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    // CS-002 holds the 15 kW profile and credit profile it accepted earlier:
    // reserved at that (without the stored credit profile its credit is unknown).
    setResult('chargingProfiles', [
      {
        stationId: 'sta_2',
        profileData: buildLoadManagementProfile(15_000, new Date())['chargingProfile'],
      },
      {
        stationId: 'sta_2',
        profileData: buildLoadManagementProfile(
          15_000,
          new Date(),
          undefined,
          new Date(Date.now() + 600_000),
        )['chargingProfile'],
      },
    ]);

    await runLoadManagementCycle(makeLogger(), 'site-accepted');

    const sent = ocppPublishes();
    expect(sent).toHaveLength(1);
    expect(
      sent[0]?.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit,
    ).toBe(25000);
  });

  it('produces empty allocations when the site has no panels configured', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-nopanels',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: null },
    ]);
    setResult('connectors', []);
    setResult('chargingSessions', []);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);
    setResult('panels', []);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);

    await runLoadManagementCycle(makeLogger(), 'site-nopanels');

    // A cycle that sends nothing writes no log row.
    expect(dbState.insertCalls.some((c) => c.table === 'loadAllocationLog')).toBe(false);
    expect(ocppPublishes()).toHaveLength(0);
  });

  it('catches per-site errors and continues the loop', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-broken',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    const defaultSelect = dbState.makeSelectFactory();
    let selectCount = 0;
    dbState.db.select.mockImplementation(() => {
      selectCount += 1;
      if (selectCount === 2) {
        throw new Error('db exploded');
      }
      return defaultSelect();
    });
    const log = makeLogger();

    await expect(runLoadManagementCycle(log, 'site-broken')).resolves.toEqual({
      failedSites: 1,
      logFailures: 0,
    });

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-broken' }),
      'Load management cycle failed',
    );
  });

  it('runs across all enabled sites when no target site is given', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-a',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
      {
        isEnabled: true,
        siteId: 'site-b',
        strategy: 'priority_based',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    setResult('chargingStations', []);
    setResult('panels', []);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);

    await runLoadManagementCycle(makeLogger());

    const claims = dbState.updateCalls.filter((c) => c.table === 'siteLoadManagement');
    expect(claims).toHaveLength(2);
    expect(dbState.insertCalls.filter((c) => c.table === 'loadAllocationLog')).toHaveLength(0);
  });
});

describe('reservedStationLimitsKw', () => {
  function node(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'circuit',
      id: 'c1',
      name: 'Circuit 1',
      maxContinuousKw: 17.664,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 32,
      voltageV: 230,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }
  // A station whose session row is active while its EVSEs report Available (an Ended that
  // was lost): no car floor, so its retry is the room it is fitted to.
  const idle = (id: string): StationPowerInfo =>
    makeStation({
      id,
      stationId: id.toUpperCase(),
      maxPowerKw: 22,
      hasActiveSession: true,
      evsesAllAvailable: true,
      sessions: [],
    });

  // Owner decision 2026-12-01: no start allowance, a station with no session holds nothing.
  it('retries a reserved station with no session at 0, whatever the room', () => {
    const none = makeStation({
      id: 's1',
      stationId: 'S1',
      maxPowerKw: 22,
      hasActiveSession: false,
    });
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [node({ stations: [none] })],
      }),
    ];
    expect(
      reservedStationLimitsKw(tree, 'equal_share', new Map([['s1', 22]]), [], ['s1']).get('s1'),
    ).toBe(0);
    // The same room goes to a station whose session row is still active.
    expect(
      reservedStationLimitsKw(
        [
          node({
            type: 'panel',
            id: 'p1',
            maxContinuousKw: 100,
            children: [node({ stations: [idle('s1')] })],
          }),
        ],
        'equal_share',
        new Map([['s1', 22]]),
        [],
        ['s1'],
      ).get('s1'),
    ).toBeCloseTo(17.664, 3);
  });

  it('cuts a reservation above its circuit to what the circuit holds', () => {
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [node({ stations: [idle('s1')] })],
      }),
    ];
    const kw = reservedStationLimitsKw(tree, 'equal_share', new Map([['s1', 22]]), [], ['s1']).get(
      's1',
    );
    expect(kw).toBeCloseTo(17.664, 3);
  });

  it('leaves room for what the other stations get this cycle', () => {
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [node({ stations: [idle('s1'), idle('s2')] })],
      }),
    ];
    const kw = reservedStationLimitsKw(
      tree,
      'equal_share',
      new Map([['s1', 22]]),
      [{ stationId: 'S2', stationDbId: 's2', allocatedKw: 4.14, currentDrawKw: 0 }],
      ['s1'],
    ).get('s1');
    expect(kw).toBeCloseTo(17.664 - 4.14, 3);
  });

  it('holds a panel limit above the circuit', () => {
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 10,
        children: [node({ stations: [idle('s1')] })],
      }),
    ];
    const kw = reservedStationLimitsKw(tree, 'equal_share', new Map([['s1', 22]]), [], ['s1']).get(
      's1',
    );
    expect(kw).toBeCloseTo(10, 3);
  });

  it('sends the reservation itself when it fits', () => {
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [node({ stations: [idle('s1')] })],
      }),
    ];
    expect(
      reservedStationLimitsKw(tree, 'equal_share', new Map([['s1', 7.4]]), [], ['s1']).get('s1'),
    ).toBe(7.4);
  });

  it('fits each reserved station against the others at their reservations (property test counterexample 1)', () => {
    // Two stations of a 22 kW circuit, both reserved at 22 kW (rebooted, or one
    // refused and one unanswered). Fitted together they were sent 11 kW each;
    // a station that keeps its old 22 kW limit (it did not apply its retry)
    // next to one that applies its raise put 33 kW on the circuit. Each retry
    // now rests on the other station's reservation, never its unconfirmed cut.
    const tree = [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [node({ maxContinuousKw: 22, stations: [idle('s1'), idle('s2')] })],
      }),
    ];
    const both = reservedStationLimitsKw(
      tree,
      'equal_share',
      new Map([
        ['s1', 22],
        ['s2', 22],
      ]),
      [],
      ['s1', 's2'],
    );
    // No room for either: both are sent 0.
    expect(both.get('s1')).toBe(0);
    expect(both.get('s2')).toBe(0);
    // A reservation below the circuit leaves the rest to the other.
    const room = reservedStationLimitsKw(
      tree,
      'equal_share',
      new Map([
        ['s1', 6],
        ['s2', 22],
      ]),
      [],
      ['s1', 's2'],
    );
    expect(room.get('s2')).toBeCloseTo(16, 6);
    // s1 has no room next to s2's reservation: 0.
    expect(room.get('s1')).toBe(0);
    // Whatever each one keeps or applies, the two never pass the circuit.
    for (const [a, b] of [
      [6, room.get('s2') ?? 0],
      [room.get('s1') ?? 0, 22],
    ]) {
      expect((a ?? 0) + (b ?? 0)).toBeLessThanOrEqual(22 + 1e-6);
    }
  });

  it('sends nothing for a station that is not on the tree', () => {
    expect(
      reservedStationLimitsKw([], 'equal_share', new Map([['s1', 22]]), [], ['s1']).get('s1'),
    ).toBe(0);
  });
  describe('the retry is the sum of the shares it carries (R10, R1)', () => {
    const session = (id: string): NonNullable<StationPowerInfo['sessions']>[number] =>
      ({
        sessionId: id,
        transactionId: id,
        evseNumber: 1,
        kind: 'ac',
        phases: 3,
        startedAt: new Date('2026-11-27T08:00:00Z'),
      }) as never;
    const charger = (id: string, extra: Partial<StationPowerInfo> = {}): StationPowerInfo =>
      makeStation({
        id,
        stationId: id.toUpperCase(),
        maxPowerKw: 22,
        rateUnit: 'A',
        circuitVoltageV: 230,
        circuitPhases: 3,
        minPowerKw: 1,
        sessions: [session(`${id}-1`)],
        ...extra,
      });
    // A three-phase circuit; the other station's allocation leaves `roomKw`.
    const site = (s1: StationPowerInfo): HierarchyNode[] => [
      node({
        type: 'panel',
        id: 'p1',
        maxContinuousKw: 100,
        children: [
          node({
            maxContinuousKw: 22,
            phases: 3,
            perPhaseCapacityKw: 22 / 3,
            stations: [s1, charger('s2')],
          }),
        ],
      }),
    ];
    const othersLeaving = (roomKw: number) => [
      { stationId: 'S2', stationDbId: 's2', allocatedKw: 22 - roomKw, currentDrawKw: 0 },
    ];
    // The station takes A: its limit holds every phase, so 6 A is 6 x 230 x 3 W.
    // `mightKw` null: no limit bounds the station.
    const retry = (
      s1: StationPowerInfo,
      roomKw: number,
      reservation = 22,
      mightKw: number | null = 22,
    ): number | undefined =>
      reservedStationLimitsKw(
        site(s1),
        'equal_share',
        new Map([['s1', reservation]]),
        othersLeaving(roomKw),
        ['s1'],
        new Map(),
        mightKw == null ? new Map() : new Map([['s1', mightKw]]),
      ).get('s1');

    it('sends the room when it holds 6 A on every circuit phase', () => {
      expect(retry(charger('s1'), 10)).toBeCloseTo(10, 6);
      expect(retry(charger('s1'), 4.2)).toBeCloseTo(4.2, 6);
    });

    it('sends a station no limit bounds its room at once, never above its reservation', () => {
      expect(retry(charger('s1'), 10, 22, null)).toBeCloseTo(10, 6);
      // No room for its floor: 0, a pause, never a floor above the room (R1, R9).
      expect(retry(charger('s1'), 0, 22, null)).toBe(0);
      // A reservation below the 4.14 kW floor holds no floor either.
      expect(retry(charger('s1'), 10, 3, null)).toBe(0);
    });

    it('sends 0 when the room holds less than the floors it carries, never in between (R1)', () => {
      expect(retry(charger('s1'), 1.5)).toBe(0);
      expect(retry(charger('s1'), 4)).toBe(0);
      // A single-phase car needs 6 A too, which an A limit holds on every phase.
      const onePhase = charger('s1', {
        sessions: [{ ...session('c'), phases: 1 } as never],
      });
      expect(retry(onePhase, 2)).toBe(0);
      // Two sessions of a station limited as a whole need 12 A.
      const two = charger('s1', { sessions: [session('a'), session('b')] });
      expect(retry(two, 6)).toBe(0);
      expect(retry(two, 8.3)).toBeCloseTo(8.3, 6);
    });

    it('takes a DC minimum only within the room, the AC floors without it', () => {
      // A room below the 6 kW minimum pauses the DC part: only the 4.14 kW AC floor goes out.
      expect(retry(charger('s1', { minPowerKw: 6 }), 5)).toBeCloseTo(4.14, 6);
      expect(retry(charger('s1', { minPowerKw: 6 }), 3)).toBe(0);
      expect(retry(charger('s1', { minPowerKw: 6 }), 7)).toBeCloseTo(7, 6);
    });

    it('never raises what the station might enforce', () => {
      const withMight = (
        s1: StationPowerInfo,
        roomKw: number,
        mightKw: number,
      ): number | undefined =>
        reservedStationLimitsKw(
          site(s1),
          'equal_share',
          new Map([['s1', 22]]),
          othersLeaving(roomKw),
          ['s1'],
          new Map(),
          new Map([['s1', mightKw]]),
        ).get('s1');
      expect(withMight(charger('s1'), 10, 5)).toBeCloseTo(5, 6);
      // At most 3 kW it might enforce: below the floor, so 0.
      expect(withMight(charger('s1'), 10, 3)).toBe(0);
      expect(withMight(charger('s1'), 0, 0)).toBe(0);
      // An idle station is sent 0.
      const idle = charger('s1', { hasActiveSession: false, sessions: [] });
      expect(retry(idle, 10)).toBe(0);
    });

    it('sends a retried station limited per EVSE its TxProfiles, pausing sessions to its stop floor', async () => {
      const acSession = (id: string, evseNumber: number) =>
        ({
          ...session(id),
          kind: 'ac',
          evseNumber,
          evseDbId: `evs-${id}`,
          ratingKw: 22,
        }) as never;
      const s1 = charger('s1', {
        balancingMode: 'evse',
        minPowerKw: 0,
        sessions: [acSession('a', 1), acSession('b', 2)],
      });
      // s1 holds a 22 kW station limit but its credit profile is unknown: reserved at its
      // maximum and retried (a known limit bounds it). s2 holds an accepted 5 kW, so the
      // floors of s1 fit beside it and no session is paused.
      const result = await allocateSite({
        siteId: 'site-1',
        strategy: 'equal_share',
        hierarchy: site(s1),
        stations: [s1],
        previous: [
          {
            stationId: 'S2',
            stationDbId: 's2',
            allocatedKw: 5,
            limit: storedAcceptedRecord(5),
          } as unknown as AppliedAllocation,
          {
            stationId: 'S1',
            stationDbId: 's1',
            allocatedKw: 22,
            limit: storedAcceptedRecord(22),
            credit: {
              limit: { state: 'unknown', mightKw: null },
              until: '9999-12-31T23:59:59.000Z',
            },
          } as unknown as AppliedAllocation,
        ],
        storedLimits: new Map(),
        energyAssets: 'read',
        nowMs: Date.now(),
      });
      expect(result.sessionEnds).toEqual([]);
      const retry = result.retries.find((r) => r.stationDbId === 's1');
      expect(retry?.allocatedKw).toBeGreaterThan(0);
      const limits = result.evseLimits.get('s1') ?? [];
      expect(limits).toHaveLength(2);
      // The retry carries every session at 6 A or pauses the rest.
      for (const l of limits) {
        expect(l.limitA == null || l.limitA === 0 || l.limitA >= 6 - 1e-6).toBe(true);
      }
    });

    it('pauses four charging DC stations no limit bounds and no room carries at 0 W, and limits them once their sessions end (R3, M2)', async () => {
      const dc = (id: string): StationPowerInfo =>
        charger(id, {
          maxPowerKw: 50,
          rateUnit: 'W',
          minPowerKw: 0,
          sessions: [{ ...session(`${id}-1`), kind: 'dc', ratingKw: 50 } as never],
        });
      let stations = ['d1', 'd2', 'd3', 'd4'].map(dc);
      const tree = (): HierarchyNode[] => [
        node({
          type: 'panel',
          id: 'p1',
          maxContinuousKw: 100,
          children: [
            node({
              maxContinuousKw: 22,
              phases: 3,
              perPhaseCapacityKw: 22 / 3,
              stations: stations.map((st) => ({ ...st })),
            }),
          ],
        }),
      ];
      const allocate = (previous: AppliedAllocation[] | null) =>
        allocateSite({
          siteId: 'site-1',
          strategy: 'equal_share',
          hierarchy: tree(),
          stations,
          previous,
          storedLimits: new Map(),
          energyAssets: 'read',
          nowMs: Date.now(),
        });
      // Cycle 1: none limited yet, each reserved at its 50 kW maximum and charging. A DC
      // session has no 6 A floor and the others leave no room, so each is sent 0 W, a
      // safe pause for DC (owner decision 2026-12-01), never held unbound.
      const first = await allocate(null);
      expect([...first.heldStations]).toEqual([]);
      expect([...first.reservedKw.keys()].sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
      expect(first.retries.map((r) => [r.stationDbId, r.allocatedKw]).sort()).toEqual([
        ['d1', 0],
        ['d2', 0],
        ['d3', 0],
        ['d4', 0],
      ]);
      // The sessions end: the next cycle sends each its limit, fitted alone.
      stations = stations.map((st) => ({ ...st, hasActiveSession: false, sessions: [] }));
      const second = await allocate(null);
      expect([...second.heldStations]).toEqual([]);
      expect(second.retries.map((r) => r.stationDbId).sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
      for (const r of second.retries) expect(r.allocatedKw).toBeLessThanOrEqual(22 + 1e-6);
    });

    it('counts an unanswered cut at what the station held, one from no known limit at its maximum and in the breach (I1)', async () => {
      const idle = (id: string): StationPowerInfo =>
        charger(id, {
          maxPowerKw: 22,
          rateUnit: 'W',
          minPowerKw: 0,
          hasActiveSession: false,
          sessions: [],
        });
      const stations = [idle('s1'), idle('s2')];
      const lost = limitTransition(
        limitTransition(storedAcceptedRecord(11) as unknown as LimitRecord, {
          type: 'send',
          commandId: 'cut',
          kw: 2,
        }),
        { type: 'timeout', commandId: 'cut' },
      );
      const result = await allocateSite({
        siteId: 'site-1',
        strategy: 'equal_share',
        hierarchy: [node({ maxContinuousKw: 30, stations: stations.map((st) => ({ ...st })) })],
        stations,
        previous: [
          { stationId: 'S1', stationDbId: 's1', allocatedKw: 2, limit: lost },
          { stationId: 'S2', stationDbId: 's2', allocatedKw: 11, limit: storedAcceptedRecord(22) },
        ] as unknown as AppliedAllocation[],
        storedLimits: new Map(),
        energyAssets: 'read',
        nowMs: Date.now(),
      });
      // Bounded at the 11 kW it held before the cut (owner decision 2026-12-07), not its maximum.
      expect(result.reservedKw.get('s1')).toBe(11);
      expect(result.unboundBreaches).toEqual([]);
      // A cut from no known limit that was never answered stays unbound.
      const lostUnknown = limitTransition(
        limitTransition(UNKNOWN_LIMIT, {
          type: 'send',
          commandId: 'cut',
          kw: 2,
        }),
        { type: 'timeout', commandId: 'cut' },
      );
      const tight = await allocateSite({
        siteId: 'site-1',
        strategy: 'equal_share',
        hierarchy: [node({ maxContinuousKw: 20, stations: stations.map((st) => ({ ...st })) })],
        stations,
        previous: [
          { stationId: 'S1', stationDbId: 's1', allocatedKw: 2, limit: lostUnknown },
          // s2 holds a known limit: a station without a record counts with no bound too.
          { stationId: 'S2', stationDbId: 's2', allocatedKw: 11, limit: storedAcceptedRecord(22) },
        ] as never,
        storedLimits: new Map(),
        energyAssets: 'read',
        nowMs: Date.now(),
      });
      expect(tight.unboundBreaches?.map((b) => b.stationDbIds)).toEqual([['s1']]);
    });

    it('names a station on EVSE defaults in the breach when only one EVSE counts at its rating (I1)', async () => {
      const station = charger('s1', {
        maxPowerKw: 7.36,
        minPowerKw: 0,
        hasActiveSession: false,
        sessions: [],
        limitMethod: 'evse_defaults_l0',
        stationEvses: [1, 2].map((evseNumber) => ({
          evseNumber,
          unitId: null,
          kind: 'ac' as const,
          typedKind: 'ac' as const,
          ratingA: 16,
          ratingKw: 3.68,
        })),
      });
      const evseDefault = (evseNumber: number, limit: LimitRecord) => ({
        evseNumber,
        unitId: null,
        kind: 'ac',
        limitA: 0,
        limitKw: 0,
        rateUnit: 'A',
        stackLevel: 0,
        ratingKw: 3.68,
        reason: 'station_share',
        limit,
      });
      const previous = [
        {
          stationId: 'S1',
          stationDbId: 's1',
          allocatedKw: 3.68,
          limit: { state: 'unknown', mightKw: null },
          method: 'evse_defaults',
          evseDefaults: [
            evseDefault(1, { state: 'refused', mightKw: null }),
            evseDefault(2, storedAcceptedRecord(0) as unknown as LimitRecord),
          ],
        },
      ] as unknown as AppliedAllocation[];
      const allocate = (capacityKw: number) =>
        allocateSite({
          siteId: 'site-1',
          strategy: 'equal_share',
          hierarchy: [node({ maxContinuousKw: capacityKw, stations: [{ ...station }] })],
          stations: [station],
          previous,
          storedLimits: new Map(),
          energyAssets: 'read',
          nowMs: Date.now(),
        });
      // EVSE 1 counts at its 3.68 kW rating, EVSE 2 is bound at 0 A.
      const over = await allocate(3);
      expect(over.unboundBreaches?.map((b) => [b.stationDbIds, b.reasons])).toEqual([
        [['s1'], { s1: 'no_answer' }],
      ]);
      expect((await allocate(10)).unboundBreaches).toEqual([]);
    });

    it('counts a station holding a charging profile of another system at its maximum while it charges', async () => {
      const foreign = charger('s1', {
        maxPowerKw: 22,
        rateUnit: 'W',
        minPowerKw: 0,
        foreignProfile: true,
      });
      const previous = [
        { stationId: 'S1', stationDbId: 's1', allocatedKw: 6, limit: storedAcceptedRecord(6) },
      ] as unknown as AppliedAllocation[];
      const allocate = (station: StationPowerInfo, capacityKw: number) =>
        allocateSite({
          siteId: 'site-1',
          strategy: 'equal_share',
          hierarchy: [node({ maxContinuousKw: capacityKw, stations: [{ ...station }] })],
          stations: [station],
          previous,
          storedLimits: new Map(),
          energyAssets: 'read',
          nowMs: Date.now(),
        });
      const charging = await allocate(foreign, 40);
      expect(charging.reservedKw.get('s1')).toBe(22);
      // Counted at its rating, never held by a Charging Limit Check.
      expect([...charging.heldStations]).toEqual([]);
      // Its retry follows R10: never above the limit it holds (what it might enforce).
      for (const r of charging.retries) expect(r.allocatedKw).toBeLessThanOrEqual(6 + 1e-9);
      const over = await allocate(foreign, 20);
      expect(over.unboundBreaches?.map((b) => b.stationDbIds)).toEqual([['s1']]);
      // Without the profile its accepted 6 kW bounds it.
      const bound = await allocate({ ...foreign, foreignProfile: undefined } as never, 40);
      expect(bound.reservedKw.has('s1')).toBe(false);
    });

    it('holds a station with an open Charging Limit Check at its records and its test profiles at the maximum', async () => {
      const idle = (id: string, extra: Partial<StationPowerInfo> = {}): StationPowerInfo =>
        charger(id, { maxPowerKw: 22, rateUnit: 'W', minPowerKw: 0, ...extra });
      const allocate = (stations: StationPowerInfo[], previous: AppliedAllocation[]) =>
        allocateSite({
          siteId: 'site-1',
          strategy: 'equal_share',
          hierarchy: [
            node({
              type: 'panel',
              id: 'p1',
              maxContinuousKw: 100,
              children: [
                node({ maxContinuousKw: 60, stations: stations.map((st) => ({ ...st })) }),
              ],
            }),
          ],
          stations,
          previous,
          storedLimits: new Map(),
          energyAssets: 'read',
          nowMs: Date.now(),
        });
      const held = (kw: number): AppliedAllocation =>
        ({
          stationId: 'C1',
          stationDbId: 'c1',
          allocatedKw: kw,
          limit: storedAcceptedRecord(kw),
        }) as unknown as AppliedAllocation;
      // A run is open, nothing sent yet: held and reserved at the limit it holds.
      const open = await allocate(
        [idle('c1', { limitCheck: { open: true, pendingTestProfiles: 0 } })],
        [held(4)],
      );
      expect([...open.heldStations]).toEqual(['c1']);
      expect(open.reservedKw.get('c1')).toBeCloseTo(4, 6);
      expect(open.retries).toEqual([]);
      expect(open.allocations.some((a) => a.stationDbId === 'c1')).toBe(false);
      // A test profile awaits its clear after the run ended: still held, counted at its maximum.
      const pending = await allocate(
        [idle('c1', { limitCheck: { open: false, pendingTestProfiles: 1 } })],
        [held(4)],
      );
      expect([...pending.heldStations]).toEqual(['c1']);
      expect(pending.reservedKw.get('c1')).toBeCloseTo(22, 6);
      expect(pending.retries).toEqual([]);
      // The clear is confirmed: the station is managed again.
      const free = await allocate([idle('c1')], [held(4)]);
      expect([...free.heldStations]).toEqual([]);
      expect(free.reservedKw.has('c1')).toBe(false);
    });

    it('limits a charging station no limit bounds whether or not its EVSEs report Available (R3)', async () => {
      const dc = (id: string, available: boolean): StationPowerInfo => ({
        ...charger(id, {
          maxPowerKw: 50,
          rateUnit: 'W',
          minPowerKw: 0,
          sessions: [{ ...session(`${id}-1`), kind: 'dc', ratingKw: 50 } as never],
        }),
        evsesAllAvailable: available,
      });
      const allocate = (stations: StationPowerInfo[]) =>
        allocateSite({
          siteId: 'site-1',
          strategy: 'equal_share',
          hierarchy: [
            node({
              type: 'panel',
              id: 'p1',
              maxContinuousKw: 100,
              children: [
                node({
                  maxContinuousKw: 22,
                  phases: 3,
                  perPhaseCapacityKw: 22 / 3,
                  stations: stations.map((st) => ({ ...st })),
                }),
              ],
            }),
          ],
          stations,
          previous: null,
          storedLimits: new Map(),
          energyAssets: 'read',
          nowMs: Date.now(),
        });
      // The Ended was lost: the session row stays active, the EVSE reports Available.
      const ended = await allocate([dc('d1', true)]);
      expect([...ended.heldStations]).toEqual([]);
      const retry = ended.retries.find((r) => r.stationDbId === 'd1');
      expect(retry?.allocatedKw).toBeGreaterThan(0);
      expect(retry?.allocatedKw).toBeLessThanOrEqual(22 + 1e-6);
      // A car still plugged in: sent its limit at once too (R3), never held.
      const plugged = await allocate([dc('d1', false)]);
      expect([...plugged.heldStations]).toEqual([]);
      const charging = plugged.retries.find((r) => r.stationDbId === 'd1');
      expect(charging?.allocatedKw).toBeGreaterThan(0);
      expect(charging?.allocatedKw).toBeLessThanOrEqual(22 + 1e-6);
    });

    it('sends a station taking W the room it is fitted in, a W limit counted in full on every phase', () => {
      const sendW = (roomKw: number): number | undefined =>
        reservedStationLimitsKw(
          site(
            charger('s1', {
              rateUnit: 'W',
              minPowerKw: 0,
              sessions: [],
              hasActiveSession: true,
              evsesAllAvailable: true,
            }),
          ),
          'equal_share',
          new Map([['s1', 22]]),
          othersLeaving(roomKw),
          ['s1'],
          new Map(),
          new Map([['s1', 22]]),
        ).get('s1');
      expect(sendW(0)).toBe(0);
      // 3 kW of room is 1 kW on the phase left.
      expect(sendW(3)).toBeCloseTo(1, 6);
    });

    it('carries the 6 A floors of every session a station limited per EVSE keeps', () => {
      const two = charger('s1', {
        balancingMode: 'evse',
        sessions: [
          { ...session('a'), kind: 'ac', evseNumber: 1 } as never,
          { ...session('b'), kind: 'ac', evseNumber: 2 } as never,
        ],
      });
      expect(retry(two, 1)).toBe(0);
      expect(retry(two, 8.3)).toBeCloseTo(8.3, 6);
    });
  });
});
