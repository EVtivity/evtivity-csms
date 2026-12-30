// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Sequential result queue for DB mock
let dbResults: unknown[][] = [];
let dbCallIndex = 0;

function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}

function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'onConflictDoNothing',
    'delete',
    'for',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const result = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    return Promise.resolve([]).then(onFulfilled, onRejected);
  };
  chain['catch'] = (onRejected?: (r: unknown) => unknown) => Promise.resolve([]).catch(onRejected);
  return chain;
}

vi.mock('@evtivity/services/station-derived-status', () => ({
  buildDerivedStatusSubquery: vi.fn(() => 'status'),
  buildStatusReasonSubquery: vi.fn(() => null),
}));

const {
  mockWriteAudit,
  mockNotifyChange,
  mockPublishFanout,
  mockReleaseUpgradePending,
  mockLoadExposure,
  mockNotifyTaxId,
} = vi.hoisted(() => ({
  mockNotifyTaxId: vi.fn(),
  mockWriteAudit: vi.fn(),
  mockNotifyChange: vi.fn(),
  mockPublishFanout: vi.fn(),
  mockReleaseUpgradePending: vi.fn(),
  mockLoadExposure: vi.fn(),
}));

vi.mock('../lib/provider-switch.js', () => ({ providerSwitchStore: () => 'watchStore' }));
vi.mock('../lib/session-cost-detail.js', () => ({
  sessionCostDetail: () =>
    Promise.resolve({ totalCents: 900, tariffs: [{ id: 'trf_1', name: 'Internal' }] }),
}));
vi.mock('../lib/session-prices.js', () => ({
  sessionPrices: () => Promise.resolve([{ pricePerKwh: '0.2' }]),
}));
vi.mock('../lib/fleet-tax-id-notice.js', () => ({ notifyFleetTaxIdChanged: mockNotifyTaxId }));
vi.mock('@evtivity/services/invoice-template.service', () => ({
  assertAssignableTemplate: vi.fn(() => Promise.resolve()),
}));

vi.mock('@evtivity/services/fleet-billing-notice', () => ({
  notifyAccountBillingChange: mockNotifyChange,
  enqueueFleetBillingFanout: mockPublishFanout,
}));

const { applyLimitsToRunningSessions } = vi.hoisted(() => ({
  applyLimitsToRunningSessions: vi.fn(() => Promise.resolve([])),
}));
vi.mock('@evtivity/database', () => ({
  SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
  applyLimitsToRunningSessions,
  getSystemTimezone: () => Promise.resolve('UTC'),
  stationUnits: {},
  client: 'client',
  isOperatorStation: () => ({ conformancePredicate: 'isOperatorStation' }),
  inOperatorStation: () => ({ conformancePredicate: 'inOperatorStation' }),
  writeAudit: mockWriteAudit,
  releaseUpgradePending: mockReleaseUpgradePending,
  ACCOUNT_BILLING_MIN_VERSION: '0.1.41',
  MEMBER_INVOICE_MIN_VERSION: '0.1.46',
  guardVersion: (min: string) => min,
  loadFleetCreditExposure: mockLoadExposure,
  fleetCreditLevel: (exposure: number, limit: number, percent: number) =>
    exposure >= limit ? 'reached' : exposure * 100 >= limit * percent ? 'warning' : 'ok',
  fleetAuditLog: 'fleetAuditLog',
  pgErrorCode: (err: unknown) => (err as { code?: string }).code,
  pgConstraintName: (err: unknown) => (err as { constraint_name?: string }).constraint_name,
  PG_FOREIGN_KEY_VIOLATION: '23503',
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      return fn(tx);
    }),
  },
  fleets: { id: 'fleets.id' },
  fleetDrivers: {},
  fleetStations: {},
  fleetReservations: {},
  userFleetAssignments: {},
  drivers: {},
  vehicles: {},
  chargingStations: {},
  chargingSessions: {
    billingFleetId: 'charging_sessions.billing_fleet_id',
    startedAt: 'charging_sessions.started_at',
    driverId: 'charging_sessions.driver_id',
    tokenId: 'charging_sessions.token_id',
  },
  sites: {},
  pricingGroupFleets: {},
  pricingGroups: {},
  driverTokens: {},
  invoices: {},
  receivedPayments: {},
  users: {},
  evses: {},
  connectors: {},
  transactionEvents: {},
  tariffs: {},
  pricingGroupStations: {},
  pricingGroupDrivers: {},
  settings: {},
  sitePaymentConfigs: {},
  meterValues: {},
  siteLoadManagement: {},
  loadAllocationLog: {},
  guestSessions: {},
  vendors: {},
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  asc: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  lt: vi.fn(),
  isNull: vi.fn(),
  count: vi.fn(),
  ne: vi.fn(),
  inArray: vi.fn(),
}));

const { releaseCardsMock, cardsAfterCommitMock, markCardListsMock, markStationListsMock } =
  vi.hoisted(() => ({
    markStationListsMock: vi.fn(),
    releaseCardsMock: vi.fn(),
    cardsAfterCommitMock: vi.fn(),
    markCardListsMock: vi.fn(),
  }));
vi.mock('../services/token.service.js', () => ({
  releaseMemberFleetCards: releaseCardsMock,
  markFleetCardListsChanged: markCardListsMock,
  markStationLocalAuthListsChanged: markStationListsMock,
}));

beforeEach(() => {
  markStationListsMock.mockReset().mockResolvedValue(undefined);
  cardsAfterCommitMock.mockReset().mockResolvedValue(undefined);
  releaseCardsMock
    .mockReset()
    .mockResolvedValue({ released: 0, afterCommit: cardsAfterCommitMock });
  markCardListsMock.mockReset().mockResolvedValue(undefined);
});

import {
  listFleets,
  getFleet,
  createFleet,
  updateFleet,
  deleteFleet,
  getFleetDrivers,
  addDriverToFleet,
  removeDriverFromFleet,
  getFleetStations,
  addStationToFleet,
  removeStationFromFleet,
  getFleetVehicles,
  searchAvailableVehicles,
  getFleetSessions,
  fleetSessionFilterConditions,
  listFleetSessionsForExport,
  getFleetSession,
  getFleetMetrics,
  getFleetEnergyHistory,
  getFleetPricingGroup,
  addPricingGroupToFleet,
  removePricingGroupFromFleet,
  setFleetAccountBilling,
  getFleetCreditLimit,
  setFleetCreditLimit,
  setMemberBillingOptOut,
  notifyMemberJoined,
  notifyMemberLeft,
  FleetBillingUpgradePendingError,
  fleetDiscountRule,
  fleetBillingMinVersion,
  updateFleetBillingProfile,
  mergeBillingProfile,
  diffBillingProfile,
} from '../services/fleet.service.js';
import type { FleetBillingProfile } from '../services/fleet.service.js';
import type { FleetReader } from '../lib/fleet-reader.js';
import {
  eq as drizzleEq,
  gte as drizzleGte,
  ilike as drizzleIlike,
  inArray as drizzleInArray,
  or as drizzleOr,
  sql as drizzleSql,
} from 'drizzle-orm';
import { db } from '@evtivity/database';

beforeEach(() => {
  dbResults = [];
  dbCallIndex = 0;
  vi.clearAllMocks();
});

describe('listFleets', () => {
  it('returns data and total with no search', async () => {
    const fleetRows = [{ id: 'f1', name: 'Fleet A', driverCount: 3, stationCount: 2 }];
    setupDbResults(fleetRows, [{ count: 1 }]);

    const result = await listFleets({ page: 1, limit: 10 });

    expect(result.data).toEqual(fleetRows);
    expect(result.total).toBe(1);
  });

  it('returns data and total with search term', async () => {
    const fleetRows = [{ id: 'f2', name: 'Test Fleet' }];
    setupDbResults(fleetRows, [{ count: 1 }]);

    const result = await listFleets({ page: 1, limit: 10, search: 'Test' });

    expect(result.data).toEqual(fleetRows);
    expect(result.total).toBe(1);
  });

  it('returns total 0 when count row is empty', async () => {
    setupDbResults([], []);

    const result = await listFleets({ page: 1, limit: 10 });

    expect(result.data).toEqual([]);
    expect(result.total).toBe(0);
  });
});

describe('getFleet', () => {
  it('returns fleet when found', async () => {
    const fleet = { id: 'f1', name: 'Fleet A' };
    setupDbResults([fleet]);

    const result = await getFleet('f1');

    expect(result).toEqual(fleet);
  });

  it('returns null when not found', async () => {
    setupDbResults([]);

    const result = await getFleet('nonexistent');

    expect(result).toBeNull();
  });
});

describe('createFleet', () => {
  it('creates and returns fleet', async () => {
    const fleet = { id: 'f1', name: 'New Fleet', description: 'desc' };
    setupDbResults([fleet]);

    const result = await createFleet({ name: 'New Fleet', description: 'desc' });

    expect(result).toEqual(fleet);
  });
});

