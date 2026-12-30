// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import type { Logger } from '@evtivity/lib';
import type {
  AuthorizeContext,
  AuthorizeContextRules,
  AuthorizeDecision,
  AuthorizeTokenInput,
} from '../../authorization/authorize-context.js';
import {
  clearIssuedCentralTokens,
  rememberIssuedCentralToken,
} from '../../authorization/issued-central-tokens.js';

type Row = Record<string, unknown>;
interface UsageRead {
  states: { kind: string; scope: string; limit: number; used: number }[];
  reached: { kind: string; scope: string; limit: number; used: number } | null;
  alertPercent: number | null;
  energyLimitWh: null;
}
type Cond =
  | { op: 'eq' | 'ne'; col: string; val: unknown }
  | { op: 'in' | 'nin'; col: string; vals: unknown[] }
  | { op: 'lowerEq'; col: string; val: unknown }
  | { op: 'and'; conds: Cond[] }
  | { op: 'or'; conds: Cond[] }
  | undefined;

const h = vi.hoisted(() => {
  const TABLE = Symbol('table');
  function table(name: string, cols: string[]): Record<string | symbol, unknown> {
    const t: Record<string | symbol, unknown> = { [TABLE]: name };
    for (const c of cols) t[c] = { col: c };
    return t;
  }
  const state: {
    TABLE: symbol;
    table: typeof table;
    tables: Record<string, Row[] | Error>;
    queries: { table: string; cond: Cond }[];
    freeVend: boolean | Error;
    roaming: boolean;
    accountCredit: { fleetId: string; remainingCents: number } | null | Error;
    accountCreditCalls: string[];
    fleetCardCredit: 'unbillable' | { fleetId: string; remainingCents: number } | null | Error;
    fleetCardCreditCalls: string[];
    cardLimit: { remainingCents: number } | null | Error;
    /** What a start at the station is worth. */
    startWorth: number | Error;
    startReads: Record<string, unknown>[];
    worthReads: Record<string, unknown>[];
    accountBilling: { fleetId: string } | null | Error;
    usage: UsageRead | null | Error;
    usageCalls: { tokenId: string | null; fleetId: string | null; driverId: string | null }[];
    chargePlace: { allowed: boolean } | null | Error;
    vehicle: {
      vehicleId: string;
      driverId: string;
      driverIsActive: boolean;
      blocked: boolean;
    } | null;
    blockedVehicle: { vehicleId: string; driverId: string } | null;
    vehicleOwners: string[];
    autochargeOn: boolean;
    vehicleLookups: { value: string; type: string }[];
    accountCreditExclusions: ({ stationId: string; transactionId: string } | undefined)[];
    sessionsAtOnceSetting: number | Error;
    sessionsAtOnceReads: number;
  } = {
    TABLE,
    table,
    tables: {},
    queries: [],
    freeVend: false,
    roaming: false,
    accountCredit: null,
    accountCreditCalls: [],
    fleetCardCredit: null,
    fleetCardCreditCalls: [],
    cardLimit: null,
    startWorth: 1,
    startReads: [],
    worthReads: [],
    accountBilling: null,
    usage: null,
    usageCalls: [],
    chargePlace: null,
    vehicle: null,
    blockedVehicle: null,
    vehicleOwners: [],
    autochargeOn: true,
    vehicleLookups: [],
    accountCreditExclusions: [],
    sessionsAtOnceSetting: 1,
    sessionsAtOnceReads: 0,
  };
  return state;
});

function matches(row: Row, cond: Cond): boolean {
  if (cond == null) return true;
  if (cond.op === 'and') return cond.conds.every((c) => matches(row, c));
  if (cond.op === 'or') return cond.conds.some((c) => matches(row, c));
  if (cond.op === 'eq') return row[cond.col] === cond.val;
  if (cond.op === 'in') return cond.vals.includes(row[cond.col]);
  if (cond.op === 'nin') return !cond.vals.includes(row[cond.col]);
  if (cond.op === 'lowerEq') {
    return String(row[cond.col]).toLowerCase() === String(cond.val).toLowerCase();
  }
  return 'val' in cond && row[cond.col] !== cond.val;
}

// A select, optionally with the one left join the pipeline makes (driver
// tokens to drivers): each row gets the joined driver's isActive as
// `driverIsActive`, null without a match. Recorded as one query.
function whereFor(t: Record<string | symbol, unknown>, join?: { table: string; on: Cond }) {
  return (cond: Cond) => {
    let pending: Promise<Row[]> | null = null;
    const run = (): Promise<Row[]> => {
      if (pending == null) {
        const name = t[h.TABLE] as string;
        h.queries.push({ table: name, cond });
        const data = h.tables[name] ?? [];
        pending =
          data instanceof Error
            ? Promise.reject(data)
            : Promise.resolve(
                data
                  .filter((r) => matches(r, cond))
                  .map((r) => {
                    const on = join?.on;
                    if (join == null || on == null || on.op !== 'eq') return r;
                    const joined = h.tables[join.table];
                    const list = Array.isArray(joined) ? joined : [];
                    const joinCol = (on.val as { col: string }).col;
                    const match = list.find((j) => j[joinCol] === r[on.col]);
                    return { ...r, driverIsActive: match == null ? null : match['isActive'] };
                  }),
              );
      }
      return pending;
    };
    return {
      limit: () => run(),
      then: (resolve: (v: Row[]) => unknown, reject: (e: unknown) => unknown): Promise<unknown> =>
        run().then(resolve, reject),
    };
  };
}

const selectFn = vi.fn(() => ({
  from: (t: Record<string | symbol, unknown>) => ({
    where: whereFor(t),
    leftJoin: (j: Record<string | symbol, unknown>, on: Cond) => ({
      where: whereFor(t, { table: j[h.TABLE] as string, on }),
    }),
  }),
}));

/** The driver error of an unreachable database, wrapped as drizzle-orm wraps it. */
const dbDown = (): Error =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  });

vi.mock('@evtivity/database', async () => ({
  // The real station token rule, on this file's mocked driverTokens.
  ...(await vi.importActual<Record<string, unknown>>(
    '../../../../database/src/lib/station-token-match.js',
  )),
  ...(await vi.importActual<Record<string, unknown>>('../../../../database/src/lib/pg-errors.js')),
  stationStartWorthCents: (start: Record<string, unknown>) => {
    h.worthReads.push(start);
    return h.startWorth instanceof Error
      ? Promise.reject(h.startWorth)
      : Promise.resolve(h.startWorth);
  },
  resolveAccountBilling: () =>
    h.accountBilling instanceof Error
      ? Promise.reject(h.accountBilling)
      : Promise.resolve(h.accountBilling ?? (h.accountCredit as { fleetId: string } | null)),
  readUsageLimits: (
    _sql: unknown,
    subject: { tokenId: string | null; fleetId: string | null; driverId: string | null },
  ) => {
    h.usageCalls.push(subject);
    return h.usage instanceof Error ? Promise.reject(h.usage) : Promise.resolve(h.usage);
  },
  getSessionsAtOncePerCard: () => {
    h.sessionsAtOnceReads++;
    return h.sessionsAtOnceSetting instanceof Error
      ? Promise.reject(h.sessionsAtOnceSetting)
      : Promise.resolve(h.sessionsAtOnceSetting);
  },
  loadCardChargePlace: () =>
    h.chargePlace instanceof Error ? Promise.reject(h.chargePlace) : Promise.resolve(h.chargePlace),
  db: { select: selectFn },
  client: {},
  loadDriverAccountCredit: (
    _sql: unknown,
    driverId: string,
    options?: { excludeTransaction?: { stationId: string; transactionId: string } | undefined },
  ) => {
    h.accountCreditCalls.push(driverId);
    h.accountCreditExclusions.push(options?.excludeTransaction);
    return h.accountCredit instanceof Error
      ? Promise.reject(h.accountCredit)
      : Promise.resolve(h.accountCredit);
  },
  // The rule itself: limit-room.test.ts (database). Here: what is left against the worth.
  readStartRefusal: (
    _sql: unknown,
    start: { tokenId: string | null; worthCents: number; excludeTransaction?: unknown },
  ) => {
    h.startReads.push(start);
    const credit = start.tokenId != null ? h.fleetCardCredit : h.accountCredit;
    for (const read of [h.cardLimit, credit])
      if (read instanceof Error) return Promise.reject(read);
    const left = (read: unknown): number =>
      read == null ? Infinity : (read as { remainingCents: number }).remainingCents;
    const kind =
      start.tokenId != null && left(h.cardLimit) < start.worthCents
        ? 'card_spend'
        : left(credit) < start.worthCents
          ? 'fleet_credit'
          : null;
    return Promise.resolve(kind == null ? null : { kind, limitCents: 1000, usedCents: 1000 });
  },
  loadFleetCardAccountCredit: (_sql: unknown, fleetId: string) => {
    h.fleetCardCreditCalls.push(fleetId);
    return h.fleetCardCredit instanceof Error
      ? Promise.reject(h.fleetCardCredit)
      : Promise.resolve(h.fleetCardCredit);
  },
  evses: h.table('evses', ['id', 'stationId', 'evseId']),
  driverTokens: h.table('driver_tokens', [
    'id',
    'driverId',
    'fleetId',
    'idToken',
    'tokenType',
    'isActive',
    'expiresAt',
    'revokedAt',
    'prepaidBalanceCents',
    'monthlyLimitCents',
    'concurrentSessionLimit',
  ]),
  drivers: h.table('drivers', ['id', 'isActive']),
  guestSessions: h.table('guest_sessions', ['sessionToken', 'status', 'stationOcppId']),
  ocpiExternalTokens: h.table('ocpi_external_tokens', ['uid', 'isValid', 'whitelist', 'tokenData']),
  resolveOcpiTokenOwner: async (input: { tokenUid: string }) => {
    const { ocpiOwnerFromRows } = await import('../helpers/ocpi-token-owner.js');
    const rows = await whereFor({ [h.TABLE]: 'ocpi_external_tokens' })({
      op: 'eq',
      col: 'uid',
      val: input.tokenUid,
    }).limit();
    return ocpiOwnerFromRows(rows);
  },
  chargingSessions: h.table('charging_sessions', [
    'id',
    'tokenId',
    'status',
    'stationId',
    'transactionId',
    'vehicleId',
    'autocharge',
  ]),
  chargingStations: h.table('charging_stations', ['id', 'stationId']),
  findAutochargeVehicle: vi.fn((capture: { value: string; type: string }) => {
    h.vehicleLookups.push(capture);
    return Promise.resolve(h.vehicle);
  }),
  findBlockedVehicle: vi.fn(() => Promise.resolve(h.blockedVehicle)),
  findVehicleIdOwners: vi.fn(() => Promise.resolve(h.vehicleOwners)),
  isAutochargeEnabledForStation: vi.fn(() => Promise.resolve(h.autochargeOn)),
  isRoamingEnabled: vi.fn(() => Promise.resolve(h.roaming)),
  isSiteFreeVendEnabledByStation: vi.fn(() =>
    h.freeVend instanceof Error ? Promise.reject(h.freeVend) : Promise.resolve(h.freeVend),
  ),
}));

