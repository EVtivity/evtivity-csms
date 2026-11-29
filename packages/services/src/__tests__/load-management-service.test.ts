// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServiceLogger } from '@evtivity/lib';
import { computeMaxContinuousKw } from '@evtivity/lib/load-allocation';

vi.mock('postgres', () => ({
  default: vi.fn(() => vi.fn()),
}));

// Distinct table identities so the db mock can route results by `.from(table)`.
// Each table is a tagged object; the chainable select mock reads `__table`.
type TableName =
  | 'siteLoadManagement'
  | 'panels'
  | 'circuits'
  | 'unmanagedLoads'
  | 'chargingStations'
  | 'chargingSessions'
  | 'meterValues'
  | 'connectors'
  | 'evses'
  | 'loadAllocationLog'
  | 'evChargingNeeds'
  | 'stationConfigurations'
  | 'chargingProfiles'
  | 'transformers'
  | 'siteEnergyAssets'
  | 'energyAssetReadings'
  | 'sessionTariffSegments'
  | 'stationUnitLoadBudgets'
  | 'stationLimitChecks'
  | 'sites';

// vi.hoisted so the mutable state is constructed before the vi.mock factories run
// and is referenceable from both the factory and the test bodies.
const creditLogState = vi.hoisted(() => ({
  ids: new Map<string, number[]>(),
  fails: false,
  calls: [] as Array<{ stationDbIds: string[]; since: Date }>,
}));

const dbState = vi.hoisted(() => {
  // Tagged table objects. Columns referenced by the source (e.g. evses.stationId)
  // resolve to `undefined` which is fine because drizzle-orm operators are mocked.
  const tables: Record<string, { __table: string }> = {};
  for (const name of [
    'siteLoadManagement',
    'panels',
    'circuits',
    'unmanagedLoads',
    'chargingStations',
    'chargingSessions',
    'meterValues',
    'connectors',
    'evses',
    'loadAllocationLog',
    'evChargingNeeds',
    'stationConfigurations',
    'chargingProfiles',
    'transformers',
    'siteEnergyAssets',
    'energyAssetReadings',
    'sessionTariffSegments',
    'stationUnitLoadBudgets',
    'stationLimitChecks',
    'sites',
  ]) {
    tables[name] = { __table: name };
  }

  // results: TableName -> rows[] returned by a select rooted at that table.
  const results = new Map<string, unknown[]>();
  // insertCalls: TableName -> array of inserted value objects.
  const insertCalls: Array<{ table: string; values: unknown }> = [];

  // updateCalls: every db.update(table).set(values) call.
  const updateCalls: Array<{ table: string; values: Record<string, unknown> }> = [];
  // Rows a db.update(...).returning() resolves to (an empty array: nothing claimed).
  const updateReturning: { rows: unknown[] } = { rows: [{ id: 1 }] };
  // The last claimAndLogAllocations input.
  const lastClaim: { input: { header: Record<string, unknown>; entries: unknown[] } | null } = {
    input: null,
  };
  const fence = { holds: true };
  // The row storeLoadManagementSendOutcome locks (null: the last claim's entries),
  // the entries it stored, and the log entries marked not sent.
  const outcome: {
    locked: unknown;
    stored: unknown[][];
    notSent: Array<{ stationDbId: string; commandId: string; reply: string }>;
  } = { locked: null, stored: [], notSent: [] };

  function reset(): void {
    outcome.locked = null;
    outcome.stored.length = 0;
    outcome.notSent.length = 0;
    results.clear();
    insertCalls.length = 0;
    updateCalls.length = 0;
    updateReturning.rows = [{ id: 1 }];
    lastClaim.input = null;
    fence.holds = true;
  }

  // Build a thenable chainable that resolves to the routed result for `from`'s table.
  function makeSelectChain(): unknown {
    let fromTable: string | null = null;
    const chain: Record<string, unknown> = {};
    const resolve = (): unknown[] => results.get(fromTable ?? '') ?? [];

    chain['from'] = (table: { __table?: string }) => {
      fromTable = table.__table ?? null;
      return chain;
    };
    chain['innerJoin'] = () => chain;
    chain['leftJoin'] = () => chain;
    chain['where'] = () => chain;
    chain['orderBy'] = () => chain;
    chain['groupBy'] = () => chain;
    chain['limit'] = () => chain;
    // Make the chain awaitable: `await db.select(...).from(...).where(...)`.
    // A table whose read fails: results holds an Error for it.
    chain['then'] = (
      onFulfilled: (v: unknown[]) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => {
      const failure = results.get(fromTable ?? '');
      return (failure instanceof Error ? Promise.reject(failure) : Promise.resolve(resolve())).then(
        onFulfilled,
        onRejected,
      );
    };
    return chain;
  }

  const makeSelectFactory = () => () => makeSelectChain();

  const db = {
    select: vi.fn(() => makeSelectChain()),
    insert: vi.fn((table: { __table?: string }) => ({
      values: vi.fn((values: unknown) => {
        insertCalls.push({ table: table.__table ?? 'unknown', values });
        return Promise.resolve();
      }),
    })),
    update: vi.fn((table: { __table?: string }) => ({
      set: vi.fn((values: Record<string, unknown>) => {
        updateCalls.push({ table: table.__table ?? 'unknown', values });
        const where = {
          returning: () => Promise.resolve(updateReturning.rows),
          then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            Promise.resolve(undefined).then(onFulfilled, onRejected),
        };
        return { where: () => where };
      }),
    })),
  };

  return {
    tables,
    results,
    insertCalls,
    updateCalls,
    updateReturning,
    lastClaim,
    fence,
    outcome,
    reset,
    db,
    makeSelectFactory,
  };
});

const heldState = vi.hoisted(() => ({
  record: vi.fn((..._args: unknown[]) => Promise.resolve()),
  claim: vi.fn((..._args: unknown[]) => Promise.resolve([] as unknown[])),
}));

vi.mock('@evtivity/database', async () => ({
  recordHeldStations: heldState.record,
  claimHeldStationAlerts: heldState.claim,
  LOAD_HELD_ALERT_MINUTES: 30,
  recentCreditProfileIds: vi.fn((stationDbIds: string[], since: Date) => {
    creditLogState.calls.push({ stationDbIds, since });
    if (creditLogState.fails) return Promise.reject(new Error('log read failed'));
    return Promise.resolve(
      new Map(
        stationDbIds
          .filter((id) => creditLogState.ids.has(id))
          .map((id) => [id, creditLogState.ids.get(id) ?? []]),
      ),
    );
  }),
  // The records writer: builds from the locked row (the test's, else what the
  // claim stored) and stores like an update.
  writeLoadManagementRecords: vi.fn(
    (
      _sql: unknown,
      _siteId: string,
      build: (locked: unknown) => unknown[],
      options: { nullAppliedAt?: boolean; appliedAt?: Date } = {},
    ) => {
      if (!dbState.fence.holds) return Promise.resolve(false);
      const locked = dbState.outcome.locked ?? dbState.outcome.stored.at(-1) ?? null;
      const next = build(locked);
      dbState.outcome.stored.push(next);
      dbState.updateCalls.push({
        table: 'siteLoadManagement',
        values: {
          appliedAllocations: next,
          ...(options.nullAppliedAt === true ? { appliedAt: null } : {}),
          ...(options.appliedAt != null ? { appliedAt: options.appliedAt } : {}),
        },
      });
      return Promise.resolve(true);
    },
  ),
  recordAllocationEntryReply: vi.fn(
    (_sql: unknown, stationDbId: string, commandId: string, reply: string) => {
      dbState.outcome.notSent.push({ stationDbId, commandId, reply });
      return Promise.resolve(1);
    },
  ),
  db: dbState.db,
  siteLoadManagement: dbState.tables['siteLoadManagement'],
  panels: dbState.tables['panels'],
  circuits: dbState.tables['circuits'],
  unmanagedLoads: dbState.tables['unmanagedLoads'],
  chargingStations: dbState.tables['chargingStations'],
  chargingSessions: dbState.tables['chargingSessions'],
  meterValues: dbState.tables['meterValues'],
  connectors: dbState.tables['connectors'],
  evses: dbState.tables['evses'],
  loadAllocationLog: dbState.tables['loadAllocationLog'],
  evChargingNeeds: dbState.tables['evChargingNeeds'],
  stationConfigurations: dbState.tables['stationConfigurations'],
  chargingProfiles: dbState.tables['chargingProfiles'],
  transformers: dbState.tables['transformers'],
  siteEnergyAssets: dbState.tables['siteEnergyAssets'],
  energyAssetReadings: dbState.tables['energyAssetReadings'],
  sites: dbState.tables['sites'],
  sessionTariffSegments: dbState.tables['sessionTariffSegments'],
  stationUnitLoadBudgets: dbState.tables['stationUnitLoadBudgets'],
  stationLimitChecks: dbState.tables['stationLimitChecks'],
  isOperatorStation: vi.fn(() => 'OPERATOR_STATION'),
  client: {},
  loadManagementFenceHolds: vi.fn(() => Promise.resolve(dbState.fence.holds)),
  // The claim and the log in one call: the claim runs through the db.update
  // mock and, when the send has entries, one log row holds the header and
  // its entries. The last input is kept for the header checks.
  claimAndLogAllocations: vi.fn(
    async (input: {
      siteId: string;
      applied: unknown;
      mergeLocked?: (locked: unknown) => unknown;
      appliedAt?: Date | null;
      header: Record<string, unknown>;
      entries: unknown[];
    }) => {
      dbState.lastClaim.input = input;
      // The first claim merges the locked row (the test's, else the stored one).
      const locked = dbState.outcome.locked ?? dbState.outcome.stored.at(-1) ?? null;
      const applied = input.mergeLocked != null ? input.mergeLocked(locked) : input.applied;
      const claimed = await dbState.db
        .update(dbState.tables['siteLoadManagement'] ?? {})
        .set({
          appliedAllocations: applied,
          ...(input.appliedAt !== undefined ? { appliedAt: input.appliedAt } : {}),
        })
        .where()
        .returning();
      if (claimed.length === 0) return false;
      dbState.outcome.stored.push(applied as unknown[]);
      if (input.entries.length > 0) {
        dbState.insertCalls.push({
          table: 'loadAllocationLog',
          values: { siteId: input.siteId, ...input.header, entries: input.entries },
        });
      }
      return true;
    },
  ),
  getSitePlan: vi.fn(() => Promise.resolve(null)),
  isFleetChargingEnabled: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  gte: vi.fn(),
  inArray: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
  asc: vi.fn(),
  desc: vi.fn(),
  isNotNull: vi.fn(),
  isNull: vi.fn(),
}));

// PubSub stub injected via setPubSub so applyAllocations/broadcastLoadUpdate publish
// against a controllable spy instead of the no-op fallback.
// Each SetChargingProfile published with a commandId is answered on the
// results channel, as the OCPP server's command listener does. `reply`
// picks the station's answer; null sends none.
const pubsubState = vi.hoisted(() => {
  const handlers = new Map<string, Set<(raw: string) => void>>();
  const state = {
    handlers,
    reply: (_command: { stationId: string }): Record<string, unknown> | null => ({
      response: { status: 'Accepted' },
    }),
    publish: vi.fn<(channel: string, message: string) => Promise<void>>(),
    answer: (_channel: string, _message: string): void => undefined,
    // True: replies cannot be received (the no-op pub/sub without Redis).
    subscribeFails: false,
  };
  const answer = (channel: string, message: string): void => {
    if (channel !== 'ocpp_commands') return;
    const command = JSON.parse(message) as { stationId: string; commandId?: string };
    if (command.commandId == null) return;
    const reply = state.reply(command);
    if (reply == null) return;
    const raw = JSON.stringify({ commandId: command.commandId, ...reply });
    queueMicrotask(() => {
      for (const handler of handlers.get('ocpp_command_results') ?? []) handler(raw);
    });
  };
  state.answer = answer;
  state.publish.mockImplementation(async (channel: string, message: string) => {
    answer(channel, message);
  });
  return state;
});

vi.mock('@evtivity/lib/pubsub-instance', async () => {
  const actual = await vi.importActual<typeof import('@evtivity/lib/pubsub-instance')>(
    '@evtivity/lib/pubsub-instance',
  );
  return {
    ...actual,
    getPubSub: vi.fn(() => ({
      publish: (channel: string, message: string) => pubsubState.publish(channel, message),
      subscribe: vi.fn(async (channel: string, handler: (raw: string) => void) => {
        if (pubsubState.subscribeFails) throw new Error('pub/sub has no subscriber');
        const set = pubsubState.handlers.get(channel) ?? new Set<(raw: string) => void>();
        set.add(handler);
        pubsubState.handlers.set(channel, set);
        return {
          unsubscribe: async () => {
            set.delete(handler);
          },
        };
      }),
      ping: vi.fn(async () => true),
    })),
  };
});

import {
  computeEqualShareAllocation,
  computePriorityAllocation,
  computeHierarchicalAllocation,
  stationMinKw,
  summarizeSiteCapacity,
  fixedPhaseLoad,
  fixedLoadKw,
  acSessionKwAt,
  sessionCapKw,
  stationDemandLimitKw,
} from '../load-management-allocation.js';
import {
  getSitePowerStatus,
  stationMaxPowerKw,
  stationConnectedKw,
  latestEvsePhaseCurrentA,
  alignSessionPhases,
  reportedEvseRotations,
} from '../load-management-site-status.js';
import { buildSiteHierarchy } from '../load-management-hierarchy.js';
import {
  dispatchAllocationSend,
  LOAD_MANAGEMENT_CUT_CONFIRM_MS,
  clearLoadManagementProfiles,
  prepareAllocationSend,
  limitSendCommand,
  stationRates,
  LOAD_MANAGEMENT_CYCLE_MS,
  limitCommands,
  type AllocationSendOptions,
} from '../load-management-send.js';
import {
  allocateSite,
  reservedStationLimitsKw,
  storedLimitsOf,
} from '../load-management-site-allocation.js';
import { runLoadManagementCycle } from '../load-management.service.js';
import {
  buildLoadManagementProfile,
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_REFRESH_MS,
  limitInUnit,
  loadManagementProfileId,
  isLoadManagementProfile,
  profileRateUnit,
  profileLimitKw,
  clearRemovesLoadManagementProfile,
  LOAD_MANAGEMENT_CREDIT_STACK_LEVEL,
  LOAD_MANAGEMENT_CREDIT_RESEND_MS,
  type StationRate,
} from '../load-management-profiles.js';
import {
  chargingRateUnitFor,
  supportedRateUnits,
  sendRateUnit,
} from '../load-management-rate-units.js';
import {
  parseAppliedAllocations,
  mightEnforceKw,
  type AppliedAllocation,
} from '../load-limit-entries.js';
import { stepDownPrimaryPhases, nodeCapacityKw } from '../load-management-phases.js';
import {
  localGenerationKw,
  clearRememberedEnergyAssets,
  forgetRememberedEnergyAssets,
  pruneRememberedEnergyAssets,
  rememberedEnergyAssetSiteIds,
  REMEMBERED_ENERGY_ASSETS_MAX_AGE_MS,
} from '../load-management-energy-assets.js';
import { withoutAssetReadings, splitCreditLimits } from '../load-management-credit-split.js';
import { siteEvseLimits } from '../load-management-phase-selection.js';
import {
  idleAllowances,
  fitIdleAllowances,
  startAllowances,
  smallestUnitBudgetKw,
} from '../load-management-allowances.js';
import {
  type EvseSessionInfo,
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from '../load-management-model.js';
import { buildPlanNodes, phaseNodeId } from '../charging-plan-nodes.js';
import { computeEvseLimits, measuredDemandCapKw, stationProfileWatts } from '../evse-limits.js';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import {
  CREDIT_CLOCK_MARGIN_MS,
  CREDIT_PROFILE_MAX_HOLD_MS,
  cutsBeforeRaises,
  limitReservations,
} from '../load-limit-entries.js';

/** Prepares and publishes a send; true when every command went out and every awaited cut was accepted. */
async function dispatchAllocations(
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
function splitCutsAndRaises(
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
function acceptedLimit(kw: number): Record<string, unknown> {
  return { state: 'accepted', commandId: `cmd-${String(kw)}`, sentKw: kw, mightKw: null };
}

function setResult(table: TableName, rows: unknown[]): void {
  dbState.results.set(table, rows);
}

function makeStation(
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

function makeLogger(): ServiceLogger {
  return {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  };
}

beforeEach(() => {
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
});

function makeSession(overrides: Partial<EvseSessionInfo> = {}): EvseSessionInfo {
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
    phases: null,
    startedAt: new Date('2026-06-04T10:00:00Z'),
    ...overrides,
  };
}

describe('sessionCapKw (tariff current limits)', () => {
  const onCircuit = { circuitVoltageV: 230, circuitPhases: 3 };

  it('is undefined while no AC session has a tariff limit', () => {
    expect(sessionCapKw(makeStation({ id: 'a', stationId: 'A', sessions: [] }))).toBeUndefined();
    expect(
      sessionCapKw(
        makeStation({
          id: 'a',
          stationId: 'A',
          ...onCircuit,
          sessions: [makeSession(), makeSession({ kind: 'dc', tariffMaxCurrentA: 32 })],
        }),
      ),
    ).toBeUndefined();
  });

  it('holds a capped AC session to A x V x its phases and counts the others at their rating', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 44,
      ...onCircuit,
      sessions: [
        makeSession({ tariffMaxCurrentA: 6 }),
        makeSession({ sessionId: 'ses_2', evseNumber: 2, ratingKw: 11 }),
      ],
    });
    expect(sessionCapKw(station)).toBeCloseTo(4.14 + 11, 9);
    expect(stationDemandLimitKw(station)).toBeCloseTo(15.14, 9);
  });

  it('counts a single-phase session on one phase, unknown phases on all of the circuit', () => {
    const station = makeStation({ id: 'a', stationId: 'A', ...onCircuit });
    expect(acSessionKwAt(station, 'L1', 16)).toBeCloseTo(3.68, 9);
    expect(acSessionKwAt(station, null, 16)).toBeCloseTo(11.04, 9);
    expect(acSessionKwAt({ circuitVoltageV: 240, circuitPhases: 1 }, 'L1L2L3', 10)).toBe(2.4);
    expect(acSessionKwAt({}, 'L1', 16)).toBeNull();
  });

  it('holds the sessions of a unit with a budget to that budget together, also in station mode', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 88,
      ...onCircuit,
      unitBudgets: [
        { unitId: 'unt_1', kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
        { unitId: 'unt_dc', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 30 },
      ],
      sessions: [
        makeSession({ unitId: 'unt_1' }),
        makeSession({ sessionId: 'ses_2', evseNumber: 2, unitId: 'unt_1' }),
        makeSession({ sessionId: 'ses_3', evseNumber: 3, unitId: 'unt_2' }),
        makeSession({
          sessionId: 'ses_4',
          evseNumber: 4,
          unitId: 'unt_dc',
          kind: 'dc',
          ratingKw: 50,
        }),
      ],
    });
    // Each box budget is a fuse rating, held to 80 percent.
    expect(sessionCapKw(station)).toBeCloseTo(22.08 * 0.8 + 22 + 30 * 0.8, 9);
    expect(
      sessionCapKw({ ...station, unitBudgets: [], sessions: station.sessions?.slice(0, 2) ?? [] }),
    ).toBeUndefined();
  });

  it('counts a single-phase unit budget on one phase', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      ...onCircuit,
      unitBudgets: [{ unitId: 'unt_1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
      sessions: [makeSession({ unitId: 'unt_1' })],
    });
    expect(sessionCapKw(station)).toBeCloseTo(3.68 * 0.8, 9);
    // On EVSE defaults in A, the box holds its A on every phase, as its defaults count it.
    const onDefaults = { ...station, limitMethod: 'evse_defaults_l0' as const };
    expect(sessionCapKw(onDefaults)).toBeCloseTo(3.68 * 0.8 * 3, 9);
    expect(sessionCapKw({ ...onDefaults, supportedRateUnits: ['W' as const] })).toBeCloseTo(
      3.68 * 0.8,
      9,
    );
  });

  it('never raises a station above its maximum', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 7,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 32 })],
    });
    expect(stationDemandLimitKw(station)).toBe(7);
  });

  it('gives the surplus of a capped station to the others under equal share', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    const b = makeStation({ id: 'b', stationId: 'B', maxPowerKw: 22, ...onCircuit });
    const result = computeEqualShareAllocation([a, b], 22);
    expect(result.find((r) => r.stationId === 'A')?.allocatedKw).toBeCloseTo(4.14, 9);
    expect(result.find((r) => r.stationId === 'B')?.allocatedKw).toBeCloseTo(17.86, 9);
  });

  it('holds a capped station under priority based allocation too', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      loadPriority: 9,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    const b = makeStation({ id: 'b', stationId: 'B', maxPowerKw: 22, loadPriority: 1 });
    const result = computePriorityAllocation([a, b], 22);
    expect(result.find((r) => r.stationId === 'A')?.allocatedKw).toBeCloseTo(4.14, 9);
    expect(result.find((r) => r.stationId === 'B')?.allocatedKw).toBeCloseTo(17.86, 9);
  });

  it('keeps a station minimum above its cap', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      minPowerKw: 5,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    expect(computeEqualShareAllocation([a], 22)[0]?.allocatedKw).toBe(5);
  });
});

describe('siteEvseLimits', () => {
  const rate = { rateUnit: 'A' as const, voltageV: 230, phases: 3 };
  const capped = (id: string, overrides: Partial<StationPowerInfo> = {}): StationPowerInfo =>
    makeStation({
      id,
      stationId: id.toUpperCase(),
      circuitVoltageV: 230,
      circuitPhases: 3,
      sessions: [
        makeSession({ sessionId: `${id}-1`, tariffMaxCurrentA: 6 }),
        makeSession({ sessionId: `${id}-2`, evseNumber: 2 }),
      ],
      ...overrides,
    });
  const alloc = (stationDbId: string, allocatedKw: number): AllocationResult => ({
    stationId: stationDbId.toUpperCase(),
    stationDbId,
    allocatedKw,
    currentDrawKw: 0,
  });

  it('splits the allocation of each online station limited per EVSE', () => {
    const limits = siteEvseLimits(
      [capped('a'), capped('b', { isOnline: false }), makeStation({ id: 'c', stationId: 'C' })],
      [alloc('a', 22.08), alloc('b', 22.08), alloc('c', 11)],
      new Map([
        ['a', rate],
        ['b', rate],
        ['c', rate],
      ]),
      'equal_share',
    );
    expect([...limits.keys()]).toEqual(['a']);
    expect(limits.get('a')?.map((l) => [l.sessionId, l.limitA, l.reason])).toEqual([
      ['a-1', 6, 'tariff_limit'],
      ['a-2', 26, 'station_share'],
    ]);
  });

  it('skips a station without an allocation or that refused EVSE limits', () => {
    const limits = siteEvseLimits(
      [capped('a'), capped('b', { evseLimitsRefusedAt: new Date() })],
      [alloc('b', 22.08)],
      new Map([['b', rate]]),
      'priority_based',
    );
    expect(limits.size).toBe(0);
  });
});