describe('updateFleet', () => {
  it('returns updated fleet when found', async () => {
    const fleet = { id: 'f1', name: 'Updated' };
    setupDbResults([fleet]);

    const result = await updateFleet('f1', { name: 'Updated' });

    expect(result).toEqual(fleet);
  });

  it('returns null when not found', async () => {
    setupDbResults([]);

    const result = await updateFleet('nonexistent', { name: 'X' });

    expect(result).toBeNull();
  });
});

describe('the description of a fleet', () => {
  it('stores an emptied text as none, and leaves a missing one alone', async () => {
    const values = vi.fn(() => ({ returning: () => Promise.resolve([{ id: 'f1' }]) }));
    vi.mocked(db.insert).mockReturnValueOnce({ values } as never);
    await createFleet({ name: 'Buses', description: ' ' });
    expect(values).toHaveBeenCalledWith({ name: 'Buses', description: null });

    for (const [sent, stored] of [
      [{ description: '' }, { description: null }],
      [{ description: ' North ' }, { description: ' North ' }],
      [{ name: 'Vans' }, { name: 'Vans' }],
    ] as const) {
      const where = () => ({ returning: () => Promise.resolve([{ id: 'f1' }]) });
      const set = vi.fn(() => ({ where }));
      vi.mocked(db.update).mockReturnValueOnce({ set } as never);
      await updateFleet('f1', sent);
      expect(set).toHaveBeenCalledWith({ ...stored, updatedAt: expect.any(Date) as Date });
    }
  });
});

