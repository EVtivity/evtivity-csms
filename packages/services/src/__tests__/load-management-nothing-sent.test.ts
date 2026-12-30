// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A cycle that claimed its
// limits and then sent nothing leaves no record waiting, so the next cycle
// sends a lowered EVSE limit instead of holding it back as on its way.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as database from '@evtivity/database';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import type { AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import { dbState, pubsubState } from './helpers/load-management-service-mocks.js';
import {
  makeLogger,
  resetLoadManagementService,
  setResult,
  storedAcceptedRecord,
} from './helpers/load-management-service-fixtures.js';
import { runLoadManagementCycle } from '../load-management.service.js';

vi.mock('postgres', () => ({ default: vi.fn(() => vi.fn()) }));
vi.mock('@evtivity/database', async () =>
  (await import('./helpers/load-management-service-mocks.js')).databaseMock(),
);
vi.mock('drizzle-orm', async () =>
  (await import('./helpers/load-management-service-mocks.js')).drizzleMock(),
);
vi.mock('@evtivity/lib/pubsub-instance', async () =>
  (await import('./helpers/load-management-service-mocks.js')).pubsubInstanceMock(),
);

const START = Date.parse('2030-01-01T00:00:00Z');
const HELD_KW = 7.36;
const LOWERED_KW = 3.68;

/** One car holds 7.36 kW (32 A); its tariff now allows 16 A. */
function setSite(appliedAllocations: unknown, appliedAt: Date | null): void {
  setResult('siteLoadManagement', [
    { isEnabled: true, siteId: 'site-1', strategy: 'equal_share', appliedAllocations, appliedAt },
  ]);
}

function stored(): AppliedAllocation[] {
  return dbState.outcome.stored.at(-1) as AppliedAllocation[];
}

/** What a lost record counts at; none known counts at the EVSE rating. */
const countedKw = (record: { mightKw: number | null } | undefined): number =>
  record?.mightKw ?? Number.POSITIVE_INFINITY;

const txRecord = () => stored()[0]?.evses?.[0]?.limit;

function loggedCommands(): string[] {
  const entries = (dbState.lastClaim.input?.entries ?? []) as { commandId: string }[];
  expect(entries.length).toBeGreaterThan(0);
  return entries.map((e) => e.commandId);
}

