// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The module mocks and their state shared by the load management service tests.
// Each test file mocks the modules with these factories; the state is one
// instance per test file.

import { entriesAfterNothingSent } from '@evtivity/load-rules/load-limit-failures';
import { vi } from 'vitest';

// Distinct table identities so the db mock can route results by `.from(table)`.
// Each table is a tagged object; the chainable select mock reads `__table`.
export type TableName =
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
  | 'stationUnits'
  | 'stationLimitChecks'
  | 'sites';

// vi.hoisted so the mutable state is constructed before the vi.mock factories run
// and is referenceable from both the factory and the test bodies.
export const creditLogState = (() => ({
  ids: new Map<string, number[]>(),
  fails: false,
  calls: [] as Array<{ stationDbIds: string[]; since: Date }>,
}))();

export const dbState = (() => {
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
    'stationUnits',
    'stationLimitChecks',
    'sites',
  ]) {
    tables[name] = { __table: name };
  }

  // results: TableName -> rows[] returned by a select rooted at that table.
  const results = new Map<string, unknown[]>();
  // What the select of each table was ordered by.
  const orderedBy = new Map<string, unknown[]>();
  Object.assign(tables['chargingStations'] ?? {}, { stationId: 'station_id' });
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
  const fence = { holds: true, turnedOff: false };
  // The row storeLoadManagementSendOutcome locks (null: the last claim's entries),
  // the entries it stored, and the log entries marked not sent.
  const outcome: {
    locked: unknown;
    stored: unknown[][];
    notSent: Array<{ stationDbId: string; commandId: string; reply: string }>;
    entriesNotSent: string[];
  } = { locked: null, stored: [], notSent: [], entriesNotSent: [] };

  function reset(): void {
    outcome.locked = null;
    outcome.stored.length = 0;
    outcome.notSent.length = 0;
    outcome.entriesNotSent.length = 0;
    results.clear();
    orderedBy.clear();
    insertCalls.length = 0;
    updateCalls.length = 0;
    updateReturning.rows = [{ id: 1 }];
    lastClaim.input = null;
    fence.holds = true;
    fence.turnedOff = false;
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
    chain['orderBy'] = (...columns: unknown[]) => {
      if (fromTable != null) orderedBy.set(fromTable, columns);
      return chain;
    };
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
    // The newest finished Charging Limit Check per station (the pause proof read).
    selectDistinctOn: vi.fn(() => makeSelectChain()),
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
    orderedBy,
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
})();

/** The `@evtivity/database` mock. */
export function databaseMock(): Record<string, unknown> {
  return {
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
    // Refused only when load management is off, never by the fence.
    loseUnsentCommands: vi.fn((_sql: unknown, _siteId: string, commandIds: Set<string>) => {
      if (dbState.fence.turnedOff) return Promise.resolve(false);
      const locked = dbState.outcome.locked ?? dbState.outcome.stored.at(-1) ?? null;
      dbState.outcome.stored.push(entriesAfterNothingSent(locked, commandIds));
      return Promise.resolve(true);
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
    markAllocationEntriesNotSent: vi.fn((commandIds: string[]) => {
      dbState.outcome.entriesNotSent.push(...commandIds);
      return Promise.resolve();
    }),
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
    stationUnits: dbState.tables['stationUnits'],
    stationLimitChecks: dbState.tables['stationLimitChecks'],
    isOperatorStation: vi.fn(() => 'OPERATOR_STATION'),
    // Raw queries (the delegated panels of a site): none.
    client: () => Promise.resolve([]),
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
  };
}

/** The `drizzle-orm` mock. */
export function drizzleMock(): Record<string, unknown> {
  return {
    eq: vi.fn(),
    and: vi.fn(),
    gte: vi.fn(),
    inArray: vi.fn(),
    sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
    asc: vi.fn((column: unknown) => ({ asc: column })),
    desc: vi.fn(),
    isNotNull: vi.fn(),
    isNull: vi.fn(),
  };
}

// PubSub stub injected via setPubSub so applyAllocations/broadcastLoadUpdate publish
// against a controllable spy instead of the no-op fallback.
// Each SetChargingProfile published with a commandId is answered on the
// results channel, as the OCPP server's command listener does. `reply`
// picks the station's answer; null sends none. A command that asks for a sent
// marker (`notifySent`) gets it when it goes out: at once, or after `timing`'s
// `sentAfterMs` (null: never), with the answer `replyAfterMs` after that.
export const pubsubState = (() => {
  const handlers = new Map<string, Set<(raw: string) => void>>();
  const state = {
    handlers,
    reply: (_command: { stationId: string }): Record<string, unknown> | null => ({
      response: { status: 'Accepted' },
    }),
    publish: vi.fn<(channel: string, message: string) => Promise<void>>(),
    answer: (_channel: string, _message: string): void => undefined,
    timing: (_command: {
      stationId: string;
    }): { sentAfterMs: number | null; replyAfterMs: number } | null => null,
    // True: replies cannot be received (the no-op pub/sub without Redis).
    subscribeFails: false,
  };
  const answer = (channel: string, message: string): void => {
    if (channel !== 'ocpp_commands') return;
    const command = JSON.parse(message) as {
      stationId: string;
      commandId?: string;
      notifySent?: boolean;
    };
    if (command.commandId == null) return;
    const deliver = (raw: string): void => {
      for (const handler of handlers.get('ocpp_command_results') ?? []) handler(raw);
    };
    const reply = state.reply(command);
    const raw = reply == null ? null : JSON.stringify({ commandId: command.commandId, ...reply });
    const marker = JSON.stringify({ commandId: command.commandId, sent: true });
    const timing = state.timing(command);
    if (timing == null) {
      queueMicrotask(() => {
        if (command.notifySent === true) deliver(marker);
        if (raw != null) deliver(raw);
      });
      return;
    }
    if (timing.sentAfterMs == null) return;
    setTimeout(() => {
      if (command.notifySent === true) deliver(marker);
      if (raw != null) setTimeout(() => deliver(raw), timing.replyAfterMs);
    }, timing.sentAfterMs);
  };
  state.answer = answer;
  state.publish.mockImplementation(async (channel: string, message: string) => {
    answer(channel, message);
  });
  return state;
})();

/** The `@evtivity/lib/pubsub-instance` mock. */
export async function pubsubInstanceMock(): Promise<Record<string, unknown>> {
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
}