describe('deleteFleet', () => {
  const FLEET = { id: 'f1', name: 'Deleted' };
  // The reads after the lock, in order: what each one found refuses the delete.
  const CHECKS = [
    ['a session billed to it', 'FLEET_HAS_OPEN_BILLING'],
    ['an invoice', 'FLEET_HAS_INVOICES'],
    ['a received payment', 'FLEET_HAS_INVOICES'],
    ['a fleet reservation', 'FLEET_HAS_RESERVATIONS'],
    ['an RFID card', 'FLEET_HAS_CARDS'],
    ['a driver', 'FLEET_HAS_DRIVERS'],
    ['a station', 'FLEET_HAS_STATIONS'],
  ] as const;

  /** Runs the delete over a transaction whose calls the test can read. */
  function captureTx(del?: () => unknown) {
    const lock = vi.fn();
    const tx = {
      select: vi.fn(() => {
        const chain = makeChain();
        const locked = chain['for'] as () => unknown;
        chain['for'] = (mode: string) => {
          lock(mode);
          return locked();
        };
        return chain;
      }),
      delete: vi.fn(del ?? (() => makeChain())),
    };
    vi.mocked(db.transaction).mockImplementationOnce(((fn: (t: unknown) => unknown) =>
      Promise.resolve(fn(tx))) as never);
    return { tx, lock };
  }

  it('locks the fleet first and deletes an empty one', async () => {
    const { tx, lock } = captureTx();
    setupDbResults(
      [FLEET],
      ...CHECKS.map(() => []),
      [
        { userId: 'usr_1', fleetId: 'f2' },
        { userId: 'usr_1', fleetId: 'f1' },
      ],
      [FLEET],
    );

    expect(await deleteFleet('f1')).toEqual({
      fleet: FLEET,
      fleetUsers: new Map([['usr_1', ['f1', 'f2']]]),
    });
    expect(lock).toHaveBeenCalledExactlyOnceWith('update');
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
      tx.select.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('returns null when not found, without a check or a delete', async () => {
    const { tx } = captureTx();
    setupDbResults([]);

    expect(await deleteFleet('nonexistent')).toBeNull();
    expect(tx.select).toHaveBeenCalledTimes(1);
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it.each(CHECKS.map(([what, code], index) => ({ what, code, index })))(
    'refuses with 409 $code while the fleet has $what',
    async ({ code, index }) => {
      const { tx } = captureTx();
      setupDbResults([FLEET], ...CHECKS.slice(0, index).map(() => []), [{ id: 'x' }]);

      await expect(deleteFleet('f1')).rejects.toMatchObject({ statusCode: 409, code });
      expect(tx.delete).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['charging_sessions_billing_fleet_id_fleets_id_fk', 'FLEET_HAS_OPEN_BILLING'],
    ['driver_tokens_fleet_id_fleets_id_fk', 'FLEET_HAS_CARDS'],
    ['fleet_reservations_fleet_id_fleets_id_fk', 'FLEET_HAS_RESERVATIONS'],
  ])('answers a delete the database refuses on %s with %s', async (constraint, code) => {
    captureTx(() => {
      throw Object.assign(new Error('fk'), { code: '23503', constraint_name: constraint });
    });
    setupDbResults([FLEET]);

    await expect(deleteFleet('f1')).rejects.toMatchObject({ statusCode: 409, code });
  });
});

describe('fleet account billing', () => {
  const log = { warn: vi.fn() } as never;
  const actor = {
    actor: 'operator' as const,
    actorUserId: 'usr_1',
    actorDriverId: null,
    actorApiKeyId: null,
    actorLabel: null,
  };

  beforeEach(() => {
    mockNotifyChange.mockResolvedValue(true);
    mockPublishFanout.mockResolvedValue(undefined);
    mockReleaseUpgradePending.mockResolvedValue(null);
  });

  it('turns account billing on: audits once and hands the member notices to the worker', async () => {
    const updatedAt = new Date('2026-10-07T12:00:00.000Z');
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: true,
      accountInvoiceRecipient: 'fleet',
      updatedAt,
    };
    setupDbResults([{ ...fleet, accountBillingEnabled: false }], [fleet]);

    expect(await setFleetAccountBilling('f1', { enabled: true }, { actor, log })).toEqual(fleet);

    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: 'fleetAuditLog', idColumn: 'fleet_id' },
      expect.objectContaining({
        entityId: 'f1',
        action: 'billing_updated',
        before: { accountBillingEnabled: false },
        after: { accountBillingEnabled: true },
      }),
      db,
      log,
    );
    // No member is notified inside the request: one fan-out job per change,
    // in the v0.1.45 shape when only the switch changed.
    expect(mockPublishFanout).toHaveBeenCalledWith(
      { fleetId: 'f1', enabled: true, changedAt: updatedAt.toISOString() },
      log,
    );
    expect(mockNotifyChange).not.toHaveBeenCalled();
    expect(mockReleaseUpgradePending).toHaveBeenCalledWith('0.1.41', 'watchStore');
  });

  it('refuses to turn account billing on while processes before v0.1.41 may run', async () => {
    const details = {
      reason: 'old_processes' as const,
      oldConnections: 2,
      hosts: ['10.0.0.8'],
      lastOldSeenAt: '2026-10-07T11:59:00.000Z',
      allowedFrom: null,
      watchCheckedAt: '2026-10-07T11:59:30.000Z',
    };
    mockReleaseUpgradePending.mockResolvedValue(details);
    setupDbResults([
      { id: 'f1', name: 'Acme', accountBillingEnabled: false, accountInvoiceRecipient: 'fleet' },
    ]);

    const err = await setFleetAccountBilling('f1', { enabled: true }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FleetBillingUpgradePendingError);
    expect(err).toMatchObject({
      statusCode: 409,
      code: 'FLEET_BILLING_OLD_PODS_CONNECTED',
      details,
      minVersion: '0.1.41',
    });
    expect((err as Error).message).toContain('v0.1.41');
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockPublishFanout).not.toHaveBeenCalled();
  });

  it('says when the change is allowed when an older process ran until recently', async () => {
    const details = {
      reason: 'old_processes' as const,
      oldConnections: 0,
      hosts: [],
      lastOldSeenAt: '2026-10-07T11:55:00.000Z',
      allowedFrom: '2026-10-07T12:05:00.000Z',
      watchCheckedAt: '2026-10-07T11:59:30.000Z',
    };
    mockReleaseUpgradePending.mockResolvedValue(details);
    setupDbResults([
      { id: 'f1', name: 'Acme', accountBillingEnabled: false, accountInvoiceRecipient: 'fleet' },
    ]);

    const err = await setFleetAccountBilling('f1', { enabled: true }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ code: 'FLEET_BILLING_OLD_PODS_CONNECTED', details });
    expect((err as Error).message).toBe(
      'A process older than v0.1.41 ran until recently. You can change the fleet billing from 2026-10-07T12:05:00.000Z.',
    );
    expect((err as Error).message).not.toContain('still connected');
  });

  it('refuses with FLEET_BILLING_VERSION_CHECK_STALE when only the worker watch is stale', async () => {
    const details = {
      reason: 'version_check_stale' as const,
      oldConnections: 0,
      hosts: [],
      lastOldSeenAt: null,
      allowedFrom: null,
      watchCheckedAt: null,
    };
    mockReleaseUpgradePending.mockResolvedValue(details);
    setupDbResults([
      { id: 'f1', name: 'Acme', accountBillingEnabled: true, accountInvoiceRecipient: 'fleet' },
    ]);

    const err = await setFleetAccountBilling('f1', { recipient: 'member' }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FleetBillingUpgradePendingError);
    expect(err).toMatchObject({
      statusCode: 409,
      code: 'FLEET_BILLING_VERSION_CHECK_STALE',
      details,
      minVersion: '0.1.46',
    });
    expect((err as Error).message).toContain('Check that the worker is running');
    expect((err as Error).message).not.toContain('still connected');
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('turns account billing off without the release guard', async () => {
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: false,
      accountInvoiceRecipient: 'fleet',
      updatedAt: new Date(),
    };
    mockReleaseUpgradePending.mockResolvedValue({ oldConnections: 1 });
    setupDbResults([{ ...fleet, accountBillingEnabled: true }], [fleet]);

    expect(await setFleetAccountBilling('f1', { enabled: false }, { actor, log })).toEqual(fleet);
    expect(mockReleaseUpgradePending).not.toHaveBeenCalled();
  });

  it('a request that changes nothing audits and publishes nothing (once per change)', async () => {
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: true,
      accountInvoiceRecipient: 'member',
    };
    setupDbResults([fleet]);

    expect(
      await setFleetAccountBilling('f1', { enabled: true, recipient: 'member' }, { actor, log }),
    ).toEqual(fleet);
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockPublishFanout).not.toHaveBeenCalled();
    expect(mockReleaseUpgradePending).not.toHaveBeenCalled();
  });

  it('returns null for an unknown fleet', async () => {
    setupDbResults([]);
    expect(await setFleetAccountBilling('nope', { enabled: true }, { actor, log })).toBeNull();
    setupDbResults([]);
    expect(await setFleetAccountBilling('nope', { recipient: 'fleet' }, { actor, log })).toBeNull();
  });

  it('switches the invoice recipient to each member behind the v0.1.46 guard', async () => {
    const updatedAt = new Date('2026-10-13T12:00:00.000Z');
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: true,
      accountInvoiceRecipient: 'member',
      updatedAt,
    };
    setupDbResults([{ ...fleet, accountInvoiceRecipient: 'fleet' }], [fleet]);

    expect(await setFleetAccountBilling('f1', { recipient: 'member' }, { actor, log })).toEqual(
      fleet,
    );
    expect(mockReleaseUpgradePending).toHaveBeenCalledWith('0.1.46', 'watchStore');
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { accountInvoiceRecipient: 'fleet' },
        after: { accountInvoiceRecipient: 'member' },
      }),
      db,
      log,
    );
    expect(mockPublishFanout).toHaveBeenCalledWith(
      {
        fleetId: 'f1',
        enabled: true,
        changedAt: updatedAt.toISOString(),
        recipient: 'member',
        enabledChanged: false,
      },
      log,
    );
  });

  it('refuses the switch to each member while processes before v0.1.46 may run, naming it', async () => {
    mockReleaseUpgradePending.mockResolvedValue({ oldConnections: 1 });
    setupDbResults([
      { id: 'f1', name: 'Acme', accountBillingEnabled: true, accountInvoiceRecipient: 'fleet' },
    ]);
    const err = await setFleetAccountBilling('f1', { recipient: 'member' }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(FleetBillingUpgradePendingError);
    expect(err).toMatchObject({ code: 'FLEET_BILLING_OLD_PODS_CONNECTED', minVersion: '0.1.46' });
    expect((err as Error).message).toContain('v0.1.46');
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('turns billing on and invoices members in one write: one guard, one audit, one fan-out', async () => {
    const updatedAt = new Date('2026-10-13T12:00:00.000Z');
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: true,
      accountInvoiceRecipient: 'member',
      updatedAt,
    };
    setupDbResults(
      [{ ...fleet, accountBillingEnabled: false, accountInvoiceRecipient: 'fleet' }],
      [fleet],
    );
    await setFleetAccountBilling('f1', { enabled: true, recipient: 'member' }, { actor, log });
    expect(mockReleaseUpgradePending).toHaveBeenCalledTimes(1);
    expect(mockReleaseUpgradePending).toHaveBeenCalledWith('0.1.46', 'watchStore');
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { accountBillingEnabled: false, accountInvoiceRecipient: 'fleet' },
        after: { accountBillingEnabled: true, accountInvoiceRecipient: 'member' },
      }),
      db,
      log,
    );
    expect(mockPublishFanout).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: 'member', enabledChanged: true, enabled: true }),
      log,
    );
  });

  it('switches back to the fleet without the release guard', async () => {
    mockReleaseUpgradePending.mockResolvedValue({ oldConnections: 3 });
    const fleet = {
      id: 'f1',
      name: 'Acme',
      accountBillingEnabled: true,
      accountInvoiceRecipient: 'fleet',
      updatedAt: new Date(),
    };
    setupDbResults([{ ...fleet, accountInvoiceRecipient: 'member' }], [fleet]);
    expect(await setFleetAccountBilling('f1', { recipient: 'fleet' }, { actor, log })).toEqual(
      fleet,
    );
    expect(mockReleaseUpgradePending).not.toHaveBeenCalled();
  });

  it('fleetBillingMinVersion names the release each change needs', () => {
    expect(fleetBillingMinVersion({ enabled: true })).toBe('0.1.41');
    expect(fleetBillingMinVersion({ recipient: 'member' })).toBe('0.1.46');
    expect(fleetBillingMinVersion({ enabled: true, recipient: 'member' })).toBe('0.1.46');
    expect(fleetBillingMinVersion({ enabled: false, recipient: 'fleet' })).toBeNull();
  });

  it('opts a member out: audits and asks the notice to compare before and after', async () => {
    const record = { fleetId: 'f1', driverId: 'd1', accountBillingOptOut: true };
    setupDbResults([record]);

    expect(await setMemberBillingOptOut('f1', 'd1', true, { actor, log })).toEqual(record);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'member_billing_opt_out_changed',
        before: { driverId: 'd1', accountBillingOptOut: false },
        after: { driverId: 'd1', accountBillingOptOut: true },
      }),
      db,
      log,
    );
    expect(mockNotifyChange).toHaveBeenCalledWith(
      'client',
      'd1',
      { kind: 'optOut', fleetId: 'f1', optOut: true },
      log,
    );
  });

  it('an unchanged opt-out returns the membership without audit or notice, a non-member null', async () => {
    const record = { fleetId: 'f1', driverId: 'd1', accountBillingOptOut: false };
    setupDbResults([], [record]);
    expect(await setMemberBillingOptOut('f1', 'd1', false, { actor, log })).toEqual(record);
    setupDbResults([], []);
    expect(await setMemberBillingOptOut('f1', 'dx', false, { actor, log })).toBeNull();
    expect(mockWriteAudit).not.toHaveBeenCalled();
    expect(mockNotifyChange).not.toHaveBeenCalled();
  });

  it('notifies a member who joined or left through the before and after comparison', async () => {
    await notifyMemberJoined('f1', 'd1', log);
    expect(mockNotifyChange).toHaveBeenCalledWith(
      'client',
      'd1',
      { kind: 'joined', fleetId: 'f1' },
      log,
    );

    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    setupDbResults([{ id: 'f1', name: 'Acme', accountBillingEnabled: true }]);
    await notifyMemberLeft(
      { id: 7, fleetId: 'f1', driverId: 'd1', accountBillingOptOut: false, createdAt },
      log,
    );
    expect(mockNotifyChange).toHaveBeenLastCalledWith(
      'client',
      'd1',
      {
        kind: 'left',
        membership: {
          membershipId: 7,
          fleetId: 'f1',
          fleetName: 'Acme',
          accountBillingEnabled: true,
          optOut: false,
          createdAt,
        },
      },
      log,
    );
  });
});