/** The A of each TxProfile published. */
function sentAmps(): number[] {
  return pubsubState.publish.mock.calls
    .filter((c) => c[0] === 'ocpp_commands')
    .map((c) => JSON.parse(c[1]) as { action: string; payload: Record<string, unknown> })
    .filter((c) => c.action === 'SetChargingProfile')
    .map(
      (c) =>
        c.payload['chargingProfile'] as {
          chargingProfilePurpose: string;
          chargingSchedule: { chargingSchedulePeriod: { limit: number }[] }[];
        },
    )
    .filter((p) => p.chargingProfilePurpose === 'TxProfile')
    .map((p) => p.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit ?? Number.NaN);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  resetLoadManagementService();
  setSite(
    [
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 40,
        limit: storedAcceptedRecord(40),
        evses: [
          {
            sessionId: 'ses_1',
            transactionId: 'tx-1',
            evseNumber: 1,
            kind: 'ac',
            limitKw: HELD_KW,
            limitA: 32,
            phases: 1,
            rateUnit: 'A',
            limit: {
              state: 'accepted',
              commandId: 'tx-before',
              sentKw: HELD_KW,
              mightKw: HELD_KW,
              priorLimitKw: HELD_KW,
              sentAtMs: START - 60_000,
              acceptedAtMs: START - 59_000,
            },
          },
        ],
      },
    ],
    null,
  );
  setResult('chargingStations', [
    {
      id: 'sta_1',
      stationId: 'CS-001',
      isOnline: true,
      loadPriority: 5,
      circuitId: 'c1',
      loadBalancingMode: 'evse',
    },
  ]);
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
  ]);
  setResult('chargingSessions', [
    {
      stationId: 'sta_1',
      sessionId: 'ses_1',
      transactionId: 'tx-1',
      evseDbId: 'evs_1',
      startedAt: new Date(START - 600_000),
      chargingKind: 'ac',
      evPhases: 1,
      tariffId: 'trf_1',
      tariffMaxCurrentA: 16,
      segmentId: null,
      segmentTariffId: null,
      segmentMaxCurrentA: null,
    },
  ]);
  setResult('meterValues', []);
  setResult('evChargingNeeds', []);
  setResult('unmanagedLoads', []);
  const limits = { breakerRatingAmps: 200, maxContinuousKw: '40' };
  setResult('panels', [
    {
      id: 'p1',
      parentPanelId: null,
      name: 'Panel',
      voltageV: 230,
      phases: 1,
      safetyMarginKw: '0',
      oversubscriptionRatio: '1.0',
      ...limits,
    },
  ]);
  setResult('circuits', [
    { id: 'c1', panelId: 'p1', name: 'Circuit', phaseConnections: null, ...limits },
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

/** The next periodic cycle, on what the last one stored. */
async function nextCycle(): Promise<void> {
  vi.setSystemTime(START + 10_000);
  setSite(stored(), null);
  dbState.outcome.locked = null;
  await runLoadManagementCycle(makeLogger(), 'site-1');
}

describe('a cycle that claimed its limits and sent nothing', () => {
  it('sends the lowered limit when nothing fails', async () => {
    await runLoadManagementCycle(makeLogger(), 'site-1');
    expect(sentAmps()).toEqual([16]);
    expect(txRecord()).toMatchObject({ state: 'awaiting', sentKw: LOWERED_KW });
    expect(dbState.outcome.entriesNotSent).toEqual([]);
  });

  it('sends it with the next cycle when the check before the send throws', async () => {
    const down = Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' });
    vi.mocked(database.loadManagementFenceHolds).mockRejectedValueOnce(down);
    const result = await runLoadManagementCycle(makeLogger(), 'site-1');
    expect(result.failedSites).toBe(1);
    expect(sentAmps()).toEqual([]);
    // Counted at what the car still has.
    expect(txRecord()).toMatchObject({ state: 'lost', sentKw: LOWERED_KW });
    expect(countedKw(txRecord())).toBeGreaterThanOrEqual(HELD_KW);
    expect(dbState.outcome.entriesNotSent).toEqual(loggedCommands());

    await nextCycle();
    expect(sentAmps()).toEqual([16]);
  });

  it('sends it with the next cycle when the commit of the claim had an unknown result', async () => {
    const claimMock = vi.mocked(database.claimAndLogAllocations);
    const claim = claimMock.getMockImplementation();
    claimMock.mockImplementationOnce(async (input) => {
      await claim?.(input);
      throw new Error('connection lost');
    });
    await runLoadManagementCycle(makeLogger(), 'site-1');
    expect(sentAmps()).toEqual([]);
    expect(txRecord()?.state).toBe('lost');
    await nextCycle();
    expect(sentAmps()).toEqual([16]);
  });

  it('sends it with the next cycle when the send itself throws', async () => {
    vi.mocked(database.loadManagementFenceHolds).mockImplementationOnce(() => {
      vi.mocked(getPubSub).mockImplementationOnce(() => {
        throw new Error('pubsub not set');
      });
      return Promise.resolve(true);
    });
    expect((await runLoadManagementCycle(makeLogger(), 'site-1')).failedSites).toBe(1);
    expect(sentAmps()).toEqual([]);
    expect(txRecord()?.state).toBe('lost');
    await nextCycle();
    expect(sentAmps()).toEqual([16]);
  });

  it('corrects its records also when another worker took the site after the claim', async () => {
    vi.mocked(database.loadManagementFenceHolds).mockImplementationOnce(() => {
      // From here on every fenced write refuses this cycle.
      dbState.fence.holds = false;
      return Promise.resolve(false);
    });
    expect((await runLoadManagementCycle(makeLogger(), 'site-1')).failedSites).toBe(0);
    expect(sentAmps()).toEqual([]);
    expect(txRecord()?.state).toBe('lost');
    expect(dbState.outcome.entriesNotSent).toEqual(loggedCommands());
    // The new holder sends the lowered limit with its next cycle.
    dbState.fence.holds = true;
    await nextCycle();
    expect(sentAmps()).toEqual([16]);
  });

  it('leaves the records of a site turned off after the claim, and logs it', async () => {
    vi.mocked(database.loadManagementFenceHolds).mockImplementationOnce(() => {
      dbState.fence.holds = false;
      dbState.fence.turnedOff = true;
      return Promise.resolve(false);
    });
    const log = makeLogger();
    expect((await runLoadManagementCycle(log, 'site-1')).failedSites).toBe(0);
    expect(sentAmps()).toEqual([]);
    expect(txRecord()?.state).toBe('awaiting');
    expect(log.info).toHaveBeenCalledWith(
      { siteId: 'site-1' },
      'Load management was turned off, its unsent limits stay as recorded',
    );
  });

  it('keeps what a boot or a method change stored between the claim and the send', async () => {
    for (const change of ['boot', 'method'] as const) {
      resetStored();
      vi.mocked(database.loadManagementFenceHolds).mockImplementationOnce(() => {
        const [entry] = stored();
        const evses = entry?.evses ?? [];
        const unknown = { state: 'unknown' as const, mightKw: null };
        dbState.outcome.locked = [
          change === 'boot'
            ? { ...entry, evses: evses.map((e) => ({ ...e, limit: unknown })) }
            : { ...entry, evses: undefined, retiredEvses: evses },
        ];
        return Promise.reject(new Error('down'));
      });
      await runLoadManagementCycle(makeLogger(), 'site-1');
      const [entry] = stored();
      if (change === 'boot') expect(entry?.evses?.[0]?.limit?.state).toBe('unknown');
      else {
        expect(entry?.evses).toBeUndefined();
        expect(entry?.retiredEvses?.[0]?.limit?.state).toBe('lost');
        expect(countedKw(entry?.retiredEvses?.[0]?.limit)).toBeGreaterThanOrEqual(HELD_KW);
      }
    }
  });

  it('counts the cycle as failed and goes on when the correction fails too', async () => {
    vi.mocked(database.loadManagementFenceHolds).mockRejectedValueOnce(new Error('down'));
    vi.mocked(database.markAllocationEntriesNotSent).mockRejectedValueOnce(new Error('down'));
    vi.mocked(database.loseUnsentCommands).mockRejectedValueOnce(new Error('down'));
    const log = makeLogger();
    expect((await runLoadManagementCycle(log, 'site-1')).failedSites).toBe(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Load management limits not sent, their records not corrected',
    );
  });
});

function resetStored(): void {
  dbState.outcome.locked = null;
  dbState.outcome.stored.length = 0;
}