vi.mock('drizzle-orm', () => ({
  eq: (a: { col: string }, val: unknown) => ({ op: 'eq', col: a.col, val }),
  ne: (a: { col: string }, val: unknown) => ({ op: 'ne', col: a.col, val }),
  inArray: (a: { col: string }, vals: unknown[]) => ({ op: 'in', col: a.col, vals }),
  notInArray: (a: { col: string }, vals: unknown[]) => ({ op: 'nin', col: a.col, vals }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings[0] === 'lower(' && strings[1] === ') = lower('
      ? { op: 'lowerEq', col: (values[0] as { col: string }).col, val: values[1] }
      : { raw: strings.join('?'), values },
  and: (...conds: unknown[]) => ({ op: 'and', conds: conds.filter((c) => c != null) }),
  or: (...conds: unknown[]) => ({ op: 'or', conds: conds.filter((c) => c != null) }),
}));

const logAuthorizeAttemptMock = vi.fn().mockResolvedValue(undefined);
const startPaymentProblem = vi.hoisted(() =>
  vi.fn(() => Promise.resolve<'no_payment_method' | 'provider_unavailable' | null>(null)),
);
vi.mock('@evtivity/payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/payments')>()),
  startPaymentProblem,
  sendReachedLimitNotices,
}));

vi.mock('../../authorization/authorize-log.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../authorization/authorize-log.js')>()),
  logAuthorizeAttempt: logAuthorizeAttemptMock,
}));

const sendReachedLimitNotices = vi.hoisted(() => vi.fn(() => Promise.resolve()));

const NOW = new Date('2026-10-07T12:00:00.000Z');
const PAST = new Date('2026-10-01T00:00:00.000Z');
const FUTURE = new Date('2027-01-01T00:00:00.000Z');

let authorizeToken: typeof import('../../authorization/authorize-token.js').authorizeToken;
let recordAuthorizeDecision: typeof import('../../authorization/authorize-token.js').recordAuthorizeDecision;
let authorizeDecisionMessage: typeof import('../../authorization/authorize-token.js').authorizeDecisionMessage;
let logAuthorizeDecision: typeof import('../../authorization/authorize-token.js').logAuthorizeDecision;
let rules: typeof import('../../authorization/authorize-context.js');

beforeAll(async () => {
  rules = await import('../../authorization/authorize-context.js');
  const mod = await import('../../authorization/authorize-token.js');
  authorizeToken = mod.authorizeToken;
  recordAuthorizeDecision = mod.recordAuthorizeDecision;
  authorizeDecisionMessage = mod.authorizeDecisionMessage;
  logAuthorizeDecision = mod.logAuthorizeDecision;
}, 30_000);

const logger = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger & Record<'info' | 'debug' | 'warn' | 'error', ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  h.freeVend = false;
  h.roaming = false;
  h.tables = {};
  h.queries = [];
  h.accountCredit = null;
  h.accountCreditCalls = [];
  h.fleetCardCredit = null;
  h.fleetCardCreditCalls = [];
  h.cardLimit = null;
  h.startWorth = 1;
  h.startReads = [];
  h.worthReads = [];
  h.accountBilling = null;
  h.usage = null;
  h.usageCalls = [];
  h.chargePlace = null;
  h.vehicle = null;
  h.blockedVehicle = null;
  h.vehicleOwners = [];
  h.autochargeOn = true;
  h.vehicleLookups = [];
  h.accountCreditExclusions = [];
  h.sessionsAtOnceSetting = 1;
  h.sessionsAtOnceReads = 0;
});

afterAll(() => {
  vi.useRealTimers();
});

function token(fields: Partial<Row> & { id: string; idToken: string; tokenType: string }): Row {
  return {
    driverId: 'drv-owner',
    isActive: true,
    expiresAt: null,
    revokedAt: null,
    prepaidBalanceCents: null,
    ...fields,
  };
}

function input(
  context: AuthorizeContext,
  value: string,
  type: string | null,
  extra: Partial<AuthorizeTokenInput> = {},
): AuthorizeTokenInput {
  return {
    stationId: 'CS-001',
    stationDbId: 'sta_db_1',
    evseId: 1,
    token: { value, type },
    context,
    ocppVersion: type == null ? 'ocpp1.6' : 'ocpp2.1',
    ...extra,
  };
}

function tables(): string[] {
  return h.queries.map((q) => q.table);
}

const UNTYPED_CONTEXTS: AuthorizeContext[] = ['authorize', 'tx_start', 'tx_update'];
const TX_CONTEXTS: AuthorizeContext[] = ['tx_start', 'tx_update'];

describe('authorizeToken: free vend', () => {
  beforeEach(() => {
    h.freeVend = true;
    h.tables['driver_tokens'] = [token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443' })];
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
  ] as const)('%s (%s) accepts with a best-effort token match', async (context, type) => {
    const d = await authorizeToken(input(context, 'TAG', type), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      outcome: 'accepted',
      reason: 'free_vend',
      source: 'free_vend',
      matchedTokenId: 'tok-1',
      matchedDriverId: 'drv-owner',
      echoGroupId: false,
    });
    expect(tables()).toEqual(['driver_tokens']);
  });

  it('matches a typed token by value and type', async () => {
    const d = await authorizeToken(input('authorize', 'TAG', 'eMAID'), logger);
    expect(d.matchedTokenId).toBeNull();
  });

  it.each(UNTYPED_CONTEXTS.filter((c) => c !== 'authorize'))(
    '%s (untyped) accepts without a token match',
    async (context) => {
      const d = await authorizeToken(input(context, 'TAG', null), logger);
      expect(d).toMatchObject({ status: 'accepted', source: 'free_vend', matchedTokenId: null });
      expect(tables()).toEqual([]);
    },
  );

  it.each(TX_CONTEXTS)('%s (typed) accepts with a token match', async (context) => {
    const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ source: 'free_vend', matchedTokenId: 'tok-1' });
  });

  it.each(TX_CONTEXTS)(
    '%s (typed) checks the token when the free vend read fails',
    async (context) => {
      h.freeVend = new Error('settings down');
      const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
      expect(d).toMatchObject({ source: 'driver_token', status: 'accepted' });
      expect(logger.warn).toHaveBeenCalledTimes(1);
    },
  );

  it('authorize propagates a failed free vend read', async () => {
    h.freeVend = new Error('settings down');
    await expect(authorizeToken(input('authorize', 'TAG', null), logger)).rejects.toThrow(
      'settings down',
    );
  });

  it('accepts without a match and warns when the match lookup fails', async () => {
    h.tables['driver_tokens'] = dbDown();
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d).toMatchObject({ status: 'accepted', source: 'free_vend', matchedTokenId: null });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('authorizeToken: a failed token lookup (finding F8)', () => {
  const contexts = [
    ['authorize', null],
    ['tx_start', null],
    ['authorize', 'ISO14443'],
    ['tx_start', 'ISO14443'],
    ['tx_update', 'ISO14443'],
  ] as const;

  it.each(contexts)('%s (type %s) accepts while the database is unreachable', async (c, type) => {
    h.tables['driver_tokens'] = dbDown();
    const d = await authorizeToken(input(c, 'TAG', type), logger);
    expect(d).toMatchObject({ status: 'accepted', reason: 'db_unreachable' });
  });

  it.each(contexts)('%s (type %s) refuses when PostgreSQL refused the value', async (c, type) => {
    h.tables['driver_tokens'] = Object.assign(new Error('Failed query'), {
      cause: Object.assign(new Error('invalid byte sequence for encoding'), { code: '22021' }),
    });
    const d = await authorizeToken(input(c, 'TAG', type), logger);
    expect(d).toMatchObject({ status: 'invalid', outcome: 'db_error', reason: 'lookup_failed' });
  });
});

describe('authorizeToken: token types accepted without lookup', () => {
  it.each([
    ['MasterPass', 'no_lookup_type', true],
    ['DirectPayment', 'no_lookup_type', true],
    ['NoAuthorization', 'no_authorization', false],
  ] as const)('authorize accepts %s', async (type, source, echoGroupId) => {
    const d = await authorizeToken(input('authorize', 'X', type), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      outcome: 'accepted',
      source,
      reason: source,
      echoGroupId,
    });
    expect(tables()).toEqual([]);
  });

  it.each(TX_CONTEXTS)('%s looks MasterPass up', async (context) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'X', tokenType: 'MasterPass', isActive: false }),
    ];
    const d = await authorizeToken(input(context, 'X', 'MasterPass'), logger);
    expect(d).toMatchObject({ status: 'blocked', reason: 'inactive' });
  });
});

describe('authorizeToken: untyped identity resolution', () => {
  it.each(UNTYPED_CONTEXTS)('%s picks the usable row among several', async (context) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', revokedAt: PAST }),
      token({
        id: 'tok-2',
        idToken: 'TAG',
        tokenType: 'eMAID',
        driverId: 'drv-2',
        expiresAt: FUTURE,
        prepaidBalanceCents: 500,
      }),
    ];
    const d = await authorizeToken(input(context, 'TAG', null), logger);
    expect(d).toEqual<AuthorizeDecision>({
      status: 'accepted',
      outcome: 'accepted',
      reason: 'active',
      source: 'driver_token',
      matchedTokenId: 'tok-2',
      matchedDriverId: 'drv-2',
      expiresAt: FUTURE,
      prepaid: true,
      prepaidBalanceCents: 500,
      echoGroupId: false,
    });
  });

  it.each(UNTYPED_CONTEXTS)(
    '%s blocks an active token of a deactivated driver (driver_inactive)',
    async (context) => {
      h.tables['driver_tokens'] = [
        token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', driverId: 'drv-off' }),
      ];
      h.tables['drivers'] = [{ id: 'drv-off', isActive: false }];
      const d = await authorizeToken(input(context, 'TAG', null), logger);
      expect(d).toMatchObject({
        status: 'blocked',
        outcome: 'blocked',
        reason: 'driver_inactive',
        matchedTokenId: 'tok-1',
        matchedDriverId: 'drv-off',
      });
    },
  );

  it('accepts the token of an active driver and a token without a driver', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', driverId: 'drv-on' }),
    ];
    h.tables['drivers'] = [{ id: 'drv-on', isActive: true }];
    expect(await authorizeToken(input('authorize', 'TAG', null), logger)).toMatchObject({
      status: 'accepted',
    });
    h.tables['driver_tokens'] = [
      token({ id: 'tok-2', idToken: 'TAG2', tokenType: 'ISO14443', driverId: null }),
    ];
    expect(await authorizeToken(input('authorize', 'TAG2', null), logger)).toMatchObject({
      status: 'accepted',
    });
  });

  it('prefers Blocked over Expired when any row is inactive or revoked', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-2', idToken: 'TAG', tokenType: 'eMAID', expiresAt: PAST }),
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', isActive: false }),
    ];
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d).toMatchObject({
      status: 'blocked',
      reason: 'inactive',
      matchedTokenId: 'tok-1',
    });
  });

  it('expires when every row is only expired', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-2', idToken: 'TAG', tokenType: 'eMAID', expiresAt: PAST }),
    ];
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d).toMatchObject({ status: 'expired', reason: 'expired_at', matchedTokenId: 'tok-2' });
  });

  it('blocks a revoked and expired row', async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-1',
        idToken: 'TAG',
        tokenType: 'ISO14443',
        revokedAt: PAST,
        expiresAt: PAST,
      }),
    ];
    const d = await authorizeToken(input('tx_start', 'TAG', null), logger);
    expect(d).toMatchObject({
      status: 'blocked',
      outcome: 'blocked',
      reason: 'revoked',
    });
  });

  it('blocks the first row when none is usable or expired', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', isActive: false }),
      token({ id: 'tok-2', idToken: 'TAG', tokenType: 'eMAID', revokedAt: PAST }),
    ];
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d).toMatchObject({
      status: 'blocked',
      reason: 'inactive',
      matchedTokenId: 'tok-1',
      expiresAt: null,
    });
  });

  it.each([
    ['authorize', 'driver_id'],
    ['tx_start', 'driver_id'],
  ] as const)('%s accepts an active drv_ driver with reason %s', async (context, reason) => {
    h.tables['drivers'] = [{ id: 'drv_abc', isActive: true }];
    const d = await authorizeToken(input(context, 'drv_abc', null), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      source: 'driver_id',
      reason,
      matchedDriverId: 'drv_abc',
      matchedTokenId: null,
    });
    expect(tables()).toEqual(['driver_tokens', 'drivers']);
  });

  it('blocks an inactive drv_ driver', async () => {
    h.tables['drivers'] = [{ id: 'drv_abc', isActive: false }];
    const d = await authorizeToken(input('tx_start', 'drv_abc', null), logger);
    expect(d).toMatchObject({ status: 'blocked', reason: 'driver_inactive', source: 'driver_id' });
  });

  it('falls through to the guest lookup when no drv_ driver exists', async () => {
    const d = await authorizeToken(input('authorize', 'drv_abc', null), logger);
    expect(d.status).toBe('invalid');
    expect(tables()).toEqual(['driver_tokens', 'drivers', 'guest_sessions']);
  });

  it.each([
    ['authorize', 'payment_authorized', 'accepted'],
    ['authorize', 'charging', 'blocked'],
    ['tx_start', 'payment_authorized', 'accepted'],
    ['tx_start', 'charging', 'accepted'],
    ['tx_start', 'pending_payment', 'blocked'],
    ['tx_update', 'charging', 'accepted'],
  ] as const)('%s: guest session %s is %s', async (context, status, expected) => {
    h.tables['guest_sessions'] = [{ sessionToken: 'gst', status, stationOcppId: 'CS-001' }];
    const d = await authorizeToken(input(context, 'gst', null), logger);
    expect(d).toMatchObject({
      status: expected,
      source: 'guest',
      reason: expected === 'accepted' ? 'guest_session' : `guest_${status}`,
    });
  });

  it('ignores a guest session of another station', async () => {
    h.tables['guest_sessions'] = [
      { sessionToken: 'gst', status: 'payment_authorized', stationOcppId: 'CS-999' },
    ];
    const d = await authorizeToken(input('authorize', 'gst', null), logger);
    expect(d).toMatchObject({ status: 'invalid', outcome: 'unknown', reason: 'token_not_found' });
  });
});