describe('fleet billing profile', () => {
  const log = { warn: vi.fn() } as never;
  const actor = {
    actor: 'operator' as const,
    actorUserId: 'usr_1',
    actorDriverId: null,
    actorApiKeyId: null,
    actorLabel: null,
  };
  const profile: FleetBillingProfile = {
    billingContactEmails: [],
    billingLegalName: null,
    billingStreet: null,
    billingCity: null,
    billingState: null,
    billingZip: null,
    billingCountry: null,
    billingTaxId: null,
    invoiceLanguage: 'en',
    paymentTermsDays: null,
    autoInvoice: false,
    invoiceDateMode: 'run_date',
    invoiceTemplateId: null,
    invoiceDiscountKind: null,
    invoiceDiscountPercent: null,
    invoiceDiscountFixedCents: null,
    invoiceDiscountLabel: null,
    reverseCharge: false,
    einvoiceBuyerReference: null,
    einvoiceEndpointScheme: null,
    einvoiceEndpointId: null,
  };
  const fleetRow = { id: 'f1', name: 'Acme', accountBillingEnabled: true, ...profile };

  it('merges a discount rule into its four columns, and null removes it', () => {
    const percent = mergeBillingProfile(profile, {
      invoiceDiscount: { kind: 'percent', percent: '12.5', label: ' Partner ' },
    });
    expect(percent).toMatchObject({
      invoiceDiscountKind: 'percent',
      invoiceDiscountPercent: '12.50',
      invoiceDiscountFixedCents: null,
      invoiceDiscountLabel: 'Partner',
    });
    const fixed = mergeBillingProfile(percent, {
      invoiceDiscount: { kind: 'fixed', fixedCents: 250, label: 'Per session' },
    });
    expect(fixed).toMatchObject({
      invoiceDiscountKind: 'fixed',
      invoiceDiscountPercent: null,
      invoiceDiscountFixedCents: 250,
    });
    expect(fleetDiscountRule(fixed)).toEqual({
      kind: 'fixed',
      fixedCents: 250,
      label: 'Per session',
    });
    const none = mergeBillingProfile(fixed, { invoiceDiscount: null });
    expect(fleetDiscountRule(none)).toBeNull();
    expect(none.invoiceDiscountLabel).toBeNull();
    expect(mergeBillingProfile(fixed, {}).invoiceDiscountKind).toBe('fixed');
  });

  it('refuses a discount rule that is not valid', () => {
    for (const rule of [
      { kind: 'percent', percent: '0', label: 'x' },
      { kind: 'percent', percent: '100.01', label: 'x' },
      { kind: 'fixed', fixedCents: 0, label: 'x' },
      { kind: 'fixed', fixedCents: 10, label: '' },
    ]) {
      expect(() => mergeBillingProfile(profile, { invoiceDiscount: rule as never })).toThrow(
        'The invoice discount is not valid',
      );
    }
  });

  it('refuses setting a discount while processes of an older release run, and audits nothing', async () => {
    mockReleaseUpgradePending.mockResolvedValue({
      reason: 'old_processes',
      oldConnections: 1,
      hosts: [],
      lastOldSeenAt: null,
      allowedFrom: null,
      watchCheckedAt: null,
    });
    setupDbResults([fleetRow]);
    await expect(
      updateFleetBillingProfile(
        'f1',
        { invoiceDiscount: { kind: 'percent', percent: '10.00', label: 'Partner' } },
        { actor, log },
      ),
    ).rejects.toBeInstanceOf(FleetBillingUpgradePendingError);
    expect(mockReleaseUpgradePending).toHaveBeenCalledWith('0.1.53', 'watchStore');
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('refuses reverse charge without the VAT ID, and clearing the VAT ID while it is on', async () => {
    setupDbResults([fleetRow]);
    const on = await updateFleetBillingProfile('f1', { reverseCharge: true }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(on).toMatchObject({ statusCode: 400, code: 'FLEET_REVERSE_CHARGE_NEEDS_VAT_ID' });
    setupDbResults([{ ...fleetRow, billingTaxId: 'FR40303265045', reverseCharge: true }]);
    const cleared = await updateFleetBillingProfile(
      'f1',
      { billingTaxId: '  ' },
      { actor, log },
    ).catch((e: unknown) => e);
    expect(cleared).toMatchObject({ statusCode: 400, code: 'FLEET_REVERSE_CHARGE_NEEDS_VAT_ID' });
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('refuses a VAT ID that breaks the format of its country prefix (OD-20, review I2)', async () => {
    setupDbResults([fleetRow]);
    const refused = await updateFleetBillingProfile(
      'f1',
      { billingTaxId: 'DE12345678' },
      { actor, log },
    ).catch((e: unknown) => e);
    expect(refused).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    expect(mockWriteAudit).not.toHaveBeenCalled();
    setupDbResults([fleetRow]);
    const abn = await updateFleetBillingProfile(
      'f1',
      { billingCountry: 'Australia', billingTaxId: '51 824 753 557' },
      { actor, log },
    ).catch((e: unknown) => e);
    expect(abn).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });

  it('leaves a stored VAT ID alone when another field changes (OD-20)', async () => {
    setupDbResults([{ ...fleetRow, billingTaxId: 'DE1234' }], [{ ...fleetRow, name: 'x' }]);
    const result = await updateFleetBillingProfile(
      'f1',
      { billingCity: 'Bremen' },
      { actor, log },
    ).catch((e: unknown) => e);
    expect(result).not.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  describe('reverse charge inputs are operator-only', () => {
    const rcFleet = {
      ...fleetRow,
      billingCountry: 'FR',
      billingTaxId: 'FR40303265045',
      reverseCharge: true,
    };

    it.each([
      ['billingCountry', { billingCountry: 'DE' }],
      ['billingTaxId', { billingTaxId: 'FR83404833048' }],
    ])('refuses a fleet manager change of %s while reverse charge is on', async (_field, patch) => {
      setupDbResults([rcFleet]);
      const refused = await updateFleetBillingProfile('f1', patch, {
        actor,
        log,
        managerFieldsOnly: true,
      }).catch((e: unknown) => e);
      expect(refused).toMatchObject({ statusCode: 409, code: 'FLEET_REVERSE_CHARGE_LOCKED' });
      expect(mockWriteAudit).not.toHaveBeenCalled();
      expect(mockNotifyTaxId).not.toHaveBeenCalled();
    });

    it('refuses the change of an operator limited to the fleet manager fields', async () => {
      setupDbResults([rcFleet]);
      const refused = await updateFleetBillingProfile(
        'f1',
        { billingCountry: 'DE' },
        { actor, log, managerFieldsOnly: true },
      ).catch((e: unknown) => e);
      expect(refused).toMatchObject({ statusCode: 409, code: 'FLEET_REVERSE_CHARGE_LOCKED' });
    });

    it('lets a fleet manager change other fields and the country of a fleet without reverse charge', async () => {
      setupDbResults([rcFleet], [{ ...rcFleet, billingCity: 'Lyon' }]);
      await expect(
        updateFleetBillingProfile(
          'f1',
          { billingCity: 'Lyon' },
          { actor, log, managerFieldsOnly: true },
        ),
      ).resolves.toMatchObject({ billingCity: 'Lyon' });
      setupDbResults(
        [{ ...rcFleet, reverseCharge: false }],
        [{ ...rcFleet, reverseCharge: false, billingCountry: 'DE', billingTaxId: 'DE123456789' }],
      );
      await expect(
        updateFleetBillingProfile(
          'f1',
          { billingCountry: 'DE', billingTaxId: 'DE123456789' },
          { actor, log, managerFieldsOnly: true },
        ),
      ).resolves.toMatchObject({ billingCountry: 'DE' });
    });

    it('lets an operator with the full profile change both, and notifies a country change', async () => {
      setupDbResults(
        [rcFleet],
        [{ ...rcFleet, billingCountry: 'BE', billingTaxId: 'BE0123456749' }],
      );
      await updateFleetBillingProfile(
        'f1',
        { billingCountry: 'BE', billingTaxId: 'BE0123456749' },
        { actor, log },
      );
      expect(mockNotifyTaxId).toHaveBeenCalledWith(
        expect.objectContaining({
          countryChanged: true,
          previousCountry: 'FR',
          newCountry: 'BE',
          taxIdChanged: true,
          newTaxId: 'BE0123456749',
          reverseCharge: true,
        }),
        log,
      );
    });

    it('notifies the operators of a billing country change alone', async () => {
      const swiss = { ...fleetRow, billingCountry: 'CH', billingTaxId: 'CHE-123.456.789 MWST' };
      setupDbResults([swiss], [{ ...swiss, billingCountry: 'LI' }]);
      await updateFleetBillingProfile('f1', { billingCountry: 'LI' }, { actor, log });
      expect(mockNotifyTaxId).toHaveBeenCalledWith(
        expect.objectContaining({
          countryChanged: true,
          previousCountry: 'CH',
          newCountry: 'LI',
          taxIdChanged: false,
          newTaxId: 'CHE-123.456.789 MWST',
        }),
        log,
      );
    });
  });

  it('refuses turning reverse charge on while processes of an older release run', async () => {
    mockReleaseUpgradePending.mockResolvedValue({
      reason: 'old_processes',
      oldConnections: 1,
      hosts: [],
      lastOldSeenAt: null,
      allowedFrom: null,
      watchCheckedAt: null,
    });
    setupDbResults([{ ...fleetRow, billingTaxId: 'FR40303265045' }]);
    await expect(
      updateFleetBillingProfile('f1', { reverseCharge: true }, { actor, log }),
    ).rejects.toBeInstanceOf(FleetBillingUpgradePendingError);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('merges a trimmed buyer reference and no e-invoice format (ED-4)', () => {
    const next = mergeBillingProfile(profile, {
      einvoiceBuyerReference: ' 04011000-12345-34 ',
    });
    expect(next).toMatchObject({ einvoiceBuyerReference: '04011000-12345-34' });
    expect(next).not.toHaveProperty('einvoiceFormat');
    expect(mergeBillingProfile(next, { einvoiceBuyerReference: '' }).einvoiceBuyerReference).toBe(
      null,
    );
  });

  it('never runs the release guard to remove a discount', async () => {
    mockReleaseUpgradePending.mockClear();
    const withRule = {
      ...fleetRow,
      invoiceDiscountKind: 'percent' as const,
      invoiceDiscountPercent: '10.00',
      invoiceDiscountLabel: 'Partner',
    };
    setupDbResults([withRule], [{ ...fleetRow }]);
    await updateFleetBillingProfile('f1', { invoiceDiscount: null }, { actor, log });
    expect(mockReleaseUpgradePending).not.toHaveBeenCalled();
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: 'fleetAuditLog', idColumn: 'fleet_id' },
      expect.objectContaining({
        action: 'billing_updated',
        before: expect.objectContaining({
          invoiceDiscountKind: 'percent',
          invoiceDiscountPercent: '10.00',
        }) as unknown,
        after: expect.objectContaining({ invoiceDiscountKind: null }) as unknown,
      }),
      expect.anything(),
      log,
    );
  });

  it('merges a patch: trims text, blank clears, emails lowercased without duplicates', () => {
    const next = mergeBillingProfile(
      { ...profile, billingCity: 'Berlin', billingTaxId: 'DE123' },
      {
        billingLegalName: '  Acme GmbH ',
        billingTaxId: '  ',
        billingStreet: null,
        billingContactEmails: [' AP@Acme.example ', 'ap@acme.example', 'cfo@acme.example'],
        paymentTermsDays: 14,
      },
    );
    expect(next).toEqual({
      ...profile,
      billingLegalName: 'Acme GmbH',
      billingCity: 'Berlin',
      billingTaxId: null,
      billingContactEmails: ['ap@acme.example', 'cfo@acme.example'],
      paymentTermsDays: 14,
    });
  });

  it('merges and diffs the invoice date mode', () => {
    const next = mergeBillingProfile(profile, { invoiceDateMode: 'period_end' });
    expect(next.invoiceDateMode).toBe('period_end');
    expect(mergeBillingProfile(next, {}).invoiceDateMode).toBe('period_end');
    expect(diffBillingProfile(profile, next)).toEqual({
      before: { invoiceDateMode: 'run_date' },
      after: { invoiceDateMode: 'period_end' },
    });
  });

  it('diffs only the changed keys and returns null when nothing changed', () => {
    expect(diffBillingProfile(profile, { ...profile })).toBeNull();
    expect(
      diffBillingProfile(profile, {
        ...profile,
        billingContactEmails: ['ap@acme.example'],
        invoiceLanguage: 'de',
      }),
    ).toEqual({
      before: { billingContactEmails: [], invoiceLanguage: 'en' },
      after: { billingContactEmails: ['ap@acme.example'], invoiceLanguage: 'de' },
    });
  });

  it('updates the changed keys and audits before and after', async () => {
    const updated = {
      ...fleetRow,
      billingContactEmails: ['ap@acme.example'],
      autoInvoice: true,
      paymentTermsDays: 14,
    };
    setupDbResults([fleetRow], [updated]);

    const result = await updateFleetBillingProfile(
      'f1',
      { billingContactEmails: ['AP@acme.example'], autoInvoice: true, paymentTermsDays: 14 },
      { actor, log },
    );

    expect(result).toEqual(updated);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: 'fleetAuditLog', idColumn: 'fleet_id' },
      expect.objectContaining({
        entityId: 'f1',
        action: 'billing_updated',
        actorUserId: 'usr_1',
        before: { billingContactEmails: [], paymentTermsDays: null, autoInvoice: false },
        after: {
          billingContactEmails: ['ap@acme.example'],
          paymentTermsDays: 14,
          autoInvoice: true,
        },
      }),
      db,
      log,
    );
  });

  it('a request that changes nothing writes and audits nothing', async () => {
    setupDbResults([fleetRow]);

    const result = await updateFleetBillingProfile(
      'f1',
      { invoiceLanguage: 'en', billingCity: '  ' },
      { actor, log },
    );

    expect(result).toEqual(fleetRow);
    expect(dbCallIndex).toBe(1); // only the locked read, no UPDATE
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('refuses automatic invoicing without a billing contact', async () => {
    setupDbResults([fleetRow]);
    const err = await updateFleetBillingProfile('f1', { autoInvoice: true }, { actor, log }).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({ statusCode: 400, code: 'FLEET_BILLING_CONTACT_REQUIRED' });
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('refuses removing the last contact while automatic invoicing is on', async () => {
    setupDbResults([{ ...fleetRow, billingContactEmails: ['ap@acme.example'], autoInvoice: true }]);
    const err = await updateFleetBillingProfile(
      'f1',
      { billingContactEmails: [] },
      { actor, log },
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'FLEET_BILLING_CONTACT_REQUIRED' });
  });

  it('returns null for an unknown fleet', async () => {
    setupDbResults([]);
    expect(
      await updateFleetBillingProfile('nope', { autoInvoice: false }, { actor, log }),
    ).toBeNull();
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });
});

describe('getFleetDrivers', () => {
  it('returns paginated driver list', async () => {
    const drivers = [
      { id: 'd1', firstName: 'John', lastName: 'Doe', email: 'j@d.com', isActive: true },
    ];
    setupDbResults(drivers, [{ count: 1 }]);

    const result = await getFleetDrivers('f1', 1, 10);

    expect(result).toEqual({ data: [{ ...drivers[0], avatar: null }], total: 1 });
  });

  it('turns the avatar columns into the avatar view', async () => {
    const options = { style: 'avataaars', seed: 'abc', options: { topVariant: 'bob' } };
    setupDbResults(
      [
        {
          id: 'd1',
          avatarKind: 'generated',
          avatarOptions: options,
          avatarS3Key: null,
          avatarS3Bucket: null,
          avatarUpdatedAt: null,
        },
      ],
      [{ count: 1 }],
    );
    const result = await getFleetDrivers('f1', 1, 10);
    expect(result.data).toEqual([
      { id: 'd1', avatar: { kind: 'generated', updatedAt: null, ...options } },
    ]);
  });
});

describe('getFleetDrivers search', () => {
  it('matches an operator search on the name and the email, escaped', async () => {
    vi.mocked(drizzleIlike).mockClear();
    setupDbResults([], [{ count: 0 }]);
    await getFleetDrivers('f1', 1, 10, {}, undefined, { search: ' 50%_off ' });
    const patterns = vi.mocked(drizzleIlike).mock.calls.map((c) => c[1]);
    expect(patterns).toEqual(['%50\\%\\_off%', '%50\\%\\_off%', '%50\\%\\_off%']);
  });

  it('matches a fleet user search on the name only and filters active members', async () => {
    vi.mocked(drizzleIlike).mockClear();
    vi.mocked(drizzleEq).mockClear();
    setupDbResults([], [{ count: 0 }]);
    await getFleetDrivers(
      'f1',
      1,
      10,
      {},
      { kind: 'fleets', fleetIds: ['f1'], paymentsRead: true },
      { search: 'Ana', active: true },
    );
    // First and last name, no email: a search must not tell a fleet user an address.
    expect(vi.mocked(drizzleIlike)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(drizzleEq).mock.calls.some((c) => c[1] === true)).toBe(true);
  });
});

describe('addDriverToFleet', () => {
  it('returns created record', async () => {
    const record = { fleetId: 'f1', driverId: 'd1' };
    setupDbResults([record]);

    const result = await addDriverToFleet('f1', 'd1');

    expect(result).toEqual(record);
  });
});

describe('removeDriverFromFleet', () => {
  it('returns removed record when found', async () => {
    const record = { fleetId: 'f1', driverId: 'd1' };
    setupDbResults([record]);

    const result = await removeDriverFromFleet('f1', 'd1', {
      type: 'operator',
      userId: 'usr_1',
    });

    expect(result).toEqual(record);
    expect(releaseCardsMock).toHaveBeenCalledWith(
      { driverId: 'd1', fleetId: 'f1' },
      { type: 'operator', userId: 'usr_1' },
      expect.anything(),
    );
    expect(cardsAfterCommitMock).toHaveBeenCalledTimes(1);
  });

  it('returns null when not found', async () => {
    setupDbResults([]);

    const result = await removeDriverFromFleet('f1', 'd999');

    expect(result).toBeNull();
    expect(releaseCardsMock).not.toHaveBeenCalled();
  });
});

describe('getFleetStations', () => {
  it('returns stations with site names', async () => {
    const stations = [
      {
        id: 's1',
        stationId: 'CS001',
        model: 'Model X',
        availability: 'available',
        isOnline: true,
        siteName: 'Site A',
      },
    ];
    setupDbResults(stations, [{ count: 11 }]);

    const result = await getFleetStations('f1', null, { limit: 10, offset: 10 });

    expect(result).toEqual({ data: stations, total: 11 });
  });
});

describe('addStationToFleet', () => {
  it('returns created record', async () => {
    const record = { fleetId: 'f1', stationId: 's1' };
    setupDbResults([record]);

    const result = await addStationToFleet('f1', 's1');

    expect(result).toEqual(record);
    // The fleet's cards scoped to its stations now charge here.
    expect(markStationListsMock).toHaveBeenCalledWith(['s1']);
  });

  it('bumps no list when the station was already in the fleet', async () => {
    setupDbResults([]);
    expect(await addStationToFleet('f1', 's1')).toBeNull();
    expect(markStationListsMock).not.toHaveBeenCalled();
  });
});

describe('removeStationFromFleet', () => {
  it('returns removed record when found', async () => {
    const record = { fleetId: 'f1', stationId: 's1' };
    setupDbResults([record]);

    const result = await removeStationFromFleet('f1', 's1');

    expect(result).toEqual(record);
    // A card scoped to the fleet's stations must stop being Accepted offline here.
    expect(markStationListsMock).toHaveBeenCalledWith(['s1']);
  });

  it('returns null when not found', async () => {
    setupDbResults([]);

    const result = await removeStationFromFleet('f1', 's999');

    expect(result).toBeNull();
    expect(markStationListsMock).not.toHaveBeenCalled();
  });
});

describe('getFleetVehicles', () => {
  it('returns paginated vehicles for fleet', async () => {
    const vehicles = [
      {
        id: 'v1',
        driverName: 'John Doe',
        make: 'Tesla',
        model: 'Model 3',
        year: 2023,
        vin: 'ABC123',
        licensePlate: 'XYZ',
      },
    ];
    setupDbResults(vehicles, [{ count: 1 }]);

    const result = await getFleetVehicles('f1', 1, 10);

    expect(result).toEqual({ data: vehicles, total: 1 });
  });

  it('searches the VIN for an operator and never for a fleet user', async () => {
    const patternsOf = async (reader?: FleetReader) => {
      vi.mocked(drizzleIlike).mockClear();
      setupDbResults([], [{ count: 0 }]);
      await getFleetVehicles('f1', 1, 10, {}, reader, { search: ' 50%_x ' });
      return vi.mocked(drizzleIlike).mock.calls.map((call) => call[1]);
    };
    const operator = await patternsOf();
    // The typed wildcards are text, the blanks around them are not.
    expect(new Set(operator)).toEqual(new Set(['%50\\%\\_x%']));
    const fleetUser = await patternsOf({
      kind: 'fleets',
      fleetIds: ['f1'],
      paymentsRead: false,
    });
    expect(fleetUser).toHaveLength(operator.length - 1);
  });

  it('filters nothing for an empty search', async () => {
    vi.mocked(drizzleIlike).mockClear();
    setupDbResults([], [{ count: 0 }]);
    await getFleetVehicles('f1', 1, 10, {}, undefined, { search: '  ' });
    expect(drizzleIlike).not.toHaveBeenCalled();
  });
});

describe('searchAvailableVehicles', () => {
  it('returns vehicles not yet assigned to the fleet matching the search', async () => {
    const rows = [
      {
        id: 'v2',
        driverId: 'd2',
        driverName: 'Jane Roe',
        make: 'Rivian',
        model: 'R1T',
        year: 2024,
        vin: 'RIV999',
        licensePlate: 'EV-2',
      },
    ];
    setupDbResults(rows);

    const result = await searchAvailableVehicles('f1', 'Rivian', 25);

    expect(result).toEqual(rows);
  });

  it('returns an empty list when nothing matches', async () => {
    setupDbResults([]);

    const result = await searchAvailableVehicles('f1', 'no-such-vehicle', 25);

    expect(result).toEqual([]);
  });
  it('matches LIKE wildcards in the search only as typed', async () => {
    setupDbResults([]);
    vi.mocked(drizzleIlike).mockClear();
    await searchAvailableVehicles('f1', '50%_off', 25);
    const patterns = vi.mocked(drizzleIlike).mock.calls.map((c) => c[1]);
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) expect(pattern).toBe('%50\\%\\_off%');
  });
});

describe('getFleetSessions', () => {
  it('returns paginated sessions', async () => {
    const sessions = [{ id: 'sess1', status: 'completed', energyDeliveredWh: 5000 }];
    setupDbResults(sessions, [{ count: 1 }]);

    const result = await getFleetSessions('f1', 1, 10, { kind: 'sites', siteIds: null });

    expect(result.data).toEqual(sessions);
    expect(result.total).toBe(1);
  });
});

describe('getFleetMetrics', () => {
  it('returns metrics object with all fields', async () => {
    const sessionStats = {
      totalSessions: 10,
      completedSessions: 8,
      faultedSessions: 1,
      // Two sessions still charge: neither a success nor a failure (fleet test E6).
      endedSessions: 8,
      totalEnergyWh: 50000,
      avgDurationMinutes: 45,
      activeDrivers: 3,
    };
    const driverStats = { totalDrivers: 5 };
    const vehicleStats = { totalVehicles: 4 };
    setupDbResults([sessionStats], [driverStats], [vehicleStats]);

    const result = await getFleetMetrics('f1', 6, { kind: 'sites', siteIds: null });

    expect(result).toEqual({
      totalSessions: 10,
      completedSessions: 8,
      faultedSessions: 1,
      endedSessions: 8,
      sessionSuccessPercent: 100,
      totalEnergyWh: 50000,
      avgSessionDurationMinutes: 45,
      activeDrivers: 3,
      totalDrivers: 5,
      totalVehicles: 4,
      periodMonths: 6,
    });
  });

  it('returns defaults when no session data', async () => {
    setupDbResults([undefined], [undefined], [undefined]);

    const result = await getFleetMetrics('f1', 3, { kind: 'sites', siteIds: null });

    expect(result.totalSessions).toBe(0);
    expect(result.sessionSuccessPercent).toBe(100);
    expect(result.totalEnergyWh).toBe(0);
    expect(result.totalDrivers).toBe(0);
    expect(result.totalVehicles).toBe(0);
    expect(result.periodMonths).toBe(3);
  });
});

describe('getFleetEnergyHistory', () => {
  it('returns every day of the range, 0 for a day without charging', async () => {
    const [first] = await emptyHistory();
    setupDbResults([{ date: first?.date, energyWh: 10000 }]);

    const result = await getFleetEnergyHistory('f1', 3, { kind: 'sites', siteIds: null });

    expect(result.map((day) => day.energyWh)).toEqual([10000, 0, 0, 0]);
  });

  async function emptyHistory() {
    setupDbResults([]);
    return getFleetEnergyHistory('f1', 3, { kind: 'sites', siteIds: null });
  }
});

describe('getFleetPricingGroup', () => {
  it('returns single pricing group for fleet', async () => {
    const group = {
      id: 'pg1',
      name: 'Standard',
      description: 'Default pricing',
      isDefault: true,
      tariffCount: 2,
    };
    setupDbResults([group]);

    const result = await getFleetPricingGroup('f1');

    expect(result).toEqual(group);
  });

  it('returns null when no pricing group assigned', async () => {
    setupDbResults([]);

    const result = await getFleetPricingGroup('f1');

    expect(result).toBeNull();
  });
});

describe('addPricingGroupToFleet', () => {
  it('returns created record', async () => {
    const record = { fleetId: 'f1', pricingGroupId: 'pg1' };
    setupDbResults([record]);

    const result = await addPricingGroupToFleet('f1', 'pg1');

    expect(result).toEqual(record);
  });
});

describe('removePricingGroupFromFleet', () => {
  it('returns removed record when found', async () => {
    const record = { fleetId: 'f1', pricingGroupId: 'pg1' };
    setupDbResults([record]);

    const result = await removePricingGroupFromFleet('f1', 'pg1');

    expect(result).toEqual(record);
  });

  it('returns null when not found', async () => {
    setupDbResults([]);

    const result = await removePricingGroupFromFleet('f1', 'pg999');

    expect(result).toBeNull();
  });
});

describe('fleet credit limit', () => {
  const log = { warn: vi.fn() } as never;
  const actor = {
    actor: 'operator' as const,
    actorUserId: 'usr_1',
    actorDriverId: null,
    actorApiKeyId: null,
    actorLabel: null,
  };
  const exposure = {
    unbilledCents: 6000,
    invoicedCents: 2000,
    runningCents: 500,
    totalCents: 8500,
    currency: 'EUR',
  };

  const defaultTransaction = vi.mocked(db.transaction).getMockImplementation();

  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadExposure.mockResolvedValue(exposure);
  });

  afterEach(() => {
    if (defaultTransaction != null) {
      vi.mocked(db.transaction).mockImplementation(defaultTransaction);
    }
  });

  it('returns the limit, the exposure and its level', async () => {
    setupDbResults([{ creditLimitCents: 10_000, warningPercent: 80 }]);
    expect(await getFleetCreditLimit('f1')).toEqual({
      creditLimitCents: 10_000,
      warningPercent: 80,
      exposure,
      level: 'warning',
    });
    expect(mockLoadExposure).toHaveBeenCalledWith('client', 'f1');
  });

  it('has no level without a limit', async () => {
    setupDbResults([{ creditLimitCents: null, warningPercent: 80 }]);
    expect((await getFleetCreditLimit('f1'))?.level).toBeNull();
  });

  it('returns null for an unknown fleet', async () => {
    setupDbResults([], []);
    expect(await getFleetCreditLimit('f1')).toBeNull();
    expect(await setFleetCreditLimit('f1', { creditLimitCents: 5000 }, { actor, log })).toBeNull();
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  /**
   * A fake transaction over one fleet row. Transactions run one at a time, like
   * the row lock serializes them: the locked SELECT reads the row as the
   * previous transaction left it, and each UPDATE records its SET and applies it.
   */
  function fakeLockedFleet(row: {
    creditLimitCents: number | null;
    creditLimitWarningPercent: number;
  }) {
    const sets: Record<string, unknown>[] = [];
    const forCalls: string[] = [];
    let queue: Promise<unknown> = Promise.resolve();
    vi.mocked(db.transaction).mockImplementation(((fn: (tx: unknown) => Promise<unknown>) => {
      const run = queue.then(() => {
        const tx = {
          select: vi.fn(() => {
            const chain: Record<string, unknown> = {};
            chain['from'] = () => chain;
            chain['where'] = () => chain;
            chain['for'] = (mode: string) => {
              forCalls.push(mode);
              return Promise.resolve([{ ...row }]);
            };
            return chain;
          }),
          update: vi.fn(() => {
            const chain: Record<string, unknown> = {};
            chain['set'] = (values: Record<string, unknown>) => {
              sets.push(values);
              return chain;
            };
            chain['where'] = () => {
              const last = sets[sets.length - 1] ?? {};
              for (const key of ['creditLimitCents', 'creditLimitWarningPercent'] as const) {
                if (key in last) Object.assign(row, { [key]: last[key] });
              }
              return Promise.resolve([]);
            };
            return chain;
          }),
        };
        return fn(tx);
      });
      queue = run.catch(() => undefined);
      return run;
    }) as never);
    return { row, sets, forCalls };
  }

  it('sets the limit under the row lock and audits the change with before and after', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: null, creditLimitWarningPercent: 80 });
    setupDbResults([{ creditLimitCents: 8000, warningPercent: 90 }]);

    const view = await setFleetCreditLimit(
      'f1',
      { creditLimitCents: 8000, warningPercent: 90 },
      { actor, log },
    );

    expect(view?.level).toBe('reached');
    expect(fake.forCalls).toEqual(['update']);
    expect(fake.sets).toEqual([
      { creditLimitCents: 8000, creditLimitWarningPercent: 90, updatedAt: expect.any(Date) },
    ]);
    // The sessions that charge now are held to it, in the same transaction.
    expect(applyLimitsToRunningSessions).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      { kind: 'fleet_credit', fleetId: 'f1', cents: 8000, before: null },
    ]);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      { table: 'fleetAuditLog', idColumn: 'fleet_id' },
      expect.objectContaining({
        entityId: 'f1',
        action: 'billing_updated',
        before: { creditLimitCents: null, creditLimitWarningPercent: 80 },
        after: { creditLimitCents: 8000, creditLimitWarningPercent: 90 },
      }),
      db,
      log,
    );
  });

  it('keeps a value left out and writes and audits only the changed key', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: 8000, creditLimitWarningPercent: 80 });
    setupDbResults([{ creditLimitCents: 8000, warningPercent: 70 }]);

    await setFleetCreditLimit('f1', { warningPercent: 70 }, { actor, log });

    expect(applyLimitsToRunningSessions).not.toHaveBeenCalled();

    expect(fake.sets).toEqual([{ creditLimitWarningPercent: 70, updatedAt: expect.any(Date) }]);
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { creditLimitWarningPercent: 80 },
        after: { creditLimitWarningPercent: 70 },
      }),
      db,
      log,
    );
  });

  it('removes the limit with null', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: 8000, creditLimitWarningPercent: 80 });
    setupDbResults([{ creditLimitCents: null, warningPercent: 80 }]);

    const view = await setFleetCreditLimit('f1', { creditLimitCents: null }, { actor, log });

    expect(view?.level).toBeNull();
    expect(fake.row.creditLimitCents).toBeNull();
    expect(mockWriteAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        before: { creditLimitCents: 8000 },
        after: { creditLimitCents: null },
      }),
      db,
      log,
    );
  });

  it('a request that changes nothing updates and audits nothing', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: 8000, creditLimitWarningPercent: 80 });
    setupDbResults([{ creditLimitCents: 8000, warningPercent: 80 }]);

    await setFleetCreditLimit('f1', { creditLimitCents: 8000, warningPercent: 80 }, { actor, log });

    expect(fake.sets).toEqual([]);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('two concurrent requests that each set one value keep both values', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: null, creditLimitWarningPercent: 80 });
    setupDbResults(
      [{ creditLimitCents: 8000, warningPercent: 70 }],
      [{ creditLimitCents: 8000, warningPercent: 70 }],
    );

    await Promise.all([
      setFleetCreditLimit('f1', { creditLimitCents: 8000 }, { actor, log }),
      setFleetCreditLimit('f1', { warningPercent: 70 }, { actor, log }),
    ]);

    expect(fake.row).toEqual({ creditLimitCents: 8000, creditLimitWarningPercent: 70 });
    expect(fake.forCalls).toEqual(['update', 'update']);
    expect(fake.sets).toEqual([
      { creditLimitCents: 8000, updatedAt: expect.any(Date) },
      { creditLimitWarningPercent: 70, updatedAt: expect.any(Date) },
    ]);
    const audits = mockWriteAudit.mock.calls.map((c) => (c as unknown[])[1]);
    expect(audits).toEqual([
      expect.objectContaining({
        before: { creditLimitCents: null },
        after: { creditLimitCents: 8000 },
      }),
      expect.objectContaining({
        before: { creditLimitWarningPercent: 80 },
        after: { creditLimitWarningPercent: 70 },
      }),
    ]);
  });

  it('audits nothing when a concurrent request already wrote the same value', async () => {
    const fake = fakeLockedFleet({ creditLimitCents: null, creditLimitWarningPercent: 80 });
    setupDbResults(
      [{ creditLimitCents: 8000, warningPercent: 80 }],
      [{ creditLimitCents: 8000, warningPercent: 80 }],
    );

    await Promise.all([
      setFleetCreditLimit('f1', { creditLimitCents: 8000 }, { actor, log }),
      setFleetCreditLimit('f1', { creditLimitCents: 8000 }, { actor, log }),
    ]);

    expect(fake.sets).toHaveLength(1);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
  });
});