describe('computeEqualShareAllocation', () => {
  it('returns empty array for empty stations', () => {
    const result = computeEqualShareAllocation([], 100);

    expect(result).toEqual([]);
  });

  it('gives single station the full allocation', () => {
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })];

    const result = computeEqualShareAllocation(stations, 80);

    expect(result).toHaveLength(1);
    expect(result[0]?.allocatedKw).toBe(80);
    expect(result[0]?.stationId).toBe('CS-001');
  });

  it('splits equally between two stations', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 80);

    expect(result).toHaveLength(2);
    const totalAllocated = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    expect(totalAllocated).toBe(80);
    expect(result[0]?.allocatedKw).toBe(40);
    expect(result[1]?.allocatedKw).toBe(40);
  });

  it('caps station at maxPowerKw and redistributes surplus', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 20 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    // Equal share = 50 each. CS-001 capped at 20, surplus 30 goes to CS-002
    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    expect(s1?.allocatedKw).toBe(20);
    expect(s2?.allocatedKw).toBe(80);
  });

  it('excludes offline station', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', isOnline: false }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-002');
    expect(result[0]?.allocatedKw).toBe(100);
  });

  it('excludes station without active session', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 60);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-002');
    expect(result[0]?.allocatedKw).toBe(60);
  });

  it('gives 0 when no power is available, so the station stops instead of keeping its old limit', () => {
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 })];

    const result = computeEqualShareAllocation(stations, 0);

    expect(result.map((r) => r.allocatedKw)).toEqual([0]);
  });

  it('falls back to share as cap when maxPowerKw is zero', () => {
    // maxPowerKw === 0 means cap = share, so every station is capped at its share
    // and allocated exactly the share without redistribution.
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 0 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 0 }),
    ];

    const result = computeEqualShareAllocation(stations, 40);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(20);
    expect(result[1]?.allocatedKw).toBe(20);
  });

  it('redistributes across three rounds until all stations are capped', () => {
    // available 100 / 3 = 33.33. s1(10) caps, surplus carried. Next round 90/2=45,
    // s2(20) caps. Final round s3 gets the rest, bounded by its own 100 cap.
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 10 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 20 }),
      makeStation({ id: 's3', stationId: 'CS-003', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    const s3 = result.find((r) => r.stationId === 'CS-003');
    expect(s1?.allocatedKw).toBe(10);
    expect(s2?.allocatedKw).toBe(20);
    expect(s3?.allocatedKw).toBe(70);
  });

  it('carries currentDrawKw into the allocation result', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100, currentDrawKw: 12.5 }),
    ];

    const result = computeEqualShareAllocation(stations, 50);

    expect(result[0]?.currentDrawKw).toBe(12.5);
    expect(result[0]?.stationDbId).toBe('s1');
  });
});

describe('computePriorityAllocation', () => {
  it('returns empty array for empty stations', () => {
    const result = computePriorityAllocation([], 100);

    expect(result).toEqual([]);
  });

  it('gives higher priority stations power first', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 50 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, maxPowerKw: 50 }),
    ];

    const result = computePriorityAllocation(stations, 60);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Priority 10 gets full 50 (capped at max), priority 1 gets remaining 10
    expect(s1?.allocatedKw).toBe(50);
    expect(s2?.allocatedKw).toBe(10);
  });

  it('splits equally within same priority group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 80);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(40);
    expect(result[1]?.allocatedKw).toBe(40);
  });

  it('gives lower priority group the remaining power', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 30 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    const s3 = result.find((r) => r.stationId === 'CS-003');
    // Priority 10: gets 30 (capped at max). Remaining: 70
    // Priority 5: gets 70 (under 100 cap). Remaining: 0
    // Priority 1: no remaining power, limit 0 (it would keep an old, higher limit)
    expect(s1?.allocatedKw).toBe(30);
    expect(s2?.allocatedKw).toBe(70);
    expect(s3?.allocatedKw).toBe(0);
  });

  it('caps stations at maxPowerKw within priority group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 20 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Equal share = 50 each. CS-001 caps at 20, leaving 80 for CS-002 which is under its cap.
    expect(s1?.allocatedKw).toBe(20);
    expect(s2?.allocatedKw).toBe(80);
  });

  it('filters out offline and inactive stations', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, isOnline: false }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, hasActiveSession: false }),
      makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-003');
    expect(result[0]?.allocatedKw).toBe(100);
  });

  it('breaks ties within a group by earliest departure time first', () => {
    // Same priority. Equal share is enough for both, so both allocate; the sort
    // determines insertion order (earlier departure first).
    const early = new Date('2026-06-04T08:00:00Z');
    const late = new Date('2026-06-04T18:00:00Z');
    const stations = [
      makeStation({
        id: 's1',
        stationId: 'CS-LATE',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: late,
      }),
      makeStation({
        id: 's2',
        stationId: 'CS-EARLY',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: early,
      }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-EARLY');
    expect(result[1]?.stationId).toBe('CS-LATE');
    expect(result[0]?.allocatedKw).toBe(20);
    expect(result[1]?.allocatedKw).toBe(20);
  });

  it('orders a station with a departure time ahead of one without', () => {
    const dep = new Date('2026-06-04T08:00:00Z');
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-NODEP', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({
        id: 's2',
        stationId: 'CS-DEP',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: dep,
      }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-DEP');
    expect(result[1]?.stationId).toBe('CS-NODEP');
  });

  it('keeps order stable when neither station has a departure time', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-A', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-B', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result.map((r) => r.stationId)).toEqual(['CS-A', 'CS-B']);
  });

  it('ranks the first station first when only the first has a departure time', () => {
    // Exercises the `if (a.departureTime != null) return -1` branch where b has none.
    const dep = new Date('2026-06-04T08:00:00Z');
    const stations = [
      makeStation({
        id: 's1',
        stationId: 'CS-A',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: dep,
      }),
      makeStation({ id: 's2', stationId: 'CS-B', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-A');
  });

  it('ranks the second station first when only the second has a departure time', () => {
    // Exercises the `if (b.departureTime != null) return 1` branch where a has none.
    const dep = new Date('2026-06-04T08:00:00Z');
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-A', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({
        id: 's2',
        stationId: 'CS-B',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: dep,
      }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-B');
  });

  it('stops allocating once power is exhausted across priority groups', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Priority 10 takes all 100 (under cap). Priority 1 group sees remaining <= 0 and breaks.
    expect(s1?.allocatedKw).toBe(100);
    expect(s2?.allocatedKw).toBe(0);
  });

  it('falls back to share cap when maxPowerKw is zero within a group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 0 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 0 }),
    ];

    const result = computePriorityAllocation(stations, 60);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(30);
    expect(result[1]?.allocatedKw).toBe(30);
  });
});

describe('computeHierarchicalAllocation', () => {
  function circuitNode(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'circuit',
      id: 'c1',
      name: 'Circuit 1',
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  function panelNode(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'panel',
      id: 'p1',
      name: 'Panel 1',
      maxContinuousKw: 200,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 200,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  it('allocates within a single circuit under a panel (equal_share)', () => {
    const circuit = circuitNode({
      maxContinuousKw: 80,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 200, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result).toHaveLength(2);
    const total = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    // Circuit available = 80 - 0 unmanaged = 80, split equally = 40 each.
    expect(total).toBe(80);
    expect(result.every((r) => r.allocatedKw === 40)).toBe(true);
  });

  it('holds a dual-port pedestal to its one shared circuit, not the sum of its ports', () => {
    // Two 32 A ports at 208 V (6.66 kW each) on one 2-pole 40 A circuit of a
    // 208Y/120 V panel: 32 A continuous for the station (NEC 625.42, ChargePoint
    // CT4000 Power Share), which the station shares between its ports.
    const maxPowerKw = stationMaxPowerKw([
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '6.66' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: '6.66' },
    ]).get('sta_1');
    expect(maxPowerKw).toBeCloseTo(13.32, 2);
    const circuitKw = computeMaxContinuousKw(40, 120, 2);
    const circuit = circuitNode({
      maxContinuousKw: circuitKw,
      voltageV: 120,
      phases: 2,
      breakerRatingAmps: 40,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-3054', maxPowerKw: maxPowerKw ?? 0 })],
    });
    const panel = panelNode({
      maxContinuousKw: computeMaxContinuousKw(225, 120, 3),
      voltageV: 120,
      phases: 3,
      breakerRatingAmps: 225,
      children: [circuit],
    });

    const [only] = computeHierarchicalAllocation([panel], 'equal_share');

    expect(only?.allocatedKw).toBeCloseTo(circuitKw, 3);
    // 32 A at 208 V.
    expect(((only?.allocatedKw ?? 0) * 1000) / (120 * Math.sqrt(3))).toBeCloseTo(32, 1);
  });

  it('subtracts circuit unmanaged load from available power', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      unmanagedLoadKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 500, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    // available = 100 - 30 = 70
    expect(result[0]?.allocatedKw).toBe(70);
  });

  it('scales down circuit allocations when panel capacity is exceeded', () => {
    const circuitA = circuitNode({
      id: 'cA',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const circuitB = circuitNode({
      id: 'cB',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 })],
    });
    // Child demand = 100 + 100 = 200, panel available = 120 -> scale 0.6
    const panel = panelNode({ maxContinuousKw: 120, children: [circuitA, circuitB] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    expect(s1?.allocatedKw).toBeCloseTo(60, 6);
    expect(s2?.allocatedKw).toBeCloseTo(60, 6);
  });

  it('applies panel safety margin and unmanaged load to available capacity', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    // panelAvailable = 100 - 20 safety - 10 unmanaged = 70. Child demand = 100 -> scale 0.7
    const panel = panelNode({
      maxContinuousKw: 100,
      safetyMarginKw: 20,
      unmanagedLoadKw: 10,
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(70, 6);
  });

  it('recurses into sub-panels and enforces parent capacity', () => {
    const childCircuit = circuitNode({
      id: 'cc',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 100, children: [childCircuit] });
    // parent available 50 < child demand 100 -> scale 0.5
    const rootPanel = panelNode({ id: 'root', maxContinuousKw: 50, children: [subPanel] });

    const result = computeHierarchicalAllocation([rootPanel], 'priority_based');

    expect(result[0]?.allocatedKw).toBeCloseTo(50, 6);
  });

  it('does not scale when demand is within panel capacity', () => {
    const circuit = circuitNode({
      maxContinuousKw: 50,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 500, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(50);
  });

  it('enforces per-phase limits on three-phase panels', () => {
    // Three-phase panel: perPhaseCapacityKw provided. A circuit on L1 only draws
    // 100 kW allocated, perPhaseLimit forces it down.
    const circuit = circuitNode({
      id: 'cL1',
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    // perPhaseCapacityKw = 30 -> perPhaseLimit = 30 - 0 - 0 = 30. Circuit allocates 100 on L1.
    // phaseScale = 30/100 = 0.3, so the station scales to 30.
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(30, 6);
  });

  it('counts a station split per phase on its own phases (owner decision 3)', () => {
    // One three-phase circuit, one station limited per EVSE with two
    // single-phase cars on L1. Split per phase its 40 kW all load L1, so the
    // 30 kW per-phase limit cuts it to 30; an even spread (13.3 kW a phase)
    // would let it keep 40 kW and overload L1.
    const sessions = [1, 2].map((n) => ({
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      evseNumber: n,
      unitId: null,
      kind: 'ac' as const,
      ratingKw: 7.4,
      ratingA: 32,
      tariffId: null,
      tariffMaxCurrentA: null,
      phases: 'L1',
      startedAt: new Date('2026-06-04T10:00:00Z'),
    }));
    const split = makeStation({
      id: 's1',
      stationId: 'CS-001',
      maxPowerKw: 40,
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions,
    });
    const build = (station: StationPowerInfo): HierarchyNode =>
      panelNode({
        maxContinuousKw: 1000,
        phases: 3,
        perPhaseCapacityKw: 30,
        phaseLoad: { L1: 0, L2: 0, L3: 0 },
        children: [
          circuitNode({
            id: 'c3',
            maxContinuousKw: 100,
            phaseConnections: 'L1L2L3',
            stations: [station],
          }),
        ],
      });
    expect(
      computeHierarchicalAllocation([build(split)], 'equal_share')[0]?.allocatedKw,
    ).toBeCloseTo(30, 6);
    // Alone on a 30 kW circuit, both cars on L1 hold the station to a third of it.
    const small = panelNode({
      maxContinuousKw: 1000,
      children: [
        circuitNode({
          id: 'c3',
          maxContinuousKw: 30,
          phaseConnections: 'L1L2L3',
          stations: [split],
        }),
      ],
    });
    const [capped] = computeHierarchicalAllocation([small], 'equal_share');
    expect(capped?.allocatedKw).toBeCloseTo(10, 6);
    expect(capped?.limitedBy).toBe('circuit_limit');
    // Next to another station on its circuit it is not split, so its W limit
    // counts by the W rule: in full on L1, where its cars charge (a session that
    // starts before the next cycle is held by the station limit only; property
    // test counterexample 5). Both stations fit the 30 kW of L1.
    const shared = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [
        circuitNode({
          id: 'c3',
          maxContinuousKw: 100,
          phaseConnections: 'L1L2L3',
          stations: [split, makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 10 })],
        }),
      ],
    });
    const sharedResults = computeHierarchicalAllocation([shared], 'equal_share');
    const s1 = sharedResults.find((a) => a.stationDbId === 's1')?.allocatedKw ?? 0;
    const s2 = sharedResults.find((a) => a.stationDbId === 's2')?.allocatedKw ?? 0;
    expect(s1).toBeGreaterThan(0);
    expect(s1 + s2 / 3).toBeLessThanOrEqual(30 + 1e-6);
    expect(s1).toBeLessThan(40);
    const even = makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 40 });
    expect(computeHierarchicalAllocation([build(even)], 'equal_share')[0]?.allocatedKw).toBeCloseTo(
      40,
      6,
    );
  });

  it('recurses through a sub-panel when enforcing three-phase per-phase limits', () => {
    // Root is three-phase with a per-phase cap. Its child is a SUB-PANEL (not a
    // circuit), whose own child circuit is on L1 only and over the per-phase
    // limit. This forces both computePhaseAllocations and scaleCircuitsOnPhase to
    // recurse into the sub-panel branch.
    const subCircuit = circuitNode({
      id: 'subC',
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({
      id: 'sub',
      maxContinuousKw: 1000,
      phases: 3,
      children: [subCircuit],
    });
    // Root per-phase limit = 25. The sub-panel circuit allocates 100 on L1.
    // phaseScale = 25/100 = 0.25 -> station scales to 25.
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 25,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(25, 6);
  });

  it('counts unmanaged loads on circuits against the panel', () => {
    // Circuit A: 40 kW breaker with a 30 kW unmanaged load -> its station gets 10.
    // Circuit B: 40 kW, its station gets 40. Panel 50 kW carries 30 + 10 + 40 = 80
    // without the fix. The stations may only use 50 - 30 = 20 of it.
    const circuitA = circuitNode({
      id: 'cA',
      maxContinuousKw: 40,
      unmanagedLoadKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const circuitB = circuitNode({
      id: 'cB',
      maxContinuousKw: 40,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 50, children: [circuitA, circuitB] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    const total = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    expect(total).toBeCloseTo(20, 6);
  });

  it('counts the unmanaged loads of a sub-panel against its parent', () => {
    const circuit = circuitNode({
      id: 'cc',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({
      id: 'sub',
      maxContinuousKw: 100,
      unmanagedLoadKw: 30,
      children: [circuit],
    });
    // Root 80 kW: 30 kW of it is the sub-panel's unmanaged load -> 50 for the station.
    const root = panelNode({ id: 'root', maxContinuousKw: 80, children: [subPanel] });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(50, 6);
  });

  it('never allocates a negative limit when fixed loads exceed the panel', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 50,
      safetyMarginKw: 10,
      unmanagedLoadKw: 60,
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(0);
  });

  it('never allocates a negative limit on an overloaded phase', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      unmanagedLoadKw: 120,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(0);
  });

  it('cuts a circuit on two overloaded phases once, not once per phase', () => {
    // L1L2 circuit allocated 40: a two-phase (line to line) load puts
    // 40 / sqrt(3) = 23.1 on each phase. Per-phase limit 10: one cut to
    // 10 x sqrt(3) = 17.3 brings both phases to 10. The stale per-phase total
    // cut it again.
    const circuit = circuitNode({
      maxContinuousKw: 40,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 10,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(10 * Math.sqrt(3), 6);
  });

  it('counts a two-phase circuit as P / sqrt(3) per phase, not P / 2', () => {
    // 30 kW on L1L2 is 17.3 per phase. A per-phase limit of 16 must cut it
    // (P / 2 = 15 would have let it through).
    const circuit = circuitNode({
      maxContinuousKw: 30,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 16,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(16 * Math.sqrt(3), 6);
  });

  it('counts a single-phase sub-panel below a three-phase panel on every phase', () => {
    // The sub-panel's 30 kW could be on any phase: each phase limit (20) must
    // hold all of it, so the station is cut to 20, not left at 30 on L1 only.
    const subCircuit = circuitNode({
      id: 'subC',
      maxContinuousKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 1000, children: [subCircuit] });
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(20, 6);
  });

  it('counts the fixed load of a single-phase sub-panel on every phase', () => {
    // 15 kW unmanaged on the single-phase sub-panel leaves 20 - 15 = 5 on each
    // phase for the three-phase circuit's station: 5 x 3 = 15 kW.
    const circuit3 = circuitNode({
      id: 'c3',
      maxContinuousKw: 100,
      phaseConnections: 'L1L2L3',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 100, unmanagedLoadKw: 15 });
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit3, subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('gives no allocation to a station with a reservation (an unconfirmed limit)', () => {
    const circuit = circuitNode({
      maxContinuousKw: 40,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 100, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s2', 25]]));

    expect(result).toHaveLength(1);
    expect(result[0]?.stationDbId).toBe('s1');
    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('keeps the reservation of an offline station out of its circuit and panel', () => {
    const circuit = circuitNode({
      maxContinuousKw: 40,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100, isOnline: false }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 30, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s2', 15]]));

    // Circuit: 40 - 15 = 25. Panel: 30 - 15 = 15 for the online station.
    expect(result).toHaveLength(1);
    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('summarizes the site capacity and what is left for the stations', () => {
    const circuit = circuitNode({ maxContinuousKw: 40, unmanagedLoadKw: 5 });
    const panel = panelNode({
      maxContinuousKw: 100,
      safetyMarginKw: 10,
      unmanagedLoadKw: 20,
      children: [circuit],
    });

    expect(summarizeSiteCapacity([panel], new Map())).toEqual({
      siteLimitKw: 90,
      availableKw: 65,
      supplyCreditKw: 0,
    });
  });

  it('returns no allocations when a circuit has no active stations', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false })],
    });
    const panel = panelNode({ children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result).toEqual([]);
  });

  it('returns empty for an empty roots array', () => {
    const result = computeHierarchicalAllocation([], 'equal_share');

    expect(result).toEqual([]);
  });
});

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
        kind: 'ac',
        maxCurrentA: '32.0',
        phases: 3,
        maxPowerKw: null,
      },
      {
        stationId: 'sta_1',
        unitId: 'unt_2',
        kind: 'dc',
        maxCurrentA: null,
        phases: null,
        maxPowerKw: '50.00',
      },
    ]);
    const result = await getSitePowerStatus('site-units');
    const [one, two] = result.stations;
    expect(one?.usesUnits).toBe(true);
    expect(one?.unitBudgets).toEqual([
      { unitId: 'unt_1', kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
      { unitId: 'unt_2', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 50 },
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
        evseLimitsRefusedAt: null,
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
    expect(station?.evseLimitsRefusedAt).toBeNull();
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
      // Two AC sessions and no reported phase rotation: the measured L1 may be
      // any phase of the circuit, so it counts on every phase.
      phases: null,
      startedAt: new Date('2026-06-04T10:00:00Z'),
      drawKw: null,
      drawA: null,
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
    expect(stations[0]?.evseLimitsRefusedAt).toBeNull();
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

describe('prepareAllocationSend station limit split per phase', () => {
  it('sends three times the highest phase share so that phase keeps its share', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    const rates = new Map([['s1', { rateUnit: 'A' as const, voltageV: 230, phases: 3 }]]);
    const send = prepareAllocationSend(
      [
        {
          stationId: 'CS-001',
          stationDbId: 's1',
          allocatedKw: 11,
          currentDrawKw: 0,
          phaseWeights: { L1: 0.5, L2: 0.5, L3: 0 },
        },
      ],
      now,
      rates,
    );
    const [command] = [...send.stationCuts, ...send.stationRaises];
    const period = (
      command?.payload['chargingProfile'] as {
        chargingSchedule: { chargingSchedulePeriod: { limit: number }[] }[];
      }
    ).chargingSchedule[0]?.chargingSchedulePeriod[0];
    // 5.5 kW on each of L1 and L2: 23.9 A per phase, not the 15.9 A of an even spread.
    expect(period?.limit).toBe(23.9);
    expect(command?.kw).toBe(11);
  });

  it('orders by the enforced limit: an even split moving to two phases is a raise (review 4)', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    // The station holds 30 kW spread evenly (10 kW a phase). The same 30 kW on
    // L1 and L2 only enforces 15 kW a phase, 45 kW in the station limit's terms.
    const send = prepareAllocationSend(
      [
        {
          stationId: 'CS-001',
          stationDbId: 's1',
          allocatedKw: 30,
          currentDrawKw: 0,
          phaseWeights: { L1: 0.5, L2: 0.5, L3: 0 },
        },
      ],
      now,
      new Map(),
      new Map([['s1', 30]]),
    );
    expect(send.stationCuts).toHaveLength(0);
    expect(send.stationRaises).toHaveLength(1);
    const [raise] = send.stationRaises;
    expect(raise != null ? limitSendCommand(raise).kw : null).toBeCloseTo(45, 6);
    // The even spread back is a cut of the enforced 45 kW.
    const back = prepareAllocationSend(
      [{ stationId: 'CS-001', stationDbId: 's1', allocatedKw: 30, currentDrawKw: 0 }],
      now,
      new Map(),
      new Map([['s1', 45]]),
    );
    expect(back.stationCuts).toHaveLength(1);
    expect(back.stationRaises).toHaveLength(0);
  });

  it('records the stack level 1 limit each station is sent (third review 1)', () => {
    const now = new Date('2026-06-04T10:00:00Z');
    const rates = new Map([['s1', { rateUnit: 'A' as const, voltageV: 230, phases: 3 }]]);
    const allocations = [
      { stationId: 'CS-001', stationDbId: 's1', allocatedKw: 11, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 's2', allocatedKw: 4, currentDrawKw: 0 },
    ];
    const credit = new Map([['s2', { baseKw: 3, validTo: new Date('2026-06-04T10:01:00Z') }]]);
    const send = prepareAllocationSend(allocations, now, rates, new Map(), { credit });
    // The state model's view of each command: a station limit at its kW, the
    // credit profile with its end, and the credit station's stack level 1 base.
    const commands = [...send.stationCuts, ...send.stationRaises].map(limitSendCommand);
    expect(commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stationDbId: 's1', target: 'station', kw: 11 }),
        expect.objectContaining({ stationDbId: 's2', target: 'station', kw: 3 }),
        expect.objectContaining({
          stationDbId: 's2',
          target: 'credit',
          kw: 4,
          validTo: '2026-06-04T10:01:00.000Z',
        }),
      ]),
    );
    expect(commands).toHaveLength(3);
  });
});

describe('buildLoadManagementProfile', () => {
  it('sends a ChargingStationMaxProfile on EVSE 0, never ChargingStationExternalConstraints', () => {
    const now = new Date('2026-10-13T12:00:30.500Z');
    const payload = buildLoadManagementProfile(22000, now) as {
      evseId: number;
      chargingProfile: Record<string, unknown> & {
        chargingSchedule: Array<Record<string, unknown>>;
      };
    };

    expect(payload.evseId).toBe(0);
    const profile = payload.chargingProfile;
    // OCPP 2.1 K01.FR.22: the CSMS SHALL NOT send ChargingStationExternalConstraints.
    expect(profile['chargingProfilePurpose']).toBe('ChargingStationMaxProfile');
    expect(profile['id']).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(profile['stackLevel']).toBe(1);
    expect(profile['chargingProfileKind']).toBe('Absolute');
    // K01.FR.40: an Absolute profile carries a startSchedule, here a minute back.
    expect(profile.chargingSchedule[0]?.['startSchedule']).toBe('2026-10-13T11:59:30.000Z');
    expect(profile.chargingSchedule[0]?.['chargingRateUnit']).toBe('W');
    expect(profile.chargingSchedule[0]?.['chargingSchedulePeriod']).toEqual([
      { startPeriod: 0, limit: 22000 },
    ]);
  });
});

describe('dispatchAllocations', () => {
  it('dispatches a charging profile per station and broadcasts the update', async () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 22.5, currentDrawKw: 10 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 7.4, currentDrawKw: 3 },
    ];
    const log = makeLogger();

    await expect(dispatchAllocations('site-1', allocations, log)).resolves.toBe(true);

    const ocppPublishes = pubsubState.publish.mock.calls.filter((c) => c[0] === 'ocpp_commands');
    expect(ocppPublishes).toHaveLength(2);
    const payloads = ocppPublishes.map((c) => JSON.parse(c[1]));
    const p1 = payloads.find((p) => p.stationId === 'CS-001');
    const p2 = payloads.find((p) => p.stationId === 'CS-002');
    expect(p1.action).toBe('SetChargingProfile');
    expect(p1.payload.chargingProfile.chargingProfilePurpose).toBe('ChargingStationMaxProfile');
    // 22.5 kW -> 22500 W
    expect(p1.payload.chargingProfile.chargingSchedule[0].chargingSchedulePeriod[0].limit).toBe(
      22500,
    );
    expect(p2.payload.chargingProfile.chargingSchedule[0].chargingSchedulePeriod[0].limit).toBe(
      7400,
    );

    const broadcasts = pubsubState.publish.mock.calls.filter((c) => c[0] === 'csms_events');
    expect(broadcasts).toHaveLength(1);
    expect(JSON.parse(broadcasts[0]?.[1] as string)).toEqual({
      eventType: 'load.updated',
      siteId: 'site-1',
      stationId: null,
      sessionId: null,
    });
  });

  it('logs a failed publish, still broadcasts, and reports the failure', async () => {
    const log = makeLogger();
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') {
        throw new Error('redis down');
      }
    });

    const result = await dispatchAllocations(
      'site-1',
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 10, currentDrawKw: 0 }],
      log,
    );

    expect(result).toBe(false);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-001' }),
      'Failed to dispatch SetChargingProfile',
    );
    const broadcasts = pubsubState.publish.mock.calls.filter((c) => c[0] === 'csms_events');
    expect(broadcasts).toHaveLength(1);
  });

  it('swallows a failing csms_events broadcast (best-effort SSE)', async () => {
    const log = makeLogger();
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'csms_events') {
        throw new Error('sse down');
      }
    });

    await expect(dispatchAllocations('site-1', [], log)).resolves.toBe(true);
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe('a raise whose publish failed (review 15)', () => {
  it('is counted at the higher of what it sent and what it held: the publish may have arrived', async () => {
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') throw new Error('redis reset');
    });
    const send = prepareAllocationSend(
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 30, currentDrawKw: 0 }],
      new Date(),
      new Map(),
      new Map([['sta_1', 20]]),
    );
    expect(send.stationRaises).toHaveLength(1);
    const outcome = await dispatchAllocationSend('site-1', send, makeLogger(), {
      beforeRaises: () => Promise.resolve(true),
    });
    expect(outcome.sent).toBe(false);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ stationDbId: 'sta_1', target: 'station', kind: 'timeout' }),
    ]);
  });
});