describe('authorizeToken: typed identity resolution', () => {
  it.each([
    ['authorize', 'active'],
    ['tx_start', 'active'],
    ['tx_update', 'active'],
  ] as const)('%s accepts an active token with reason %s', async (context, reason) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', expiresAt: FUTURE }),
      token({ id: 'tok-2', idToken: 'TAG', tokenType: 'eMAID', revokedAt: PAST }),
    ];
    const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      reason,
      source: 'driver_token',
      matchedTokenId: 'tok-1',
      expiresAt: FUTURE,
      echoGroupId: true,
    });
  });

  it.each([
    ['authorize', { isActive: false }, 'inactive'],
    ['authorize', { revokedAt: PAST, expiresAt: PAST }, 'revoked'],
    ['tx_start', { isActive: false }, 'inactive'],
    ['tx_start', { revokedAt: PAST }, 'revoked'],
    ['tx_update', { revokedAt: PAST, expiresAt: PAST }, 'revoked'],
  ] as const)('%s blocks %o with reason %s', async (context, fields, reason) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', ...fields }),
    ];
    const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status: 'blocked',
      outcome: 'blocked',
      reason,
      matchedTokenId: 'tok-1',
      echoGroupId: false,
    });
  });

  it.each([
    ['authorize', 'expired_at'],
    ['tx_start', 'expired_at'],
  ] as const)('%s expires an expired token with reason %s', async (context, reason) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', expiresAt: PAST }),
    ];
    const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status: 'expired',
      reason,
      matchedTokenId: 'tok-1',
      expiresAt: null,
    });
  });

  it('authorize accepts an unknown Local token (needs no checking by the CSMS)', async () => {
    const d = await authorizeToken(input('authorize', 'X', 'Local'), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      outcome: 'accepted',
      reason: 'accept_when_not_found',
      source: 'accept_when_not_found',
      echoGroupId: true,
    });
  });

  describe('authorize and Central tokens (C05.FR.01)', () => {
    beforeEach(() => {
      clearIssuedCentralTokens();
    });

    it('answers an unknown Central token Invalid', async () => {
      const d = await authorizeToken(input('authorize', 'X', 'Central'), logger);
      expect(d).toMatchObject({ status: 'invalid', outcome: 'unknown', reason: 'token_not_found' });
    });

    it('accepts a Central token the CSMS sent this station in a remote start', async () => {
      rememberIssuedCentralToken('CS-001', 'RequestStartTransaction', {
        idToken: { idToken: 'RS-1', type: 'Central' },
      });
      const d = await authorizeToken(input('authorize', 'RS-1', 'Central'), logger);
      expect(d).toMatchObject({
        status: 'accepted',
        reason: 'issued_central',
        source: 'issued_central',
        echoGroupId: true,
      });
    });

    it('does not accept it at another station or after it aged out', async () => {
      rememberIssuedCentralToken('CS-002', 'RequestStartTransaction', {
        idToken: { idToken: 'RS-1', type: 'Central' },
      });
      expect(await authorizeToken(input('authorize', 'RS-1', 'Central'), logger)).toMatchObject({
        status: 'invalid',
      });
      rememberIssuedCentralToken(
        'CS-001',
        'RequestStartTransaction',
        { idToken: { idToken: 'RS-2', type: 'Central' } },
        Date.now() - 16 * 60 * 1000,
      );
      expect(await authorizeToken(input('authorize', 'RS-2', 'Central'), logger)).toMatchObject({
        status: 'invalid',
      });
    });

    it('accepts the Central token of a ReserveNow until the reservation expires', async () => {
      rememberIssuedCentralToken('CS-001', 'ReserveNow', {
        idToken: { idToken: 'operator', type: 'Central' },
        expiryDateTime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
      expect(await authorizeToken(input('authorize', 'operator', 'Central'), logger)).toMatchObject(
        { status: 'accepted', reason: 'issued_central' },
      );
    });

    it('ignores other commands and other token types', async () => {
      rememberIssuedCentralToken('CS-001', 'SetVariables', {
        idToken: { idToken: 'RS-3', type: 'Central' },
      });
      rememberIssuedCentralToken('CS-001', 'RequestStartTransaction', {
        idToken: { idToken: 'RS-4', type: 'ISO14443' },
      });
      expect(await authorizeToken(input('authorize', 'RS-3', 'Central'), logger)).toMatchObject({
        status: 'invalid',
      });
      expect(await authorizeToken(input('authorize', 'RS-4', 'Central'), logger)).toMatchObject({
        status: 'invalid',
      });
    });
  });

  it('authorize rejects an unknown ISO14443 token', async () => {
    const d = await authorizeToken(input('authorize', 'X', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'invalid', outcome: 'unknown', reason: 'token_not_found' });
  });

  it.each(TX_CONTEXTS)('%s rejects an unknown ISO14443 token (C12.FR.03)', async (context) => {
    const d = await authorizeToken(input(context, 'X', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status: 'invalid',
      outcome: 'unknown',
      reason: 'token_not_found',
      source: 'not_found',
      echoGroupId: false,
    });
  });

  it.each(
    TX_CONTEXTS.flatMap((context) =>
      ['Central', 'Local', 'DirectPayment', 'MasterPass', 'NoAuthorization'].map(
        (type) => [context, type] as const,
      ),
    ),
  )('%s accepts an unknown CSMS-issued %s token', async (context, type) => {
    const d = await authorizeToken(input(context, 'X', type), logger);
    expect(d).toMatchObject({
      status: 'accepted',
      source: 'accept_when_not_found',
      echoGroupId: true,
    });
  });

  it('queries one row by value and type', async () => {
    await authorizeToken(input('authorize', 'X', 'eMAID'), logger);
    expect(h.queries[0]?.cond).toEqual({
      op: 'and',
      conds: [
        {
          op: 'or',
          conds: [
            { op: 'eq', col: 'idToken', val: 'X' },
            {
              op: 'and',
              conds: [
                { op: 'lowerEq', col: 'idToken', val: 'X' },
                { op: 'nin', col: 'tokenType', vals: ['VIN', 'EVCCID', 'MacAddress'] },
              ],
            },
          ],
        },
        { op: 'eq', col: 'tokenType', val: 'eMAID' },
      ],
    });
  });
});