describe('fleet readers', () => {
  const FLEET_READER: FleetReader = { kind: 'fleets', fleetIds: ['f1'], paymentsRead: true };

  /** The SQL template texts the service built, joined per call. */
  function sqlTexts(): string[] {
    return vi
      .mocked(drizzleSql)
      .mock.calls.map((call) => (call[0] as unknown as readonly string[]).join('?'));
  }

  beforeEach(() => {
    vi.mocked(drizzleSql).mockClear();
    vi.mocked(drizzleInArray).mockClear();
    vi.mocked(drizzleOr).mockClear();
  });

  it('lists only the assigned fleets of a fleet user', async () => {
    setupDbResults([], [{ count: 0 }]);
    await listFleets(
      { page: 1, limit: 10 },
      { kind: 'fleets', fleetIds: ['f1', 'f2'], paymentsRead: true },
    );
    expect(drizzleInArray).toHaveBeenCalledWith('fleets.id', ['f1', 'f2']);
  });

  it('lists nothing for a fleet user without a fleet', async () => {
    setupDbResults([], [{ count: 0 }]);
    await listFleets({ page: 1, limit: 10 }, { kind: 'fleets', fleetIds: [], paymentsRead: true });
    expect(drizzleInArray).not.toHaveBeenCalled();
    expect(sqlTexts()).toContain('false');
  });

  it('gives a fleet user the name and status of each member only', async () => {
    setupDbResults(
      [
        {
          id: 'd1',
          firstName: 'John',
          lastName: 'Doe',
          email: 'j@d.com',
          phone: '+15550100',
          isActive: true,
          accountBillingOptOut: false,
          createdAt: new Date(),
          avatarKind: null,
          avatarOptions: null,
          avatarS3Key: null,
          avatarS3Bucket: null,
          avatarUpdatedAt: null,
        },
      ],
      [{ count: 1 }],
    );
    const result = await getFleetDrivers('f1', 1, 10, {}, FLEET_READER);
    expect(result).toEqual({
      data: [{ id: 'd1', firstName: 'John', lastName: 'Doe', isActive: true }],
      total: 1,
    });
  });

  it("reads an operator's fleet sessions from the members and the fleet's cards", async () => {
    setupDbResults([], [{ count: 0 }]);
    await getFleetSessions('f1', 1, 10, { kind: 'sites', siteIds: null });
    expect(drizzleOr).toHaveBeenCalled();
    const texts = sqlTexts();
    expect(texts.some((t) => t.includes('FROM fleet_drivers fm'))).toBe(true);
    // A member's sessions count from the time the driver joined.
    expect(texts.some((t) => t.includes('>= fm.created_at'))).toBe(true);
    expect(texts.some((t) => t.includes('FROM driver_tokens'))).toBe(true);
  });

  it("reads a fleet user's sessions as the fleet-paid sessions of the fleet", async () => {
    setupDbResults([], [{ count: 0 }]);
    await getFleetSessions('f1', 1, 10, FLEET_READER);
    expect(drizzleInArray).toHaveBeenCalledWith('charging_sessions.billing_fleet_id', ['f1']);
    const texts = sqlTexts();
    expect(texts.some((t) => t.includes('FROM fleet_drivers'))).toBe(false);
    expect(texts.some((t) => t.includes('FROM driver_tokens'))).toBe(false);
  });

  it('scopes the metrics and energy history of a fleet user the same way', async () => {
    setupDbResults([{ totalSessions: 0 }], [{ totalDrivers: 0 }], [{ totalVehicles: 0 }]);
    await getFleetMetrics('f1', 6, FLEET_READER);
    setupDbResults([]);
    await getFleetEnergyHistory('f1', 30, FLEET_READER);
    expect(
      vi
        .mocked(drizzleInArray)
        .mock.calls.filter((c) => (c[0] as unknown) === 'charging_sessions.billing_fleet_id'),
    ).toHaveLength(2);
  });
});