describe('clearLoadManagementProfiles', () => {
  it('clears the load management profile and its credit profile by id, once per station', async () => {
    const log = makeLogger();

    await expect(clearLoadManagementProfiles(['CS-001', 'CS-001', 'CS-002'], log)).resolves.toBe(
      true,
    );

    const clears = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map(
        (c) => JSON.parse(c[1]) as { stationId: string; payload: { chargingProfileId: number } },
      );
    expect(clears.map((c) => `${c.stationId}:${String(c.payload.chargingProfileId)}`)).toEqual([
      `CS-001:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
      `CS-001:${String(LOAD_MANAGEMENT_PROFILE_ID + 1)}`,
      `CS-002:${String(LOAD_MANAGEMENT_PROFILE_ID)}`,
      `CS-002:${String(LOAD_MANAGEMENT_PROFILE_ID + 1)}`,
    ]);
    expect(clears[0]).toMatchObject({ stationId: 'CS-001', action: 'ClearChargingProfile' });
  });
});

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

  // Idle unless `charging`: a charging station no limit bounds is sent nothing (I10).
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
          state: 'clearing',
          pendingClears: [expect.any(String) as unknown as string],
          pendingClearIds: [LOAD_MANAGEMENT_PROFILE_ID + 1],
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

  it('sends a charging station no limit bounds nothing, records it held, and claims its alert (I10)', async () => {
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

    expect(ocppPublishes()).toEqual([]);
    expect(heldState.record).toHaveBeenCalledWith(
      expect.anything(),
      ['sta_1'],
      ['sta_1'],
      expect.any(Date),
    );
    expect(heldState.claim).toHaveBeenCalledWith(
      expect.anything(),
      'site-1',
      expect.any(Date),
      expect.any(Date),
    );
    const [, , before, now] = heldState.claim.mock.calls[0] as [unknown, string, Date, Date];
    expect(now.getTime() - before.getTime()).toBe(30 * 60_000);
  });

  it('keeps the held time of a station that goes offline, neither held nor released (I10)', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: null,
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, isOnline: false }], { charging: true });

    await runLoadManagementCycle(makeLogger(), 'site-1');

    expect(heldState.record).toHaveBeenCalledWith(expect.anything(), [], [], expect.any(Date));
  });

  it('sends an idle station no limit bounds its limit and records nothing held (I10)', async () => {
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
    expect(heldState.record).toHaveBeenCalledWith(
      expect.anything(),
      ['sta_1'],
      [],
      expect.any(Date),
    );
    expect(heldState.claim).not.toHaveBeenCalled();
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
    oneCircuitSite([station1]);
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
      ] as Array<{ credit?: { limit: { pendingClears?: string[] } } }>
    )[0]?.credit;
    expect(claimedCredit?.limit.pendingClears).toEqual([clear?.commandId]);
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

  it('sends a station that takes no stack level 2 no credit profile or clear and stores no unknown credit (review M2)', async () => {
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

    const levels = ocppPublishes().map(
      (c) => (c.payload.chargingProfile as unknown as { stackLevel: number }).stackLevel,
    );
    expect(levels).toEqual([1]);
    const stored = dbState.outcome.stored.at(-1) as Array<Record<string, unknown>> | undefined;
    expect(stored?.find((e) => e['stationDbId'] === 'sta_1')).not.toHaveProperty('credit');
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
    oneCircuitSite([station1]);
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
            limit: acceptedLimit(100),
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
    oneCircuitSite([{ ...station1, loadBalancingMode: 'evse', evseLimitsRefusedAt: null }]);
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
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement');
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
            limit: acceptedLimit(100),
          },
        ],
        appliedAt: null,
      },
    ]);
    oneCircuitSite([{ ...station1, loadBalancingMode: 'evse', evseLimitsRefusedAt: null }]);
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
      ['station', 'evse', null, null, 'tariff_limit'],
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
      limit: acceptedLimit(kw),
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
    // The unanswered cut is lost at the 30 kW the station may still hold; the
    // held raise left the other record as it was.
    expect(stored.find((e) => e['stationDbId'] === 'sta_1')).toMatchObject({
      limit: { state: 'lost', mightKw: 30 },
    });
    expect(stored.find((e) => e['stationDbId'] === 'sta_2')).toMatchObject({
      limit: acceptedLimit(10),
    });
    expect(dbState.outcome.notSent.map((n) => n.stationDbId)).toEqual(['sta_2']);

    // The next cycle, CS-001 still silent: it counts at the 30 kW it may hold,
    // so CS-002 is given no more than its 10 kW.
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
              limit: acceptedLimit(30),
            },
            {
              stationId: 'CS-002',
              stationDbId: 'sta_2',
              allocatedKw: 10,
              limit: acceptedLimit(10),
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
            limit: acceptedLimit(11),
          },
          {
            stationId: 'CS-002',
            stationDbId: 'sta_2',
            allocatedKw: 30,
            limit: acceptedLimit(30),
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
    // The lost cut reserves the 30 kW profile, not the 100 kW station maximum.
    const stations = [
      makeStation({ id: 'sta_2', stationId: 'CS-002', maxPowerKw: 100, isOnline: true }),
    ];
    expect(limitReservations(stations, stored, { nowMs: Date.now() }).get('sta_2')).toBe(30);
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
    oneCircuitSite([station1]);
    pubsubState.publish.mockImplementation(async (channel: string) => {
      if (channel === 'ocpp_commands') throw new Error('redis down');
    });

    await runLoadManagementCycle(makeLogger(), 'site-fail');

    const last = dbState.updateCalls[dbState.updateCalls.length - 1];
    expect(last?.values['appliedAt']).toBeNull();
    // The cut never reached the station: it is a lost send, at its maximum
    // (no limit was known before).
    expect(last?.values['appliedAllocations']).toEqual([
      // Not published: lost at what it held before (nothing known: unlimited),
      // and the clear back to unknown with no backoff, so the next cycle sends it.
      {
        ...applied40Sent[0],
        limit: { ...applied40Sent[0]?.limit, state: 'lost' },
        credit: { ...applied40Sent[0]?.credit, limit: { state: 'unknown', mightKw: null } },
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
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, limit: acceptedLimit(20) },
          { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 20, limit: acceptedLimit(20) },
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
    oneCircuitSite([station1]);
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
    function creditSite(credit: Record<string, unknown>, appliedAt: Date | null): void {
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
              limit: acceptedLimit(40),
              credit: { limit: credit, until: '9999-12-31T23:59:59.000Z' },
            },
          ],
          appliedAt,
        },
      ]);
      oneCircuitSite([station1]);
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
      creditSite(
        { state: 'clearing', pendingClears: ['k1'], pendingClearIds: [1000000001], mightKw: null },
        new Date(Date.now() - 1_000),
      );

      await runLoadManagementCycle(makeLogger(), 'site-credit');

      expect(ocppPublishes()).toHaveLength(0);
    });

    it('counts a clear with no answer after the wait as refused and backs off', async () => {
      creditSite(
        { state: 'clearing', pendingClears: ['k1'], pendingClearIds: [1000000001], mightKw: null },
        new Date(Date.now() - LOAD_MANAGEMENT_CUT_CONFIRM_MS - 1_000),
      );

      await runLoadManagementCycle(makeLogger(), 'site-credit');

      expect(clears()).toHaveLength(0);
      expect(storedCredit()).toMatchObject({ state: 'unknown', refusals: 1 });
    });

    const failed = { state: 'unknown', commandId: 'k1', mightKw: null, refusals: 1 };

    it('sends no clear while the backoff runs', async () => {
      creditSite({ ...failed, retryAfterMs: Date.now() + 20_000 }, null);
      await runLoadManagementCycle(makeLogger(), 'site-credit');
      expect(clears()).toHaveLength(0);
    });

    it('sends the clear again once the backoff passed', async () => {
      creditSite({ ...failed, retryAfterMs: Date.now() - 1 }, null);
      await runLoadManagementCycle(makeLogger(), 'site-credit');
      expect(clears()).toHaveLength(1);
      expect(storedCredit()).toMatchObject({ state: 'clearing', refusals: 1 });
    });
  });

  it('treats a station with an unconfirmed limit as a fixed load and retries in the other unit', async () => {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-pending',
        strategy: 'equal_share',
        appliedAllocations: [
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, limit: acceptedLimit(20) },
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
      { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '11' },
    ]);
    // CS-002 is idle: a refused station is retried only without a session (I10).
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
    // CS-002 rejected W: it is sent its reservation in A (11000 / 240 = 45.8 A).
    const retry = byStation.get('CS-002')?.chargingSchedule[0];
    expect(retry?.chargingRateUnit).toBe('A');
    expect(retry?.chargingSchedulePeriod[0]?.limit).toBe(45.8);
    // The raise of CS-001 is recorded by the second claim; the claim of the
    // cuts records the retry of the refused station.
    const claim = dbState.updateCalls.find((c) => c.table === 'siteLoadManagement');
    expect(claim?.values['appliedAllocations']).toEqual([
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 29,
        limit: acceptedLimit(20),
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
          // The kW allocated (the 45.8 A sent is 10.992 kW, below it).
          sentKw: 11,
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
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 30, limit: acceptedLimit(30) },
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

describe('stationMaxPowerKw', () => {
  it('takes the highest connector of each EVSE and sums the EVSEs', () => {
    const result = stationMaxPowerKw([
      // EVSE 1: CCS 50 kW and CHAdeMO 25 kW cannot charge together -> 50
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '50' },
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '25' },
      // EVSE 2: 22 kW, one connector without a rating -> 22
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: '22' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: null },
    ]);

    expect(result.get('sta_1')).toBe(72);
  });

  it('reads a station with an EVSE of unknown power as unknown (0)', () => {
    const result = stationMaxPowerKw([
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '50' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: null },
    ]);

    expect(result.get('sta_1')).toBe(0);
  });
});

describe('stationConnectedKw', () => {
  const em4Rows = Array.from({ length: 16 }, (_, i) => ({
    evseDbId: `evse_${String(i + 1)}`,
    unitId: `unit_${String(Math.floor(i / 2) + 1)}`,
    maxPowerKw: '22',
  }));
  const em4Budgets = Array.from({ length: 8 }, (_, i) => ({
    unitId: `unit_${String(i + 1)}`,
    kind: 'ac' as const,
    maxCurrentA: 32,
    phases: 3,
    maxPowerKw: null,
  }));

  it('counts every EVSE at its rating without unit budgets (issue 72)', () => {
    expect(stationConnectedKw(em4Rows, [], 230, 3)).toBe(352);
  });

  it('holds each unit to its budget (issue 72: eight 32 A three-phase boxes at 230 V)', () => {
    // Eight 32 A fuses at 80 percent continuous: 8 x 25.6 A x 3 x 230 V.
    expect(stationConnectedKw(em4Rows, em4Budgets, 230, 3)).toBeCloseTo(141.312, 6);
  });

  it('keeps a unit below its budget at its EVSE ratings', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '7.4' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '7.4' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBeCloseTo(14.8, 6);
  });

  it('counts EVSEs without a unit or in a unit without a budget at their rating', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e3', unitId: null, maxPowerKw: '11' },
      { evseDbId: 'e4', unitId: 'u2', maxPowerKw: '22' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 16, phases: 1, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBeCloseTo(3.68 * 0.8 + 11 + 22, 6);
  });

  it('takes a DC budget in kW and the highest connector of each EVSE', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '150' },
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '50' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '150' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'dc' as const, maxCurrentA: null, phases: null, maxPowerKw: 200 },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBe(160);
  });

  it('uses the line to line voltage for a single-phase unit on a two-conductor circuit', () => {
    const rows = [{ evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' }];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 1, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 2)).toBeCloseTo(
      (32 * 0.8 * 230 * Math.sqrt(3)) / 1000,
      6,
    );
  });

  it('leaves an AC budget out without a circuit voltage', () => {
    expect(stationConnectedKw(em4Rows, em4Budgets, undefined, 3)).toBe(352);
  });

  it('keeps a station with an unrated EVSE at 0', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: null },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBe(0);
  });
});

describe('load management profile id (K01.FR.80)', () => {
  it('stays above the station MaxExternalConstraintsId', () => {
    expect(loadManagementProfileId(null)).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(loadManagementProfileId('77')).toBe(LOAD_MANAGEMENT_PROFILE_ID);
    expect(loadManagementProfileId('2147400000')).toBe(2147400001);
    expect(loadManagementProfileId('not-a-number')).toBe(LOAD_MANAGEMENT_PROFILE_ID);
  });

  it('clears a station profile by its own id', async () => {
    setResult('stationConfigurations', [{ stationId: 'CS-001', value: '2147400000' }]);

    await clearLoadManagementProfiles(['CS-001'], makeLogger());

    const clear = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as { payload: { chargingProfileId: number } });
    expect(clear[0]?.payload.chargingProfileId).toBe(2147400001);
  });
});

describe('minimum charge rates', () => {
  it('stops the lowest priority sessions when the minimums do not fit (equal share)', () => {
    const result = computeEqualShareAllocation(
      [
        makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 8 }),
        makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, minPowerKw: 8 }),
        makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, minPowerKw: 8 }),
      ],
      20,
    );
    const kw = Object.fromEntries(result.map((r) => [r.stationId, r.allocatedKw]));
    // 3 x 8 > 20: CS-003 (lowest priority) stops, the others share 20.
    expect(kw).toEqual({ 'CS-001': 10, 'CS-002': 10, 'CS-003': 0 });
  });

  it('gives every session its minimum before a higher priority takes the rest', () => {
    const result = computePriorityAllocation(
      [
        makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 6 }),
        makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, minPowerKw: 6 }),
      ],
      30,
    );
    const kw = Object.fromEntries(result.map((r) => [r.stationId, r.allocatedKw]));
    expect(kw).toEqual({ 'CS-001': 24, 'CS-002': 6 });
  });

  it('cuts a panel above the minimums, then stops the lowest priority', () => {
    const circuit = (id: string, station: StationPowerInfo): HierarchyNode => ({
      type: 'circuit',
      id,
      name: id,
      maxContinuousKw: 50,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [station],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
    });
    const panel = (maxContinuousKw: number): HierarchyNode => ({
      ...circuit('p', makeStation({ id: 'x', stationId: 'X' })),
      type: 'panel',
      id: 'p1',
      maxContinuousKw,
      stations: [],
      children: [
        circuit(
          'cA',
          makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 6 }),
        ),
        circuit(
          'cB',
          makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, minPowerKw: 6 }),
        ),
      ],
    });

    // 15 kW: both keep 6 kW and share the 3 kW above it.
    const fits = computeHierarchicalAllocation([panel(15)], 'equal_share');
    expect(fits.map((r) => r.allocatedKw)).toEqual([7.5, 7.5]);

    // 10 kW: two minimums (12) do not fit, CS-002 stops and CS-001 gets all 10.
    const tight = Object.fromEntries(
      computeHierarchicalAllocation([panel(10)], 'equal_share').map((r) => [
        r.stationId,
        r.allocatedKw,
      ]),
    );
    expect(tight['CS-001']).toBeCloseTo(10, 9);
    expect(tight['CS-002']).toBe(0);
  });
});

describe('charging rate unit', () => {
  it('uses A whenever the station supports A, else W (unit rule 2026-11-24, second round)', () => {
    // A bounds every phase current, W only the total: A is preferred on every circuit.
    expect(chargingRateUnitFor(['A,W'])).toBe('A');
    expect(chargingRateUnitFor(['Current,Power'])).toBe('A');
    expect(chargingRateUnitFor(['A'])).toBe('A');
    expect(chargingRateUnitFor(['Current'])).toBe('A');
    // W only, or nothing reported: W.
    expect(chargingRateUnitFor(['W'])).toBe('W');
    expect(chargingRateUnitFor(['Power'])).toBe('W');
    expect(chargingRateUnitFor([])).toBe('W');
  });

  it('converts a W limit to the phase current of the circuit, rounded down', () => {
    expect(limitInUnit(6900, { rateUnit: 'A', voltageV: 230, phases: 3 })).toBe(10);
    expect(limitInUnit(6900, { rateUnit: 'A', voltageV: 230, phases: 1 })).toBe(30);
    expect(limitInUnit(6900, { rateUnit: 'W', voltageV: 230, phases: 1 })).toBe(6900);
  });
});

describe('charging rate unit on multi-phase circuits', () => {
  it('lists the units a station reports', () => {
    expect(supportedRateUnits(['Current,Power'])).toEqual(['A', 'W']);
    expect(supportedRateUnits(['W'])).toEqual(['W']);
    expect(supportedRateUnits([])).toEqual([]);
  });

  it('sets A on every station that supports A, on any circuit', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main3P',
        breakerRatingAmps: 100,
        voltageV: 230,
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
        name: 'Three phase',
        breakerRatingAmps: 32,
        maxContinuousKw: '17.6',
        phaseConnections: null,
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'L1 only',
        breakerRatingAmps: 32,
        maxContinuousKw: '5.8',
        phaseConnections: 'L1',
      },
    ]);
    setResult('unmanagedLoads', []);
    const both = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      supportedRateUnits: ['A', 'W'],
    });
    const single = makeStation({
      id: 'sta_2',
      stationId: 'CS-002',
      circuitId: 'c2',
      supportedRateUnits: ['A', 'W'],
    });
    const wOnly = makeStation({
      id: 'sta_3',
      stationId: 'CS-003',
      circuitId: 'c1',
      supportedRateUnits: ['W'],
    });

    await buildSiteHierarchy('site-1', [both, single, wOnly]);

    expect(both.rateUnit).toBe('A');
    // A single-phase circuit too: A bounds the phase current (unit rule 2026-11-24, second round).
    expect(single.rateUnit).toBe('A');
    expect(wOnly.rateUnit).toBe('W');
  });
});

describe('unconfirmed load management limits', () => {
  it('picks a unit the station has not rejected, else its preferred one', () => {
    const station = { rateUnit: 'W' as const, supportedRateUnits: [] };
    expect(sendRateUnit(station, [])).toBe('W');
    expect(sendRateUnit(station, ['W'])).toBe('A');
    expect(sendRateUnit(station, ['W', 'A'])).toBe('W');
    // A station that reports W only is never sent A.
    expect(sendRateUnit({ rateUnit: 'W', supportedRateUnits: ['W'] }, ['W'])).toBe('W');
    expect(sendRateUnit({ rateUnit: 'A', supportedRateUnits: ['A', 'W'] }, ['A'])).toBe('W');
  });

  it('recognizes the load management profile and reads its limit', () => {
    const profile = buildLoadManagementProfile(11_000, new Date('2026-01-01T00:00:00Z'))[
      'chargingProfile'
    ];
    expect(isLoadManagementProfile(profile)).toBe(true);
    expect(profileRateUnit(profile)).toBe('W');
    expect(profileLimitKw(profile, undefined)).toBe(11);
    expect(
      isLoadManagementProfile({
        id: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 0,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
      }),
    ).toBe(false);
    expect(
      isLoadManagementProfile({
        id: 100,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
      }),
    ).toBe(false);
    const amps = {
      id: LOAD_MANAGEMENT_PROFILE_ID,
      stackLevel: 1,
      chargingProfilePurpose: 'ChargingStationMaxProfile',
      chargingSchedule: [{ chargingRateUnit: 'A', chargingSchedulePeriod: [{ limit: 10 }] }],
    };
    // 10 A x 230 V x 3 phases = 6.9 kW.
    expect(profileLimitKw(amps, { rateUnit: 'A', voltageV: 230, phases: 3 })).toBeCloseTo(6.9, 6);
    expect(profileLimitKw(amps, undefined)).toBeNull();
  });

  it('reads the last accepted limit of each station from its stored profile', async () => {
    setResult('chargingProfiles', [
      {
        stationId: 's1',
        profileData: {
          id: LOAD_MANAGEMENT_PROFILE_ID,
          stackLevel: 1,
          chargingProfilePurpose: 'ChargingStationMaxProfile',
          chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 9000 }] }],
        },
      },
      {
        // Another profile of the station: ignored.
        stationId: 's1',
        profileData: {
          id: 7,
          stackLevel: 0,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 50000 }] }],
        },
      },
    ]);

    const accepted = await storedLimitsOf(
      [makeStation({ id: 's1', stationId: 'CS-001', isOnline: false })],
      new Map(),
    );

    expect([...accepted]).toEqual([
      ['s1', { limit: { state: 'profiled', mightKw: 9, mightInW: true } }],
    ]);
  });

  it('keeps a stored credit profile that may still hold as the credit record (review 7, I4)', async () => {
    const now = Date.parse('2026-11-24T12:00:00Z');
    const credit = (validTo: string) => ({
      stationId: 's1',
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        validTo,
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 15000 }] }],
      },
    });
    const base = {
      stationId: 's1',
      profileData: {
        id: LOAD_MANAGEMENT_PROFILE_ID,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingSchedule: [{ chargingRateUnit: 'W', chargingSchedulePeriod: [{ limit: 9000 }] }],
      },
    };
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', isOnline: false })];
    // Ended 30 s ago: a station clock 60 s behind may still apply it.
    setResult('chargingProfiles', [base, credit(new Date(now - 30_000).toISOString())]);
    expect([...(await storedLimitsOf(stations, new Map(), now))]).toEqual([
      [
        's1',
        {
          limit: { state: 'profiled', mightKw: 9, mightInW: true },
          credit: {
            // The stored copy names its id and end: a clear of it needs no other.
            limit: {
              state: 'profiled',
              mightKw: 15,
              mightInW: true,
              sentProfileIds: [LOAD_MANAGEMENT_PROFILE_ID + 1],
              sentUntil: new Date(now - 30_000).toISOString(),
            },
            until: new Date(now - 30_000).toISOString(),
          },
        },
      ],
    ]);
    // Ended past the clock margin: only the base limit holds.
    setResult('chargingProfiles', [base, credit(new Date(now - 120_000).toISOString())]);
    expect([...(await storedLimitsOf(stations, new Map(), now))]).toEqual([
      ['s1', { limit: { state: 'profiled', mightKw: 9, mightInW: true } }],
    ]);
  });
});

describe('circuit voltage, sub-panel phases and send order', () => {
  function node(
    overrides: Partial<HierarchyNode> & Pick<HierarchyNode, 'type' | 'id'>,
  ): HierarchyNode {
    return {
      name: overrides.id,
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  function total(results: AllocationResult[]): number {
    return results.reduce((sum, r) => sum + r.allocatedKw, 0);
  }

  it('uses the circuit voltage of a 120 V branch for its limits in A', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '19.2',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: '120 V branch',
        breakerRatingAmps: 20,
        maxContinuousKw: '1.92',
        phaseConnections: null,
        voltageV: 120,
      },
    ]);
    setResult('unmanagedLoads', []);
    const station = makeStation({ id: 'sta_1', stationId: 'CS-001', circuitId: 'c1' });

    const roots = await buildSiteHierarchy('site-1', [station]);
    const circuit = roots[0]?.children[0];
    expect(circuit?.voltageV).toBe(120);
    expect(circuit?.ownVoltageV).toBe(120);

    const rate = stationRates(roots).get('sta_1');
    expect(rate?.voltageV).toBe(120);
    // 1440 W at 120 V is 12 A (at 240 V it would be 6 A).
    expect(limitInUnit(1440, rate && { ...rate, rateUnit: 'A' })).toBe(12);
  });

  it('ignores a circuit voltage on a three-phase panel', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 230,
        phases: 3,
        maxContinuousKw: '55.2',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'C1',
        breakerRatingAmps: 32,
        maxContinuousKw: '17.664',
        phaseConnections: null,
        voltageV: 120,
      },
    ]);
    setResult('unmanagedLoads', []);

    const roots = await buildSiteHierarchy('site-1', []);
    expect(roots[0]?.children[0]?.voltageV).toBe(230);
  });

  it('counts a 120 V circuit on one leg of a 240 V split-phase panel', () => {
    // 100 A x 240 V x 0.8 = 19.2 kW. A 120 V circuit draws its current from
    // one leg: 9.6 kW at 120 V is the full 80 A of that leg.
    const branch = node({
      type: 'circuit',
      id: 'c1',
      voltageV: 120,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 50 }),
      ],
    });
    const panel = node({ type: 'panel', id: 'p1', maxContinuousKw: 19.2, children: [branch] });

    const results = computeHierarchicalAllocation([panel], 'equal_share');
    expect(total(results)).toBeCloseTo(9.6, 6);
  });

  it('keeps the panel check unchanged for circuits at the panel voltage', () => {
    const circuit = node({
      type: 'circuit',
      id: 'c1',
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 50 }),
      ],
    });
    const panel = node({ type: 'panel', id: 'p1', maxContinuousKw: 19.2, children: [circuit] });

    const results = computeHierarchicalAllocation([panel], 'equal_share');
    expect(total(results)).toBeCloseTo(19.2, 6);
  });

  function threePhaseSite(subPanelPhases: string | null): HierarchyNode {
    const l2Circuit = node({
      type: 'circuit',
      id: 'c-l2',
      phases: 3,
      voltageV: 230,
      phaseConnections: 'L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 10 })],
    });
    const subCircuit = node({
      type: 'circuit',
      id: 'c-sub',
      voltageV: 230,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 10 })],
    });
    const subPanel = node({
      type: 'panel',
      id: 'p-sub',
      voltageV: 230,
      maxContinuousKw: 100,
      phaseConnections: subPanelPhases,
      children: [subCircuit],
    });
    return node({
      type: 'panel',
      id: 'p-main',
      phases: 3,
      voltageV: 230,
      maxContinuousKw: 30,
      perPhaseCapacityKw: 10,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [l2Circuit, subPanel],
    });
  }

  it('counts a single-phase sub-panel without phases on every parent phase', () => {
    const results = computeHierarchicalAllocation([threePhaseSite(null)], 'equal_share');
    // L2 carries the L2 circuit and the whole sub-panel: both cut to 5 kW.
    expect(results.find((r) => r.stationDbId === 's1')?.allocatedKw).toBeCloseTo(5, 6);
    expect(results.find((r) => r.stationDbId === 's2')?.allocatedKw).toBeCloseTo(5, 6);
  });

  it('counts a sub-panel fed from L1 on L1 only', () => {
    const results = computeHierarchicalAllocation([threePhaseSite('L1')], 'equal_share');
    expect(results.find((r) => r.stationDbId === 's1')?.allocatedKw).toBeCloseTo(10, 6);
    expect(results.find((r) => r.stationDbId === 's2')?.allocatedKw).toBeCloseTo(10, 6);
  });

  it('cuts a sub-panel fed from L2 together with the L2 circuit', () => {
    const results = computeHierarchicalAllocation([threePhaseSite('L2')], 'equal_share');
    expect(total(results)).toBeCloseTo(10, 6);
  });

  it('orders limit cuts before raises', () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      { stationId: 'CS-003', stationDbId: 'sta_3', allocatedKw: 7, currentDrawKw: 0 },
      { stationId: 'CS-004', stationDbId: 'sta_4', allocatedKw: 8, currentDrawKw: 0 },
    ];
    const previousKw = new Map([
      ['sta_1', 10],
      ['sta_2', 20],
      ['sta_4', 8],
    ]);

    const { cuts, raises } = splitCutsAndRaises(allocations, previousKw);
    // sta_3 holds no known limit (unlimited) and sta_4 keeps its own: both
    // go with the cuts.
    expect(cuts.map((a) => a.stationDbId)).toEqual(['sta_2', 'sta_3', 'sta_4']);
    expect(raises.map((a) => a.stationDbId)).toEqual(['sta_1']);
  });

  it('publishes every cut before any raise', async () => {
    const allocations: AllocationResult[] = [
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
    ];
    const previousKw = new Map([
      ['sta_1', 10],
      ['sta_2', 20],
    ]);

    await expect(
      dispatchAllocations('site-1', allocations, makeLogger(), new Date(), new Map(), previousKw),
    ).resolves.toBe(true);

    const order = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
    expect(order).toEqual(['CS-002', 'CS-001']);
  });

  it('holds the raises back when a cut fails to publish', async () => {
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      if (channel === 'ocpp_commands' && message.includes('CS-002')) {
        throw new Error('redis down');
      }
    });
    const log = makeLogger();

    const result = await dispatchAllocations(
      'site-1',
      [
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
        { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      ],
      log,
      new Date(),
      new Map(),
      new Map([
        ['sta_1', 10],
        ['sta_2', 20],
      ]),
    );

    expect(result).toBe(false);
    const sent = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
    expect(sent).toEqual(['CS-002']);
    expect(log.warn).toHaveBeenCalledWith(
      { siteId: 'site-1', raiseCount: 1 },
      'Load management limit raises held back after a failed cut',
    );
  });
});

describe('dispatchAllocations with per-EVSE limits', () => {
  const evseCommand = (transactionId: string, limitKw: number, previousKw?: number) => ({
    stationId: 'CS-001',
    stationDbId: 'sta_1',
    rateUnit: 'A' as const,
    limit: {
      sessionId: `ses_${transactionId}`,
      transactionId,
      evseNumber: transactionId === 'tx-a' ? 1 : 2,
      unitId: null,
      kind: 'ac' as const,
      limitA: (limitKw * 1000) / 690,
      limitKw,
      phases: 3,
      reason: 'station_share' as const,
      paused: false,
    },
    ...(previousKw != null ? { previousKw } : {}),
  });
  const describeSend = (message: string): string => {
    const command = JSON.parse(message) as {
      stationId: string;
      action: string;
      payload: { chargingProfile?: { chargingProfilePurpose: string; transactionId?: string } };
    };
    if (command.action === 'ClearChargingProfile') return `clear:${command.stationId}`;
    const profile = command.payload.chargingProfile;
    return profile?.chargingProfilePurpose === 'TxProfile'
      ? `evse:${String(profile.transactionId)}`
      : `station:${command.stationId}`;
  };

  it('sends station cuts, EVSE cuts, EVSE raises and clears, then station raises', async () => {
    const result = await dispatchAllocations(
      'site-1',
      [
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
        { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
      ],
      makeLogger(),
      new Date(),
      new Map(),
      new Map([
        ['sta_1', 10],
        ['sta_2', 20],
      ]),
      {
        evse: [evseCommand('tx-a', 12, 6), evseCommand('tx-b', 4, 8)],
        evseReleases: [{ stationId: 'CS-001', transactionId: 'tx-c' }],
      },
    );
    expect(result).toBe(true);
    const order = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => describeSend(c[1]));
    expect(order).toEqual([
      'station:CS-002',
      'evse:tx-b',
      'evse:tx-a',
      'clear:CS-001',
      'station:CS-001',
    ]);
  });

  it('holds every raise back when an EVSE cut fails', async () => {
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      if (channel === 'ocpp_commands' && message.includes('"tx-b"')) throw new Error('redis down');
    });
    const log = makeLogger();
    const result = await dispatchAllocations(
      'site-1',
      [{ stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 }],
      log,
      new Date(),
      new Map(),
      new Map([['sta_1', 10]]),
      { evse: [evseCommand('tx-a', 12, 6), evseCommand('tx-b', 4, 8)] },
    );
    expect(result).toBe(false);
    const sent = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => describeSend(c[1]));
    expect(sent).toEqual(['evse:tx-b']);
    expect(log.warn).toHaveBeenCalledWith(
      { siteId: 'site-1', raiseCount: 2 },
      'Load management limit raises held back after a failed cut',
    );
  });
});

describe('parseAppliedAllocations with per-EVSE limits', () => {
  it('keeps the EVSE limits of an entry', () => {
    const evses = [
      {
        sessionId: 'ses_1',
        transactionId: 'tx-1',
        evseNumber: 1,
        kind: 'ac',
        limitKw: 4.14,
        limitA: 6,
        phases: 3,
        rateUnit: 'A',
      },
    ];
    expect(
      parseAppliedAllocations([
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 10, evses },
      ]),
    ).toEqual([
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 10,
        limit: { state: 'unknown', mightKw: null },
        evses,
      },
    ]);
  });
});

describe('transformers and battery and solar supply', () => {
  function node(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'panel',
      id: 'p',
      name: 'Node',
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }
  const circuitWith = (id: string, maxKw: number, stationKw: number): HierarchyNode =>
    node({
      type: 'circuit',
      id: `c-${id}`,
      maxContinuousKw: maxKw,
      stations: [makeStation({ id, stationId: id, maxPowerKw: stationKw })],
    });
  const board = (id: string, maxKw: number, children: HierarchyNode[]): HierarchyNode =>
    node({ id, maxContinuousKw: maxKw, children });
  const transformerNode = (overrides: Partial<HierarchyNode>): HierarchyNode =>
    node({ type: 'transformer', transformerKind: 'service', breakerRatingAmps: 0, ...overrides });
  const total = (results: AllocationResult[]): number =>
    results.reduce((sum, r) => sum + r.allocatedKw, 0);

  it('scales two switchboards to the transformer above them', () => {
    const tx = transformerNode({
      id: 'tfm_1',
      maxContinuousKw: 300,
      children: [
        board('b1', 200, [circuitWith('a', 200, 180)]),
        board('b2', 200, [circuitWith('b', 200, 180)]),
      ],
    });
    const out = computeHierarchicalAllocation([tx], 'equal_share');
    expect(total(out)).toBeCloseTo(300, 6);
    for (const r of out) expect(r.allocatedKw).toBeCloseTo(150, 6);
  });

  it('keeps a lower node within its own limit when the node above has a credit', () => {
    // Solar of 50 kW load-side on b1: b1 itself gets no credit (D8), so a
    // single station below it stays at 100; two boards share 150 under it.
    const single = transformerNode({
      maxContinuousKw: 100,
      supplyCreditKw: 50,
      children: [board('b1', 100, [circuitWith('a', 200, 200)])],
    });
    expect(total(computeHierarchicalAllocation([single], 'equal_share'))).toBeCloseTo(100, 6);

    const two = transformerNode({
      maxContinuousKw: 100,
      supplyCreditKw: 50,
      children: [
        board('b1', 100, [circuitWith('a', 200, 200)]),
        board('b2', 100, [circuitWith('b', 200, 200)]),
      ],
    });
    expect(total(computeHierarchicalAllocation([two], 'equal_share'))).toBeCloseTo(150, 6);
  });

  it('never raises a node above what its children can carry', () => {
    const tx = transformerNode({
      maxContinuousKw: 100,
      supplyCreditKw: 500,
      children: [board('b1', 120, [circuitWith('a', 200, 200)])],
    });
    expect(nodeCapacityKw(tx)).toBe(120);
    // Without a credit the capacity is unchanged, even above the children.
    expect(
      nodeCapacityKw(transformerNode({ maxContinuousKw: 400, children: [board('b', 50, [])] })),
    ).toBe(400);
  });

  it('counts a battery load at its node and every node above it', () => {
    const b1 = board('b1', 100, [circuitWith('a', 200, 200)]);
    b1.supplyLoadKw = 30;
    const tx = transformerNode({
      maxContinuousKw: 120,
      children: [b1, board('b2', 100, [circuitWith('b', 200, 200)])],
    });
    const out = computeHierarchicalAllocation([tx], 'equal_share');
    // b1: 100 - 30 = 70 for its station; the transformer: 120 - 30 = 90 for both.
    expect(total(out)).toBeCloseTo(90, 6);
    expect(out.find((r) => r.stationDbId === 'a')?.allocatedKw).toBeLessThanOrEqual(70 + 1e-9);
  });

  it('maps a step-down secondary phase onto two primary phases at 1/sqrt(3)', () => {
    const primary = stepDownPrimaryPhases({ L1: 30, L2: 0, L3: 0 });
    expect(primary.L1).toBeCloseTo(30 / Math.sqrt(3), 9);
    expect(primary.L2).toBeCloseTo(30 / Math.sqrt(3), 9);
    expect(primary.L3).toBe(0);
    const balanced = stepDownPrimaryPhases({ L1: 10, L2: 10, L3: 10 });
    expect(balanced.L1).toBeCloseTo(20 / Math.sqrt(3), 9);
  });

  it('cuts a balanced load below a step-down transformer by the primary phase mapping (D16)', () => {
    const circuit = node({
      type: 'circuit',
      id: 'c3',
      maxContinuousKw: 1000,
      phases: 3,
      phaseConnections: 'L1L2L3',
      stations: [makeStation({ id: 's3', stationId: 's3', maxPowerKw: 54 })],
    });
    const sub = node({
      id: 'sub',
      maxContinuousKw: 1000,
      phases: 3,
      voltageV: 120,
      perPhaseCapacityKw: 333,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });
    const stepDown = node({
      type: 'transformer',
      transformerKind: 'step_down',
      id: 'tfm_sd',
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 333,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [sub],
    });
    const main = node({
      id: 'main',
      maxContinuousKw: 60,
      phases: 3,
      voltageV: 277,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [stepDown],
    });
    // Secondary 18 kW a phase counts 36 / sqrt(3) = 20.78 kW on each primary
    // phase, so the station is cut to 54 x 20 / 20.78.
    const out = computeHierarchicalAllocation([main], 'equal_share');
    expect(out[0]?.allocatedKw).toBeCloseTo((54 * 20) / (36 / Math.sqrt(3)), 6);

    // The same sub-panel directly below the main panel keeps 1:1 (18 <= 20).
    const direct = node({
      ...main,
      children: [node({ ...sub, children: [node({ ...circuit })] })],
    });
    expect(computeHierarchicalAllocation([direct], 'equal_share')[0]?.allocatedKw).toBeCloseTo(
      54,
      6,
    );
  });

  it('adds the per-phase credit of a three-phase asset to the phase limits', () => {
    const circuit = node({
      type: 'circuit',
      id: 'c1',
      maxContinuousKw: 1000,
      phases: 3,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 's1', maxPowerKw: 30 })],
    });
    const main = node({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      supplyCreditKw: 15,
      supplyPhaseCreditKw: { L1: 5, L2: 5, L3: 5 },
      children: [node({ maxContinuousKw: 1000, phases: 3, children: [circuit] })],
    });
    expect(computeHierarchicalAllocation([main], 'equal_share')[0]?.allocatedKw).toBeCloseTo(25, 6);
  });

  it('summarizes the transformer capacity plus the credit it used', () => {
    const b1 = board('b1', 100, [circuitWith('a', 200, 200)]);
    b1.energyAssets = [
      {
        id: 'ena_1',
        name: 'Solar',
        type: 'solar',
        phases: 3,
        telemetry: 'api',
        connection: 'panel',
        state: 'fresh',
        creditKw: 40,
        loadKw: 0,
        creditApplied: true,
        readingReceivedAt: new Date(),
        socPercent: null,
        freshUntil: null,
      },
    ];
    const tx = transformerNode({
      maxContinuousKw: 100,
      safetyMarginKw: 10,
      supplyCreditKw: 40,
      children: [b1, board('b2', 100, [circuitWith('b', 200, 200)])],
    });
    expect(summarizeSiteCapacity([tx], new Map())).toEqual({
      siteLimitKw: 130,
      availableKw: 130,
      supplyCreditKw: 40,
    });
  });

  describe('buildSiteHierarchy', () => {
    const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
    const panelRow = (
      overrides: Record<string, unknown> & { id: string },
    ): Record<string, unknown> => ({
      parentPanelId: null,
      name: overrides.id,
      breakerRatingAmps: 400,
      voltageV: 277,
      phases: 3,
      maxContinuousKw: '200',
      safetyMarginKw: '0',
      oversubscriptionRatio: '1.0',
      phaseConnections: null,
      transformerId: null,
      ...overrides,
    });
    const transformerRow = (
      overrides: Record<string, unknown> & { id: string },
    ): Record<string, unknown> => ({
      kind: 'service',
      name: overrides.id,
      phases: 3,
      secondaryVoltageV: 277,
      safetyMarginKw: '0',
      fedFromPanelId: null,
      maxContinuousKw: '285',
      ...overrides,
    });
    const asset = (
      overrides: Record<string, unknown> & { id: string },
    ): Record<string, unknown> => ({
      type: 'solar',
      name: overrides.id,
      peakKwp: 100,
      inverterKw: '60',
      maxDischargeKw: null,
      maxChargeKw: null,
      phases: 3,
      connectionTransformerId: null,
      connectionPanelId: null,
      gridCharging: 'never',
      reservePercent: 10,
      telemetry: 'api',
      readingTtlSeconds: 60,
      ...overrides,
    });
    const reading = (assetId: string, ageS: number, powerKw: string): Record<string, unknown> => ({
      assetId,
      reportedAt: new Date(NOW - ageS * 1000),
      receivedAt: new Date(NOW - ageS * 1000),
      powerKw,
      availableKw: null,
      socPercent: null,
      source: 'api',
    });

    function tree(): void {
      setResult('panels', [
        panelRow({ id: 'main', transformerId: 'tfm_svc' }),
        panelRow({ id: 'sub', parentPanelId: 'main', voltageV: 120, transformerId: 'tfm_sd' }),
        panelRow({ id: 'other' }),
      ]);
      setResult('circuits', []);
      setResult('unmanagedLoads', []);
      setResult('transformers', [
        transformerRow({ id: 'tfm_svc' }),
        transformerRow({
          id: 'tfm_sd',
          kind: 'step_down',
          fedFromPanelId: 'main',
          secondaryVoltageV: 120,
          maxContinuousKw: '71.25',
        }),
        transformerRow({ id: 'tfm_unlinked' }),
      ]);
    }

    it('puts a service transformer above its panels and a step-down one between panel and sub-panel', async () => {
      tree();
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      expect(roots.map((r) => [r.type, r.id])).toEqual([
        ['transformer', 'tfm_svc'],
        ['panel', 'other'],
      ]);
      const svc = roots[0];
      expect(svc?.maxContinuousKw).toBe(285);
      expect(svc?.perPhaseCapacityKw).toBe(95);
      const main = svc?.children[0];
      expect(main?.id).toBe('main');
      const stepDown = main?.children.find((c) => c.type === 'transformer');
      expect(stepDown?.id).toBe('tfm_sd');
      expect(stepDown?.transformerKind).toBe('step_down');
      expect(stepDown?.children.map((c) => c.id)).toEqual(['sub']);
    });

    it('ignores unrated transformers and a step-down unit not fed from the parent', async () => {
      setResult('panels', [
        panelRow({ id: 'main', transformerId: 'tfm_unrated' }),
        panelRow({ id: 'sub', parentPanelId: 'main', transformerId: 'tfm_wrong' }),
      ]);
      setResult('circuits', []);
      setResult('unmanagedLoads', []);
      setResult('transformers', [
        transformerRow({ id: 'tfm_unrated', maxContinuousKw: null }),
        transformerRow({ id: 'tfm_wrong', kind: 'step_down', fedFromPanelId: 'elsewhere' }),
      ]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      expect(roots.map((r) => r.id)).toEqual(['main']);
      expect(roots[0]?.children.map((c) => [c.type, c.id])).toEqual([['panel', 'sub']]);
    });

    it('credits load-side solar on every strict ancestor, not on its own panel (D8)', async () => {
      tree();
      setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionPanelId: 'sub' })]);
      setResult('energyAssetReadings', [reading('ena_pv', 5, '40')]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      const svc = roots[0];
      const main = svc?.children[0];
      const stepDown = main?.children.find((c) => c.type === 'transformer');
      const sub = stepDown?.children[0];
      expect(sub?.supplyCreditKw ?? 0).toBe(0);
      expect(stepDown?.supplyCreditKw).toBe(40);
      expect(main?.supplyCreditKw).toBe(40);
      expect(svc?.supplyCreditKw).toBe(40);
      expect(svc?.supplyPhaseCreditKw?.L1).toBeCloseTo(40 / 3, 9);
      expect(sub?.energyAssets?.[0]).toMatchObject({
        state: 'fresh',
        creditKw: 40,
        creditApplied: true,
      });
      expect(roots[1]?.supplyCreditKw ?? 0).toBe(0);
    });

    it('ages a reading from when it was measured, not when it arrived (case 333)', async () => {
      tree();
      setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionPanelId: 'sub' })]);
      // Received 5 s ago, measured 70 s ago: past its 60 s lifetime.
      setResult('energyAssetReadings', [
        { ...reading('ena_pv', 5, '40'), reportedAt: new Date(NOW - 70_000) },
      ]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
      const stepDown = roots[0]?.children[0]?.children.find((c) => c.type === 'transformer');
      expect(stepDown?.children[0]?.energyAssets?.[0]).toMatchObject({ state: 'stale' });
    });

    describe('a three-phase asset on a single-phase sub-panel raises no phase above it', () => {
      // A 3-phase 277 V main (88.64 kW per phase) with a single-phase L1
      // sub-panel and a 500 kW single-phase circuit on L3 of the main; 60 kW
      // of three-phase solar sits on the sub-panel.
      function phaseTree(subChildren: Array<Record<string, unknown>> = []): void {
        setResult('panels', [
          panelRow({ id: 'main', maxContinuousKw: '500' }),
          panelRow({ id: 'sub', parentPanelId: 'main', phases: 1, phaseConnections: 'L1' }),
          ...subChildren,
        ]);
        setResult('circuits', [
          {
            id: 'c3',
            panelId: 'main',
            name: 'L3 circuit',
            breakerRatingAmps: 800,
            maxContinuousKw: '500',
            phaseConnections: 'L3',
            voltageV: null,
          },
        ]);
        setResult('unmanagedLoads', []);
        setResult('transformers', []);
      }
      const l3Station = makeStation({
        id: 'sta_3',
        stationId: 'CS-003',
        circuitId: 'c3',
        maxPowerKw: 300,
      });

      it('gives the asset no credit at a single-phase connection point (allocation and plan)', async () => {
        phaseTree();
        setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionPanelId: 'sub' })]);
        setResult('energyAssetReadings', [reading('ena_pv', 5, '60')]);
        const roots = await buildSiteHierarchy('site-1', [l3Station], { nowMs: NOW });
        const main = roots[0];
        expect(main?.id).toBe('main');
        expect(main?.supplyCreditKw ?? 0).toBe(0);
        expect(main?.supplyPhaseCreditKw ?? null).toBeNull();
        const sub = main?.children.find((c) => c.id === 'sub');
        expect(sub?.energyAssets?.[0]).toMatchObject({ creditKw: 60, creditApplied: false });

        const perPhase = (400 * 277 * 0.8) / 1000;
        const allocation = computeHierarchicalAllocation(roots, 'equal_share');
        expect(allocation.find((a) => a.stationDbId === 'sta_3')?.allocatedKw).toBeCloseTo(
          perPhase,
          6,
        );
        const plan = buildPlanNodes(roots, new Map());
        const l3 = phaseNodeId('main', 'L3');
        expect(plan.liveHeadroomKw.get(l3)).toBeCloseTo(plan.headroomKw.get(l3) ?? -1, 9);
      });

      it('gives no per-phase credit above a single-phase node on the path', async () => {
        phaseTree([panelRow({ id: 'subsub', parentPanelId: 'sub' })]);
        setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionPanelId: 'subsub' })]);
        setResult('energyAssetReadings', [reading('ena_pv', 5, '60')]);
        const roots = await buildSiteHierarchy('site-1', [l3Station], { nowMs: NOW });
        const main = roots[0];
        const sub = main?.children.find((c) => c.id === 'sub');
        expect(sub?.supplyCreditKw).toBe(60);
        expect(main?.supplyCreditKw).toBe(60);
        expect(main?.supplyPhaseCreditKw ?? null).toBeNull();
        const perPhase = (400 * 277 * 0.8) / 1000;
        const allocation = computeHierarchicalAllocation(roots, 'equal_share');
        expect(allocation.find((a) => a.stationDbId === 'sta_3')?.allocatedKw).toBeCloseTo(
          perPhase,
          6,
        );
        const plan = buildPlanNodes(roots, new Map());
        const l3 = phaseNodeId('main', 'L3');
        expect(plan.liveHeadroomKw.get(l3)).toBeCloseTo(plan.headroomKw.get(l3) ?? -1, 9);
      });

      it('still credits every phase of a three-phase path', async () => {
        phaseTree();
        setResult('siteEnergyAssets', [
          asset({ id: 'ena_pv', connectionPanelId: 'sub', phases: 1 }),
        ]);
        setResult('energyAssetReadings', [reading('ena_pv', 5, '60')]);
        // A single-phase asset on the single-phase sub-panel: total credit only.
        const single = await buildSiteHierarchy('site-1', [l3Station], { nowMs: NOW });
        expect(single[0]?.supplyCreditKw).toBe(60);
        expect(single[0]?.supplyPhaseCreditKw ?? null).toBeNull();

        phaseTree([panelRow({ id: 'three', parentPanelId: 'main' })]);
        setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionPanelId: 'three' })]);
        setResult('energyAssetReadings', [reading('ena_pv', 5, '60')]);
        const roots = await buildSiteHierarchy('site-1', [l3Station], { nowMs: NOW });
        expect(roots[0]?.supplyPhaseCreditKw).toEqual({ L1: 20, L2: 20, L3: 20 });
      });
    });

    it('credits a supply-side asset on its transformer only', async () => {
      tree();
      setResult('siteEnergyAssets', [asset({ id: 'ena_pv', connectionTransformerId: 'tfm_sd' })]);
      setResult('energyAssetReadings', [reading('ena_pv', 5, '30')]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      const main = roots[0]?.children[0];
      const stepDown = main?.children.find((c) => c.type === 'transformer');
      expect(stepDown?.supplyCreditKw).toBe(30);
      expect(main?.supplyCreditKw ?? 0).toBe(0);
      expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    });

    it('counts a supply-side asset on a transformer outside the tree nowhere', async () => {
      tree();
      setResult('siteEnergyAssets', [
        asset({
          id: 'ena_bat',
          type: 'battery',
          peakKwp: null,
          maxChargeKw: '50',
          gridCharging: 'possible',
          connectionTransformerId: 'tfm_unlinked',
        }),
      ]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      const all: HierarchyNode[] = [];
      const walk = (list: HierarchyNode[]): void => {
        for (const n of list) {
          all.push(n);
          walk(n.children);
        }
      };
      walk(roots);
      expect(all.some((n) => (n.supplyLoadKw ?? 0) > 0 || n.energyAssets != null)).toBe(false);
    });

    it('gives no credit for a stale reading and counts a battery as load (D9)', async () => {
      tree();
      setResult('siteEnergyAssets', [
        asset({ id: 'ena_pv', connectionPanelId: 'sub' }),
        asset({
          id: 'ena_bat',
          type: 'battery',
          peakKwp: null,
          inverterKw: '60',
          maxDischargeKw: '60',
          maxChargeKw: '50',
          gridCharging: 'possible',
          phases: 1,
          connectionPanelId: 'main',
        }),
      ]);
      setResult('energyAssetReadings', [
        reading('ena_pv', 61, '40'),
        reading('ena_bat', 120, '60'),
      ]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      const svc = roots[0];
      const main = svc?.children[0];
      expect(svc?.supplyCreditKw ?? 0).toBe(0);
      expect(main?.supplyLoadKw).toBe(50);
      expect(main?.supplySinglePhaseLoadKw).toBe(50);
      expect(main?.currentDrawKw).toBe(50);
      expect(svc?.currentDrawKw).toBe(50);
      expect(main?.energyAssets?.[0]).toMatchObject({ state: 'stale', creditKw: 0, loadKw: 50 });
    });

    it('counts an unrated grid-charging battery as a load of its whole connection point, never 0 (D9)', async () => {
      tree();
      const log = makeLogger();
      setResult('siteEnergyAssets', [
        asset({
          id: 'ena_bat',
          type: 'battery',
          peakKwp: null,
          inverterKw: null,
          maxChargeKw: null,
          gridCharging: 'possible',
          connectionPanelId: 'main',
        }),
      ]);
      setResult('energyAssetReadings', []);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW, log });
      const main = roots[0]?.children[0];
      expect(main?.supplyLoadKw).toBe(200);
      expect(roots[0]?.currentDrawKw).toBe(200);
      expect(main?.energyAssets?.[0]).toMatchObject({ state: 'none', loadKw: 200 });
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ energyAssetId: 'ena_bat' }),
        'Battery without a charge or inverter rating, it counts as a load of its whole connection point',
      );
    });

    it('ignores the readings of an asset without api telemetry', async () => {
      tree();
      setResult('siteEnergyAssets', [
        asset({ id: 'ena_pv', connectionPanelId: 'sub', telemetry: 'none' }),
        asset({ id: 'ena_sim', connectionPanelId: 'sub', telemetry: 'simulated' }),
      ]);
      setResult('energyAssetReadings', [reading('ena_pv', 1, '40'), reading('ena_sim', 1, '40')]);
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW });
      expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    });

    it('fails closed when the readings cannot be read', async () => {
      tree();
      setResult('siteEnergyAssets', [
        asset({ id: 'ena_pv', connectionPanelId: 'sub' }),
        asset({
          id: 'ena_bat',
          type: 'battery',
          peakKwp: null,
          maxChargeKw: '25',
          gridCharging: 'possible',
          connectionTransformerId: 'tfm_svc',
        }),
      ]);
      dbState.results.set('energyAssetReadings', new Error('read failed') as unknown as unknown[]);
      const log = makeLogger();
      const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOW, log });
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ siteId: 'site-1' }),
        'Energy asset readings not read, batteries and solar give no supply this cycle',
      );
      expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
      expect(roots[0]?.supplyLoadKw).toBe(25);
    });

    it('spreads a three-phase battery load over the phases and a single-phase one on every phase', () => {
      const three = node({ phases: 3, supplyLoadKw: 30, children: [] });
      const into = { L1: 0, L2: 0, L3: 0 };
      fixedPhaseLoad(three, new Map(), into);
      expect(into).toEqual({ L1: 10, L2: 10, L3: 10 });
      const single = node({ phases: 3, supplyLoadKw: 30, supplySinglePhaseLoadKw: 30 });
      const intoSingle = { L1: 0, L2: 0, L3: 0 };
      fixedPhaseLoad(single, new Map(), intoSingle);
      expect(intoSingle).toEqual({ L1: 30, L2: 30, L3: 30 });
    });
  });
});

describe('simulated battery and solar readings', () => {
  // 2026-06-21 12:00 UTC: local solar noon at Greenwich, the sun at about 62 degrees.
  const NOON = Date.UTC(2026, 5, 21, 12, 0, 0);
  function tree(): void {
    setResult('panels', [
      {
        id: 'main',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 400,
        voltageV: 277,
        phases: 3,
        maxContinuousKw: '200',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: 'tfm_svc',
      },
    ]);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);
    setResult('transformers', [
      {
        id: 'tfm_svc',
        kind: 'service',
        name: 'Service',
        phases: 3,
        secondaryVoltageV: 277,
        safetyMarginKw: '0',
        fedFromPanelId: null,
        maxContinuousKw: '285',
      },
    ]);
    setResult('siteEnergyAssets', [
      {
        id: 'ena_pv',
        type: 'solar',
        name: 'Solar',
        capacityKwh: null,
        peakKwp: 100,
        inverterKw: '90',
        maxDischargeKw: null,
        maxChargeKw: null,
        phases: 3,
        connectionTransformerId: null,
        connectionPanelId: 'main',
        gridCharging: 'never',
        reservePercent: 10,
        telemetry: 'simulated',
        readingTtlSeconds: 60,
      },
    ]);
  }

  it('computes a clear-sky solar reading where the process allows it', async () => {
    tree();
    setResult('sites', [{ latitude: '51.4769', longitude: '0' }]);
    const roots = await buildSiteHierarchy('site-1', [], {
      nowMs: NOON,
      allowSimulatedEnergyAssets: true,
    });
    // Haurwitz clear sky at about 62 degrees, PVWatts losses and inverter efficiency.
    const cosZ = Math.sin((62 * Math.PI) / 180);
    const ghi = 1098 * cosZ * Math.exp(-0.057 / cosZ);
    const expected = (100 * ghi * (1 - 0.1408) * 0.96) / 1000;
    expect(roots[0]?.supplyCreditKw).toBeCloseTo(expected, 0);
    expect(roots[0]?.children[0]?.energyAssets?.[0]).toMatchObject({ state: 'fresh' });
  });

  it('credits a simulated battery on peak in the site time zone', async () => {
    tree();
    setResult('siteEnergyAssets', [
      {
        id: 'ena_bat',
        type: 'battery',
        name: 'Battery',
        capacityKwh: 200,
        peakKwp: null,
        inverterKw: '60',
        maxDischargeKw: '50',
        maxChargeKw: '50',
        phases: 3,
        connectionTransformerId: 'tfm_svc',
        connectionPanelId: null,
        gridCharging: 'possible',
        reservePercent: 10,
        telemetry: 'simulated',
        readingTtlSeconds: 60,
      },
    ]);
    setResult('sites', [{ latitude: '51.4769', longitude: '0', timezone: 'UTC' }]);
    const peak = await buildSiteHierarchy('site-1', [], {
      nowMs: Date.UTC(2026, 5, 21, 17, 0, 0),
      allowSimulatedEnergyAssets: true,
    });
    // Its usable 160 kWh spread over the five peak hours.
    expect(peak[0]?.supplyCreditKw).toBeCloseTo((160 * Math.sqrt(0.85)) / 5, 6);
    // Overnight it charges from the grid: a load, no credit.
    const night = await buildSiteHierarchy('site-1', [], {
      nowMs: Date.UTC(2026, 5, 21, 2, 0, 0),
      allowSimulatedEnergyAssets: true,
    });
    expect(night[0]?.supplyCreditKw ?? 0).toBe(0);
    expect(night[0]?.supplyLoadKw).toBe(50);
  });

  it('dispatches a depot battery overnight and charges it at midday', async () => {
    tree();
    setResult('siteEnergyAssets', [
      {
        id: 'ena_bat',
        type: 'battery',
        name: 'Battery',
        capacityKwh: 200,
        peakKwp: null,
        inverterKw: '60',
        maxDischargeKw: '50',
        maxChargeKw: '50',
        phases: 3,
        connectionTransformerId: 'tfm_svc',
        connectionPanelId: null,
        gridCharging: 'possible',
        reservePercent: 10,
        telemetry: 'simulated',
        readingTtlSeconds: 60,
      },
    ]);
    setResult('sites', [
      {
        latitude: '51.4769',
        longitude: '0',
        timezone: 'UTC',
        layoutSettings: { siteType: 'depot' },
      },
    ]);
    // 02:00, while the buses charge: it discharges, its usable energy over nine hours.
    const night = await buildSiteHierarchy('site-1', [], {
      nowMs: Date.UTC(2026, 5, 21, 2, 0, 0),
      allowSimulatedEnergyAssets: true,
    });
    expect(night[0]?.supplyCreditKw).toBeCloseTo((160 * Math.sqrt(0.85)) / 9, 6);
    expect(night[0]?.supplyLoadKw ?? 0).toBe(0);
    // Midday: it charges, a load and no credit.
    const midday = await buildSiteHierarchy('site-1', [], {
      nowMs: Date.UTC(2026, 5, 21, 12, 0, 0),
      allowSimulatedEnergyAssets: true,
    });
    expect(midday[0]?.supplyCreditKw ?? 0).toBe(0);
    expect(midday[0]?.supplyLoadKw).toBe(50);
  });

  it('gives no reading where the process does not allow simulated readings', async () => {
    tree();
    setResult('sites', [{ latitude: '51.4769', longitude: '0' }]);
    const roots = await buildSiteHierarchy('site-1', [], { nowMs: NOON });
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    expect(roots[0]?.children[0]?.energyAssets?.[0]).toMatchObject({ state: 'none' });
  });

  it('gives no reading for a site without a position', async () => {
    tree();
    setResult('sites', [{ latitude: null, longitude: 'east' }]);
    const roots = await buildSiteHierarchy('site-1', [], {
      nowMs: NOON,
      allowSimulatedEnergyAssets: true,
    });
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
  });

  it('gives no simulated reading when the site position cannot be read', async () => {
    tree();
    setResult('sites', new Error('db down') as unknown as unknown[]);
    const log = makeLogger();
    const roots = await buildSiteHierarchy('site-1', [], {
      nowMs: NOON,
      allowSimulatedEnergyAssets: true,
      log,
    });
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Site position not read, simulated batteries and solar give no supply this cycle',
    );
  });

  it('gives no solar credit at night', async () => {
    tree();
    setResult('sites', [{ latitude: '51.4769', longitude: '0' }]);
    const roots = await buildSiteHierarchy('site-1', [], {
      nowMs: Date.UTC(2026, 5, 21, 0, 0, 0),
      allowSimulatedEnergyAssets: true,
    });
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
  });

  it('passes the gate from the cycle to the hierarchy', async () => {
    tree();
    setResult('sites', [{ latitude: '51.4769', longitude: '0' }]);
    setResult('siteLoadManagement', [
      { siteId: 'site-1', strategy: 'equal_share', appliedAllocations: null, appliedAt: null },
    ]);
    setResult('chargingStations', []);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOON);
    try {
      await runLoadManagementCycle(makeLogger(), 'site-1', { allowSimulatedEnergyAssets: true });
    } finally {
      vi.useRealTimers();
    }
    expect(Number(dbState.lastClaim.input?.header['supplyCreditKw'])).toBeGreaterThan(60);
  });
});

describe('energy assets that cannot be read', () => {
  // A 60 kW transformer over a 100 kW panel with two 40 kW circuits: the
  // grid-only capacity is 60 kW. The previous cycle sent 45 + 20 = 65 kW
  // with a solar credit.
  function site(): void {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: [
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 45, limit: acceptedLimit(45) },
          { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 20, limit: acceptedLimit(20) },
        ],
        appliedAt: new Date(),
      },
    ]);
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: 'c1' },
      { id: 'sta_2', stationId: 'CS-002', isOnline: true, loadPriority: 5, circuitId: 'c2' },
    ]);
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
      { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 400,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: 'tfm_1',
      },
    ]);
    setResult('transformers', [
      {
        id: 'tfm_1',
        kind: 'service',
        name: 'Service',
        phases: 1,
        secondaryVoltageV: 240,
        safetyMarginKw: '0',
        fedFromPanelId: null,
        maxContinuousKw: '60',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'A',
        breakerRatingAmps: 100,
        maxContinuousKw: '40',
        phaseConnections: null,
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'B',
        breakerRatingAmps: 100,
        maxContinuousKw: '40',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', []);
  }

  // A battery at the service transformer that may charge from the grid, its
  // fresh reading discharging 20 kW (a 20 kW credit while it is read).
  function battery(): void {
    setResult('siteEnergyAssets', [
      {
        id: 'ena_bat',
        type: 'battery',
        name: 'Battery',
        capacityKwh: 100,
        peakKwp: null,
        inverterKw: '30',
        maxDischargeKw: '20',
        maxChargeKw: '20',
        phases: 1,
        connectionTransformerId: 'tfm_1',
        connectionPanelId: null,
        gridCharging: 'possible',
        reservePercent: 10,
        telemetry: 'api',
        readingTtlSeconds: 60,
      },
    ]);
    setResult('energyAssetReadings', [
      {
        assetId: 'ena_bat',
        reportedAt: new Date(),
        receivedAt: new Date(),
        powerKw: '20',
        availableKw: '20',
        socPercent: '80',
        source: 'api',
      },
    ]);
  }

  function sentLimits(): Array<[string, number | undefined]> {
    return pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => {
        const command = JSON.parse(c[1]) as {
          stationId: string;
          payload: {
            chargingProfile: {
              chargingSchedule: Array<{ chargingSchedulePeriod: Array<{ limit: number }> }>;
            };
          };
        };
        return [
          command.stationId,
          command.payload.chargingProfile.chargingSchedule[0]?.chargingSchedulePeriod[0]?.limit,
        ];
      });
  }

  it('with no earlier read, sends grid-only limits capped at the held limits and no credit', async () => {
    site();
    dbState.results.set('siteEnergyAssets', new Error('read failed') as unknown as unknown[]);
    const log = makeLogger();

    await runLoadManagementCycle(log, 'site-1');

    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Energy assets not read and not known, no limit is raised this cycle',
    );
    // Grid-only 30 + 30 kW: CS-001 is cut from 45 to 30, and the raise of
    // CS-002 from 20 is held (no raise without a known battery load).
    expect(new Map(sentLimits())).toEqual(new Map([['CS-001', 30000]]));
    const row = dbState.insertCalls.find((c) => c.table === 'loadAllocationLog')?.values as
      | Record<string, unknown>
      | undefined;
    expect(Number(row?.['supplyCreditKw'])).toBe(0);
  });

  it('with no earlier read, builds the tree without any battery or solar supply', async () => {
    site();
    dbState.results.set('siteEnergyAssets', new Error('read failed') as unknown as unknown[]);
    const roots = await buildSiteHierarchy('site-1', [], { log: makeLogger() });
    expect(roots[0]?.type).toBe('transformer');
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    expect(roots[0]?.supplyLoadKw ?? 0).toBe(0);
  });

  it('gives no credit on a failed read after a read that credited the battery', async () => {
    site();
    battery();
    const read = await buildSiteHierarchy('site-1', [], { log: makeLogger() });
    expect(read[0]?.supplyCreditKw).toBe(20);

    dbState.results.set('siteEnergyAssets', new Error('read failed') as unknown as unknown[]);
    const log = makeLogger();
    const roots = await buildSiteHierarchy('site-1', [], { log });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Energy assets not read, the allocation uses the grid limits and the last known battery loads this cycle',
    );
    expect(roots[0]?.supplyCreditKw ?? 0).toBe(0);
    // The remembered battery counts at its rated charge power, no reading.
    expect(roots[0]?.supplyLoadKw).toBe(20);
    expect(roots[0]?.energyAssets?.[0]).toMatchObject({
      id: 'ena_bat',
      state: 'none',
      creditKw: 0,
    });
  });

  it('subtracts the remembered battery grid load from the grid-only capacity', async () => {
    site();
    battery();
    await buildSiteHierarchy('site-1', [], { log: makeLogger() });

    dbState.results.set('siteEnergyAssets', new Error('read failed') as unknown as unknown[]);
    await runLoadManagementCycle(makeLogger(), 'site-1');

    // 60 kW grid-only minus the 20 kW battery load: 20 + 20 = 40 kW.
    const limits = sentLimits();
    expect(new Map(limits)).toEqual(
      new Map([
        ['CS-001', 20000],
        ['CS-002', 20000],
      ]),
    );
    expect(limits.reduce((sum, [, limit]) => sum + (limit ?? 0), 0)).toBe(40000);
    const row = dbState.insertCalls.find((c) => c.table === 'loadAllocationLog')?.values as
      | Record<string, unknown>
      | undefined;
    expect(Number(row?.['supplyCreditKw'])).toBe(0);
  });
});

describe('station local generation (OCPP 2.1 K27)', () => {
  const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
  const rate = { voltageV: 230, phases: 3 };
  const notified = (schedule: Record<string, unknown> | null, agoS = 60): unknown[] => [
    {
      chargingProfilePurpose: 'LocalGeneration',
      notifiedChargingLimit: true,
      notifiedAt: new Date(NOW - agoS * 1000).toISOString(),
      chargingLimit: { chargingLimitSource: 'EMS', isLocalGeneration: true },
      chargingSchedule: schedule == null ? [] : [schedule],
    },
  ];

  it('reads the active period of a notified schedule from the notification time', () => {
    const schedule = {
      chargingRateUnit: 'W',
      chargingSchedulePeriod: [
        { startPeriod: 0, limit: 2000 },
        { startPeriod: 3600, limit: 1000 },
      ],
    };
    expect(localGenerationKw(notified(schedule, 60), null, NOW, rate)).toBe(2);
    expect(localGenerationKw(notified(schedule, 3700), null, NOW, rate)).toBe(1);
  });

  it('ends a schedule after its duration and before its start', () => {
    const ended = {
      chargingRateUnit: 'W',
      duration: 30,
      chargingSchedulePeriod: [{ startPeriod: 0, limit: 2000 }],
    };
    expect(localGenerationKw(notified(ended, 60), null, NOW, rate)).toBe(0);
    const later = {
      chargingRateUnit: 'W',
      startSchedule: new Date(NOW + 60_000).toISOString(),
      chargingSchedulePeriod: [{ startPeriod: 0, limit: 2000 }],
    };
    expect(localGenerationKw(notified(later), null, NOW, rate)).toBe(0);
  });

  it('converts a limit in A with the circuit and sums per-phase W limits', () => {
    const amps = { chargingRateUnit: 'A', chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }] };
    expect(localGenerationKw(notified(amps), null, NOW, rate)).toBeCloseTo(6.9, 9);
    const perPhase = {
      chargingRateUnit: 'W',
      chargingSchedulePeriod: [{ startPeriod: 0, limit: 1000, limit_L2: 1000, limit_L3: 500 }],
    };
    expect(localGenerationKw(notified(perPhase), null, NOW, rate)).toBe(2.5);
  });

  it('reads a LocalGeneration profile of a station report and ignores other purposes', () => {
    const report = [
      {
        id: 7,
        chargingProfilePurpose: 'LocalGeneration',
        chargingProfileKind: 'Dynamic',
        chargingSchedule: [
          { chargingRateUnit: 'W', chargingSchedulePeriod: [{ startPeriod: 0, limit: 3000 }] },
        ],
      },
      {
        id: 8,
        chargingProfilePurpose: 'ChargingStationExternalConstraints',
        chargingSchedule: [
          { chargingRateUnit: 'W', chargingSchedulePeriod: [{ startPeriod: 0, limit: 9000 }] },
        ],
      },
    ];
    expect(localGenerationKw(report, NOW - 1000, NOW, rate)).toBe(3);
    expect(localGenerationKw([report[1]], NOW, NOW, rate)).toBe(0);
  });

  it('reports an unreadable local generation as unknown', () => {
    expect(localGenerationKw(notified(null), null, NOW, rate)).toBeNull();
  });

  it('reserves local generation on the circuit and every node above it', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '30',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'A',
        breakerRatingAmps: 100,
        maxContinuousKw: '30',
        phaseConnections: null,
        voltageV: null,
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'B',
        breakerRatingAmps: 100,
        maxContinuousKw: '30',
        phaseConnections: null,
        voltageV: null,
      },
    ]);
    setResult('unmanagedLoads', []);
    setResult('chargingProfiles', [
      {
        stationId: 'gen',
        evseId: 1,
        reportedAt: new Date(NOW - 60_000),
        profileData: notified(
          { chargingRateUnit: 'W', chargingSchedulePeriod: [{ startPeriod: 0, limit: 6000 }] },
          60,
        ),
      },
    ]);
    const gen = makeStation({ id: 'gen', stationId: 'GEN', circuitId: 'c1', maxPowerKw: 22 });
    const other = makeStation({ id: 'other', stationId: 'OTHER', circuitId: 'c2', maxPowerKw: 22 });
    const roots = await buildSiteHierarchy('site-1', [gen, other], { nowMs: NOW });
    const c1 = roots[0]?.children.find((c) => c.id === 'c1');
    expect(c1?.localGenerationKw).toBe(6);
    expect(gen.localGenerationKw).toBe(6);
    expect(fixedLoadKw(roots[0] as HierarchyNode, new Map())).toBe(6);
    // Panel 30 - 6 reserved: the two stations share 24.
    const out = computeHierarchicalAllocation(roots, 'equal_share');
    expect(out.reduce((s, r) => s + r.allocatedKw, 0)).toBeCloseTo(24, 6);
  });

  it('counts an unreadable local generation at the station maximum (fail closed)', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 100,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '80',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: null,
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'A',
        breakerRatingAmps: 100,
        maxContinuousKw: '80',
        phaseConnections: null,
        voltageV: null,
      },
    ]);
    setResult('unmanagedLoads', []);
    setResult('chargingProfiles', [
      { stationId: 'gen', evseId: null, reportedAt: new Date(NOW), profileData: notified(null) },
    ]);
    const gen = makeStation({ id: 'gen', stationId: 'GEN', circuitId: 'c1', maxPowerKw: 22 });
    const roots = await buildSiteHierarchy('site-1', [gen], { nowMs: NOW });
    expect(roots[0]?.children[0]?.localGenerationKw).toBe(22);
  });
});

describe('credit profiles that end with their readings (security case 334)', () => {
  // A 60 kW transformer over a 100 kW switchboard with two 40 kW circuits.
  // A battery at the transformer that may charge from the grid (20 kW
  // rating) reads 20 kW of discharge: with the reading each station gets 40
  // kW; once it is stale the battery is a 20 kW load and each gets 20 kW.
  // Longer than the clock margin plus a cycle, so the readings carry credit.
  const TTL_S = 300;

  function site(applied: unknown[] | null, appliedAt: Date | null = new Date()): void {
    setResult('siteLoadManagement', [
      {
        isEnabled: true,
        siteId: 'site-1',
        strategy: 'equal_share',
        appliedAllocations: applied,
        appliedAt,
      },
    ]);
    setResult('chargingStations', [
      { id: 'sta_1', stationId: 'CS-001', isOnline: true, loadPriority: 5, circuitId: 'c1' },
      { id: 'sta_2', stationId: 'CS-002', isOnline: true, loadPriority: 5, circuitId: 'c2' },
    ]);
    setResult('connectors', [
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '100' },
      { stationId: 'sta_2', evseDbId: 'evse_2', maxPowerKw: '100' },
    ]);
    setResult('chargingSessions', [{ stationId: 'sta_1' }, { stationId: 'sta_2' }]);
    setResult('meterValues', []);
    setResult('evChargingNeeds', []);
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 400,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: 'tfm_1',
      },
    ]);
    setResult('transformers', [
      {
        id: 'tfm_1',
        kind: 'service',
        name: 'Service',
        phases: 1,
        secondaryVoltageV: 240,
        safetyMarginKw: '0',
        fedFromPanelId: null,
        maxContinuousKw: '60',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'A',
        breakerRatingAmps: 100,
        maxContinuousKw: '40',
        phaseConnections: null,
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'B',
        breakerRatingAmps: 100,
        maxContinuousKw: '40',
        phaseConnections: null,
      },
    ]);
    setResult('unmanagedLoads', []);
    setResult('siteEnergyAssets', [
      {
        id: 'ena_bat',
        type: 'battery',
        name: 'Battery',
        capacityKwh: 100,
        peakKwp: null,
        inverterKw: '30',
        maxDischargeKw: '20',
        maxChargeKw: '20',
        phases: 1,
        connectionTransformerId: 'tfm_1',
        connectionPanelId: null,
        gridCharging: 'possible',
        reservePercent: 10,
        telemetry: 'api',
        readingTtlSeconds: TTL_S,
      },
    ]);
  }

  function reading(measuredAt: Date | null): void {
    setResult(
      'energyAssetReadings',
      measuredAt == null
        ? []
        : [
            {
              assetId: 'ena_bat',
              reportedAt: measuredAt,
              receivedAt: measuredAt,
              powerKw: '20',
              availableKw: '20',
              socPercent: '80',
              source: 'api',
            },
          ],
    );
  }

  interface Profile {
    stationId: string;
    id: number;
    stackLevel: number;
    validTo?: string;
    limit: number;
  }

  function sentProfiles(): Profile[] {
    return pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as Record<string, unknown>)
      .filter((c) => c['action'] === 'SetChargingProfile')
      .map((c) => {
        const payload = c['payload'] as Record<string, unknown>;
        const profile = payload['chargingProfile'] as Record<string, unknown>;
        const schedule = (profile['chargingSchedule'] as Array<Record<string, unknown>>)[0];
        const period = (schedule?.['chargingSchedulePeriod'] as Array<{ limit: number }>)[0];
        return {
          stationId: c['stationId'] as string,
          id: profile['id'] as number,
          stackLevel: profile['stackLevel'] as number,
          ...(typeof profile['validTo'] === 'string' ? { validTo: profile['validTo'] } : {}),
          limit: period?.limit ?? -1,
        };
      });
  }

  function storedApplied(): Array<Record<string, unknown>> {
    const call = [...dbState.updateCalls]
      .reverse()
      .find((c) => c.table === 'siteLoadManagement' && c.values['appliedAllocations'] != null);
    return (call?.values['appliedAllocations'] ?? []) as Array<Record<string, unknown>>;
  }

  function held(allocatedKw: number, creditUntil: string): Array<Record<string, unknown>> {
    return ['1', '2'].map((n) => ({
      stationId: `CS-00${n}`,
      stationDbId: `sta_${n}`,
      allocatedKw,
      allocatedBaseKw: 20,
      limit: acceptedLimit(20),
      credit: { limit: acceptedLimit(allocatedKw), until: creditUntil },
    }));
  }

  it('builds the credit profile one stack level up, with its own id and an end', () => {
    const validTo = new Date('2026-11-04T12:00:30.000Z');
    const credit = buildLoadManagementProfile(
      40_000,
      new Date('2026-11-04T12:00:00Z'),
      undefined,
      validTo,
    )['chargingProfile'] as Record<string, unknown>;
    expect(credit).toMatchObject({
      id: LOAD_MANAGEMENT_PROFILE_ID + 1,
      stackLevel: LOAD_MANAGEMENT_CREDIT_STACK_LEVEL,
      chargingProfilePurpose: 'ChargingStationMaxProfile',
      validTo: '2026-11-04T12:00:30.000Z',
    });
    const base = buildLoadManagementProfile(20_000, new Date())['chargingProfile'] as Record<
      string,
      unknown
    >;
    expect(base['stackLevel']).toBe(1);
    expect(base['validTo']).toBeUndefined();
    expect(isLoadManagementProfile(base)).toBe(true);
    // A reply to the credit profile is not the reply to the station limit:
    // a station that refuses it keeps the lower limit and is no fixed load.
    expect(isLoadManagementProfile(credit)).toBe(false);
  });

  it('keeps the credit id within the int32 range above a high MaxExternalConstraintsId', () => {
    expect(loadManagementProfileId('2147483647') + 1).toBeLessThanOrEqual(2_147_483_647);
  });

  it('sends the limit without readings at stack level 1 and the credited limit until one clock margin before the reading ends', async () => {
    const measuredAt = new Date(Date.now() - 5_000);
    site([
      { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 30, limit: acceptedLimit(30) },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 30, limit: acceptedLimit(30) },
    ]);
    reading(measuredAt);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The credit profile ends one clock margin before the reading (review M1).
    const validTo = new Date(
      measuredAt.getTime() + TTL_S * 1000 - CREDIT_CLOCK_MARGIN_MS,
    ).toISOString();
    const profiles = sentProfiles();
    expect(profiles).toEqual(
      expect.arrayContaining([
        { stationId: 'CS-001', id: LOAD_MANAGEMENT_PROFILE_ID, stackLevel: 1, limit: 20_000 },
        { stationId: 'CS-002', id: LOAD_MANAGEMENT_PROFILE_ID, stackLevel: 1, limit: 20_000 },
        {
          stationId: 'CS-001',
          id: LOAD_MANAGEMENT_PROFILE_ID + 1,
          stackLevel: 2,
          validTo,
          limit: 40_000,
        },
        {
          stationId: 'CS-002',
          id: LOAD_MANAGEMENT_PROFILE_ID + 1,
          stackLevel: 2,
          validTo,
          limit: 40_000,
        },
      ]),
    );
    expect(profiles).toHaveLength(4);
    // The stack level 1 cuts go out before the credit raises.
    const firstRaise = profiles.findIndex((p) => p.stackLevel === 2);
    expect(profiles.slice(firstRaise).every((p) => p.stackLevel === 2)).toBe(true);
    // Without the credit the stations hold 40 kW: the 60 kW transformer less
    // the 20 kW the battery may draw from the grid once its reading is stale.
    const base = profiles.filter((p) => p.stackLevel === 1).reduce((sum, p) => sum + p.limit, 0);
    expect(base).toBe(40_000);
    expect(storedApplied()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stationDbId: 'sta_1',
          allocatedKw: 40,
          allocatedBaseKw: 20,
          credit: {
            limit: expect.objectContaining({
              state: 'awaiting',
              sentKw: 40,
              mightKw: 0,
            }) as unknown,
            until: validTo,
          },
        }),
      ]),
    );
  });

  it('sends no credit profile to a station whose credit is unknown, only its clear (H1)', async () => {
    const measuredAt = new Date(Date.now() - 5_000);
    site([
      {
        stationId: 'CS-001',
        stationDbId: 'sta_1',
        allocatedKw: 30,
        limit: acceptedLimit(30),
        credit: { limit: { state: 'unknown', mightKw: null }, until: '9999-12-31T23:59:59.000Z' },
      },
      { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 30, limit: acceptedLimit(30) },
    ]);
    reading(measuredAt);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    const profiles = sentProfiles();
    // CS-001 is counted unlimited and gets no credit profile until its clear resolved.
    expect(profiles.some((p) => p.stationId === 'CS-001' && p.stackLevel === 2)).toBe(false);
    expect(profiles.some((p) => p.stationId === 'CS-001' && p.stackLevel === 1)).toBe(true);
    const clears = pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => JSON.parse(c[1]) as { stationId: string; action: string })
      .filter((c) => c.action === 'ClearChargingProfile');
    expect(clears.map((c) => c.stationId)).toEqual(['CS-001']);
    const stored = storedApplied().find((e) => e['stationDbId'] === 'sta_1');
    expect(stored?.['credit']).toMatchObject({
      until: '9999-12-31T23:59:59.000Z',
      limit: { state: 'clearing' },
    });
  });

  it('gives a station that takes no stack level 2 the limit without readings only', async () => {
    site(
      [
        { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, limit: acceptedLimit(20) },
        { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 20, limit: acceptedLimit(20) },
      ],
      null,
    );
    reading(new Date());
    setResult('stationConfigurations', [
      { stationId: 'sta_2', variable: 'ChargeProfileMaxStackLevel', value: '1' },
    ]);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    const profiles = sentProfiles();
    expect(profiles.filter((p) => p.stationId === 'CS-002')).toEqual([
      { stationId: 'CS-002', id: LOAD_MANAGEMENT_PROFILE_ID, stackLevel: 1, limit: 20_000 },
    ]);
    expect(profiles.filter((p) => p.stationId === 'CS-001' && p.stackLevel === 2)).toHaveLength(1);
  });

  it('sends only the credit profiles again when a newer reading carries the credit past an end that is close', async () => {
    const heldUntil = new Date(Date.now() + LOAD_MANAGEMENT_CREDIT_RESEND_MS - 5_000).toISOString();
    site(held(40, heldUntil));
    const measuredAt = new Date();
    reading(measuredAt);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The credit profile ends one clock margin before the reading (review M1).
    const validTo = new Date(
      measuredAt.getTime() + TTL_S * 1000 - CREDIT_CLOCK_MARGIN_MS,
    ).toISOString();
    expect(sentProfiles()).toEqual([
      {
        stationId: 'CS-001',
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        validTo,
        limit: 40_000,
      },
      {
        stationId: 'CS-002',
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        validTo,
        limit: 40_000,
      },
    ]);
    const logged = dbState.insertCalls.map((c) => c.values as Record<string, unknown>);
    expect(logged.map((v) => v['kind'])).toEqual(['credit']);
    expect(logged[0]?.['entries']).toEqual([
      expect.objectContaining({ stationOcppId: 'CS-001', stackLevel: 2, refresh: true }),
      expect.objectContaining({ stationOcppId: 'CS-002', stackLevel: 2, refresh: true }),
    ]);
    const until = (e: Record<string, unknown>): unknown =>
      (e['credit'] as { until?: string } | undefined)?.until;
    expect(storedApplied().every((e) => until(e) === validTo)).toBe(true);
  });

  it('sends no credit profile once the site lock moved to another worker', async () => {
    const heldUntil = new Date(Date.now() + LOAD_MANAGEMENT_CREDIT_RESEND_MS - 5_000).toISOString();
    site(held(40, heldUntil));
    reading(new Date());
    dbState.fence.holds = false;

    await runLoadManagementCycle(makeLogger(), 'site-1');

    expect(dbState.lastClaim.input).not.toBeNull();
    expect(sentProfiles()).toEqual([]);
  });

  it('resends only the station whose end is close and keeps the end of the other', async () => {
    const closeEnd = new Date(Date.now() + LOAD_MANAGEMENT_CREDIT_RESEND_MS - 5_000).toISOString();
    const farEnd = new Date(Date.now() + 10 * LOAD_MANAGEMENT_CREDIT_RESEND_MS).toISOString();
    const [first, second] = held(40, closeEnd);
    site([first, { ...second, credit: { ...(second?.['credit'] as object), until: farEnd } }]);
    const measuredAt = new Date();
    reading(measuredAt);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    // The credit profile ends one clock margin before the reading (review M1).
    const validTo = new Date(
      measuredAt.getTime() + TTL_S * 1000 - CREDIT_CLOCK_MARGIN_MS,
    ).toISOString();
    expect(sentProfiles()).toEqual([
      {
        stationId: 'CS-001',
        id: LOAD_MANAGEMENT_PROFILE_ID + 1,
        stackLevel: 2,
        validTo,
        limit: 40_000,
      },
    ]);
    const stored = new Map(
      storedApplied().map((e) => [
        e['stationDbId'],
        (e['credit'] as { until?: string } | undefined)?.until,
      ]),
    );
    expect(stored.get('sta_1')).toBe(validTo);
    expect(stored.get('sta_2')).toBe(farEnd);
  });

  it('clears the applied time when the credit resend cannot be published', async () => {
    const heldUntil = new Date(Date.now() + LOAD_MANAGEMENT_CREDIT_RESEND_MS - 5_000).toISOString();
    site(held(40, heldUntil));
    reading(new Date());
    pubsubState.publish.mockRejectedValue(new Error('redis down'));

    await runLoadManagementCycle(makeLogger(), 'site-1');

    expect(
      dbState.updateCalls.some(
        (c) =>
          c.table === 'siteLoadManagement' &&
          'appliedAt' in c.values &&
          c.values['appliedAt'] === null,
      ),
    ).toBe(true);
  });

  it('fits the start allowances of idle stations without the credit, since they go out with no end (A5, I1)', async () => {
    // Each idle station holds 30 kW and its minimum is 30 kW: with the credit
    // both fit the 60 kW transformer, without it the battery is a 20 kW load
    // and only one fits.
    site(
      ['1', '2'].map((n) => ({
        stationId: `CS-00${n}`,
        stationDbId: `sta_${n}`,
        allocatedKw: 30,
        limit: acceptedLimit(30),
      })),
      null,
    );
    setResult('chargingStations', [
      {
        id: 'sta_1',
        stationId: 'CS-001',
        isOnline: true,
        loadPriority: 5,
        circuitId: 'c1',
        loadMinPowerKw: '30',
      },
      {
        id: 'sta_2',
        stationId: 'CS-002',
        isOnline: true,
        loadPriority: 5,
        circuitId: 'c2',
        loadMinPowerKw: '30',
      },
    ]);
    setResult('chargingSessions', []);
    reading(new Date());

    await runLoadManagementCycle(makeLogger(), 'site-1');

    const base = sentProfiles().filter((p) => p.stackLevel === 1);
    expect(base.map((p) => p.limit).sort((a, b) => a - b)).toEqual([0, 30_000]);
    expect(sentProfiles().some((p) => p.stackLevel === 2 && p.limit > 0)).toBe(false);
  });

  it('replaces the credit at the limit without readings when the reading ends within the clock margin (owner decision)', async () => {
    // A station whose clock runs behind would keep the credit past the reading,
    // so the CSMS ends it while the reading still holds.
    const measuredAt = new Date(Date.now() - (TTL_S - 10) * 1000);
    site(held(40, new Date(measuredAt.getTime() + TTL_S * 1000).toISOString()));
    reading(measuredAt);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    const credit = sentProfiles().find((p) => p.stackLevel === 2 && p.stationId === 'CS-001');
    expect(credit?.limit).toBe(20_000);
    expect(Date.parse(credit?.validTo ?? '')).toBeGreaterThan(Date.now() + 50_000);
  });

  it('replaces a credit profile that still holds with the lower limit once the reading is gone', async () => {
    const heldUntil = new Date(Date.now() + 20_000).toISOString();
    site(held(40, heldUntil));
    reading(null);

    await runLoadManagementCycle(makeLogger(), 'site-1');

    const profiles = sentProfiles();
    // The replacement outlasts the clock margin, so it, not the old profile, holds.
    const credit = profiles.find((p) => p.stackLevel === 2 && p.stationId === 'CS-001');
    expect(credit?.limit).toBe(20_000);
    expect(Date.parse(credit?.validTo ?? '')).toBeGreaterThan(Date.parse(heldUntil));
    expect(profiles).toEqual(
      expect.arrayContaining([
        { stationId: 'CS-001', id: LOAD_MANAGEMENT_PROFILE_ID, stackLevel: 1, limit: 20_000 },
      ]),
    );
    expect(profiles).toHaveLength(4);
  });

  it('computes the limits without readings from the stale battery load and no credit', () => {
    const circuit = (id: string): HierarchyNode => ({
      type: 'circuit',
      id,
      name: id,
      maxContinuousKw: 40,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [makeStation({ id: `sta_${id}`, stationId: `CS-${id}`, maxPowerKw: 100 })],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
    });
    const freshUntil = new Date(Date.now() + 30_000);
    const root: HierarchyNode = {
      ...circuit('root'),
      type: 'transformer',
      maxContinuousKw: 60,
      stations: [],
      supplyCreditKw: 20,
      supplyLoadKw: 0,
      fallbackSupplyLoadKw: 20,
      fallbackSupplySinglePhaseLoadKw: 20,
      energyAssets: [
        {
          id: 'ena_bat',
          name: 'Battery',
          type: 'battery',
          phases: 1,
          telemetry: 'api',
          connection: 'transformer',
          state: 'fresh',
          creditKw: 20,
          loadKw: 0,
          creditApplied: true,
          readingReceivedAt: new Date(),
          socPercent: 80,
          freshUntil,
        },
      ],
      children: [circuit('a'), circuit('b')],
    };
    const stripped = withoutAssetReadings([root])[0];
    expect(stripped?.supplyCreditKw).toBeUndefined();
    expect(stripped?.supplyLoadKw).toBe(20);
    // The tree it came from is unchanged.
    expect(root.supplyCreditKw).toBe(20);

    const allocations = computeHierarchicalAllocation([root], 'equal_share');
    const stations = [
      makeStation({ id: 'sta_a', stationId: 'CS-a' }),
      makeStation({ id: 'sta_b', stationId: 'CS-b', maxStackLevel: 1 }),
    ];
    const longBeforeEnd = freshUntil.getTime() - 10 * 60_000;
    const split = splitCreditLimits(
      [root],
      'equal_share',
      new Map(),
      allocations,
      stations,
      longBeforeEnd,
    );
    expect(split.baseKw).toEqual(new Map([['sta_a', 20]]));
    expect(split.allocations.find((a) => a.stationDbId === 'sta_b')?.allocatedKw).toBe(20);
    // The profile ends one clock margin before the reading (review M1): a station
    // whose clock lags by the margin drops it by the time the reading ends.
    expect(split.validToMs).toBe(freshUntil.getTime() - CREDIT_CLOCK_MARGIN_MS);
    // A credit that would last one cycle or less is not sent: every station gets
    // its limit without it.
    const near = freshUntil.getTime() - (CREDIT_CLOCK_MARGIN_MS + LOAD_MANAGEMENT_CYCLE_MS);
    const justBefore = splitCreditLimits(
      [root],
      'equal_share',
      new Map(),
      allocations,
      stations,
      near - 1,
    );
    expect(justBefore.validToMs).toBe(freshUntil.getTime() - CREDIT_CLOCK_MARGIN_MS);
    const late = splitCreditLimits([root], 'equal_share', new Map(), allocations, stations, near);
    expect(late.validToMs).toBeNull();
    expect(late.baseKw.size).toBe(0);
    expect(late.allocations.find((a) => a.stationDbId === 'sta_a')?.allocatedKw).toBe(20);
  });

  it('orders every profile against the limit it replaces', () => {
    const allocation = {
      stationId: 'CS-1',
      stationDbId: 'sta_1',
      allocatedKw: 40,
      currentDrawKw: 0,
    };
    const commands = limitCommands(
      [allocation],
      new Map([['sta_1', 30]]),
      new Map([['sta_1', { baseKw: 20, previousBaseKw: 25, validTo: new Date() }]]),
    );
    const { cuts, raises } = cutsBeforeRaises(commands, (c) => c.enforcedKw);
    expect(cuts.map((c) => c.kw)).toEqual([20]);
    expect(raises.map((c) => [c.kw, c.validTo != null])).toEqual([[40, true]]);
    expect(
      limitCommands(
        [allocation],
        new Map(),
        new Map([['sta_1', { baseKw: 20, validTo: new Date() }]]),
        true,
      ),
    ).toHaveLength(1);
  });
});

describe('remembered energy assets of sites the cycle no longer reads', () => {
  it('forgets a deleted site and drops sites not read for the maximum age', async () => {
    setResult('siteEnergyAssets', []);
    setResult('transformers', []);
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 200,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
        phaseConnections: null,
        transformerId: null,
      },
    ]);
    setResult('circuits', []);
    setResult('unmanagedLoads', []);
    await buildSiteHierarchy('site-a', [], { log: makeLogger() });
    await buildSiteHierarchy('site-b', [], { log: makeLogger() });
    expect(rememberedEnergyAssetSiteIds().sort()).toEqual(['site-a', 'site-b']);

    forgetRememberedEnergyAssets('site-a');
    expect(rememberedEnergyAssetSiteIds()).toEqual(['site-b']);

    pruneRememberedEnergyAssets(Date.now() + REMEMBERED_ENERGY_ASSETS_MAX_AGE_MS - 1_000);
    expect(rememberedEnergyAssetSiteIds()).toEqual(['site-b']);
    pruneRememberedEnergyAssets(Date.now() + REMEMBERED_ENERGY_ASSETS_MAX_AGE_MS + 1_000);
    expect(rememberedEnergyAssetSiteIds()).toEqual([]);
  });
});

describe('load management review (v0.1.53)', () => {
  function circuit(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'circuit',
      id: 'c1',
      name: 'Circuit 1',
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 3,
      breakerRatingAmps: 100,
      voltageV: 230,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }
  const acSession = (n: number, phases: string | null): EvseSessionInfo =>
    makeSession({
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      evseNumber: n,
      kind: 'ac',
      ratingKw: 7.4,
      ratingA: 32,
      phases,
    });

  it('counts a station split per phase at its busiest share on every phase (H0)', () => {
    // A split station with cars on L1 and L2 is sent one limit for every phase
    // (three times its busiest share), so a third car that plugs in on L3
    // before the next cycle can draw that share of L3 too. The other station
    // is on an L3 circuit; together they must fit L3.
    const split = makeStation({
      id: 's1',
      stationId: 'CS-001',
      maxPowerKw: 100,
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [acSession(1, 'L1'), acSession(2, 'L2')],
    });
    const other = makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 30 });
    const panel = circuit({
      type: 'panel',
      id: 'p1',
      maxContinuousKw: 1000,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [
        circuit({ id: 'c3', phaseConnections: 'L1L2L3', stations: [split] }),
        circuit({ id: 'cL3', phases: 1, phaseConnections: 'L3', stations: [other] }),
      ],
    });
    const result = computeHierarchicalAllocation([panel], 'equal_share');
    const a1 = result.find((a) => a.stationDbId === 's1')?.allocatedKw ?? 0;
    const a2 = result.find((a) => a.stationDbId === 's2')?.allocatedKw ?? 0;
    const perPhaseKw = stationProfileWatts(a1, { L1: 0.5, L2: 0.5, L3: 0 }) / 1000 / 3;
    expect(perPhaseKw + a2).toBeLessThanOrEqual(30 + 1e-6);
    expect(a1).toBeGreaterThan(0);
    expect(a2).toBeGreaterThan(0);
  });

  it('gives idle stations their start allowance and keeps an offline one at its held limit (H0)', () => {
    const idle = makeStation({
      id: 's1',
      stationId: 'CS-001',
      hasActiveSession: false,
      maxPowerKw: 22,
      circuitPhases: 3,
      circuitVoltageV: 230,
    });
    const idleMin = { ...idle, id: 's2', stationId: 'CS-002', minPowerKw: 2 };
    const offline = { ...idle, id: 's3', stationId: 'CS-003', isOnline: false };
    const offlineNew = { ...idle, id: 's4', stationId: 'CS-004', isOnline: false };
    const charging = { ...idle, id: 's5', stationId: 'CS-005', hasActiveSession: true };
    const reserved = { ...idle, id: 's6', stationId: 'CS-006' };
    const rates = new Map(
      ['s1', 's2', 's3', 's4', 's5', 's6'].map((id) => [
        id,
        { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 },
      ]),
    );
    const online = idleAllowances(
      [idle, idleMin, offline, offlineNew, charging, reserved],
      new Map([['s6', 9]]),
      rates,
    );
    expect(online.map((a) => [a.stationDbId, a.allocatedKw, a.limitedBy])).toEqual([
      ['s1', (6 * 230 * 3) / 1000, 'idle_allowance'],
      ['s2', 2, 'idle_allowance'],
    ]);
    // Offline stations are reserved at what they may draw: the limit they
    // accepted, else (nothing known) their maximum.
    const held = limitReservations(
      [offline, offlineNew],
      [
        { stationId: 'CS-003', stationDbId: 's3', allocatedKw: 11, limit: acceptedLimit(11) },
      ] as never,
      { nowMs: Date.now() },
    );
    expect([...held]).toEqual([
      ['s3', 11],
      ['s4', 22],
    ]);
  });

  it('counts an idle station allowance as fixed load of its circuit (H0)', () => {
    const idle = makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false });
    const busy = makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 });
    const node = circuit({ maxContinuousKw: 30, phases: 1, stations: [idle, busy] });
    const panel = circuit({
      type: 'panel',
      id: 'p1',
      phases: 1,
      maxContinuousKw: 1000,
      children: [node],
    });
    const [only] = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s1', 4.14]]));
    expect(only?.stationDbId).toBe('s2');
    expect(only?.allocatedKw).toBeCloseTo(30 - 4.14, 6);
  });

  it('maps session phases through the EVSE rotation, unknown ones on every phase (H3)', () => {
    const sessions = [acSession(1, 'L1'), acSession(2, 'L1')];
    // EVSE 2 has its L1 on the circuit L3.
    const rotated = alignSessionPhases(sessions, (s) => (s.evseNumber === 2 ? 'TRS' : 'RST'));
    expect(rotated.map((s) => s.phases)).toEqual(['L1', 'L3']);
    const unknown = alignSessionPhases(sessions, (s) => (s.evseNumber === 2 ? null : 'RST'));
    expect(unknown.map((s) => s.phases)).toEqual(['L1', null]);
    // One session shares no phase with another: its phases stay.
    expect(alignSessionPhases([acSession(1, 'L2')], () => null).map((s) => s.phases)).toEqual([
      'L2',
    ]);
    expect(
      reportedEvseRotations({
        component: 'OCPP',
        evseId: null,
        variable: 'ConnectorPhaseRotation',
        value: '0.RST, 1.RTS, 2.Unknown',
      }),
    ).toEqual([[1, 'RTS']]);
    expect(
      reportedEvseRotations({
        component: 'EVSE',
        evseId: 2,
        variable: 'PhaseRotation',
        value: 'srt',
      }),
    ).toEqual([[2, 'SRT']]);
    expect(
      reportedEvseRotations({
        component: 'ChargingStation',
        evseId: null,
        variable: 'PhaseRotation',
        value: 'RST',
      }),
    ).toEqual([]);
  });

  it('caps a settled session demand at its measured draw and gives the rest away (M3)', () => {
    const now = Date.parse('2026-06-04T11:00:00Z');
    const startedAt = new Date(now - 5 * 60_000);
    const slow = { ...acSession(1, 'L1L2L3'), startedAt, drawKw: 4, heldLimitKw: 11 };
    const fast = { ...acSession(2, 'L1L2L3'), startedAt, drawKw: 10.9, heldLimitKw: 11 };
    expect(measuredDemandCapKw(slow, now)).toBeCloseTo(5, 6);
    expect(measuredDemandCapKw(fast, now)).toBeNull();
    expect(measuredDemandCapKw({ ...slow, startedAt: new Date(now - 30_000) }, now)).toBeNull();
    // Held at its cap and still below it: the cap stays; at the cap it goes.
    expect(measuredDemandCapKw({ ...slow, heldLimitKw: 5 }, now)).toBeCloseTo(5, 6);
    expect(measuredDemandCapKw({ ...slow, heldLimitKw: 5, drawKw: 4.9 }, now)).toBeNull();
    const station = makeStation({
      id: 's1',
      stationId: 'CS-001',
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [slow, { ...fast, ratingA: 63, ratingKw: 43 }],
    });
    const limits = computeEvseLimits(
      station,
      22,
      { rateUnit: 'A', voltageV: 230, phases: 3, profileId: 1 },
      'equal_share',
      null,
      now,
    );
    const slowLimit = limits.find((l) => l.sessionId === 'ses_1');
    const fastLimit = limits.find((l) => l.sessionId === 'ses_2');
    expect(slowLimit?.reason).toBe('measured_draw');
    expect(slowLimit?.limitKw ?? 99).toBeLessThanOrEqual(5.01);
    expect((fastLimit?.limitKw ?? 0) + (slowLimit?.limitKw ?? 0)).toBeGreaterThan(20);
  });
});

describe('second load management review (v0.1.53)', () => {
  const rateOf = { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 };
  // 32 A three-phase 230 V at 80 percent: 17.664 kW. A start allowance is
  // 6 A on three phases, 4.14 kW.
  const CIRCUIT_KW = (32 * 230 * 3 * 0.8) / 1000;
  const ALLOWANCE_KW = (6 * 230 * 3) / 1000;
  function site(stations: StationPowerInfo[]): HierarchyNode[] {
    const base = {
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      phases: 3,
      voltageV: 230,
      oversubscriptionRatio: 1,
      phaseLoad: null,
    };
    const circuit: HierarchyNode = {
      ...base,
      type: 'circuit',
      id: 'c1',
      name: 'Feeder',
      maxContinuousKw: CIRCUIT_KW,
      breakerRatingAmps: 32,
      phaseConnections: null,
      perPhaseCapacityKw: null,
      stations,
      children: [],
    };
    return [
      {
        ...base,
        type: 'panel',
        id: 'p1',
        name: 'Main',
        maxContinuousKw: 500,
        breakerRatingAmps: 800,
        phaseConnections: null,
        perPhaseCapacityKw: null,
        stations: [],
        children: [circuit],
      },
    ];
  }
  const idleStation = (n: number): StationPowerInfo =>
    makeStation({
      id: `idle${String(n)}`,
      stationId: `CS-IDLE-${String(n)}`,
      hasActiveSession: false,
      maxPowerKw: 22,
      loadPriority: n,
      rateUnit: 'A',
      circuitPhases: 3,
      circuitVoltageV: 230,
    });

  it('fits the start allowances after the active session on its circuit (review H1)', () => {
    const idle = Array.from({ length: 8 }, (_, i) => idleStation(i + 1));
    const active = makeStation({
      id: 'busy',
      stationId: 'CS-BUSY',
      maxPowerKw: 22,
      loadPriority: 1,
      rateUnit: 'A',
      circuitPhases: 3,
      circuitVoltageV: 230,
    });
    const managed = [...idle, active];
    const hierarchy = site(managed);
    const rates = new Map(managed.map((s) => [s.id, rateOf]));
    const reserved = new Map<string, number>();
    const allowances = startAllowances(hierarchy, 'equal_share', managed, reserved, rates);
    const fixed = new Map(reserved);
    for (const a of allowances) fixed.set(a.stationDbId, a.allocatedKw);
    const sessions = computeHierarchicalAllocation(hierarchy, 'equal_share', fixed);
    const busy = sessions.find((a) => a.stationDbId === 'busy')?.allocatedKw ?? 0;
    const total = [...allowances, ...sessions].reduce((sum, a) => sum + a.allocatedKw, 0);
    expect(total).toBeLessThanOrEqual(CIRCUIT_KW + 1e-6);
    // The active session keeps at least what an allowance holds.
    expect(busy).toBeGreaterThanOrEqual(ALLOWANCE_KW - 1e-6);
    // Whole allowances only, the highest priority idle stations first.
    const given = allowances.filter((a) => a.allocatedKw > 0);
    expect(given.map((a) => a.stationDbId).sort()).toEqual(['idle6', 'idle7', 'idle8']);
    for (const a of given) expect(a.allocatedKw).toBeCloseTo(ALLOWANCE_KW, 6);
    expect(allowances.every((a) => a.limitedBy === 'idle_allowance')).toBe(true);
  });

  it('leaves room for the whole minimum of a charging station, its 6 A floor included', () => {
    // Room for the 0.3 kW station minimum alone is not room for its 6 A session floor.
    const idle = Array.from({ length: 4 }, (_, i) => idleStation(i + 1));
    const busy = makeStation({
      id: 'busy',
      stationId: 'CS-BUSY',
      maxPowerKw: 22,
      minPowerKw: 0.3,
      loadPriority: 9,
      rateUnit: 'W',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [makeSession({ phases: 'L1' })],
    });
    const managed = [...idle, busy];
    const hierarchy = site(managed);
    const rates = new Map<string, StationRate>([
      ...idle.map((s) => [s.id, rateOf] as const),
      [busy.id, { ...rateOf, rateUnit: 'W' as const }],
    ]);
    const floor = stationMinKw(busy);
    expect(floor).toBeGreaterThan(1);
    const allowances = startAllowances(hierarchy, 'equal_share', managed, new Map(), rates);
    const fixed = new Map<string, number>();
    for (const a of allowances) fixed.set(a.stationDbId, a.allocatedKw);
    const sessions = computeHierarchicalAllocation(hierarchy, 'equal_share', fixed);
    const busyKw = sessions.find((a) => a.stationDbId === 'busy')?.allocatedKw ?? 0;
    expect(busyKw).toBeGreaterThanOrEqual(floor - 1e-6);
    expect(allowances.some((a) => a.allocatedKw > 0)).toBe(true);
  });

  it('gives every idle station its allowance when the circuit holds them', () => {
    const idle = [idleStation(1), idleStation(2)];
    const fitted = fitIdleAllowances(
      site(idle),
      'equal_share',
      idle,
      new Map(),
      idleAllowances(idle, new Map(), new Map(idle.map((s) => [s.id, rateOf]))),
      new Map(idle.map((s) => [s.id, rateOf])),
    );
    expect(fitted.map((a) => a.allocatedKw)).toEqual([ALLOWANCE_KW, ALLOWANCE_KW]);
  });

  it('fits each idle allowance inside the smallest unit box of its station (third review 3)', () => {
    // A 7.4 kW minimum on a station whose smallest box is a 10 A single-phase fuse.
    const boxes = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
      { unitId: 'u2', kind: 'ac' as const, maxCurrentA: 10, phases: 1, maxPowerKw: null },
    ];
    const withBoxes = (n: number, rateUnit: 'A' | 'W'): StationPowerInfo => ({
      ...idleStation(n),
      minPowerKw: 7.4,
      rateUnit,
      usesUnits: true,
      unitBudgets: boxes,
    });
    const amps = withBoxes(1, 'A');
    const watts = withBoxes(2, 'W');
    const idle = [amps, watts];
    const rates = new Map<string, StationRate>([
      [amps.id, rateOf],
      [watts.id, { ...rateOf, rateUnit: 'W' }],
    ]);
    const fitted = fitIdleAllowances(
      site(idle),
      'equal_share',
      idle,
      new Map(),
      idleAllowances(idle, new Map(), rates),
      rates,
    );
    // A limit: 8 A on every phase holds the single-phase box to 8 A, so in the
    // station's terms (three phases) it is 8 x 230 V x 3 = 5.52 kW (review M3).
    expect(fitted[0]?.allocatedKw).toBeCloseTo((10 * 0.8 * 230 * 3) / 1000, 6);
    // W limit: the worst case puts all of it on the box's one phase, 1.84 kW too.
    expect(fitted[1]?.allocatedKw).toBeCloseTo((10 * 0.8 * 230) / 1000, 6);
    // A three-phase box under an A limit counts its three phases.
    expect(smallestUnitBudgetKw({ ...amps, unitBudgets: [boxes[0]!] }, rateOf)).toBeCloseTo(
      (32 * 0.8 * 230 * 3) / 1000,
      6,
    );
    // Under a W limit the same box holds only one phase's worth.
    expect(
      smallestUnitBudgetKw({ ...watts, unitBudgets: [boxes[0]!] }, { ...rateOf, rateUnit: 'W' }),
    ).toBeCloseTo((32 * 0.8 * 230) / 1000, 6);
    // A DC box counts its kW at 80 percent; no box, no cap.
    expect(
      smallestUnitBudgetKw(
        {
          ...amps,
          unitBudgets: [
            { unitId: 'd', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 5 },
          ],
        },
        rateOf,
      ),
    ).toBeCloseTo(4, 6);
    expect(smallestUnitBudgetKw(idleStation(3), rateOf)).toBeNull();
  });

  it('reads the highest latest phase current of each EVSE for the measured-draw cap (review H3)', () => {
    const rows = [
      // Newest first.
      { evseDbId: 'evs_1', value: '15.5', phase: 'L1' },
      { evseDbId: 'evs_1', value: '7', phase: 'L2' },
      { evseDbId: 'evs_1', value: '31', phase: 'L1' },
      { evseDbId: 'evs_2', value: 'x', phase: 'L1' },
      { evseDbId: null, value: '40', phase: 'L1' },
    ];
    expect([...latestEvsePhaseCurrentA(rows)]).toEqual([['evs_1', 15.5]]);
  });

  it('reads the line phases first, else the phase-less reading, never the neutral (third review 8)', () => {
    const rows = [
      // Newest first. evs_1 reports per phase: the neutral and a phase-less total do not count.
      { evseDbId: 'evs_1', value: '40', phase: 'N' },
      { evseDbId: 'evs_1', value: '45', phase: null },
      { evseDbId: 'evs_1', value: '12', phase: 'L1-N' },
      { evseDbId: 'evs_1', value: '16', phase: 'L2' },
      // evs_2 reports no phase: its newest phase-less reading.
      { evseDbId: 'evs_2', value: '20', phase: null },
      { evseDbId: 'evs_2', value: '30', phase: null },
      // evs_3 reports only the neutral and a line to line value: nothing counts.
      { evseDbId: 'evs_3', value: '25', phase: 'N' },
      { evseDbId: 'evs_3', value: '25', phase: 'L1-L2' },
    ];
    expect(new Map(latestEvsePhaseCurrentA(rows))).toEqual(
      new Map([
        ['evs_1', 16],
        ['evs_2', 20],
      ]),
    );
  });
});

describe('raises wait for the stations to confirm the cuts', () => {
  const allocations: AllocationResult[] = [
    { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
    { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
  ];
  const previousKw = new Map([
    ['sta_1', 10],
    ['sta_2', 20],
  ]);
  const sentTo = (): string[] =>
    pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);

  it('publishes a raise only after the station accepted the cut', async () => {
    const cut: { answer: (() => void) | null } = { answer: null };
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      pubsubState.answer(channel, message);
      const command = JSON.parse(message) as { stationId: string; commandId?: string };
      if (channel === 'ocpp_commands' && command.stationId === 'CS-002') {
        cut.answer = () => {
          const raw = JSON.stringify({
            commandId: command.commandId,
            response: { status: 'Accepted' },
          });
          for (const handler of pubsubState.handlers.get('ocpp_command_results') ?? []) {
            handler(raw);
          }
        };
      }
    });

    const send = dispatchAllocations(
      'site-1',
      allocations,
      makeLogger(),
      new Date(),
      new Map(),
      previousKw,
    );
    await vi.waitFor(() => expect(cut.answer).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sentTo()).toEqual(['CS-002']);
    cut.answer?.();
    await expect(send).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  it('holds the raises back when the station refuses the cut', async () => {
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002'
        ? { response: { status: 'Rejected' } }
        : { response: { status: 'Accepted' } };
    const log = makeLogger();

    await expect(
      dispatchAllocations('site-1', allocations, log, new Date(), new Map(), previousKw),
    ).resolves.toBe(false);
    expect(sentTo()).toEqual(['CS-002']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ raiseCount: 1 }),
      'Load management limit raises held back after a failed cut',
    );
  });

  it('holds the raises back when the cut is not answered in time', async () => {
    vi.useFakeTimers();
    try {
      pubsubState.reply = (command) =>
        command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
      const log = makeLogger();
      const send = dispatchAllocations(
        'site-1',
        allocations,
        log,
        new Date(),
        new Map(),
        previousKw,
      );
      await vi.advanceTimersByTimeAsync(LOAD_MANAGEMENT_CUT_CONFIRM_MS + 1);
      await expect(send).resolves.toBe(false);
      expect(sentTo()).toEqual(['CS-002']);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ stationId: 'CS-002' }),
        'Load management limit cut not answered in time, raises held back',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a first limit with the cuts: a station with no known limit is unlimited (review item 6)', async () => {
    const first: AllocationResult = {
      stationId: 'CS-003',
      stationDbId: 'sta_3',
      allocatedKw: 4.14,
      currentDrawKw: 0,
      limitedBy: 'idle_allowance',
    };
    const { cuts, raises } = splitCutsAndRaises(
      [allocations[1] as AllocationResult, first],
      previousKw,
    );
    expect(cuts.map((a) => a.stationDbId)).toEqual(['sta_2', 'sta_3']);
    expect(raises).toEqual([]);
    // Every cut goes out at once (nothing waits on them when no raise follows).
    pubsubState.reply = () => null;
    await expect(
      dispatchAllocations(
        'site-1',
        [allocations[1] as AllocationResult, first],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo().sort()).toEqual(['CS-002', 'CS-003']);
  });

  it('keeps the first limit of a station with a session with the cuts', () => {
    const { cuts } = splitCutsAndRaises(
      [{ stationId: 'CS-004', stationDbId: 'sta_4', allocatedKw: 11, currentDrawKw: 0 }],
      new Map(),
    );
    expect(cuts.map((a) => a.stationDbId)).toEqual(['sta_4']);
  });

  it('waits for no answer to a limit that lowers nothing', async () => {
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    await expect(
      dispatchAllocations(
        'site-1',
        [
          { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
          { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 20, currentDrawKw: 0 },
        ],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  it('waits for no answer when no raise follows the cuts', async () => {
    pubsubState.reply = () => null;
    await expect(
      dispatchAllocations(
        'site-1',
        [{ stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 }],
        makeLogger(),
        new Date(),
        new Map(),
        previousKw,
      ),
    ).resolves.toBe(true);
    expect(sentTo()).toEqual(['CS-002']);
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
  const idle = (id: string): StationPowerInfo =>
    makeStation({ id, stationId: id.toUpperCase(), maxPowerKw: 22, hasActiveSession: false });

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
  describe('the start allowance while a session charges (D4, I10)', () => {
    const session = (id: string): NonNullable<StationPowerInfo['sessions']>[number] =>
      ({
        sessionId: id,
        transactionId: id,
        evseNumber: 1,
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
    const inA = new Map([['s1', { rateUnit: 'A' as const, voltageV: 230, phases: 3 }]]);
    // A charging station is retried only while a known limit bounds it (`mightKw`, I10).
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
        inA,
        mightKw == null ? new Map() : new Map([['s1', mightKw]]),
      ).get('s1');

    it('sends the room when it holds 6 A on every circuit phase', () => {
      expect(retry(charger('s1'), 10)).toBeCloseTo(10, 6);
      expect(retry(charger('s1'), 4.2)).toBeCloseTo(4.2, 6);
    });

    it('holds a charging station no limit bounds: no retry of any size (I10)', () => {
      expect(retry(charger('s1'), 10, 22, null)).toBeUndefined();
      expect(retry(charger('s1'), 0, 22, null)).toBeUndefined();
    });

    it('sends its floor up to what it might enforce when the room holds less', () => {
      // 6 A on every phase as an A limit is 4.14 kW: a 1.5 kW room still gets it.
      expect(retry(charger('s1'), 1.5)).toBeCloseTo(4.14, 6);
      expect(retry(charger('s1'), 4)).toBeCloseTo(4.14, 6);
      // A single-phase car needs 6 A too, which an A limit holds on every phase.
      const onePhase = charger('s1', {
        sessions: [{ ...session('c'), phases: 1 } as never],
      });
      expect(retry(onePhase, 2)).toBeCloseTo(4.14, 6);
      // Two sessions of a station limited as a whole need 12 A.
      const two = charger('s1', { sessions: [session('a'), session('b')] });
      expect(retry(two, 6)).toBeCloseTo(8.28, 6);
      expect(retry(two, 8.3)).toBeCloseTo(8.3, 6);
    });

    it('takes a minimum above 6 A, and a reservation below the allowance', () => {
      expect(retry(charger('s1', { minPowerKw: 6 }), 5)).toBeCloseTo(6, 6);
      expect(retry(charger('s1', { minPowerKw: 6 }), 7)).toBeCloseTo(7, 6);
      expect(retry(charger('s1'), 10, 3)).toBeCloseTo(3, 6);
    });

    it('never raises what the station might enforce, and never sends 0 W while charging', () => {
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
          inA,
          new Map([['s1', mightKw]]),
        ).get('s1');
      // A lost record that might enforce 3 kW is sent at most 3 kW, below its allowance.
      expect(withMight(charger('s1'), 1, 3)).toBeCloseTo(3, 6);
      // With no room it is still sent its floor up to what it might enforce, never 0 W.
      expect(retry(charger('s1'), 0)).toBeCloseTo(4.14, 6);
      // Nothing it might enforce: held, never 0 W.
      expect(withMight(charger('s1'), 0, 0)).toBeUndefined();
      // An idle station is still sent 0 when it gets no room.
      const idle = charger('s1', { hasActiveSession: false, sessions: [] });
      expect(retry(idle, 0)).toBe(0);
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
      // maximum and retried (a known limit bounds it). s2 takes the rest.
      const result = await allocateSite({
        siteId: 'site-1',
        strategy: 'equal_share',
        hierarchy: site(s1),
        stations: [s1],
        previous: [
          {
            stationId: 'S1',
            stationDbId: 's1',
            allocatedKw: 22,
            limit: acceptedLimit(22),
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
      const retry = result.retries.find((r) => r.stationDbId === 's1');
      expect(retry?.allocatedKw).toBeGreaterThan(0);
      const limits = result.evseLimits.get('s1') ?? [];
      expect(limits).toHaveLength(2);
      // The retry carries every session at 6 A or pauses the rest.
      for (const l of limits) {
        expect(l.limitA == null || l.limitA === 0 || l.limitA >= 6 - 1e-6).toBe(true);
      }
    });

    it('holds four charging DC stations no limit bounds and limits them once their sessions end (I10)', async () => {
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
      // Cycle 1: none limited yet, each reserved at its 50 kW maximum and charging:
      // each is held, sent nothing, until its session ends.
      const first = await allocate(null);
      expect(first.retries).toEqual([]);
      expect([...first.heldStations].sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
      expect([...first.reservedKw.keys()].sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
      // The sessions end: the next cycle sends each its limit, fitted alone.
      stations = stations.map((st) => ({ ...st, hasActiveSession: false, sessions: [] }));
      const second = await allocate(null);
      expect([...second.heldStations]).toEqual([]);
      expect(second.retries.map((r) => r.stationDbId).sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
      for (const r of second.retries) expect(r.allocatedKw).toBeLessThanOrEqual(22 + 1e-6);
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
          limit: acceptedLimit(kw),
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

    it('limits a held station once every EVSE reports Available after a lost Ended (I10, M-c)', async () => {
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
      // A car still plugged in keeps the hold.
      const plugged = await allocate([dc('d1', false)]);
      expect([...plugged.heldStations]).toEqual(['d1']);
      expect(plugged.retries).toEqual([]);
    });

    it('holds a station taking W with a known bound and no room, never 0 W, and sends it the room', () => {
      const inW = new Map([['s1', { rateUnit: 'W' as const, voltageV: 230, phases: 3 }]]);
      const sendW = (roomKw: number): number | undefined =>
        reservedStationLimitsKw(
          site(charger('s1', { rateUnit: 'W', minPowerKw: 0 })),
          'equal_share',
          new Map([['s1', 22]]),
          othersLeaving(roomKw),
          ['s1'],
          new Map(),
          inW,
          new Map([['s1', 22]]),
        ).get('s1');
      expect(sendW(0)).toBeUndefined();
      // A W limit counts in full on every phase: 3 kW of room is 1 kW on the phase left.
      expect(sendW(3)).toBeCloseTo(1, 6);
    });

    it('gives a station limited per EVSE the 6 A floors of all its sessions', () => {
      const two = charger('s1', {
        balancingMode: 'evse',
        sessions: [
          { ...session('a'), kind: 'ac', evseNumber: 1 } as never,
          { ...session('b'), kind: 'ac', evseNumber: 2 } as never,
        ],
      });
      // No session is paused at 0 A: both keep their 6 A floors (D6).
      expect(retry(two, 1)).toBeCloseTo(8.28, 6);
    });
  });
});

describe('send ordering on the enforced limit (review items 1, 2, 4, 7, 8)', () => {
  const sentTo = (): string[] =>
    pubsubState.publish.mock.calls
      .filter((c) => c[0] === 'ocpp_commands')
      .map((c) => (JSON.parse(c[1]) as { stationId: string }).stationId);
  const cutAndRaise: AllocationResult[] = [
    { stationId: 'CS-001', stationDbId: 'sta_1', allocatedKw: 20, currentDrawKw: 0 },
    { stationId: 'CS-002', stationDbId: 'sta_2', allocatedKw: 5, currentDrawKw: 0 },
  ];
  const previous = new Map([
    ['sta_1', 10],
    ['sta_2', 20],
  ]);

  it('holds the raise when the site lock is lost while the cut is pending (item 4)', async () => {
    const cut: { answer: (() => void) | null } = { answer: null };
    pubsubState.reply = () => null;
    pubsubState.publish.mockImplementation(async (channel: string, message: string) => {
      const command = JSON.parse(message) as { stationId: string; commandId?: string };
      if (channel === 'ocpp_commands' && command.stationId === 'CS-002') {
        cut.answer = () => {
          const raw = JSON.stringify({
            commandId: command.commandId,
            response: { status: 'Accepted' },
          });
          for (const handler of pubsubState.handlers.get('ocpp_command_results') ?? [])
            handler(raw);
        };
      }
    });
    const log = makeLogger();
    const send = dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
      log,
    );
    await vi.waitFor(() => expect(cut.answer).not.toBeNull());
    // Another worker took the site (cycle_fence bumped) while the cut was pending.
    dbState.fence.holds = false;
    cut.answer?.();
    const outcome = await send;
    expect(sentTo()).toEqual(['CS-002']);
    expect(outcome.sent).toBe(false);
    expect(outcome.heldCommandIds.map((h) => h.stationDbId)).toEqual(['sta_1']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'site-1' }),
      'Load management raises held back, the site lock was lost',
    );
  });

  it('awaits no cut of a station counted at its reservation (item 7)', async () => {
    // The station refuses every limit and never answers: the raise still goes out.
    pubsubState.reply = (command) =>
      command.stationId === 'CS-002' ? null : { response: { status: 'Accepted' } };
    const outcome = await dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous, {
        reserved: new Set(['sta_2']),
      }),
      makeLogger(),
    );
    expect(outcome).toMatchObject({ sent: true, failures: [], heldCommandIds: [] });
    expect(sentTo()).toEqual(['CS-002', 'CS-001']);
  });

  it('sends the cut unconfirmed when replies cannot be received, and holds the raise (item 8)', async () => {
    pubsubState.subscribeFails = true;
    const log = makeLogger();
    const outcome = await dispatchAllocationSend(
      'site-1',
      prepareAllocationSend(cutAndRaise, new Date(), new Map(), previous),
      log,
    );
    expect(sentTo()).toEqual(['CS-002']);
    expect(outcome.sent).toBe(false);
    expect(outcome.failures).toEqual([
      expect.objectContaining({ stationDbId: 'sta_2', target: 'station', kind: 'timeout' }),
    ]);
    expect(outcome.heldCommandIds.map((h) => h.stationDbId)).toEqual(['sta_1']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-002' }),
      'Load management limit cut replies cannot be received, the cut is sent unconfirmed',
    );
  });
});

describe('clears that can remove the load management limit (review 8)', () => {
  const none: {
    chargingProfilePurpose: string | null;
    stackLevel: number | null;
    evseId: number | null;
  } = { chargingProfilePurpose: null, stackLevel: null, evseId: null };

  it('matches the station limit and credit ids only, never an EVSE limit TxProfile id', () => {
    const profileId = LOAD_MANAGEMENT_PROFILE_ID + 50;
    const byId = (id: number) =>
      clearRemovesLoadManagementProfile({ ...none, chargingProfileId: id }, profileId);
    expect(byId(profileId)).toBe(true);
    expect(byId(profileId + 1)).toBe(true);
    expect(byId(LOAD_MANAGEMENT_PROFILE_ID)).toBe(false);
    expect(byId(chargingNeedsProfileId('CS-001', 'tx-1'))).toBe(false);
  });

  it('matches criteria a station max profile at stack level 1 or 2 on EVSE 0 meets', () => {
    const rule = (c: Partial<typeof none>) =>
      clearRemovesLoadManagementProfile(
        { ...none, chargingProfileId: null, ...c },
        LOAD_MANAGEMENT_PROFILE_ID,
      );
    expect(rule({})).toBe(true);
    expect(rule({ chargingProfilePurpose: 'ChargePointMaxProfile', stackLevel: 2 })).toBe(true);
    expect(rule({ chargingProfilePurpose: 'TxProfile' })).toBe(false);
    expect(rule({ stackLevel: 0 })).toBe(false);
    expect(rule({ evseId: 1 })).toBe(false);
  });
});

describe('session floors that do not fit (D6)', () => {
  function circuit(stations: StationPowerInfo[]): HierarchyNode[] {
    return [
      {
        type: 'panel',
        id: 'p1',
        name: 'Panel 1',
        maxContinuousKw: 100,
        safetyMarginKw: 0,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        stations: [],
        children: circuitNodes(stations),
        phases: 1,
        breakerRatingAmps: 100,
        voltageV: 230,
        oversubscriptionRatio: 1.0,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
      },
    ];
  }
  function circuitNodes(stations: StationPowerInfo[]): HierarchyNode[] {
    return [
      {
        type: 'circuit',
        id: 'c1',
        name: 'Circuit 1',
        maxContinuousKw: 3,
        safetyMarginKw: 0,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        stations,
        children: [],
        phases: 1,
        breakerRatingAmps: 16,
        voltageV: 230,
        oversubscriptionRatio: 1.0,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
      },
    ];
  }
  const acSession = (id: string, evseNumber: number, startedAt: string) =>
    ({
      sessionId: id,
      transactionId: `tx-${id}`,
      evseNumber,
      evseDbId: `evs-${id}`,
      kind: 'ac',
      ratingKw: 7.36,
      ratingA: 32,
      tariffId: null,
      tariffMaxCurrentA: null,
      phases: null,
      startedAt: new Date(startedAt),
    }) as never;
  const charger = (id: string, extra: Partial<StationPowerInfo>): StationPowerInfo =>
    makeStation({
      id,
      stationId: id.toUpperCase(),
      circuitId: 'c1',
      maxPowerKw: 22,
      rateUnit: 'A',
      circuitVoltageV: 230,
      circuitPhases: 1,
      ...extra,
    });
  // u: two sessions, 6 A each on 230 V is 2.76 kW; t: one session, priority higher.
  const site = () => {
    const u = charger('u', {
      loadPriority: 1,
      sessions: [
        acSession('u-early', 1, '2026-11-27T08:00:00Z'),
        acSession('u-late', 2, '2026-11-27T09:00:00Z'),
      ],
    });
    const t = charger('t', {
      loadPriority: 5,
      sessions: [acSession('t-1', 1, '2026-11-27T08:30:00Z')],
    });
    return { u, t };
  };
  const run = (u: StationPowerInfo, t: StationPowerInfo, previousExtra: object = {}) =>
    allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: circuit([u, t]),
      stations: [u, t],
      previous: [
        {
          stationId: 'U',
          stationDbId: 'u',
          allocatedKw: 3,
          limit: acceptedLimit(3),
          ...previousExtra,
        },
        { stationId: 'T', stationDbId: 't', allocatedKw: 3, limit: acceptedLimit(3) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
  const kwOf = (result: { allocations: AllocationResult[] }, id: string): number =>
    result.allocations.find((a) => a.stationDbId === id)?.allocatedKw ?? Number.NaN;

  it('sends every station at least its session floors, never 0 A to a car', async () => {
    const { u, t } = site();
    const result = await run(u, t);
    // u is cut first but sent its two 1.38 kW floors; t its one, though they do not fit.
    expect(kwOf(result, 'u')).toBeCloseTo(2.76, 6);
    expect(kwOf(result, 't')).toBeCloseTo(1.38, 6);
  });

  it('sends the base limit under a credit at least the session floors (I11)', async () => {
    const b = charger('b', { sessions: [acSession('b-1', 1, '2026-11-27T08:00:00Z')] });
    const [c1] = circuitNodes([b]);
    if (c1 == null) throw new Error('no circuit');
    // Without the battery reading the root has no room: the base share is 0.
    const root: HierarchyNode = {
      ...c1,
      type: 'transformer',
      id: 'root',
      maxContinuousKw: 3,
      stations: [],
      supplyCreditKw: 3,
      supplyLoadKw: 0,
      fallbackSupplyLoadKw: 3,
      fallbackSupplySinglePhaseLoadKw: 3,
      energyAssets: [
        {
          id: 'ena_bat',
          name: 'Battery',
          type: 'battery',
          phases: 1,
          telemetry: 'api',
          connection: 'transformer',
          state: 'fresh',
          creditKw: 3,
          loadKw: 0,
          creditApplied: true,
          readingReceivedAt: new Date(),
          socPercent: 80,
          freshUntil: new Date(Date.now() + 10 * 60_000),
        },
      ],
      children: [c1],
    };
    const result = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: [root],
      stations: [b],
      previous: [
        { stationId: 'B', stationDbId: 'b', allocatedKw: 3, limit: acceptedLimit(3) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
    expect(kwOf(result, 'b')).toBeGreaterThan(1.38);
    // When the credit ends the base is in force: never below the 1.38 kW floor.
    expect(result.baseKw.get('b')).toBeCloseTo(1.38, 6);
  });

  it('ends the latest session of the lowest-priority station whose floors do not fit', async () => {
    const { u, t } = site();
    const result = await run(u, t);
    expect(result.sessionStops).toEqual([
      { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
    ]);
  });

  it('sends no second stop while one in flight lets the floors fit', async () => {
    const { u, t } = site();
    const stop = { sessionId: 'u-late', transactionId: 'tx-u-late', commandId: 'c1' };
    const result = await run(u, t, { sessionStops: [{ ...stop, sentAtMs: Date.now() }] });
    expect(result.sessionStops).toEqual([]);
    // The ended session keeps counting at its floor until the station reports it ended.
    expect(kwOf(result, 'u')).toBeCloseTo(2.76, 6);
    // A stop that timed out ends nothing: the next session goes.
    const late = await run(u, t, { sessionStops: [{ ...stop, sentAtMs: 1 }] });
    expect(late.sessionStops?.map((s) => s.sessionId)).toEqual(['u-early']);
  });

  it('ends as many sessions in one cycle as the floors need', async () => {
    const { u, t } = site();
    const [panel] = circuit([u, t]);
    const [c1] = panel?.children ?? [];
    if (panel == null || c1 == null) throw new Error('no circuit');
    const result = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: [{ ...panel, children: [{ ...c1, maxContinuousKw: 1.5 }] }],
      stations: [u, t],
      previous: [
        { stationId: 'U', stationDbId: 'u', allocatedKw: 1, limit: acceptedLimit(1) },
        { stationId: 'T', stationDbId: 't', allocatedKw: 1, limit: acceptedLimit(1) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
    expect(result.sessionStops?.map((s) => s.sessionId)).toEqual(['u-late', 'u-early']);
  });

  it('ends a session of a station held for its Charging Limit Check, which holds profiles only', async () => {
    const { u, t } = site();
    const held = { ...u, limitCheck: { open: true, pendingTestProfiles: 0 } };
    const result = await run(held, t);
    // u is reserved at the 3 kW it holds: after its latest session the floors still do not fit.
    expect(result.sessionStops).toEqual([
      { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
      { stationDbId: 't', stationId: 'T', sessionId: 't-1', transactionId: 'tx-t-1' },
    ]);
  });

  it('never ends a session of a charging station no limit bounds (I10)', async () => {
    const { u, t } = site();
    const result = await run(u, t, { limit: { state: 'refused', mightKw: null } });
    // u refused its limit: it is held until its sessions end, so t's session ends instead.
    expect(result.sessionStops).toEqual([
      { stationDbId: 't', stationId: 'T', sessionId: 't-1', transactionId: 'tx-t-1' },
    ]);
  });

  it('ends a session of a station whose limit reply is lost (I11)', async () => {
    const { u, t } = site();
    const result = await run(u, t, {
      limit: { state: 'lost', commandId: 'c1', sentKw: 3, mightKw: 3, sentInW: false },
    });
    expect(result.sessionStops?.[0]).toEqual({
      stationDbId: 'u',
      stationId: 'U',
      sessionId: 'u-late',
      transactionId: 'tx-u-late',
    });
  });
});