describe('authorizeToken: card ids in any letter case (issue 70)', () => {
  function card(id: string, idToken: string, extra: Record<string, unknown> = {}): Row {
    return {
      id,
      idToken,
      tokenType: 'ISO14443',
      driverId: `drv_${id}`,
      fleetId: null,
      isActive: true,
      expiresAt: null,
      revokedAt: null,
      prepaidBalanceCents: null,
      monthlyLimitCents: null,
      ...extra,
    };
  }

  it('accepts a 1.6 idTag sent in another letter case than the stored card', async () => {
    h.tables['driver_tokens'] = [card('a', 'ABCDEF12')];
    const d = await authorizeToken(input('authorize', 'abcdef12', null), logger);
    expect(d.status).toBe('accepted');
    expect(d.matchedTokenId).toBe('a');
  });

  it('accepts a 2.1 IdToken in another letter case of its type', async () => {
    h.tables['driver_tokens'] = [card('a', 'ABCDEF12')];
    const d = await authorizeToken(input('authorize', 'AbCdEf12', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(d.matchedTokenId).toBe('a');
  });

  it('keeps a blocked card blocked when the value comes in another case', async () => {
    h.tables['driver_tokens'] = [card('a', 'ABCDEF12', { isActive: false })];
    const d = await authorizeToken(input('authorize', 'abcdef12', null), logger);
    expect(d.status).toBe('blocked');
    expect(d.matchedTokenId).toBe('a');
  });

  it('uses the exact spelling of a stored case pair', async () => {
    h.tables['driver_tokens'] = [card('a', 'ABCDEF12', { isActive: false }), card('b', 'abcdef12')];
    const d = await authorizeToken(input('authorize', 'abcdef12', null), logger);
    expect(d.matchedTokenId).toBe('b');
    const blocked = await authorizeToken(input('authorize', 'ABCDEF12', null), logger);
    expect(blocked.status).toBe('blocked');
    expect(blocked.matchedTokenId).toBe('a');
  });

  it('refuses a value that matches only case variants of two stored cards', async () => {
    h.tables['driver_tokens'] = [card('a', 'ABCDEF12'), card('b', 'abcdef12')];
    const d = await authorizeToken(input('authorize', 'AbcDef12', null), logger);
    expect(d.status).toBe('invalid');
    expect(d.reason).toBe('card_id_ambiguous');
    expect(d.matchedTokenId).toBeNull();
    const typed = await authorizeToken(input('authorize', 'AbcDef12', 'ISO14443'), logger);
    expect(typed.status).toBe('invalid');
    expect(typed.reason).toBe('card_id_ambiguous');
  });

  it('matches a vehicle id card only in its exact or canonical form', async () => {
    h.tables['driver_tokens'] = [card('v', 'EVCC0001', { tokenType: 'EVCCID' })];
    const d = await authorizeToken(input('authorize', 'evcc0001', 'EVCCID'), logger);
    expect(d.matchedTokenId).toBeNull();
  });
});

describe('authorizeToken: OCPI', () => {
  beforeEach(() => {
    h.roaming = true;
  });

  it.each([
    [{ isValid: true, whitelist: 'ALWAYS', tokenData: {} }, 'accepted', 'ocpi_external'],
    [{ isValid: true, whitelist: 'NEVER', tokenData: {} }, 'blocked', 'ocpi_external_never'],
    [{ isValid: false, whitelist: 'ALLOWED', tokenData: {} }, 'blocked', 'ocpi_external_allowed'],
    [
      { isValid: false, whitelist: 'NEVER', tokenData: { valid_thru: PAST.toISOString() } },
      'expired',
      'ocpi_external_valid_thru_expired',
    ],
    [
      { isValid: true, whitelist: 'ALWAYS', tokenData: { valid_thru: FUTURE.toISOString() } },
      'accepted',
      'ocpi_external',
    ],
  ] as const)('%o is %s (%s)', async (row, status, reason) => {
    h.tables['ocpi_external_tokens'] = [{ uid: 'OCPI-1', ...row }];
    for (const type of [null, 'ISO14443']) {
      const d = await authorizeToken(input('authorize', 'OCPI-1', type), logger);
      expect(d).toMatchObject({
        status,
        outcome: status,
        reason,
        source: 'ocpi',
        echoGroupId: false,
      });
    }
  });

  it('skips OCPI when roaming is off', async () => {
    h.roaming = false;
    h.tables['ocpi_external_tokens'] = [{ uid: 'OCPI-1', isValid: true, whitelist: 'ALWAYS' }];
    const d = await authorizeToken(input('authorize', 'OCPI-1', null), logger);
    expect(d.status).toBe('invalid');
  });

  it.each([
    ['tx_start', null],
    ['tx_start', 'ISO14443'],
    ['tx_update', 'ISO14443'],
  ] as const)('%s (%s) checks OCPI tokens', async (context, type) => {
    h.tables['ocpi_external_tokens'] = [{ uid: 'OCPI-1', isValid: true, whitelist: 'ALWAYS' }];
    const d = await authorizeToken(input(context, 'OCPI-1', type), logger);
    expect(d).toMatchObject({ status: 'accepted', reason: 'ocpi_external', source: 'ocpi' });
  });

  it('treats a failed OCPI lookup as not found', async () => {
    h.tables['ocpi_external_tokens'] = new Error('relation does not exist');
    const d = await authorizeToken(input('authorize', 'OCPI-1', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'invalid', source: 'not_found' });
    expect(logger.debug).toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('refuses a uid two connected partners hold as valid tokens (ambiguous owner)', async () => {
    h.tables['ocpi_external_tokens'] = [
      { uid: 'SHARED', partnerId: 'opr_a', isValid: true, whitelist: 'ALWAYS', tokenData: {} },
      { uid: 'SHARED', partnerId: 'opr_b', isValid: true, whitelist: 'ALLOWED', tokenData: {} },
    ];
    const d = await authorizeToken(input('authorize', 'SHARED', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status: 'invalid',
      reason: 'ocpi_external_ambiguous',
      source: 'ocpi',
    });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('accepts the one valid token when the other partner holds it as invalid', async () => {
    h.tables['ocpi_external_tokens'] = [
      { uid: 'SHARED', partnerId: 'opr_a', isValid: false, whitelist: 'ALWAYS', tokenData: {} },
      { uid: 'SHARED', partnerId: 'opr_b', isValid: true, whitelist: 'ALLOWED', tokenData: {} },
    ];
    const d = await authorizeToken(input('authorize', 'SHARED', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', reason: 'ocpi_external' });
  });
});

describe('authorizeToken: database error', () => {
  it.each([
    ['authorize', null, 'error'],
    ['authorize', 'ISO14443', 'error'],
    ['tx_start', null, 'error'],
    ['tx_start', 'ISO14443', 'warn'],
    ['tx_update', 'ISO14443', 'warn'],
  ] as const)('%s (%s) accepts and logs at %s', async (context, type, level) => {
    h.tables['driver_tokens'] = dbDown();
    const d = await authorizeToken(input(context, 'TAG', type), logger);
    expect(d).toEqual<AuthorizeDecision>({
      status: 'accepted',
      outcome: 'db_error',
      reason: 'db_unreachable',
      source: 'db_error',
      matchedTokenId: null,
      matchedDriverId: null,
      expiresAt: null,
      prepaid: false,
      prepaidBalanceCents: null,
      echoGroupId: false,
    });
    expect(logger[level]).toHaveBeenCalledTimes(1);
  });
});

describe('authorizeToken: concurrent transaction', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443' })];
    h.tables['charging_sessions'] = [{ id: 'ses-1', tokenId: 'tok-1', status: 'active' }];
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
  ] as const)('%s (%s) rejects a token in an active session', async (context, type) => {
    const d = await authorizeToken(input(context, 'TAG', type), logger);
    expect(d).toMatchObject({
      status: 'concurrent_tx',
      outcome: 'concurrent_tx',
      reason: 'concurrent_session ses-1',
      matchedTokenId: 'tok-1',
      echoGroupId: false,
    });
  });

  it.each(TX_CONTEXTS)('%s (typed) does not check a postpaid token', async (context) => {
    const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(tables()).toEqual(['driver_tokens']);
  });

  it('tx_start (typed) rejects a prepaid token in an active session', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
    ];
    const d = await authorizeToken(
      input('tx_start', 'TAG', 'ISO14443', { transactionId: 'tx-2' }),
      logger,
    );
    expect(d).toMatchObject({
      status: 'concurrent_tx',
      reason: 'concurrent_session ses-1',
      prepaid: false,
    });
  });

  it('tx_update (typed) does not check a prepaid token', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
    ];
    const d = await authorizeToken(input('tx_update', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', prepaid: true });
    expect(tables()).toEqual(['driver_tokens']);
  });

  it.each([
    ['untyped', null],
    ['typed prepaid', 'ISO14443'],
  ] as const)(
    'tx_start (%s) does not count the session of its own transaction',
    async (_kind, type) => {
      h.tables['driver_tokens'] = [
        token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
      ];
      h.tables['charging_sessions'] = [
        {
          id: 'ses-own',
          tokenId: 'tok-1',
          status: 'active',
          stationId: 'sta_db_1',
          transactionId: 'tx-1',
        },
      ];
      const d = await authorizeToken(
        input('tx_start', 'TAG', type, { transactionId: 'tx-1' }),
        logger,
      );
      expect(d.status).toBe('accepted');
    },
  );

  it('resolves the station row id to exclude its own transaction when the context has none', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
    ];
    h.tables['charging_stations'] = [{ id: 'sta_db_1', stationId: 'CS-001' }];
    h.tables['charging_sessions'] = [
      {
        id: 'ses-own',
        tokenId: 'tok-1',
        status: 'active',
        stationId: 'sta_db_1',
        transactionId: 'tx-1',
      },
    ];
    const d = await authorizeToken(
      input('tx_start', 'TAG', 'ISO14443', { transactionId: 'tx-1', stationDbId: null }),
      logger,
    );
    expect(d.status).toBe('accepted');
    expect(tables()).toContain('charging_stations');
  });

  it('counts every active session when the station row is not found', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
    ];
    h.tables['charging_stations'] = [];
    h.tables['charging_sessions'] = [
      {
        id: 'ses-own',
        tokenId: 'tok-1',
        status: 'active',
        stationId: 'sta_db_1',
        transactionId: 'tx-1',
      },
    ];
    const d = await authorizeToken(
      input('tx_start', 'TAG', 'ISO14443', { transactionId: 'tx-1', stationDbId: null }),
      logger,
    );
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-own' });
  });

  it('counts a session with the same transaction id at another station', async () => {
    h.tables['charging_sessions'] = [
      {
        id: 'ses-2',
        tokenId: 'tok-1',
        status: 'active',
        stationId: 'sta_db_2',
        transactionId: 'tx-1',
      },
    ];
    const d = await authorizeToken(
      input('tx_start', 'TAG', null, { transactionId: 'tx-1' }),
      logger,
    );
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-2' });
  });

  it('keeps the decision and warns when the lookup fails', async () => {
    h.tables['charging_sessions'] = new Error('db down');
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('wins over prepaid credit', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 0 }),
    ];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', prepaid: false });
  });
});

describe('authorizeToken: sessions at once per card', () => {
  function active(id: string, extra: Row = {}): Row {
    return { id, tokenId: 'tok-1', status: 'active', stationId: 'sta_db_9', ...extra };
  }

  function fleetCard(fields: Partial<Row> = {}): Row {
    return token({
      id: 'tok-1',
      idToken: 'TAG',
      tokenType: 'ISO14443',
      fleetId: 'flt_1',
      driverId: null,
      concurrentSessionLimit: 2,
      ...fields,
    });
  }

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
  ] as const)(
    '%s (%s) accepts a fleet card with limit 2 and one active session',
    async (context, type) => {
      h.tables['driver_tokens'] = [fleetCard()];
      h.tables['charging_sessions'] = [active('ses-1')];
      const d = await authorizeToken(input(context, 'TAG', type), logger);
      expect(d).toMatchObject({ status: 'accepted', matchedTokenId: 'tok-1' });
      expect(tables()).toContain('charging_sessions');
    },
  );

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
  ] as const)(
    '%s (%s) refuses a fleet card with limit 2 and two active sessions',
    async (context, type) => {
      h.tables['driver_tokens'] = [fleetCard()];
      h.tables['charging_sessions'] = [active('ses-1'), active('ses-2')];
      const d = await authorizeToken(input(context, 'TAG', type), logger);
      expect(d).toMatchObject({
        status: 'concurrent_tx',
        outcome: 'concurrent_tx',
        reason: 'concurrent_session ses-1',
        echoGroupId: false,
      });
    },
  );

  it('accepts a card with limit 3 and two active sessions, refuses it at three', async () => {
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: 3 })];
    h.tables['charging_sessions'] = [active('ses-1'), active('ses-2')];
    expect((await authorizeToken(input('authorize', 'TAG', null), logger)).status).toBe('accepted');
    h.tables['charging_sessions'] = [active('ses-1'), active('ses-2'), active('ses-3')];
    expect((await authorizeToken(input('authorize', 'TAG', null), logger)).status).toBe(
      'concurrent_tx',
    );
  });

  it('refuses a prepaid card with a value of 2 and one active session', async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-1',
        idToken: 'TAG',
        tokenType: 'ISO14443',
        prepaidBalanceCents: 1500,
        concurrentSessionLimit: 2,
      }),
    ];
    h.tables['charging_sessions'] = [active('ses-1')];
    for (const [context, type] of [
      ['authorize', null],
      ['authorize', 'ISO14443'],
      ['tx_start', null],
    ] as const) {
      const d = await authorizeToken(input(context, 'TAG', type), logger);
      expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
    }
    const started = await authorizeToken(
      input('tx_start', 'TAG', 'ISO14443', { transactionId: 'tx-2' }),
      logger,
    );
    expect(started).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
  });

  it('refuses a card without a value and one active session', async () => {
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: null })];
    h.tables['charging_sessions'] = [active('ses-1')];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
    expect(d).not.toHaveProperty('cardSessionsAtOnce');
  });

  it('does not count the session of its own transaction against the limit', async () => {
    h.tables['driver_tokens'] = [fleetCard()];
    h.tables['charging_sessions'] = [
      active('ses-own', { stationId: 'sta_db_1', transactionId: 'tx-1' }),
      active('ses-other'),
    ];
    const own = await authorizeToken(
      input('tx_start', 'TAG', null, { transactionId: 'tx-1' }),
      logger,
    );
    expect(own.status).toBe('accepted');
    const other = await authorizeToken(
      input('tx_start', 'TAG', null, { transactionId: 'tx-2' }),
      logger,
    );
    expect(other).toMatchObject({ status: 'concurrent_tx' });
  });

  it('accepts a card without a value at the company setting of 2 with one active session', async () => {
    h.sessionsAtOnceSetting = 2;
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: null })];
    h.tables['charging_sessions'] = [active('ses-1')];
    for (const [context, type] of [
      ['authorize', null],
      ['authorize', 'ISO14443'],
      ['tx_start', null],
    ] as const) {
      expect((await authorizeToken(input(context, 'TAG', type), logger)).status).toBe('accepted');
    }
    h.tables['charging_sessions'] = [active('ses-1'), active('ses-2')];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
  });

  it('takes the card value over the company setting', async () => {
    h.sessionsAtOnceSetting = 5;
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: 1 })];
    h.tables['charging_sessions'] = [active('ses-1')];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d.status).toBe('concurrent_tx');
    expect(h.sessionsAtOnceReads).toBe(0);
  });

  it('keeps a prepaid card at one session whatever the company setting', async () => {
    h.sessionsAtOnceSetting = 3;
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: 1500 }),
    ];
    h.tables['charging_sessions'] = [active('ses-1')];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
    expect(h.sessionsAtOnceReads).toBe(0);
  });

  it('counts one session per card when the setting read fails', async () => {
    h.sessionsAtOnceSetting = new Error('db down');
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: null })];
    h.tables['charging_sessions'] = [active('ses-1')];
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'concurrent_session ses-1' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('reads the company setting only when the card has an active session', async () => {
    h.sessionsAtOnceSetting = 3;
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: null })];
    h.tables['charging_sessions'] = [];
    expect((await authorizeToken(input('authorize', 'TAG', null), logger)).status).toBe('accepted');
    expect(h.sessionsAtOnceReads).toBe(0);
    h.tables['charging_sessions'] = [active('ses-1')];
    expect((await authorizeToken(input('authorize', 'TAG', null), logger)).status).toBe('accepted');
    expect(h.sessionsAtOnceReads).toBe(1);
  });

  it('tx_start (typed) does not check a postpaid card at its limit', async () => {
    h.tables['driver_tokens'] = [fleetCard({ concurrentSessionLimit: 1 })];
    h.tables['charging_sessions'] = [active('ses-1'), active('ses-2')];
    const d = await authorizeToken(
      input('tx_start', 'TAG', 'ISO14443', { transactionId: 'tx-3' }),
      logger,
    );
    expect(d.status).toBe('accepted');
  });
});