describe('fleet user fields', () => {
  const READER: FleetReader = { kind: 'fleets', fleetIds: ['f1'], paymentsRead: false };
  const sessionRow = {
    id: 's1',
    stationName: 'CS-1',
    transactionId: 'tx-1',
    status: 'completed',
    energyDeliveredWh: 5000,
    currentCostCents: 0,
    finalCostCents: 900,
    currency: 'EUR',
  };

  it('gives a fleet user the vehicles without the VIN', async () => {
    setupDbResults(
      [
        {
          id: 'v1',
          driverId: 'd1',
          driverName: 'Ana Lee',
          make: 'VW',
          vin: 'WVW123',
          licensePlate: 'B-1',
        },
      ],
      [{ count: 1 }],
    );
    const result = await getFleetVehicles('f1', 1, 10, {}, READER);
    expect(result.data).toEqual([
      { id: 'v1', driverId: 'd1', driverName: 'Ana Lee', make: 'VW', licensePlate: 'B-1' },
    ]);
  });

  it('keeps the VIN for an operator', async () => {
    setupDbResults([{ id: 'v1', vin: 'WVW123' }], [{ count: 1 }]);
    const result = await getFleetVehicles('f1', 1, 10, {});
    expect(result.data).toEqual([{ id: 'v1', vin: 'WVW123' }]);
  });

  it('leaves the transaction id, and the cost without payments:read, out of fleet user rows', async () => {
    setupDbResults([sessionRow], [{ count: 1 }]);
    const without = await getFleetSessions('f1', 1, 10, READER);
    expect(without.data).toEqual([
      { id: 's1', stationName: 'CS-1', status: 'completed', energyDeliveredWh: 5000 },
    ]);

    setupDbResults([sessionRow], [{ count: 1 }]);
    const withCost = await getFleetSessions('f1', 1, 10, { ...READER, paymentsRead: true });
    expect(withCost.data[0]).toMatchObject({ finalCostCents: 900, currency: 'EUR' });
    expect(withCost.data[0]).not.toHaveProperty('transactionId');
  });

  it('keeps every session field for an operator', async () => {
    setupDbResults([sessionRow], [{ count: 1 }]);
    const result = await getFleetSessions('f1', 1, 10, { kind: 'sites', siteIds: null });
    expect(result.data).toEqual([sessionRow]);
  });

  it('gives the vehicle to an operator with sessions:read, never to a fleet user', async () => {
    const row = {
      ...sessionRow,
      vehicleId: 'veh_1',
      vehicleName: 'B-EV 1',
      vehicleIdValue: 'WVWZZZ1JZXW000001',
      vehicleIdType: 'VIN',
      vehicleIdSource: 'autocharge',
      autocharge: true,
    };
    const read = async (reader: Parameters<typeof getFleetSessions>[3], sessionsRead: boolean) => {
      setupDbResults([row], [{ count: 1 }]);
      return (await getFleetSessions('f1', 1, 10, reader, {}, {}, sessionsRead)).data[0];
    };
    const operator = { kind: 'sites', siteIds: null } as const;
    expect(await read(operator, true)).toMatchObject({
      vehicleName: 'B-EV 1',
      vehicleCapture: { value: 'WVWZZZ1JZXW000001', type: 'VIN', source: 'autocharge' },
    });
    for (const without of [await read(operator, false), await read(READER, true)]) {
      expect(JSON.stringify(without)).not.toMatch(/B-EV 1|WVWZZZ1JZXW000001|veh_1|vehicle/);
    }
  });

  it('reads one fleet session in the reduced view, with the cost only when asked', async () => {
    const row = {
      id: 's1',
      status: 'completed',
      energyDeliveredWh: 5000,
      driverName: null,
      cardLabel: 'Van 12',
      currentCostCents: 0,
      finalCostCents: 900,
      currency: 'EUR',
    };
    setupDbResults([row]);
    expect(await getFleetSession('f1', 's1', READER, false)).toEqual({
      id: 's1',
      status: 'completed',
      energyDeliveredWh: 5000,
      driverName: null,
      cardLabel: 'Van 12',
    });
    setupDbResults([row]);
    // The parts of the cost and its prices, never the tariff behind them.
    expect(await getFleetSession('f1', 's1', READER, true)).toEqual({
      ...row,
      cost: { totalCents: 900 },
      prices: [{ pricePerKwh: '0.2' }],
    });
    setupDbResults([]);
    expect(await getFleetSession('f1', 's9', READER, true)).toBeNull();
  });
});

