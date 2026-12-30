// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi } from 'vitest';
import type { ServiceLogger } from '@evtivity/lib';
import {
  type TableName,
  creditLogState,
  dbState,
  pubsubState,
} from './load-management-service-mocks.js';
import {
  dispatchAllocationSend,
  prepareAllocationSend,
  limitCommands,
  type AllocationSendOptions,
} from '../../load-management-send.js';
import { type StationRate } from '@evtivity/load-rules/load-management-profiles';
import { clearRememberedEnergyAssets } from '../../load-management-energy-assets.js';
import {
  type EvseSessionInfo,
  type StationPowerInfo,
  type AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import { cutsBeforeRaises } from '@evtivity/load-rules/load-management-rules';

// Fixtures shared by the load management service tests (with the mocks of
// `load-management-service-mocks.ts`).

/** Prepares and publishes a send; true when every command went out and every awaited cut was accepted. */
export async function dispatchAllocations(
  siteId: string,
  allocations: AllocationResult[],
  log: ServiceLogger,
  now: Date = new Date(),
  rates: ReadonlyMap<string, StationRate> = new Map(),
  previousKw: ReadonlyMap<string, number> = new Map(),
  options: AllocationSendOptions = {},
): Promise<boolean> {
  const outcome = await dispatchAllocationSend(
    siteId,
    prepareAllocationSend(allocations, now, rates, previousKw, options),
    log,
  );
  return outcome.sent;
}

/** The allocations of a send split into cuts and raises, as the send orders them. */
export function splitCutsAndRaises(
  allocations: readonly AllocationResult[],
  previousKw: ReadonlyMap<string, number>,
): { cuts: AllocationResult[]; raises: AllocationResult[] } {
  const { cuts, raises } = cutsBeforeRaises(
    limitCommands(allocations, previousKw),
    (c) => c.enforcedKw,
  );
  return { cuts: cuts.map((c) => c.allocation), raises: raises.map((c) => c.allocation) };
}

/** A limit record of a station that accepted `kw`. */
export function storedAcceptedRecord(kw: number): Record<string, unknown> {
  return { state: 'accepted', commandId: `cmd-${String(kw)}`, sentKw: kw, mightKw: null };
}

export function setResult(table: TableName, rows: unknown[]): void {
  dbState.results.set(table, rows);
}

/** What the select of a table was ordered by since the last reset. */
export function orderedBy(table: string): unknown[] | undefined {
  return dbState.orderedBy.get(table);
}

export function makeStation(
  overrides: Partial<StationPowerInfo> & { id: string; stationId: string },
): StationPowerInfo {
  return {
    circuitId: null,
    currentDrawKw: 0,
    maxPowerKw: 50,
    loadPriority: 1,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    phasePowerKw: { L1: 0, L2: 0, L3: 0 },
    minPowerKw: 0,
    rateUnit: 'W',
    profileId: 1_000_000_000,
    ...overrides,
  };
}

export function makeLogger(): ServiceLogger {
  return {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  };
}

/** Resets the mocks and the remembered energy assets before each test. */
export function resetLoadManagementService(): void {
  dbState.reset();
  creditLogState.ids.clear();
  creditLogState.fails = false;
  creditLogState.calls.length = 0;
  clearRememberedEnergyAssets();
  // Restore the default routing select factory in case a test replaced it.
  dbState.db.select.mockReset();
  dbState.db.select.mockImplementation(() => dbState.makeSelectFactory()());
  pubsubState.publish.mockReset();
  pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
    pubsubState.answer(channel, message);
  });
  pubsubState.reply = () => ({ response: { status: 'Accepted' } });
  pubsubState.subscribeFails = false;
  pubsubState.timing = () => null;
}

export function makeSession(overrides: Partial<EvseSessionInfo> = {}): EvseSessionInfo {
  return {
    sessionId: 'ses_1',
    transactionId: 'tx-1',
    evseDbId: 'evs_1',
    evseNumber: 1,
    unitId: null,
    kind: 'ac',
    ratingKw: 22,
    ratingA: 32,
    tariffId: 'trf_1',
    tariffMaxCurrentA: null,
    tariffLoadPriority: 5,
    phases: null,
    startedAt: new Date('2026-06-04T10:00:00Z'),
    ...overrides,
  };
}