describe('authorizeToken: prepaid', () => {
  it.each([
    [1500, 'accepted', true],
    [0, 'no_credit', true],
    [-10, 'no_credit', true],
    [null, 'accepted', false],
  ] as const)('balance %s is %s', async (balance, status, prepaid) => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', prepaidBalanceCents: balance }),
    ];
    for (const context of ['authorize', 'tx_start', 'tx_update'] as const) {
      const d = await authorizeToken(input(context, 'TAG', 'ISO14443'), logger);
      expect(d).toMatchObject({ status, prepaid, prepaidBalanceCents: balance });
      if (status === 'no_credit') {
        expect(d).toMatchObject({ outcome: 'no_credit', reason: 'no_credit', echoGroupId: false });
      }
    }
  });

  it('does not mark a rejected token prepaid', async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-1',
        idToken: 'TAG',
        tokenType: 'ISO14443',
        prepaidBalanceCents: 0,
        isActive: false,
      }),
    ];
    const d = await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(d).toMatchObject({ status: 'blocked', prepaid: false });
  });
});

describe('authorizeToken: fleet card with a monthly spending limit', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-l',
        idToken: 'LIMITCARD',
        tokenType: 'ISO14443',
        fleetId: 'flt-1',
        monthlyLimitCents: 10_000,
      }),
    ];
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
  ] as const)('%s (%s) refuses a card that reached its limit', async (ctx, type) => {
    h.cardLimit = { remainingCents: 0 };
    const d = await authorizeToken(input(ctx, 'LIMITCARD', type), logger);
    expect(d).toMatchObject({ status: 'no_credit', reason: 'card_monthly_limit' });
    expect(authorizeDecisionMessage(d)).toBe('Fleet card monthly limit reached');
    expect(h.startReads).toMatchObject([{ fleetId: 'flt-1', tokenId: 'tok-l' }]);
    // Priced as the start would be: an RFID card no member holds at its fleet's tariff.
    expect(h.worthReads).toMatchObject([{ fleetUuid: 'flt-1' }]);
  });

  it('refuses a card that may spend less than a start is worth', async () => {
    h.startWorth = 191;
    h.cardLimit = { remainingCents: 190 };
    const refused = await authorizeToken(input('authorize', 'LIMITCARD', 'ISO14443'), logger);
    expect(refused).toMatchObject({ status: 'no_credit', reason: 'card_monthly_limit' });
    h.cardLimit = { remainingCents: 191 };
    const d = await authorizeToken(input('authorize', 'LIMITCARD', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });

  it('accepts a card with limit left and marks it for the transaction limit', async () => {
    h.cardLimit = { remainingCents: 4_000 };
    const d = await authorizeToken(input('authorize', 'LIMITCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', cardMonthlyLimited: true });
  });

  it('only marks the 2.1 Started answer, which sends the reserved ceiling instead', async () => {
    h.cardLimit = { remainingCents: 0 };
    const d = await authorizeToken(input('tx_start', 'LIMITCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', cardMonthlyLimited: true });
  });

  it('reads no limit for a card without one, nor in a running transaction', async () => {
    h.tables['driver_tokens'] = [token({ id: 'tok-n', idToken: 'PLAIN', tokenType: 'ISO14443' })];
    await authorizeToken(input('authorize', 'PLAIN', 'ISO14443'), logger);
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-l',
        idToken: 'LIMITCARD',
        tokenType: 'ISO14443',
        fleetId: 'flt-1',
        monthlyLimitCents: 10_000,
      }),
    ];
    await authorizeToken(input('tx_update', 'LIMITCARD', 'ISO14443'), logger);
    expect(h.startReads).toEqual([]);
  });

  it('keeps the decision when the limit cannot be read', async () => {
    h.cardLimit = new Error('CONNECT_TIMEOUT');
    const d = await authorizeToken(input('authorize', 'LIMITCARD', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });
});

describe('authorizeToken: fleet card no member holds', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-f',
        idToken: 'FLEETCARD',
        tokenType: 'ISO14443',
        driverId: null,
        fleetId: 'flt-1',
      }),
    ];
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
    ['tx_start', 'ISO14443'],
  ] as const)('%s (%s) blocks the card while its fleet cannot bill it', async (ctx, type) => {
    h.fleetCardCredit = 'unbillable';
    const d = await authorizeToken(input(ctx, 'FLEETCARD', type), logger);
    expect(d).toMatchObject({
      status: 'blocked',
      outcome: 'blocked',
      reason: 'fleet_card_not_billable',
      matchedTokenId: 'tok-f',
      matchedDriverId: null,
      echoGroupId: false,
    });
    expect(h.fleetCardCreditCalls).toEqual(['flt-1']);
    expect(h.accountCreditCalls).toEqual([]);
    expect(authorizeDecisionMessage(d)).toBe(
      'Fleet card refused: its fleet does not bill on account',
    );
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
    ['tx_start', null],
  ] as const)('%s (%s) answers no_credit at the fleet credit limit', async (ctx, type) => {
    h.fleetCardCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input(ctx, 'FLEETCARD', type), logger);
    expect(d).toMatchObject({
      status: 'no_credit',
      outcome: 'no_credit',
      reason: 'account_credit_limit',
    });
  });

  it('accepts with credit left and names the fleet at a 2.1 TransactionEvent Started', async () => {
    h.fleetCardCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input('tx_start', 'FLEETCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', accountFleetId: 'flt-1' });
  });

  it('accepts a billable fleet without a credit limit', async () => {
    h.fleetCardCredit = null;
    const d = await authorizeToken(input('authorize', 'FLEETCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', fleetCardFleetId: 'flt-1' });
    expect(d.accountFleetId).toBeUndefined();
  });

  it('keeps the decision when the fleet read fails (the gate checks again)', async () => {
    h.fleetCardCredit = new Error('db down');
    const d = await authorizeToken(input('authorize', 'FLEETCARD', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });

  it('is not checked during a running transaction', async () => {
    h.fleetCardCredit = 'unbillable';
    const d = await authorizeToken(input('tx_update', 'FLEETCARD', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(h.fleetCardCreditCalls).toEqual([]);
  });

  it("checks a member's fleet card by the card's fleet, never the member's billing", async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-f',
        idToken: 'FLEETCARD',
        tokenType: 'ISO14443',
        driverId: 'drv-1',
        fleetId: 'flt-1',
      }),
    ];
    h.fleetCardCredit = 'unbillable';
    const d = await authorizeToken(input('authorize', 'FLEETCARD', 'ISO14443'), logger);
    // A fleet card whose fleet does not bill on account never charges the member.
    expect(d).toMatchObject({ status: 'blocked', reason: 'fleet_card_not_billable' });
    expect(h.fleetCardCreditCalls).toEqual(['flt-1']);
    expect(h.accountCreditCalls).toEqual([]);
  });

  it("refuses a member's fleet card at its own fleet's credit limit", async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-f',
        idToken: 'FLEETCARD',
        tokenType: 'ISO14443',
        driverId: 'drv-1',
        fleetId: 'flt-1',
      }),
    ];
    h.fleetCardCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input('authorize', 'FLEETCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'no_credit', reason: 'account_credit_limit' });
    expect(h.accountCreditCalls).toEqual([]);
  });
});