describe('fleet session filters', () => {
  function sqlTexts(): string[] {
    return vi
      .mocked(drizzleSql)
      .mock.calls.map((call) => (call[0] as unknown as readonly string[]).join('?'));
  }

  beforeEach(() => {
    vi.mocked(drizzleSql).mockClear();
    vi.mocked(drizzleGte).mockClear();
    vi.mocked(drizzleEq).mockClear();
  });

  it('adds no condition without a filter', () => {
    fleetSessionFilterConditions('f1', {});
    expect(drizzleGte).not.toHaveBeenCalled();
    expect(drizzleEq).not.toHaveBeenCalled();
    expect(sqlTexts()).toEqual([]);
  });

  it('bounds the start time on both sides', () => {
    const from = new Date('2026-11-01T00:00:00Z');
    const to = new Date('2026-11-10T23:59:59Z');
    fleetSessionFilterConditions('f1', { from, to });
    expect(drizzleGte).toHaveBeenCalledWith('charging_sessions.started_at', from);
    const texts = sqlTexts();
    expect(texts.some((t) => t.includes(' <= '))).toBe(true);
  });

  it('lists a driver only while the driver is a member of the fleet', () => {
    fleetSessionFilterConditions('f1', { driverId: 'drv_1' });
    expect(drizzleEq).toHaveBeenCalledWith('charging_sessions.driver_id', 'drv_1');
    expect(
      sqlTexts().some((t) =>
        t.includes('select 1 from fleet_drivers where fleet_id = ? and driver_id = ?'),
      ),
    ).toBe(true);
  });

  it('lists a card only while the fleet owns it', () => {
    fleetSessionFilterConditions('f1', { tokenId: 'dtk_1' });
    expect(drizzleEq).toHaveBeenCalledWith('charging_sessions.token_id', 'dtk_1');
    expect(
      sqlTexts().some((t) =>
        t.includes('select 1 from driver_tokens where id = ? and fleet_id = ?'),
      ),
    ).toBe(true);
  });

  it('drops the RFID card value and the transaction id from a fleet user export', async () => {
    const row = { id: 'ses_1', idToken: 'AB12', transactionId: 'TX-1', driverName: 'Ana' };
    const range = {
      from: new Date('2026-01-01T00:00:00Z'),
      to: new Date('2026-12-01T00:00:00Z'),
      defaultFrom: true,
      undated: true,
    };
    // The rows, then the check for older sessions.
    setupDbResults([row], []);
    const fleetRows = await listFleetSessionsForExport(
      'f1',
      { kind: 'fleets', fleetIds: ['f1'], paymentsRead: true },
      range,
      {},
    );
    expect(fleetRows).toEqual({
      rows: [{ ...row, idToken: null, transactionId: null }],
      limited: null,
    });
    setupDbResults([row], [{ id: 'ses_0' }]);
    const operatorRows = await listFleetSessionsForExport(
      'f1',
      { kind: 'sites', siteIds: null },
      range,
      {},
    );
    expect(operatorRows).toEqual({ rows: [row], limited: 'days' });
  });

  it('applies the filters to the list and its count', async () => {
    setupDbResults([], [{ count: 0 }]);
    await getFleetSessions(
      'f1',
      1,
      10,
      { kind: 'sites', siteIds: null },
      {},
      { driverId: 'drv_1' },
    );
    expect(drizzleEq).toHaveBeenCalledWith('charging_sessions.driver_id', 'drv_1');
  });
});