describe('authorizeToken: fleet credit limit', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', driverId: 'drv-1' }),
    ];
  });

  it.each([
    ['authorize', null],
    ['authorize', 'ISO14443'],
  ] as const)('%s (%s) answers no_credit when the fleet has no credit left', async (ctx, type) => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input(ctx, 'TAG', type), logger);
    expect(d).toMatchObject({
      status: 'no_credit',
      outcome: 'no_credit',
      reason: 'account_credit_limit',
      echoGroupId: false,
      prepaid: false,
    });
    expect(h.accountCreditCalls).toEqual(['drv-1']);
    expect(authorizeDecisionMessage(d)).toBe('Fleet credit limit reached');
  });

  it('refuses while the credit leaves less than a start is worth', async () => {
    h.startWorth = 191;
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 190 };
    const refused = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(refused).toMatchObject({ status: 'no_credit', reason: 'account_credit_limit' });
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 191 };
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    // The price cannot be read: any credit counts, the payment gate decides again.
    h.startWorth = new Error('db down');
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1 };
    const unread = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(unread.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('asks a 1.6 start at the EVSE it names, an Authorize and an unknown EVSE at the station', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    h.tables['evses'] = [
      { id: 'evs-ac', stationId: 'sta_db_1', evseId: 1 },
      { id: 'evs-dc', stationId: 'sta_db_1', evseId: 2 },
      { id: 'evs-other', stationId: 'sta_db_2', evseId: 3 },
    ];
    const at = (context: AuthorizeContext, evseId: number | null) =>
      authorizeToken(input(context, 'TAG', null, { evseId }), logger);
    await at('tx_start', 2);
    await at('tx_start', 3);
    await at('authorize', null);
    expect(h.worthReads.map((r) => r['evseUuid'])).toEqual(['evs-dc', null, null]);
  });

  it('accepts and names the fleet while credit is left', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', accountFleetId: 'flt-1' });
  });

  it('only names the fleet at a 2.1 TransactionEvent Started, even without credit', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input('tx_start', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', accountFleetId: 'flt-1' });
  });

  it.each([
    ['tx_update', null],
    ['tx_update', 'ISO14443'],
  ] as const)('is not checked in %s (%s)', async (ctx, type) => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input(ctx, 'TAG', type), logger);
    expect(d.status).toBe('accepted');
    expect(d.accountFleetId).toBeUndefined();
    expect(h.accountCreditCalls).toEqual([]);
  });

  it('answers no_credit to a 1.6 StartTransaction without a prior Authorize', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input('tx_start', 'TAG', null), logger);
    expect(d).toMatchObject({
      status: 'no_credit',
      outcome: 'no_credit',
      reason: 'account_credit_limit',
    });
    expect(h.accountCreditCalls).toEqual(['drv-1']);
  });

  it('accepts a 1.6 StartTransaction while credit is left and names the fleet', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    const d = await authorizeToken(input('tx_start', 'TAG', null), logger);
    expect(d).toMatchObject({ status: 'accepted', accountFleetId: 'flt-1' });
  });

  it('leaves the own transaction out of the credit of a resent StartTransaction', async () => {
    h.tables['charging_sessions'] = [
      { id: 'ses-own', stationId: 'sta_db_1', transactionId: '42', status: 'active' },
    ];
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    const d = await authorizeToken(input('tx_start', 'TAG', null, { transactionId: '42' }), logger);
    expect(h.accountCreditExclusions).toEqual([{ stationId: 'CS-001', transactionId: '42' }]);
    expect(d.status).toBe('accepted');
  });

  it('leaves the own transaction out even before its session is written', async () => {
    // The projection writes the session (and the payment gate its ceiling)
    // while the check runs: the exclusion is the transaction, matched in the
    // credit query itself, not a session looked up before it.
    h.tables['charging_sessions'] = [];
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    await authorizeToken(input('tx_start', 'TAG', null, { transactionId: '43' }), logger);
    expect(h.accountCreditExclusions).toEqual([{ stationId: 'CS-001', transactionId: '43' }]);
  });

  it('excludes no transaction at Authorize', async () => {
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 1200 };
    await authorizeToken(input('authorize', 'TAG', null), logger);
    expect(h.accountCreditExclusions).toEqual([undefined]);
  });

  it('leaves a card driver (no limited account fleet) unchanged', async () => {
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(d.accountFleetId).toBeUndefined();
  });

  it('is not checked for a prepaid token (prepaid comes first)', async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-1',
        idToken: 'TAG',
        tokenType: 'ISO14443',
        driverId: 'drv-1',
        prepaidBalanceCents: 500,
      }),
    ];
    h.accountCredit = { fleetId: 'flt-1', remainingCents: 0 };
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'accepted', prepaid: true });
    expect(h.accountCreditCalls).toEqual([]);
  });

  it('is not checked for a rejected token', async () => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', isActive: false }),
    ];
    await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(h.accountCreditCalls).toEqual([]);
  });

  it('keeps the decision and warns when the lookup fails', async () => {
    h.accountCredit = new Error('db down');
    const d = await authorizeToken(input('authorize', 'TAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-001', idToken: 'TAG' }),
      'Fleet credit limit lookup failed; keeping the decision',
    );
  });
});

describe('recordAuthorizeDecision', () => {
  const accepted = (source: AuthorizeDecision['source']): AuthorizeDecision => ({
    status: 'accepted',
    outcome: 'accepted',
    reason: 'r',
    source,
    matchedTokenId: 'tok-1',
    matchedDriverId: 'drv-1',
    expiresAt: null,
    prepaid: false,
    prepaidBalanceCents: null,
    echoGroupId: false,
  });

  it.each([
    ['authorize', null, 'free_vend', 'ISO14443'],
    ['authorize', null, 'driver_id', 'ISO14443'],
    ['authorize', null, 'guest', 'ISO14443'],
    ['authorize', null, 'driver_token', 'ISO14443'],
    ['authorize', null, 'ocpi', 'ISO14443'],
    ['authorize', null, 'db_error', 'ISO14443'],
    ['tx_start', null, 'free_vend', 'ISO14443'],
    ['tx_start', null, 'guest', 'ISO14443'],
    ['authorize', 'eMAID', 'free_vend', 'eMAID'],
    ['tx_start', 'Central', 'accept_when_not_found', 'Central'],
  ] as const)(
    '%s (%s) logs source %s with token type %s',
    async (context, type, source, logged) => {
      recordAuthorizeDecision(input(context, 'TAG', type), accepted(source), logger);
      expect(logAuthorizeAttemptMock).toHaveBeenCalledWith(
        {
          stationId: 'CS-001',
          idToken: 'TAG',
          tokenType: logged,
          matchedTokenId: 'tok-1',
          matchedDriverId: 'drv-1',
          outcome: 'accepted',
          ocppVersion: type == null ? 'ocpp1.6' : 'ocpp2.1',
          reason: 'r',
          vehicleIdValue: null,
          vehicleIdType: null,
          matchedVehicleId: null,
        },
        logger,
      );
    },
  );
});

describe('the notice of a used up fleet limit', () => {
  const refused = (more: Partial<AuthorizeDecision>): AuthorizeDecision => ({
    status: 'no_credit',
    outcome: 'no_credit',
    reason: 'usage_limit',
    source: 'driver_token',
    matchedTokenId: 'dtk_1',
    matchedDriverId: 'drv_1',
    expiresAt: null,
    prepaid: false,
    prepaidBalanceCents: null,
    echoGroupId: false,
    ...more,
  });
  const send = (decision: AuthorizeDecision): void => {
    sendReachedLimitNotices.mockClear();
    recordAuthorizeDecision(input('authorize', 'CARD-1', 'ISO14443'), decision, logger);
  };
  const spent = { limitCents: 450, usedCents: 450, fleetId: 'flt_1' };

  it('tells the fleet when a spending limit is used up', () => {
    send(refused({ startRefusal: { kind: 'fleet_spend', ...spent } }));
    expect(sendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ logger }),
      { tokenId: null, fleetId: 'flt_1', driverId: 'drv_1', cardFleetId: null },
    );
  });

  it('tells the fleet when its credit is used up', () => {
    send(
      refused({
        reason: 'account_credit_limit',
        startRefusal: { kind: 'fleet_credit', ...spent },
      }),
    );
    expect(sendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ fleetId: 'flt_1' }),
    );
  });

  it('names the fleet RFID card at a limit on sessions or energy', () => {
    send(refused({ usageLimitFleetId: 'flt_1', fleetCardFleetId: 'flt_1' }));
    expect(sendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      tokenId: 'dtk_1',
      fleetId: 'flt_1',
      driverId: 'drv_1',
      cardFleetId: 'flt_1',
    });
  });

  it('looks for a used up limit behind one that has too little left', () => {
    send(refused({ startRefusal: { kind: 'fleet_spend', ...spent, usedCents: 440 } }));
    expect(sendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ fleetId: 'flt_1' }),
    );
  });

  it('leaves the limit of an RFID card to its own notice', () => {
    send(refused({ reason: 'card_monthly_limit', startRefusal: { kind: 'card_spend', ...spent } }));
    expect(sendReachedLimitNotices).not.toHaveBeenCalled();
  });
});

describe('recordAuthorizeDecision failure', () => {
  it('returns before the insert settles and warns when it rejects', async () => {
    let reject: (err: Error) => void = () => undefined;
    logAuthorizeAttemptMock.mockReturnValueOnce(
      new Promise<void>((_resolve, rej) => {
        reject = rej;
      }),
    );
    const decision = await authorizeToken(input('authorize', 'X', 'Central'), logger);
    recordAuthorizeDecision(input('authorize', 'X', 'Central'), decision, logger);
    expect(logger.warn).not.toHaveBeenCalled();
    reject(new Error('insert failed'));
    await vi.waitFor(() => {
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });
});

/** Runs `fn` with one table row changed, then restores it. */
async function withRules(
  context: AuthorizeContext,
  kind: 'untyped' | 'typed',
  change: Partial<AuthorizeContextRules>,
  fn: () => Promise<void>,
): Promise<void> {
  const row = rules.AUTHORIZE_CONTEXT_RULES[context] as {
    untyped: AuthorizeContextRules;
    typed: AuthorizeContextRules;
  };
  const saved = row[kind];
  row[kind] = { ...saved, ...change };
  try {
    await fn();
  } finally {
    row[kind] = saved;
  }
}

describe('reject precedence', () => {
  const revokedAndExpired = (): void => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-1', idToken: 'TAG', tokenType: 'ISO14443', revokedAt: PAST }),
      token({ id: 'tok-2', idToken: 'TAG', tokenType: 'eMAID', expiresAt: PAST }),
      token({
        id: 'tok-3',
        idToken: 'TAG',
        tokenType: 'Local',
        revokedAt: PAST,
        expiresAt: PAST,
      }),
    ];
  };

  it('is blocked_first for every context and token kind', () => {
    for (const context of ['authorize', 'tx_start', 'tx_update'] as const) {
      expect(rules.AUTHORIZE_CONTEXT_RULES[context].untyped.rejectPrecedence).toBe('blocked_first');
      expect(rules.AUTHORIZE_CONTEXT_RULES[context].typed.rejectPrecedence).toBe('blocked_first');
    }
  });

  it('expired_first expires an untyped idTag with any expired row', async () => {
    revokedAndExpired();
    await withRules('authorize', 'untyped', { rejectPrecedence: 'expired_first' }, async () => {
      const d = await authorizeToken(input('authorize', 'TAG', null), logger);
      expect(d).toMatchObject({ status: 'expired', matchedTokenId: 'tok-2' });
    });
  });

  it('expired_first expires a revoked and expired typed token', async () => {
    revokedAndExpired();
    await withRules('tx_start', 'typed', { rejectPrecedence: 'expired_first' }, async () => {
      const d = await authorizeToken(input('tx_start', 'TAG', 'Local'), logger);
      expect(d).toMatchObject({ status: 'expired', reason: 'expired_at', matchedTokenId: 'tok-3' });
    });
  });

  it('expired_first blocks a typed token that is only revoked', async () => {
    revokedAndExpired();
    await withRules('tx_start', 'typed', { rejectPrecedence: 'expired_first' }, async () => {
      const d = await authorizeToken(input('tx_start', 'TAG', 'ISO14443'), logger);
      expect(d).toMatchObject({ status: 'blocked', reason: 'revoked', matchedTokenId: 'tok-1' });
    });
  });
});

describe('driver id fallback for typed tokens', () => {
  it('is on for every context', () => {
    for (const context of ['authorize', 'tx_start', 'tx_update'] as const) {
      expect(rules.AUTHORIZE_CONTEXT_RULES[context].typed.driverIdFallback).toBe(true);
    }
  });

  it.each(
    (['authorize', 'tx_start', 'tx_update'] as const).flatMap((context) => [
      [context, true, 'accepted', true] as const,
      [context, false, 'blocked', false] as const,
    ]),
  )(
    '%s: a Central drv_ token of a driver with isActive %s is %s',
    async (context, isActive, status, echoGroupId) => {
      h.tables['drivers'] = [{ id: 'drv_abc', isActive }];
      const d = await authorizeToken(input(context, 'drv_abc', 'Central'), logger);
      expect(d).toMatchObject({
        status,
        source: 'driver_id',
        reason: isActive ? 'driver_id' : 'driver_inactive',
        matchedDriverId: 'drv_abc',
        echoGroupId,
      });
    },
  );

  it('an unknown Central driver id is Invalid on Authorize', async () => {
    const d = await authorizeToken(input('authorize', 'drv_abc', 'Central'), logger);
    expect(d.source).toBe('not_found');
    expect(tables()).toEqual(['driver_tokens', 'drivers']);
  });

  it('does not treat a drv_ value of another type as a driver id', async () => {
    h.tables['drivers'] = [{ id: 'drv_abc', isActive: true }];
    const d = await authorizeToken(input('authorize', 'drv_abc', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'invalid', source: 'not_found' });
    expect(tables()).not.toContain('drivers');
  });
});

describe('authorizeDecisionMessage and logAuthorizeDecision', () => {
  const d = (fields: Partial<AuthorizeDecision>): AuthorizeDecision => ({
    status: 'accepted',
    outcome: 'accepted',
    reason: null,
    source: 'driver_token',
    matchedTokenId: null,
    matchedDriverId: null,
    expiresAt: null,
    prepaid: false,
    prepaidBalanceCents: null,
    echoGroupId: false,
    ...fields,
  });

  it.each([
    [{ source: 'free_vend' }, 'Free vend site, accepting'],
    [{ status: 'concurrent_tx' }, 'Token rejected: concurrent transaction'],
    [{ source: 'ocpi', status: 'blocked' }, 'OCPI external token blocked'],
    [{ source: 'not_found', status: 'invalid' }, 'Token not found'],
    [{ source: 'db_error', status: 'accepted' }, 'Database unreachable, accepting by default'],
    [{ source: 'db_error', status: 'invalid' }, 'Token lookup failed, refusing the token'],
    [{ source: 'driver_id' }, 'Driver-id token accepted'],
    [{ source: 'driver_id', status: 'blocked' }, 'Driver-id token blocked'],
    [{ source: 'guest', status: 'blocked' }, 'Guest session token blocked'],
    [{ status: 'no_credit' }, 'Prepaid token without credit'],
    [{ status: 'expired' }, 'Token rejected by status'],
    [{}, 'Token accepted'],
  ] as const)('%o logs %s', (fields, message) => {
    expect(authorizeDecisionMessage(d(fields))).toBe(message);
  });

  it('logs one info line with the version', () => {
    logAuthorizeDecision(input('authorize', 'TAG', null), d({ source: 'not_found' }), logger);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ idToken: 'TAG', source: 'not_found' }),
      'Token not found (ocpp1.6)',
    );
  });
});

describe('AUTHORIZE_CONTEXT_RULES', () => {
  it('has an untyped and a typed row for every context', () => {
    for (const context of ['authorize', 'tx_start', 'tx_update'] as const) {
      expect(rules.AUTHORIZE_CONTEXT_RULES[context].untyped).toBeDefined();
      expect(rules.AUTHORIZE_CONTEXT_RULES[context].typed).toBeDefined();
    }
  });

  it('picks the row by token type', () => {
    expect(rules.authorizeContextRules(input('authorize', 'X', null))).toBe(
      rules.AUTHORIZE_CONTEXT_RULES.authorize.untyped,
    );
    expect(rules.authorizeContextRules(input('tx_update', 'X', 'Local'))).toBe(
      rules.AUTHORIZE_CONTEXT_RULES.tx_update.typed,
    );
  });
});

describe('Autocharge vehicles', () => {
  const MAC = { value: '92D50A693F80', type: 'MacAddress' as const, source: 'id_token' as const };
  const VEHICLE = {
    vehicleId: 'veh_1',
    driverId: 'drv-car',
    driverIsActive: true,
    blocked: false,
  };

  it.each([
    ['authorize', 'MacAddress', 'ocpp2.1'],
    ['tx_start', 'EVCCID', 'ocpp2.1'],
    ['authorize', null, 'ocpp1.6'],
    ['tx_start', null, 'ocpp1.6'],
  ] as const)(
    '%s (%s, %s) accepts a vehicle with Autocharge on as its driver',
    async (context, type, _version) => {
      h.vehicle = VEHICLE;
      const value = type == null ? 'VID:92D50A693F80' : '92:D5:0A:69:3F:80';
      const d = await authorizeToken(
        input(context, value, type, {
          vehicleId: { ...MAC, source: type == null ? 'id_tag' : 'id_token' },
        }),
        logger,
      );
      expect(d).toMatchObject({
        status: 'accepted',
        outcome: 'accepted',
        reason: 'autocharge',
        source: 'vehicle',
        matchedTokenId: null,
        matchedDriverId: 'drv-car',
        matchedVehicleId: 'veh_1',
      });
      // Driver tokens are checked first: a card with the value wins.
      expect(tables()[0]).toBe('driver_tokens');
      expect(h.vehicleLookups).toEqual([{ ...MAC, source: type == null ? 'id_tag' : 'id_token' }]);
    },
  );

  it('a driver token with the same value wins over the vehicle', async () => {
    h.vehicle = VEHICLE;
    h.tables['driver_tokens'] = [
      token({ id: 'tok-mac', idToken: '92D50A693F80', tokenType: 'MacAddress' }),
    ];
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ source: 'driver_token', matchedTokenId: 'tok-mac' });
    expect(h.vehicleLookups).toEqual([]);
  });

  it('a typed vehicle id never matches a card of another type with the value', async () => {
    h.vehicle = VEHICLE;
    h.tables['driver_tokens'] = [
      token({ id: 'tok-card', idToken: '92D50A693F80', tokenType: 'ISO14443' }),
    ];
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ source: 'vehicle', matchedDriverId: 'drv-car' });
  });

  it('looks a 1.6 idTag up as sent and, for a vehicle id card, canonical', async () => {
    h.vehicle = VEHICLE;
    h.tables['driver_tokens'] = [
      token({ id: 'tok-mac', idToken: '92D50A693F80', tokenType: 'MacAddress' }),
    ];
    const d = await authorizeToken(
      input('authorize', 'vid:92-d5-0a-69-3f-80', null, {
        vehicleId: { ...MAC, source: 'id_tag' },
      }),
      logger,
    );
    // The same value the token and vehicle services compare, so the vehicle
    // service refuses this id on a vehicle of another driver.
    expect(d).toMatchObject({ source: 'driver_token', matchedTokenId: 'tok-mac' });
  });

  it.each(['ISO14443', 'ISO15693', 'Local', 'KeyCode', 'eMAID'])(
    'a %s card matches a 1.6 idTag by its exact spelling only',
    async (tokenType) => {
      h.tables['driver_tokens'] = [
        token({ id: 'tok-portal', idToken: '92D50A693F80', tokenType, driverId: 'drv-other' }),
      ];
      for (const sent of ['VID:92D50A693F80', 'vid:92-d5-0a-69-3f-80', '92:D5:0A:69:3F:80']) {
        const d = await authorizeToken(
          input('authorize', sent, null, { vehicleId: { ...MAC, source: 'id_tag' } }),
          logger,
        );
        expect(d.matchedTokenId, sent).not.toBe('tok-portal');
      }
      const exact = await authorizeToken(
        input('authorize', '92D50A693F80', null, { vehicleId: { ...MAC, source: 'id_tag' } }),
        logger,
      );
      expect(exact).toMatchObject({ source: 'driver_token', matchedTokenId: 'tok-portal' });
    },
  );

  describe('card or vehicle precedence', () => {
    it.each([
      ['1.6', 'VID:92D50A693F80', null, 'id_tag'],
      ['2.1', '92D50A693F80', 'MacAddress', 'id_token'],
    ] as const)(
      'an old card of another driver loses to the vehicle owner (%s)',
      async (_v, value, type, source) => {
        h.vehicle = VEHICLE;
        h.vehicleOwners = ['drv-car'];
        h.tables['driver_tokens'] = [
          token({
            id: 'tok-old',
            idToken: value,
            tokenType: type ?? 'ISO14443',
            driverId: 'drv-other',
          }),
        ];
        const d = await authorizeToken(
          input('authorize', value, type, { vehicleId: { ...MAC, source } }),
          logger,
        );
        expect(d).toMatchObject({
          source: 'vehicle',
          matchedDriverId: 'drv-car',
          matchedTokenId: null,
        });
      },
    );

    it("the vehicle owner's own card still authorizes", async () => {
      h.vehicle = VEHICLE;
      h.vehicleOwners = ['drv-car'];
      h.tables['driver_tokens'] = [
        token({
          id: 'tok-own',
          tokenType: 'ISO14443',
          idToken: 'VID:92D50A693F80',
          driverId: 'drv-car',
        }),
      ];
      const d = await authorizeToken(
        input('authorize', 'VID:92D50A693F80', null, { vehicleId: { ...MAC, source: 'id_tag' } }),
        logger,
      );
      expect(d).toMatchObject({ source: 'driver_token', matchedTokenId: 'tok-own' });
    });

    it('a blocked vehicle id card in another spelling is refused when no vehicle holds the id', async () => {
      h.tables['driver_tokens'] = [
        token({
          id: 'tok-canon',
          tokenType: 'MacAddress',
          idToken: '92D50A693F80',
          isActive: false,
        }),
      ];
      const d = await authorizeToken(
        input('authorize', 'vid:92-d5-0a-69-3f-80', null, {
          vehicleId: { ...MAC, source: 'id_tag' },
        }),
        logger,
      );
      expect(d).toMatchObject({ status: 'blocked', matchedTokenId: 'tok-canon' });
    });

    it('a blocked vehicle id card in another spelling never reaches accept-when-not-found', async () => {
      h.tables['driver_tokens'] = [
        token({
          id: 'tok-local',
          tokenType: 'MacAddress',
          idToken: '92D50A693F80',
          isActive: false,
        }),
      ];
      const d = await authorizeToken(input('authorize', '92-d5-0a-69-3f-80', 'MacAddress'), logger);
      expect(d).toMatchObject({ status: 'blocked', matchedTokenId: 'tok-local' });
      expect(d.source).not.toBe('accept_when_not_found');
    });

    it("another driver's blocked colliding card loses to the vehicle owner", async () => {
      h.vehicle = VEHICLE;
      h.vehicleOwners = ['drv-car'];
      h.tables['driver_tokens'] = [
        token({
          id: 'tok-other',
          tokenType: 'ISO14443',
          idToken: '92-d5-0a-69-3f-80',
          driverId: 'drv-other',
          isActive: false,
        }),
      ];
      const d = await authorizeToken(
        input('authorize', 'VID:92D50A693F80', null, { vehicleId: { ...MAC, source: 'id_tag' } }),
        logger,
      );
      expect(d).toMatchObject({
        source: 'vehicle',
        reason: 'autocharge',
        matchedDriverId: 'drv-car',
      });
    });

    it('a colliding card of another driver with Autocharge off answers Invalid, never OCPI', async () => {
      h.vehicleOwners = ['drv-car'];
      h.tables['driver_tokens'] = [
        token({
          id: 'tok-other',
          tokenType: 'Local',
          idToken: '92D50A693F80',
          driverId: 'drv-other',
        }),
      ];
      const d = await authorizeToken(
        input('authorize', '92D50A693F80', 'Local', { vehicleId: { ...MAC, source: 'id_token' } }),
        logger,
      );
      expect(d).toMatchObject({ status: 'invalid', source: 'vehicle', matchedTokenId: null });
    });

    it.each(['VID:92D50A693F80', '92-d5-0a-69-3f-80', '92d50a693f80', '92D50A693F80'])(
      'an expired card is refused when sent as %s',
      async (sent) => {
        h.tables['driver_tokens'] = [
          token({
            id: 'tok-exp',
            tokenType: 'MacAddress',
            idToken: '92D50A693F80',
            expiresAt: PAST,
          }),
        ];
        const d = await authorizeToken(
          input('authorize', sent, null, { vehicleId: { ...MAC, source: 'id_tag' } }),
          logger,
        );
        expect(d).toMatchObject({ status: 'expired', matchedTokenId: 'tok-exp' });
      },
    );
  });

  it('refuses the vehicle when Autocharge is off at the site', async () => {
    h.vehicle = VEHICLE;
    h.autochargeOn = false;
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({
      status: 'invalid',
      reason: 'autocharge_disabled',
      source: 'vehicle',
      matchedVehicleId: 'veh_1',
    });
  });

  it('blocks a vehicle an operator blocked', async () => {
    h.vehicle = { ...VEHICLE, blocked: true };
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ status: 'blocked', reason: 'vehicle_blocked', source: 'vehicle' });
  });

  it('blocks a blocked vehicle id even with Autocharge off on the vehicle', async () => {
    h.blockedVehicle = { vehicleId: 'veh_2', driverId: 'drv-other' };
    const d = await authorizeToken(
      input('authorize', 'VID:92D50A693F80', null, { vehicleId: { ...MAC, source: 'id_tag' } }),
      logger,
    );
    expect(d).toMatchObject({
      status: 'blocked',
      reason: 'vehicle_blocked',
      matchedVehicleId: 'veh_2',
    });
  });

  it('blocks a vehicle whose driver is deactivated', async () => {
    h.vehicle = { ...VEHICLE, driverIsActive: false };
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ status: 'blocked', reason: 'driver_inactive', source: 'vehicle' });
  });

  it('an unknown vehicle id stays Invalid', async () => {
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ status: 'invalid', source: 'not_found' });
  });

  it('never authorizes by a vehicle id in additionalInfo', async () => {
    h.vehicle = VEHICLE;
    const d = await authorizeToken(
      input('authorize', 'CARD-1', 'ISO14443', {
        vehicleId: { ...MAC, type: 'EVCCID', source: 'additional_info' },
      }),
      logger,
    );
    expect(d).toMatchObject({ status: 'invalid', source: 'not_found' });
    expect(h.vehicleLookups).toEqual([]);
  });

  it('answers ConcurrentTx when the vehicle runs an Autocharge session elsewhere', async () => {
    // The company sessions-at-once setting does not apply to an Autocharge vehicle.
    h.sessionsAtOnceSetting = 3;
    h.vehicle = VEHICLE;
    h.tables['charging_sessions'] = [
      {
        id: 'ses-other',
        tokenId: null,
        vehicleId: 'veh_1',
        autocharge: true,
        status: 'active',
        stationId: 'sta_db_2',
        transactionId: 'TX-9',
      },
    ];
    const d = await authorizeToken(
      input('authorize', '92D50A693F80', 'MacAddress', { vehicleId: MAC }),
      logger,
    );
    expect(d).toMatchObject({ status: 'concurrent_tx', matchedVehicleId: 'veh_1' });
  });

  it('logs the captured vehicle id and the matched vehicle with the attempt', () => {
    recordAuthorizeDecision(
      input('authorize', 'CARD-1', 'ISO14443', {
        vehicleId: { value: '92D50A693F80', type: 'EVCCID', source: 'additional_info' },
      }),
      {
        status: 'invalid',
        outcome: 'invalid',
        reason: 'autocharge_disabled',
        source: 'vehicle',
        matchedTokenId: null,
        matchedDriverId: 'drv-car',
        matchedVehicleId: 'veh_1',
        expiresAt: null,
        prepaid: false,
        prepaidBalanceCents: null,
        echoGroupId: false,
      },
      logger,
    );
    expect(logAuthorizeAttemptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        vehicleIdValue: '92D50A693F80',
        vehicleIdType: 'EVCCID',
        matchedVehicleId: 'veh_1',
      }),
      logger,
    );
  });

  it('names the vehicle in the decision message', () => {
    expect(
      authorizeDecisionMessage({
        status: 'accepted',
        outcome: 'accepted',
        reason: 'autocharge',
        source: 'vehicle',
        matchedTokenId: null,
        matchedDriverId: 'drv-car',
        expiresAt: null,
        prepaid: false,
        prepaidBalanceCents: null,
        echoGroupId: true,
      }),
    ).toBe('Autocharge vehicle accepted');
  });
});

function usageRead(kind: string, limit: number, used: number): UsageRead {
  const state = { kind, scope: kind === 'member_spend' ? 'member' : 'fleet', limit, used };
  return {
    states: [state],
    reached: used >= limit ? state : null,
    alertPercent: 80,
    energyLimitWh: null,
  };
}

describe('authorizeToken: fleet usage limits', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-d', idToken: 'DRIVERTAG', tokenType: 'ISO14443', driverId: 'drv-1' }),
    ];
    h.accountBilling = { fleetId: 'flt-1' };
  });

  it.each([
    ['daily_sessions', 'not_at_this_time'],
    ['concurrent_sessions', 'concurrent_tx'],
    ['energy', 'no_credit'],
    ['pool_spend', 'no_credit'],
    ['member_spend', 'no_credit'],
  ] as const)('refuses a reached %s limit at Authorize as %s', async (kind, status) => {
    h.usage = usageRead(kind, 10, 10);
    const d = await authorizeToken(input('authorize', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d).toMatchObject({
      status,
      outcome: status,
      reason: 'usage_limit',
      echoGroupId: false,
      // The fleet to tell: a limit on sessions or energy has no amount left to name it.
      usageLimitFleetId: 'flt-1',
    });
    expect(h.usageCalls).toEqual([{ tokenId: null, fleetId: 'flt-1', driverId: 'drv-1' }]);
  });

  it('refuses a reached limit at a 1.6 StartTransaction (no Authorize first)', async () => {
    h.usage = usageRead('energy', 10, 12);
    const d = await authorizeToken(
      input('tx_start', 'DRIVERTAG', null, { transactionId: 'tx-9' }),
      logger,
    );
    expect(d).toMatchObject({ status: 'no_credit', reason: 'usage_limit' });
  });

  it('accepts below every limit', async () => {
    h.usage = usageRead('daily_sessions', 10, 9);
    const d = await authorizeToken(input('authorize', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });

  it('keeps the decision and warns when the usage read fails (the gate checks again)', async () => {
    h.usage = new Error('db down');
    const d = await authorizeToken(input('authorize', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('never refuses at a 2.1 TransactionEvent Started; the gate decides', async () => {
    h.usage = usageRead('daily_sessions', 5, 5);
    const d = await authorizeToken(input('tx_start', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });

  it.each(['pool_spend', 'member_spend'] as const)(
    'marks a 2.1 Started of a fleet with a %s limit for transactionLimit.maxCost',
    async (kind) => {
      h.usage = usageRead(kind, 10_000, 2_000);
      const d = await authorizeToken(input('tx_start', 'DRIVERTAG', 'ISO14443'), logger);
      expect(d).toMatchObject({ status: 'accepted', accountFleetId: 'flt-1' });
    },
  );

  it('does not mark a 2.1 Started for count or energy limits only (no cost ceiling)', async () => {
    h.usage = usageRead('energy', 10_000, 2_000);
    const d = await authorizeToken(input('tx_start', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(d.accountFleetId).toBeUndefined();
  });

  it('does not mark a 2.1 Started of a driver who is not billed on account', async () => {
    h.accountBilling = null;
    h.usage = usageRead('pool_spend', 10_000, 2_000);
    const d = await authorizeToken(input('tx_start', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.accountFleetId).toBeUndefined();
  });

  it('reads nothing during a running transaction', async () => {
    h.usage = usageRead('daily_sessions', 1, 5);
    const d = await authorizeToken(input('tx_update', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(h.usageCalls).toEqual([]);
  });

  it("checks a fleet card's own limits and its fleet, never the member's billing fleet", async () => {
    h.tables['driver_tokens'] = [
      token({
        id: 'tok-f',
        idToken: 'FLEETCARD',
        tokenType: 'ISO14443',
        driverId: 'drv-1',
        fleetId: 'flt-card',
      }),
    ];
    h.fleetCardCredit = null;
    h.accountBilling = { fleetId: 'flt-member' };
    h.usage = usageRead('concurrent_sessions', 1, 1);
    const d = await authorizeToken(input('authorize', 'FLEETCARD', 'ISO14443'), logger);
    expect(d).toMatchObject({ status: 'concurrent_tx', reason: 'usage_limit' });
    expect(h.usageCalls).toEqual([{ tokenId: 'tok-f', fleetId: 'flt-card', driverId: 'drv-1' }]);
  });
});

describe('authorizeToken: fleet card charge scope', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-s', idToken: 'SCOPED', tokenType: 'ISO14443', fleetId: 'flt-1' }),
    ];
  });

  it.each([
    ['authorize', 'ISO14443'],
    ['authorize', null],
    ['tx_start', 'ISO14443'],
    ['tx_start', null],
  ] as const)('%s (%s) refuses a card outside its scope', async (ctx, type) => {
    h.chargePlace = { allowed: false };
    const d = await authorizeToken(input(ctx, 'SCOPED', type), logger);
    expect(d).toMatchObject({
      status: 'not_at_this_location',
      reason: 'card_charge_scope',
      echoGroupId: false,
    });
  });

  it('accepts a card inside its scope', async () => {
    h.chargePlace = { allowed: true };
    const d = await authorizeToken(input('authorize', 'SCOPED', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });

  it('keeps the decision and warns when the scope read fails', async () => {
    h.chargePlace = new Error('db down');
    const d = await authorizeToken(input('authorize', 'SCOPED', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('is not checked during a running transaction', async () => {
    h.chargePlace = { allowed: false };
    const d = await authorizeToken(input('tx_update', 'SCOPED', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
  });
});

describe('authorizeToken: payment method', () => {
  beforeEach(() => {
    h.tables['driver_tokens'] = [
      token({ id: 'tok-d', idToken: 'DRIVERTAG', tokenType: 'ISO14443', driverId: 'drv-1' }),
    ];
    startPaymentProblem.mockClear();
  });

  it('keeps the decision and warns when the read fails (the gate decides)', async () => {
    startPaymentProblem.mockRejectedValueOnce(new Error('db down'));
    const d = await authorizeToken(input('authorize', 'DRIVERTAG', 'ISO14443'), logger);
    expect(d.status).toBe('accepted');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('is not asked once the transaction runs', async () => {
    startPaymentProblem.mockResolvedValue('no_payment_method');
    for (const type of ['ISO14443', null]) {
      const d = await authorizeToken(
        input('tx_start', 'DRIVERTAG', type, { transactionId: 'tx-9' }),
        logger,
      );
      expect(d.status).toBe('accepted');
    }
    expect(startPaymentProblem).not.toHaveBeenCalled();
    startPaymentProblem.mockResolvedValue(null);
  });
});
