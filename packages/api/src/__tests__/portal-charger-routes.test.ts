// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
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
    'delete',
    'insert',
    'update',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  chain['catch'] = (reject?: (r: unknown) => unknown) => Promise.resolve([]).catch(reject);
  return chain;
}

const {
  mockRecordSessionEndRequest,
  mockAvailableEvseCountSql,
  mockSqlRaw,
  mockWriteCsmsSessionAudit,
  mockFailUnstartedRemoteSession,
} = vi.hoisted(() => ({
  mockWriteCsmsSessionAudit: vi.fn(),
  mockFailUnstartedRemoteSession: vi.fn(),
  mockRecordSessionEndRequest: vi.fn().mockResolvedValue(true),
  mockAvailableEvseCountSql: vi.fn((alias: string) => `AVAILABLE_EVSE_COUNT(${alias})`),
  mockSqlRaw: vi.fn((text: string) => ({ raw: text })),
}));

// Stations of these tests have no units: the unit loader reads nothing.
vi.mock('../lib/portal-units.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/portal-units.js')>()),
  loadStationDriverUnits: vi.fn(() => Promise.resolve(new Map())),
  extraUnitChargerCount: vi.fn(() => Promise.resolve(0)),
}));

// The prices of the lists: integration 275-portal-list-prices.
vi.mock('../lib/charger-list-prices.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/charger-list-prices.js')>()),
  withListPrices: vi.fn((chargers: object[]) =>
    Promise.resolve(chargers.map((charger) => ({ ...charger, pricing: null }))),
  ),
}));

vi.mock('@evtivity/database', async () => ({
  // AC and DC tariffs: the charging kind readers (tested in the database package).
  loadStationEvseKinds: vi.fn(() => Promise.resolve(new Map())),
  startChargingKinds: vi.fn(() => Promise.resolve([null])),
  loadEvseChargingKind: vi.fn(() => Promise.resolve(null)),
  resolvableKind: vi.fn(() => null),
  stationDisplayKind: vi.fn(() => Promise.resolve(null)),
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  writeAudit: vi.fn(() => Promise.resolve()),
  sessionSiteIdSql: vi.fn(() => 'site-of-station'),
  userAuditLog: { _table: 'user_audit_log' },
  driverAuditLog: { _table: 'driver_audit_log' },
  stationAuditLog: { _table: 'station_audit_log' },
  sessionAuditLog: { _table: 'session_audit_log' },
  apiKeyAuditLog: { _table: 'api_key_audit_log' },
  ACCOUNT_INVOICE_RECIPIENTS: ['fleet', 'member'],
  SESSION_END_REQUEST_CHANNEL: 'session_end_requests',
  recordSessionEndRequest: mockRecordSessionEndRequest,
  writeCsmsSessionAudit: mockWriteCsmsSessionAudit,
  failUnstartedRemoteSession: mockFailUnstartedRemoteSession,
  REMOTE_START_TIMEOUT_REASON: 'RemoteStartTimeout',
  REMOTE_START_REJECTED_REASON: 'RemoteStartRejected',
  availableEvseCountSql: mockAvailableEvseCountSql,
  evseAvailableSql: vi.fn(() => 'EVSE_AVAILABLE'),
  evseOpenToDriversSql: vi.fn(() => 'EVSE_OPEN_TO_DRIVERS'),
  STARTABLE_CONNECTOR_STATUSES: ['available', 'preparing'],
  isStationLevelUnavailable: (await import('@evtivity/lib/charger-status'))
    .isStationLevelUnavailable,
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('net')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([{ nextval: '42', next_val: '6' }])),
    // The writes of a transaction are recorded like the others.
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn((await import('@evtivity/database')).db),
    ),
  },
  client: {},
  chargingStations: {},
  evses: {},
  stationUnits: {},
  connectors: {},
  sites: {},
  sessionTariffSegments: {},
  chargingSessions: {},
  driverPaymentMethods: {},
  paymentRecords: {},
  reservations: {},
  stationImages: {},
  settings: {},
  driverTokens: {},
  snapshotReservationFeeTerms: vi.fn().mockResolvedValue({
    feeTaxBasis: 'gross',
    feeTaxRate: '0.19',
    feePerMinute: '0.10',
    feeCancellationCents: 300,
  }),
  resolveReservationFeeTerms: vi.fn().mockResolvedValue({
    basis: 'gross',
    taxRate: '0.19',
    feePerMinute: '0.10',
    cancellationFeeCents: 300,
  }),
  getReservationSettings: vi.fn().mockResolvedValue({
    enabled: true,
    bufferMinutes: 0,
    cancellationWindowMinutes: 0,
    cancellationFeeCents: 0,
    maxHours: 0,
  }),
  writeReservationAudit: vi.fn().mockResolvedValue(undefined),
  reservationDiffChanged: vi.fn().mockReturnValue(false),
  getIdlingGracePeriodMinutes: vi.fn(() => Promise.resolve(0)),
  // The next price is tested in charge-prices.test.ts.
  getPricingHolidays: vi.fn(() => Promise.resolve([])),
  pickTariff: vi.fn(() => null),
  resolveStationTariff: vi.fn().mockResolvedValue(null),
  resolveStationPricing: vi.fn().mockResolvedValue(null),
  isSplitBillingEnabled: vi.fn().mockResolvedValue(false),
  hasPaidTariff: (tariffs: Array<{ pricePerKwh: string | null }>) =>
    tariffs.some((t) => Number(t.pricePerKwh ?? 0) > 0),
  isStationChargingFree: vi.fn().mockResolvedValue(true),
  resolveAccountBilling: vi.fn().mockResolvedValue(null),
  checkFleetCreditLimit: vi.fn().mockResolvedValue(null),
  stationStartWorthCents: vi.fn(() => Promise.resolve(191)),
  readStartRefusal: vi.fn(() => Promise.resolve(null)),
  readUsageLimits: vi.fn().mockResolvedValue(null),
  loadMemberChargePlace: vi.fn().mockResolvedValue(null),
  sessionBillingColumns: (billing: { fleetId: string } | null) =>
    billing == null
      ? { billingMode: 'card', billingFleetId: null }
      : { billingMode: 'account', billingFleetId: billing.fleetId },
}));

// Spies on the portal filters, so a test can tell a listing (publicStationListed)
// from a page reached by OCPP id (publicStationServed).
const { mockPublicStationListed, mockPublicStationServed, mockPublicSiteListed } = vi.hoisted(
  () => ({
    mockPublicStationListed: vi.fn(() => 'PUBLIC_STATION_LISTED'),
    mockPublicStationServed: vi.fn(() => 'PUBLIC_STATION_SERVED'),
    mockPublicSiteListed: vi.fn(() => 'PUBLIC_SITE_LISTED'),
  }),
);
vi.mock('../lib/public-station.js', () => ({
  publicStationListed: mockPublicStationListed,
  publicStationServed: mockPublicStationServed,
  publicSiteListed: mockPublicSiteListed,
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: mockSqlRaw }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  gt: vi.fn(),
  gte: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
}));

const mockPgEnd = vi.fn().mockResolvedValue(undefined);
const mockPgTagged = vi.fn().mockResolvedValue([]);
vi.mock('postgres', () => ({
  default: vi.fn(() => {
    const fn = mockPgTagged as unknown as Record<string, unknown>;
    fn.end = mockPgEnd;
    return fn;
  }),
}));

const {
  mockActivePaymentProvider,
  mockAuthorizeSessionHold,
  mockCancelOpenSessionHold,
  mockDispatchFleetCreditLimitNotices,
  mockSendReachedLimitNotices,
  mockScheduleRemoteStartTimeout,
  mockOtherGuestStartOpen,
  mockTakeEvse,
  mockCloseExpiredRemoteStart,
  mockEndGuestStarts,
} = vi.hoisted(() => ({
  mockActivePaymentProvider: vi.fn(),
  mockAuthorizeSessionHold: vi.fn(),
  mockCancelOpenSessionHold: vi.fn(),
  mockDispatchFleetCreditLimitNotices: vi.fn(),
  mockSendReachedLimitNotices: vi.fn(() => Promise.resolve()),
  mockScheduleRemoteStartTimeout: vi.fn(),
  mockOtherGuestStartOpen: vi.fn(() => Promise.resolve(false)),
  mockTakeEvse: vi.fn((_tx: unknown, _place: unknown) => Promise.resolve()),
  mockCloseExpiredRemoteStart: vi.fn(() => Promise.resolve(false)),
  mockEndGuestStarts: vi.fn(() => Promise.resolve()),
}));

vi.mock('@evtivity/payments', () => ({
  driverHasDefaultPaymentMethod: vi.fn(() => Promise.resolve(true)),
  authorizeSessionHold: mockAuthorizeSessionHold,
  cancelOpenSessionHold: mockCancelOpenSessionHold,
  closeExpiredRemoteStart: mockCloseExpiredRemoteStart,
  endGuestStartsAfterReservation: mockEndGuestStarts,
  EvseTakenError: class EvseTakenError extends Error {
    constructor(readonly reservation: string | null = null) {
      super();
    }
  },
  otherGuestStartOpen: mockOtherGuestStartOpen,
  takeEvse: mockTakeEvse,
  dispatchFleetCreditLimitNotices: mockDispatchFleetCreditLimitNotices,
  dispatchTooLittleLeftNotice: vi.fn(() => Promise.resolve()),
  sendReachedLimitNotices: mockSendReachedLimitNotices,
  chargeReservationFee: vi.fn(),
}));

vi.mock('../lib/remote-start-timeout.js', () => ({
  scheduleRemoteStartTimeout: mockScheduleRemoteStartTimeout,
}));

vi.mock('../lib/payments.js', () => ({
  activePaymentProvider: mockActivePaymentProvider,
  // Off without a provider, active with one; a test of a provider this
  // process cannot use sets the state itself.
  activePaymentState: vi.fn(async (logger: unknown) => {
    const provider: unknown = await mockActivePaymentProvider(logger);
    return provider == null ? { kind: 'off' } : { kind: 'active', provider };
  }),
  paymentContext: vi.fn((logger: unknown) => ({ registry: 'registry', logger })),
}));

const { mockPublish } = vi.hoisted(() => ({
  mockPublish: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: mockPublish,
    subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
    close: vi.fn().mockResolvedValue(undefined),
  })),
  setPubSub: vi.fn(),
}));

vi.mock('@evtivity/services/ocpp-command', () => ({
  sendOcppCommandAndWait: vi.fn().mockResolvedValue({
    response: { status: 'Accepted' },
    error: null,
  }),
}));

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    ...actual,
    dispatchDriverNotification: vi.fn(),
  };
});

vi.mock('@evtivity/services/template-dirs', () => ({
  ALL_TEMPLATES_DIRS: [],
}));

vi.mock('@evtivity/services/maintenance.service', () => ({
  getActiveMaintenanceForStation: vi.fn().mockResolvedValue(null),
}));

vi.mock('@evtivity/services/maintenance-check', () => ({
  assertNoMaintenanceConflict: vi.fn().mockResolvedValue(undefined),
  MaintenanceConflictError: class MaintenanceConflictError extends Error {
    statusCode = 409;
    code = 'RESERVATION_DURING_MAINTENANCE';
    details = {};
  },
}));

const { mockLoadManagedStationIds } = vi.hoisted(() => ({
  mockLoadManagedStationIds: vi.fn((_ids: readonly string[]) => Promise.resolve(new Set<string>())),
}));
vi.mock('../lib/charging-profile-id.js', () => ({
  loadManagedStationIds: mockLoadManagedStationIds,
}));

import { EvseTakenError } from '@evtivity/payments';
import { registerAuth } from '../plugins/auth.js';
vi.mock('../lib/driver-hold.js', () => ({ driverHoldCents: vi.fn(() => Promise.resolve(5000)) }));

// The payment records of a reservation run against the database in 237-reservation-charges.
vi.mock('../lib/reservation-charges.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/reservation-charges.js')>()),
  reservationChargesOf: vi.fn(() => Promise.resolve([])),
}));

import { portalChargerRoutes } from '../routes/portal/charger.js';
import {
  db,
  resolveReservationFeeTerms,
  resolveStationTariff,
  resolveStationPricing,
  isSplitBillingEnabled,
  isStationChargingFree,
  resolveAccountBilling,
  checkFleetCreditLimit,
  readStartRefusal,
  readUsageLimits,
  loadMemberChargePlace,
} from '@evtivity/database';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { getActiveMaintenanceForStation } from '@evtivity/services/maintenance.service';
import { assertNoMaintenanceConflict } from '@evtivity/services/maintenance-check';
import * as ocppCommandModule from '@evtivity/services/ocpp-command';
import * as databaseModule from '@evtivity/database';
import { activePaymentState } from '../lib/payments.js';

const VALID_STATION_ID = 'sta_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';
const VALID_SESSION_ID = 'ses_000000000001';
const VALID_RESERVATION_ID = 'rsv_000000000001';
const DRIVER_ID = 'drv_000000000001';

/** An active payment provider: only its presence matters to these routes. */
const STRIPE_PROVIDER = { id: 'stripe' };

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  // The limits run against Redis in 234-public-charger-limits.
  app.decorate('createRateLimit', () => () => Promise.resolve({ isAllowed: true, key: '' }));
  await app.register(portalChargerRoutes);
  await app.ready();
  return app;
}

/** A resolveStationPricing result of one tariff and its group. */
function withGroup(tariff: Record<string, unknown>): never {
  return { tariff, groupTariffs: [tariff] } as never;
}

describe('Portal charger routes - handler logic', () => {
  let app: FastifyInstance;
  let driverToken: string;

  beforeAll(async () => {
    app = await buildApp();
    driverToken = app.jwt.sign({ driverId: DRIVER_ID, type: 'driver' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    vi.mocked(databaseModule.writeAudit).mockClear();
    mockActivePaymentProvider.mockResolvedValue(null);
    vi.mocked(resolveStationTariff).mockResolvedValue(null);
    vi.mocked(isStationChargingFree).mockResolvedValue(true);
    vi.mocked(resolveAccountBilling).mockResolvedValue(null);
    vi.mocked(checkFleetCreditLimit).mockResolvedValue(null);
    vi.mocked(readUsageLimits).mockResolvedValue(null);
    vi.mocked(loadMemberChargePlace).mockResolvedValue(null);
    mockDispatchFleetCreditLimitNotices.mockResolvedValue(null);
    vi.mocked(getActiveMaintenanceForStation).mockResolvedValue(null);
    vi.mocked(assertNoMaintenanceConflict).mockResolvedValue(undefined);
  });

  describe('GET /v1/portal/chargers/:stationId/evse/:evseId', () => {
    it('returns 404 when station is not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/evse/1',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 404 when EVSE is not found', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            model: 'M1',
            isOnline: true,
            siteName: null,
            siteAddress: null,
            siteCity: null,
            siteState: null,
            hoursOfOperation: null,
            timezone: null,
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/evse/1',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns charger info with paymentEnabled false when no payment provider is active', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            model: 'M1',
            isOnline: true,
            siteName: 'Site A',
            siteAddress: '123 Main',
            siteCity: 'City',
            siteState: 'CA',
            hoursOfOperation: null,
            timezone: null,
          },
        ],
        [{ id: 'evs_000000000001', evseId: 1, status: 'available' }],
        [
          {
            connectorId: 1,
            connectorType: 'CCS2',
            maxPowerKw: '150',
            maxCurrentAmps: null,
            status: 'available',
          },
        ],
      );
      mockActivePaymentProvider.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/evse/1',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.stationId).toBe('CS-001');
      expect(body.paymentEnabled).toBe(false);
      expect(body.evse.evseId).toBe(1);
      expect(body.evse.connectors).toHaveLength(1);
    });

    it('returns paymentEnabled true when a payment provider is active', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: 'site-1',
            model: 'M1',
            isOnline: true,
            siteName: 'Site A',
            siteAddress: '123 Main',
            siteCity: 'City',
            siteState: 'CA',
            hoursOfOperation: null,
            timezone: null,
          },
        ],
        [{ id: 'evs_000000000001', evseId: 1, status: 'available' }],
        [],
      );
      mockActivePaymentProvider.mockResolvedValue(STRIPE_PROVIDER);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/evse/1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().paymentEnabled).toBe(true);
    });
  });

  describe('GET /v1/portal/chargers/:stationId', () => {
    const stationRow = {
      id: VALID_STATION_ID,
      stationId: 'CS-001',
      siteId: 'site-1',
      model: 'M1',
      isOnline: true,
      isSimulator: false,
      siteName: 'Site A',
      siteAddress: '123 Main',
      siteCity: 'City',
      siteState: 'CA',
      hoursOfOperation: null,
      timezone: null,
      siteContactIsPublic: false,
    };

    it.each([
      [null, false],
      [STRIPE_PROVIDER, true],
    ])('reports paymentEnabled from the active provider (%o -> %s)', async (provider, enabled) => {
      setupDbResults([stationRow], []);
      mockActivePaymentProvider.mockResolvedValue(provider);

      const response = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001' });

      expect(response.statusCode).toBe(200);
      expect(response.json().paymentEnabled).toBe(enabled);
      expect(mockActivePaymentProvider).toHaveBeenCalledTimes(1);
    });
  });

  describe('GET /v1/portal/chargers/:stationId/pricing', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when station is not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 404 when no tariff found', async () => {
      setupDbResults([{ id: VALID_STATION_ID }]);
      vi.mocked(resolveStationPricing).mockResolvedValue(null);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('PRICING_NOT_FOUND');
    });

    it('returns resolved pricing for driver in the company currency', async () => {
      setupDbResults([{ id: VALID_STATION_ID }]);
      vi.mocked(resolveStationPricing).mockResolvedValue(
        withGroup({
          id: 'tar_001',
          name: 'Standard',
          pricePerKwh: '0.25',
          pricePerMinute: '0.10',
          pricePerSession: '2.00',
          idleFeePricePerMinute: '0.05',
          reservationFeePerMinute: null,
          taxRate: '0.08',
          restrictions: null,
          priority: 0,
          isDefault: true,
          pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' },
          timezone: 'UTC',
        }),
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.currency).toBe('EUR');
      expect(body.pricePerKwh).toBe('0.25');
      expect(body.pricePerMinute).toBe('0.10');
      expect(body.pricePerSession).toBe('2.00');
      expect(body.idleFeePricePerMinute).toBe('0.05');
      expect(body.taxRate).toBe('0.08');
      expect(body.taxBasis).toBe('net');
      expect(body.billing).toEqual({ mode: 'card', fleetName: null, invoicedTo: null });
    });

    it('tells an account driver the session is billed to the fleet', async () => {
      setupDbResults([{ id: VALID_STATION_ID }]);
      vi.mocked(resolveStationPricing).mockResolvedValue(
        withGroup({
          id: 'tar_001',
          name: 'Standard',
          pricePerKwh: '0.25',
          pricePerMinute: null,
          pricePerSession: null,
          idleFeePricePerMinute: null,
          reservationFeePerMinute: null,
          taxRate: null,
          restrictions: null,
          priority: 0,
          isDefault: true,
          pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' },
          timezone: 'UTC',
        }),
      );
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().billing).toEqual({
        mode: 'account',
        fleetName: 'Acme',
        invoicedTo: 'fleet',
      });
      expect(resolveAccountBilling).toHaveBeenCalledWith(expect.anything(), DRIVER_ID);
    });

    it('resolves the tariff for the station UUID and driver ID', async () => {
      setupDbResults([{ id: VALID_STATION_ID }]);
      vi.mocked(resolveStationPricing).mockResolvedValue(
        withGroup({
          id: 'tar_001',
          name: 'Driver Rate',
          pricePerKwh: '0.30',
          pricePerMinute: null,
          pricePerSession: null,
          idleFeePricePerMinute: null,
          reservationFeePerMinute: null,
          taxRate: null,
          restrictions: null,
          priority: 0,
          isDefault: false,
          pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' },
          timezone: 'UTC',
        }),
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(resolveStationPricing).toHaveBeenCalledWith(
        { stationUuid: VALID_STATION_ID, driverUuid: DRIVER_ID, chargingKind: null },
        expect.anything(),
      );
    });
    it('tells the driver the price can change and a paid tariff is ahead (B3, UI)', async () => {
      setupDbResults([{ id: VALID_STATION_ID }]);
      vi.mocked(isSplitBillingEnabled).mockResolvedValueOnce(true);
      const free = {
        id: 'tar_free',
        name: 'Free',
        pricePerKwh: '0',
        pricePerMinute: null,
        pricePerSession: null,
        idleFeePricePerMinute: null,
        reservationFeePerMinute: null,
        taxRate: null,
        maxCurrentA: null,
        loadPriority: 5,
        restrictions: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both' as const,
        siteIds: null,
        pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' as const },
        timezone: 'Europe/Berlin',
      };
      vi.mocked(resolveStationPricing).mockResolvedValue({
        tariff: free,
        groupTariffs: [
          free,
          { ...free, id: 'tar_peak', pricePerKwh: '0.40', priority: 50, isDefault: false },
        ],
      });
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        timezone: 'Europe/Berlin',
        priceChangesDuringSession: true,
        paidTariffAhead: true,
      });
    });

    describe('tariff current limit', () => {
      const limited = {
        id: 'tar_limited',
        name: 'Reduced',
        pricePerKwh: '0.30',
        pricePerMinute: null,
        pricePerSession: null,
        idleFeePricePerMinute: null,
        reservationFeePerMinute: null,
        taxRate: null,
        maxCurrentA: '16.0',
        loadPriority: 5,
        restrictions: null,
        priority: 0,
        isDefault: true,
        pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' },
        timezone: 'UTC',
      };

      afterEach(() => {
        vi.mocked(databaseModule.loadStationEvseKinds).mockResolvedValue(new Map() as never);
      });

      function stationKinds(kinds: Array<'ac' | 'dc'>): void {
        vi.mocked(databaseModule.loadStationEvseKinds).mockResolvedValue(
          new Map(kinds.map((kind, i) => [`evs_${String(i)}`, kind])),
        );
      }

      async function getPricing(): Promise<Record<string, unknown>> {
        const response = await app.inject({
          method: 'GET',
          url: '/portal/chargers/CS-001/pricing',
          headers: { authorization: `Bearer ${driverToken}` },
        });
        expect(response.statusCode).toBe(200);
        return response.json();
      }

      it('shows the limit of an AC station load management manages', async () => {
        setupDbResults([{ id: VALID_STATION_ID }]);
        stationKinds(['ac']);
        mockLoadManagedStationIds.mockResolvedValueOnce(new Set([VALID_STATION_ID]));
        vi.mocked(resolveStationPricing).mockResolvedValue(withGroup(limited));
        expect((await getPricing()).maxCurrentA).toBe(16);
        expect(mockLoadManagedStationIds).toHaveBeenCalledWith([VALID_STATION_ID]);
      });

      it('shows no limit while load management does not manage the station', async () => {
        setupDbResults([{ id: VALID_STATION_ID }]);
        stationKinds(['ac']);
        vi.mocked(resolveStationPricing).mockResolvedValue(withGroup(limited));
        expect((await getPricing()).maxCurrentA).toBeNull();
      });

      it('shows no limit at a DC station', async () => {
        setupDbResults([{ id: VALID_STATION_ID }]);
        stationKinds(['dc']);
        mockLoadManagedStationIds.mockResolvedValueOnce(new Set([VALID_STATION_ID]));
        vi.mocked(resolveStationPricing).mockResolvedValue(withGroup(limited));
        expect((await getPricing()).maxCurrentA).toBeNull();
      });

      it('gives the AC prices the limit and the DC prices none at a mixed station', async () => {
        setupDbResults([{ id: VALID_STATION_ID }]);
        stationKinds(['ac', 'dc']);
        mockLoadManagedStationIds.mockResolvedValueOnce(new Set([VALID_STATION_ID]));
        vi.mocked(resolveStationPricing).mockImplementation((query) =>
          Promise.resolve(
            withGroup(
              query.chargingKind === 'dc'
                ? { ...limited, id: 'tar_dc', pricePerKwh: '0.55', maxCurrentA: null }
                : limited,
            ),
          ),
        );
        const body = await getPricing();
        expect(body.maxCurrentA).toBe(16);
        expect(body.byChargingKind).toEqual([
          expect.objectContaining({ chargingKind: 'ac', maxCurrentA: 16 }),
          expect.objectContaining({ chargingKind: 'dc', maxCurrentA: null }),
        ]);
      });
    });
  });

  describe('GET /v1/portal/chargers/search', () => {
    it('returns search results', async () => {
      setupDbResults(
        [
          {
            stationId: 'CS-001',
            stationUuid: 'uuid-001',
            model: 'M1',
            isOnline: true,
            siteName: 'Site A',
            siteAddress: '500 Congress Ave',
            siteCity: 'Austin',
            evseCount: 2,
            availableCount: 1,
          },
          {
            stationId: 'CS-002',
            stationUuid: 'uuid-002',
            model: 'M2',
            isOnline: false,
            siteName: 'Site B',
            siteAddress: null,
            siteCity: null,
            evseCount: 1,
            availableCount: 0,
          },
        ],
        [], // connector rows
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/search?q=CS',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(2);
      expect(body[0].stationId).toBe('CS-001');
      expect(body[0].availableCount).toBe(1);
      expect(body[0].siteAddress).toBe('500 Congress Ave');
      expect(body[0].siteCity).toBe('Austin');
      expect(body[0].connectors).toEqual([]);
    });

    it('returns 400 when q parameter is missing', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/search',
      });
      expect(response.statusCode).toBe(400);
    });

    // An operator-disabled station whose connectors still report Available was
    // counted as "3/3 available". The count must come from the shared rule.
    it('counts available EVSEs with the shared driver availability rule', async () => {
      setupDbResults([], []);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/search?q=CS',
      });
      expect(response.statusCode).toBe(200);
      expect(mockAvailableEvseCountSql).toHaveBeenCalledWith('charging_stations');
      expect(mockSqlRaw).toHaveBeenCalledWith('AVAILABLE_EVSE_COUNT(charging_stations)');
    });
  });

  describe('GET /v1/portal/chargers/nearby', () => {
    it('counts available EVSEs with the shared driver availability rule', async () => {
      setupDbResults(
        [
          {
            stationId: 'CS-001',
            stationUuid: 'uuid-001',
            model: 'M1',
            isOnline: true,
            siteName: 'Site A',
            siteAddress: null,
            siteCity: null,
            distanceKm: 1.23,
            evseCount: 3,
            availableCount: 0,
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/nearby?lat=30.2&lng=-97.7',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()[0].availableCount).toBe(0);
      expect(mockAvailableEvseCountSql).toHaveBeenCalledWith('charging_stations');
      expect(mockSqlRaw).toHaveBeenCalledWith('AVAILABLE_EVSE_COUNT(charging_stations)');
    });
  });

  describe('POST /v1/portal/chargers/:stationId/evse/:evseId/start', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 403 with operator token', async () => {
      const operatorToken = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(403);
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it.each(['pending', 'blocked'])(
      'refuses a %s station before the maintenance check (second layer)',
      async (onboardingStatus) => {
        vi.mocked(getActiveMaintenanceForStation).mockClear();
        setupDbResults([
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus,
            ocppProtocol: 'ocpp2.1',
          },
        ]);
        const response = await app.inject({
          method: 'POST',
          url: '/portal/chargers/CS-001/evse/1/start',
          headers: { authorization: `Bearer ${driverToken}` },
          payload: {},
        });
        expect(response.statusCode).toBe(403);
        expect(getActiveMaintenanceForStation).not.toHaveBeenCalled();
      },
    );

    it('returns 400 when station is offline', async () => {
      setupDbResults([
        {
          id: VALID_STATION_ID,
          stationId: 'CS-001',
          siteId: null,
          isOnline: false,
          onboardingStatus: 'accepted',
          ocppProtocol: 'ocpp2.1',
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('STATION_OFFLINE');
    });

    it('returns 404 when EVSE not found', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it.each([
      { disabledReason: 'operator', firmwareState: null, reportedStatus: null },
      { disabledReason: null, firmwareState: 'failed', reportedStatus: null },
      { disabledReason: null, firmwareState: null, reportedStatus: 'faulted' },
    ])('returns 409 STATION_UNAVAILABLE for a station-level state %o', async (state) => {
      setupDbResults([
        {
          id: VALID_STATION_ID,
          stationId: 'CS-001',
          siteId: null,
          isOnline: true,
          onboardingStatus: 'accepted',
          ocppProtocol: 'ocpp2.1',
          ...state,
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('STATION_UNAVAILABLE');
    });

    it('returns 400 when connector is not available', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'faulted' }],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('CONNECTOR_NOT_AVAILABLE');
    });

    it('returns 400 when payment is required but no paymentMethodId provided', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: 'site-1',
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
      );
      mockActivePaymentProvider.mockResolvedValue(STRIPE_PROVIDER);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_METHOD_REQUIRED');
      // No reservation held by this driver: the reservation fee does not count.
      expect(vi.mocked(isStationChargingFree)).toHaveBeenCalledWith(
        {
          stationUuid: VALID_STATION_ID,
          driverUuid: DRIVER_ID,
          reserved: false,
          freeVend: false,
          chargingKinds: [null],
        },
        expect.anything(),
      );
    });

    it('refuses a paid start while the selected provider is not usable in this process', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: 'site-1',
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
      );
      mockActivePaymentProvider.mockResolvedValue(null);
      vi.mocked(activePaymentState).mockResolvedValueOnce({
        kind: 'unavailable',
        providerId: 'stripe',
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: { paymentMethodId: 1 },
      });
      // Never treated as payments off: no session starts for free.
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_PROVIDER_NOT_CONFIGURED');
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('starts charging session without payment when no payment provider is active', async () => {
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [], // active reservation gate (no reservation)
        [], // EVSE active-session check (defense-in-depth)
        [], // driver active-session check
        [{ id: VALID_SESSION_ID }],
      );
      mockActivePaymentProvider.mockResolvedValue(null);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
      expect(isStationChargingFree).not.toHaveBeenCalled();
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
      // The driver's start is on the station history, without the idToken.
      expect(vi.mocked(databaseModule.writeAudit)).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'station_id' }),
        expect.objectContaining({
          entityId: VALID_STATION_ID,
          action: 'command_dispatched',
          actor: 'driver',
          after: {
            action: 'RequestStartTransaction',
            sessionId: VALID_SESSION_ID,
            evseId: 1,
            outcome: 'Accepted',
          },
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    describe('OCPP 1.6 transaction id', () => {
      const station16 = {
        id: VALID_STATION_ID,
        stationId: 'CS-016',
        siteId: null,
        isOnline: true,
        onboardingStatus: 'accepted',
        ocppProtocol: 'ocpp1.6',
      };

      function setupStart16(): void {
        setupDbResults(
          [station16],
          [{ id: 'evs_000000000001' }],
          [{ status: 'available' }],
          [], // active reservation gate
          [], // EVSE active-session check
          [], // driver active-session check
          [{ id: VALID_SESSION_ID }],
        );
      }

      function insertedValues(): unknown[] {
        return vi
          .mocked(db.insert)
          .mock.results.flatMap(
            (res) =>
              (res.value as { values: ReturnType<typeof vi.fn> }).values.mock.calls as unknown[][],
          )
          .map(([values]) => values);
      }

      async function start16() {
        return app.inject({
          method: 'POST',
          url: '/portal/chargers/CS-016/evse/1/start',
          headers: { authorization: `Bearer ${driverToken}` },
          payload: {},
        });
      }

      it('stamps the session with the next value of the 1.6 sequence', async () => {
        vi.mocked(db.insert).mockClear();
        setupStart16();

        const response = await start16();

        expect(response.statusCode).toBe(200);
        expect(insertedValues()).toContainEqual(expect.objectContaining({ transactionId: '42' }));
      });

      it('answers 500 SESSION_CREATE_FAILED and creates nothing when the sequence read fails', async () => {
        vi.mocked(db.insert).mockClear();
        vi.mocked(db.execute).mockRejectedValueOnce(new Error('db down'));
        setupStart16();

        const response = await start16();

        expect(response.statusCode).toBe(500);
        expect(response.json().code).toBe('SESSION_CREATE_FAILED');
        expect(db.insert).not.toHaveBeenCalled();
        expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
      });

      it('answers 500 SESSION_CREATE_FAILED when the sequence returns no row', async () => {
        vi.mocked(db.insert).mockClear();
        vi.mocked(db.execute).mockResolvedValueOnce([] as never);
        setupStart16();

        const response = await start16();

        expect(response.statusCode).toBe(500);
        expect(response.json().code).toBe('SESSION_CREATE_FAILED');
        expect(db.insert).not.toHaveBeenCalled();
      });
    });
  });

  describe('POST /v1/portal/chargers/:stationId/evse/:evseId/start - pre-authorization', () => {
    const stationRow = {
      id: VALID_STATION_ID,
      stationId: 'CS-001',
      siteId: 'sit_000000000001',
      isOnline: true,
      onboardingStatus: 'accepted',
      ocppProtocol: 'ocpp2.1',
    };

    /** Station, EVSE, connector, the three empty gate checks, then the given rows. */
    function setupStartRows(...rest: unknown[][]): void {
      setupDbResults(
        [stationRow],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [], // active reservation gate
        [], // EVSE active-session check
        [], // driver active-session check
        ...rest,
      );
    }

    async function startWithCard() {
      return app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: { paymentMethodId: 7 },
      });
    }

    function sessionUpdateSets(): unknown[] {
      return vi
        .mocked(db.update)
        .mock.results.flatMap(
          (res) => (res.value as { set: ReturnType<typeof vi.fn> }).set.mock.calls as unknown[][],
        )
        .map(([values]) => values);
    }

    beforeEach(() => {
      mockActivePaymentProvider.mockResolvedValue(STRIPE_PROVIDER);
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      mockFailUnstartedRemoteSession.mockResolvedValue({
        outcome: 'failed',
        session: { id: VALID_SESSION_ID },
      });
      mockWriteCsmsSessionAudit.mockClear();
    });

    function sessionInsertValues(): Array<Record<string, unknown>> {
      return vi
        .mocked(db.insert)
        .mock.results.flatMap(
          (res) =>
            (res.value as { values: ReturnType<typeof vi.fn> }).values.mock.calls as unknown[][],
        )
        .map(([values]) => values as Record<string, unknown>);
    }

    it('starts an account driver without a payment method or a hold, stamped account', async () => {
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      vi.mocked(db.insert).mockClear();
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
      expect(resolveAccountBilling).toHaveBeenCalledWith(expect.anything(), DRIVER_ID);
      expect(isStationChargingFree).not.toHaveBeenCalled();
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
      expect(sessionInsertValues()[0]).toMatchObject({
        billingMode: 'account',
        billingFleetId: 'flt_1',
      });
    });

    function creditCheck(
      level: 'ok' | 'warning' | 'reached',
      totalCents: number,
      remainingCents = Math.max(10_000 - totalCents, 0),
    ) {
      return {
        fleetId: 'flt_1',
        fleetName: 'Acme',
        limitCents: 10_000,
        warningPercent: 80,
        exposure: {
          unbilledCents: totalCents,
          invoicedCents: 0,
          runningCents: 0,
          totalCents,
          currency: 'USD',
        },
        level,
        remainingCents,
        ceilingCents: null,
      };
    }

    it('refuses an account start at the fleet credit limit with 402 and creates no session', async () => {
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      const check = creditCheck('reached', 10_000);
      vi.mocked(checkFleetCreditLimit).mockResolvedValue(check);
      vi.mocked(db.insert).mockClear();
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(402);
      expect(response.json().code).toBe('FLEET_CREDIT_LIMIT_REACHED');
      expect(checkFleetCreditLimit).toHaveBeenCalledWith(expect.anything(), 'flt_1');
      // Told of every used up limit, not only of the credit that refused the start.
      expect(mockSendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ templatesDirs: expect.any(Array) as unknown[] }),
        { tokenId: null, fleetId: 'flt_1', driverId: DRIVER_ID, cardFleetId: null },
      );
      expect(sessionInsertValues()).toHaveLength(0);
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    describe('fleet usage limits', () => {
      const accountFleet = { fleetId: 'flt_1', fleetName: 'Acme', recipient: 'fleet' as const };
      const reachedState = { kind: 'daily_sessions', scope: 'fleet', limit: 5, used: 5 };

      async function startOnAccount() {
        vi.mocked(resolveAccountBilling).mockResolvedValue(accountFleet);
        vi.mocked(db.insert).mockClear();
        setupStartRows([{ id: VALID_SESSION_ID }]);
        return app.inject({
          method: 'POST',
          url: '/portal/chargers/CS-001/evse/1/start',
          headers: { authorization: `Bearer ${driverToken}` },
          payload: {},
        });
      }

      it.each(['daily_sessions', 'concurrent_sessions', 'energy', 'pool_spend', 'member_spend'])(
        'refuses an account start at the %s limit with 402 before any session row',
        async (kind) => {
          const reached = {
            ...reachedState,
            kind,
            scope: kind === 'member_spend' ? 'member' : 'fleet',
          };
          vi.mocked(readUsageLimits).mockResolvedValue({
            states: [reached],
            reached,
          } as never);
          mockSendReachedLimitNotices.mockClear();
          const response = await startOnAccount();
          expect(response.statusCode).toBe(402);
          // The fleet is told, since no session starts that would tell it.
          expect(mockSendReachedLimitNotices).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ templatesDirs: expect.any(Array) as unknown[] }),
            { tokenId: null, fleetId: 'flt_1', driverId: DRIVER_ID, cardFleetId: null },
          );
          expect(response.json().code).toBe('FLEET_USAGE_LIMIT_REACHED');
          expect(readUsageLimits).toHaveBeenCalledWith(expect.anything(), {
            tokenId: null,
            fleetId: 'flt_1',
            driverId: DRIVER_ID,
          });
          expect(sessionInsertValues()).toHaveLength(0);
          expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
        },
      );

      it('refuses an account start outside the scope of the member fleet cards with 403 (I1)', async () => {
        vi.mocked(loadMemberChargePlace).mockResolvedValue({
          scope: 'fleet_stations',
          place: { fleetStation: false, inScopeSites: false },
          allowed: false,
        });
        const response = await startOnAccount();
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe('FLEET_CHARGE_SCOPE_NOT_ALLOWED');
        expect(loadMemberChargePlace).toHaveBeenCalledWith(
          expect.anything(),
          DRIVER_ID,
          'flt_1',
          expect.any(String),
        );
        expect(sessionInsertValues()).toHaveLength(0);
        expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
      });

      it('starts an account driver inside the scope of the member fleet cards', async () => {
        vi.mocked(loadMemberChargePlace).mockResolvedValue({
          scope: 'fleet_stations',
          place: { fleetStation: true, inScopeSites: false },
          allowed: true,
        });
        const response = await startOnAccount();
        expect(response.statusCode).toBe(200);
      });

      it('fails closed when the member scope read fails, before any session row', async () => {
        vi.mocked(loadMemberChargePlace).mockRejectedValue(new Error('database down'));
        const response = await startOnAccount();
        expect(response.statusCode).toBe(500);
        expect(sessionInsertValues()).toHaveLength(0);
      });

      it('starts an account driver with limits not reached', async () => {
        vi.mocked(readUsageLimits).mockResolvedValue({
          states: [{ ...reachedState, used: 4 }],
          reached: null,
        } as never);
        const response = await startOnAccount();
        expect(response.statusCode).toBe(200);
        expect(sessionInsertValues()).toHaveLength(1);
      });

      it('fails closed when the usage read fails, before any session row', async () => {
        vi.mocked(readUsageLimits).mockRejectedValue(new Error('database down'));
        const response = await startOnAccount();
        expect(response.statusCode).toBe(500);
        expect(sessionInsertValues()).toHaveLength(0);
        expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
      });

      it('checks the credit limit first and reads no usage when it is reached', async () => {
        vi.mocked(checkFleetCreditLimit).mockResolvedValue(creditCheck('reached', 10_000));
        const response = await startOnAccount();
        expect(response.json().code).toBe('FLEET_CREDIT_LIMIT_REACHED');
        expect(readUsageLimits).not.toHaveBeenCalled();
      });

      it('reads no usage for a driver who does not charge on account', async () => {
        vi.mocked(db.insert).mockClear();
        setupStartRows([{ id: VALID_SESSION_ID }]);
        await app.inject({
          method: 'POST',
          url: '/portal/chargers/CS-001/evse/1/start',
          headers: { authorization: `Bearer ${driverToken}` },
          payload: { paymentMethodId: 7 },
        });
        expect(readUsageLimits).not.toHaveBeenCalled();
      });
    });

    it('refuses an account start when the credit leaves less than a start is worth', async () => {
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      vi.mocked(checkFleetCreditLimit).mockResolvedValue(creditCheck('ok', 9000));
      vi.mocked(readStartRefusal).mockResolvedValueOnce({
        kind: 'fleet_credit',
        limitCents: 10_000,
        usedCents: 9900,
      });
      vi.mocked(db.insert).mockClear();
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(402);
      expect(response.json().code).toBe('FLEET_CREDIT_LIMIT_REACHED');
      expect(readStartRefusal).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ fleetId: 'flt_1', driverId: DRIVER_ID, worthCents: 191 }),
      );
      expect(sessionInsertValues()).toHaveLength(0);
    });

    it('starts an account driver at the warning percent and notifies the fleet', async () => {
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      vi.mocked(checkFleetCreditLimit).mockResolvedValue(creditCheck('warning', 8500));
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(mockDispatchFleetCreditLimitNotices).toHaveBeenCalledTimes(1);
    });

    it('checks no credit limit for a card driver', async () => {
      setupStartRows([{ id: VALID_SESSION_ID }]);
      await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(checkFleetCreditLimit).not.toHaveBeenCalled();
    });

    it('starts an account driver when no payment provider is active', async () => {
      mockActivePaymentProvider.mockResolvedValue(null);
      vi.mocked(resolveAccountBilling).mockResolvedValue({
        fleetId: 'flt_1',
        fleetName: 'Acme',
        recipient: 'fleet',
      });
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    });

    it('stamps a card driver card and places the hold', async () => {
      vi.mocked(db.insert).mockClear();
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(200);
      expect(mockAuthorizeSessionHold).toHaveBeenCalledTimes(1);
      expect(sessionInsertValues()[0]).toMatchObject({ billingMode: 'card', billingFleetId: null });
    });

    it('returns 404 when the payment method is not the driver', async () => {
      setupStartRows([]); // payment method lookup

      const response = await startWithCard();

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('PAYMENT_METHOD_NOT_FOUND');
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    });

    it('places the hold for the new session before starting the station', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(200);
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
      expect(mockAuthorizeSessionHold).toHaveBeenCalledWith(
        {
          sessionId: VALID_SESSION_ID,
          driverId: DRIVER_ID,
          methodRowId: 7,
          siteId: 'sit_000000000001',
          trigger: 'portal_start',
        },
        { registry: 'registry', logger: expect.anything() },
      );
      expect(sendOcppCommandAndWait).toHaveBeenCalledWith(
        'CS-001',
        'RequestStartTransaction',
        expect.objectContaining({ evseId: 1 }),
        undefined,
        { noQueue: true },
      );
      // The accepted start is closed by the worker if no transaction follows.
      expect(mockScheduleRemoteStartTimeout).toHaveBeenCalledWith(
        { kind: 'session', sessionId: VALID_SESSION_ID },
        expect.objectContaining({ id: stationRow.id }),
        expect.anything(),
      );
      expect(mockCancelOpenSessionHold).not.toHaveBeenCalled();
    });

    it('cancels the hold and schedules nothing when the station rejects the start', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });
      mockCancelOpenSessionHold.mockResolvedValueOnce({ status: 'cancelled', paymentRecordId: 3 });
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        response: { status: 'Rejected' },
        error: null,
      } as never);

      const response = await startWithCard();

      expect(response.statusCode).toBe(502);
      expect(response.json().code).toBe('START_REJECTED');
      // Closed by the guarded helper (active only, ended, zero cost), never
      // by an unguarded status write.
      expect(mockFailUnstartedRemoteSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'RemoteStartRejected',
      );
      expect(sessionUpdateSets()).not.toContainEqual(
        expect.objectContaining({ status: 'faulted' }),
      );
      expect(mockCancelOpenSessionHold).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'Station rejected the start: Rejected',
        { registry: 'registry', logger: expect.anything() },
      );
      expect(mockWriteCsmsSessionAudit).toHaveBeenCalledTimes(1);
      expect(mockScheduleRemoteStartTimeout).not.toHaveBeenCalled();
    });

    it('closes an unanswered start through the guarded helper and releases its hold', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });
      mockCancelOpenSessionHold.mockResolvedValueOnce({ status: 'cancelled', paymentRecordId: 3 });
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'c',
        error: 'No response within 35s',
        timedOut: true,
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe('STATION_TIMEOUT');
      expect(mockFailUnstartedRemoteSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'RemoteStartTimeout',
      );
      expect(sessionUpdateSets()).not.toContainEqual(
        expect.objectContaining({ status: 'faulted' }),
      );
      expect(mockCancelOpenSessionHold).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'Station did not answer the start',
        { registry: 'registry', logger: expect.anything() },
      );
      expect(mockWriteCsmsSessionAudit).toHaveBeenCalledTimes(1);
    });

    it('answers the start when the station reported its transaction before the timeout', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });
      mockFailUnstartedRemoteSession.mockResolvedValueOnce({ outcome: 'skipped' });
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'c',
        error: 'No response within 35s',
        timedOut: true,
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(200);
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
      // The session charges: its hold stays, nothing is audited as faulted.
      expect(mockCancelOpenSessionHold).not.toHaveBeenCalled();
      expect(mockWriteCsmsSessionAudit).not.toHaveBeenCalled();
    });

    it('writes no audit and sends no notice when another path closed the start first', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });
      mockFailUnstartedRemoteSession.mockResolvedValueOnce({
        outcome: 'closed',
        session: { id: VALID_SESSION_ID },
      });
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'c',
        response: { status: 'Rejected' },
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(502);
      expect(mockWriteCsmsSessionAudit).not.toHaveBeenCalled();
      // A retry still releases the hold (same idempotency key at the provider).
      expect(mockCancelOpenSessionHold).toHaveBeenCalledTimes(1);
    });

    it('still answers the rejection when the hold cancel fails (fail-open)', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentRecordId: 3,
        paymentId: 'pi_test_123',
      });
      mockCancelOpenSessionHold.mockRejectedValueOnce(new Error('provider down'));
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        response: { status: 'Rejected' },
        error: null,
      } as never);

      const response = await startWithCard();

      expect(response.statusCode).toBe(502);
      expect(response.json().code).toBe('START_REJECTED');
    });

    it('returns 402 and fails the session without starting the station when the card is declined', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'declined',
        reason: 'Your card was declined.',
        paymentRecordId: 3,
        failure: 'declined',
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(402);
      expect(response.json()).toEqual({
        error: 'Payment authorization declined: Your card was declined.',
        code: 'PAYMENT_PREAUTH_FAILED',
      });
      expect(sessionUpdateSets()).toContainEqual(
        expect.objectContaining({ status: 'failed', stoppedReason: 'PreAuthDeclined' }),
      );
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    describe('a cable-first transaction waiting for its authorization (F01)', () => {
      const WAITING_ID = 'ses_waiting00001';

      /** The EVSE has the station's waiting session, which this start takes over. */
      function setupTakeoverRows(...rest: unknown[][]): void {
        setupDbResults(
          [stationRow],
          [{ id: 'evs_000000000001' }],
          [{ status: 'ev_connected' }],
          [], // active reservation gate
          [{ id: WAITING_ID }], // EVSE active-session check
          [{ id: WAITING_ID }], // the session waits for its authorization
          [], // driver active-session check
          ...rest,
        );
      }

      function stopCommands(): unknown[] {
        return mockPublish.mock.calls
          .filter(([channel]) => channel === 'ocpp_commands')
          .map(([, message]) => JSON.parse(message as string) as Record<string, unknown>)
          .filter((command) => command['action'] === 'RequestStopTransaction');
      }

      it('takes over the waiting session: driver, remote start id, hold on it', async () => {
        setupTakeoverRows([{ id: 7 }], [{ id: WAITING_ID, transactionId: 'tx-station' }]);
        mockAuthorizeSessionHold.mockResolvedValueOnce({
          outcome: 'authorized',
          paymentRecordId: 3,
          paymentId: 'pi_test_123',
        });

        const response = await startWithCard();

        expect(response.statusCode).toBe(200);
        expect(response.json().chargingSessionId).toBe(WAITING_ID);
        expect(sessionInsertValues()).toHaveLength(0);
        const takeover = sessionUpdateSets()[0] as Record<string, unknown>;
        expect(takeover).toMatchObject({ driverId: DRIVER_ID, billingMode: 'card' });
        expect(typeof takeover['remoteStartId']).toBe('number');
        expect(mockAuthorizeSessionHold).toHaveBeenCalledWith(
          expect.objectContaining({ sessionId: WAITING_ID, methodRowId: 7 }),
          expect.anything(),
        );
        expect(sendOcppCommandAndWait).toHaveBeenCalledWith(
          'CS-001',
          'RequestStartTransaction',
          expect.objectContaining({ remoteStartId: takeover['remoteStartId'] }),
          undefined,
          { noQueue: true },
        );
        expect(stopCommands()).toHaveLength(0);
      });

      it('answers EVSE_IN_USE when the session stopped waiting before the takeover', async () => {
        setupTakeoverRows([{ id: 7 }], []);

        const response = await startWithCard();

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('EVSE_IN_USE');
        expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
        expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
      });

      it('answers EVSE_IN_USE for an active session that does not wait', async () => {
        setupDbResults(
          [stationRow],
          [{ id: 'evs_000000000001' }],
          [{ status: 'ev_connected' }],
          [],
          [{ id: WAITING_ID }],
          [], // not waiting: a driver, token or idToken already
        );

        const response = await startWithCard();

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('EVSE_IN_USE');
      });

      it('fails the taken-over session and stops its transaction when the card is declined', async () => {
        setupTakeoverRows([{ id: 7 }], [{ id: WAITING_ID, transactionId: 'tx-station' }]);
        mockAuthorizeSessionHold.mockResolvedValueOnce({
          outcome: 'declined',
          reason: 'Your card was declined.',
          paymentRecordId: 3,
          failure: 'declined',
        });

        const response = await startWithCard();

        expect(response.statusCode).toBe(402);
        expect(sessionUpdateSets()).toContainEqual(
          expect.objectContaining({ status: 'failed', stoppedReason: 'PreAuthDeclined' }),
        );
        expect(stopCommands()).toEqual([
          expect.objectContaining({
            stationId: 'CS-001',
            payload: { transactionId: 'tx-station' },
          }),
        ]);
        expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
      });

      it('stops the taken-over transaction, not as a ghost, when the station rejects', async () => {
        setupTakeoverRows(
          [{ id: 7 }],
          [{ id: WAITING_ID, transactionId: 'tx-station' }],
          [{ id: WAITING_ID }], // the guarded fault
        );
        mockAuthorizeSessionHold.mockResolvedValueOnce({
          outcome: 'authorized',
          paymentRecordId: 3,
          paymentId: 'pi_test_123',
        });
        mockCancelOpenSessionHold.mockResolvedValueOnce({
          status: 'cancelled',
          paymentRecordId: 3,
        });
        vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
          response: {
            status: 'Rejected',
            statusInfo: { reasonCode: 'TxInProgress', additionalInfo: 'tx-station' },
          },
          error: null,
        } as never);

        const response = await startWithCard();

        expect(response.statusCode).toBe(502);
        // No ghost recovery: one RequestStartTransaction, no RequestStop wait.
        expect(sendOcppCommandAndWait).toHaveBeenCalledTimes(1);
        expect(sessionUpdateSets()).toContainEqual(
          expect.objectContaining({
            status: 'faulted',
            stoppedReason: 'RemoteStartRejected',
            finalCostCents: 0,
            currentCostCents: 0,
            endedAt: expect.any(Date),
          }),
        );
        // A taken-over transaction has events: the unstarted helper does not apply.
        expect(mockFailUnstartedRemoteSession).not.toHaveBeenCalled();
        expect(mockCancelOpenSessionHold).toHaveBeenCalledWith(
          WAITING_ID,
          expect.any(String),
          expect.anything(),
        );
        expect(stopCommands()).toHaveLength(1);
      });
    });

    it('returns 500 and fails the session when the hold could not be recorded', async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'record_failed',
        reason: 'insert failed',
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual({
        error: 'Failed to record payment authorization',
        code: 'INTERNAL_ERROR',
      });
      expect(sessionUpdateSets()).toContainEqual(
        expect.objectContaining({ status: 'failed', stoppedReason: 'PreAuthRecordFailed' }),
      );
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it("refuses the start when the card's payment provider is gone", async () => {
      setupStartRows([{ id: 7 }], [{ id: VALID_SESSION_ID }]);
      mockAuthorizeSessionHold.mockResolvedValueOnce({
        outcome: 'not_configured',
        providerId: 'adyen',
      });

      const response = await startWithCard();

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_METHOD_REQUIRED');
      expect(sessionUpdateSets()).toContainEqual(
        expect.objectContaining({ status: 'failed', stoppedReason: 'PaymentProviderUnavailable' }),
      );
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('skips the hold when charging is free for the driver', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(true);
      setupStartRows([{ id: VALID_SESSION_ID }]);

      const response = await startWithCard();

      expect(response.statusCode).toBe(200);
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/portal/chargers/sessions/active', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/sessions/active',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns active sessions for authenticated driver', async () => {
      setupDbResults([
        {
          id: 's1',
          stationId: 'CS-001',
          stationName: 'Lobby Fast Charger',
          transactionId: 'tx1',
          startedAt: '2024-01-01',
          energyDeliveredWh: 1000,
          currentCostCents: 500,
          currency: 'USD',
          currentPrice: null,
          pausedBy: null,
        },
      ]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/sessions/active',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
      expect(response.json().data[0].id).toBe('s1');
    });

    it('returns empty data array when no active sessions', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/sessions/active',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(0);
    });
  });

  describe('POST /v1/portal/chargers/sessions/:sessionId/stop', () => {
    it('returns 404 when session not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('stops an active session', async () => {
      setupDbResults([
        {
          id: VALID_SESSION_ID,
          transactionId: 'tx-123',
          stationDbId: VALID_STATION_ID,
          stationOcppId: 'CS-001',
          siteTimezone: null,
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe('stopping');
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
      expect(vi.mocked(databaseModule.writeAudit)).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'station_id' }),
        expect.objectContaining({
          entityId: VALID_STATION_ID,
          action: 'command_dispatched',
          actor: 'driver',
          after: expect.objectContaining({
            action: 'RequestStopTransaction',
            sessionId: VALID_SESSION_ID,
          }),
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it.each([
      ['ocpp2.1', 'CS-001', 'tx-123'],
      ['ocpp1.6', 'CS-016', '4'],
    ])(
      'answers 409 SESSION_STOP_REJECTED when an %s station rejects the stop',
      async (ocppProtocol, stationOcppId, transactionId) => {
        vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
          commandId: 'm',
          response: { status: 'Rejected' },
        });
        setupDbResults([
          {
            id: VALID_SESSION_ID,
            transactionId,
            stationDbId: VALID_STATION_ID,
            stationOcppId,
            ocppProtocol,
          },
        ]);

        const response = await app.inject({
          method: 'POST',
          url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
          headers: { authorization: `Bearer ${driverToken}` },
        });

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('SESSION_STOP_REJECTED');
      },
    );

    it('answers 409 SESSION_STOP_QUEUED when the stop is queued for an offline station', async () => {
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        error: 'Station offline, command queued',
        queued: true,
      });
      setupDbResults([
        {
          id: VALID_SESSION_ID,
          transactionId: 'tx-123',
          stationDbId: VALID_STATION_ID,
          stationOcppId: 'CS-001',
          siteTimezone: null,
        },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SESSION_STOP_QUEUED');
    });

    it('answers 504 STATION_TIMEOUT when the station does not answer the stop', async () => {
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        error: 'No response within 35s',
        timedOut: true,
      });
      setupDbResults([
        {
          id: VALID_SESSION_ID,
          transactionId: 'tx-123',
          stationDbId: VALID_STATION_ID,
          stationOcppId: 'CS-001',
          siteTimezone: null,
        },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });

      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe('STATION_TIMEOUT');
    });

    it('lets the OCPP server translate the stop for an OCPP 1.6 station', async () => {
      const { sendOcppCommandAndWait } = ocppCommandModule;
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockClear();
      setupDbResults([
        {
          id: VALID_SESSION_ID,
          transactionId: '4',
          stationOcppId: 'CS-016',
          siteTimezone: null,
          ocppProtocol: 'ocpp1.6',
        },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });

      expect(response.statusCode).toBe(200);
      // Without a version the command is translated to RemoteStopTransaction
      // with an integer transactionId; with it, a 1.6 station got the 2.1
      // RequestStopTransaction and answered CALLERROR.
      expect(sendMock).toHaveBeenCalledWith('CS-016', 'RequestStopTransaction', {
        transactionId: '4',
      });
      expect(sendMock.mock.calls[0]).toHaveLength(3);
    });

    it('ends a ghost session (TxNotFound) through the OCPP server, completed and billed', async () => {
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        response: { status: 'Rejected', statusInfo: { reasonCode: 'TxNotFound' } },
      });
      mockRecordSessionEndRequest.mockClear();
      mockPublish.mockClear();
      const { db } = databaseModule;
      vi.mocked(db.execute).mockClear();
      setupDbResults([
        { id: VALID_SESSION_ID, transactionId: 'tx-ghost', stationOcppId: 'CS-001' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        status: 'ghostRecovered',
        chargingSessionId: VALID_SESSION_ID,
      });
      // Recorded durably first, then the OCPP server ends it the normal way.
      expect(mockRecordSessionEndRequest).toHaveBeenCalledWith(
        {},
        VALID_SESSION_ID,
        'GhostRecovered',
      );
      expect(mockPublish).toHaveBeenCalledWith(
        'session_end_requests',
        JSON.stringify({ sessionId: VALID_SESSION_ID, reason: 'GhostRecovered' }),
      );
      // The route never faults the session itself.
      expect(db.execute).not.toHaveBeenCalled();
    });

    it('publishes no end request when the ghost session ended meanwhile', async () => {
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        response: { status: 'Rejected', statusInfo: { reasonCode: 'TxNotFound' } },
      });
      mockRecordSessionEndRequest.mockResolvedValueOnce(false);
      mockPublish.mockClear();
      setupDbResults([
        { id: VALID_SESSION_ID, transactionId: 'tx-ghost', stationOcppId: 'CS-001' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/portal/chargers/sessions/${VALID_SESSION_ID}/stop`,
        headers: { authorization: `Bearer ${driverToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(mockPublish).not.toHaveBeenCalledWith('session_end_requests', expect.anything());
    });
  });

  describe('GET /v1/portal/reservations', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns reservations for authenticated driver', async () => {
      setupDbResults([
        {
          id: 'r1',
          reservationId: 1,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'active',
          startsAt: null,
          expiresAt: '2025-01-01',
          createdAt: '2024-12-01',
        },
      ]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(1);
    });

    it('pages the reservations: page 2 skips the first page and the total counts all pages', async () => {
      setupDbResults([], [{ count: 23 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations?page=2&limit=10',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().total).toBe(23);
      const listChain = vi.mocked(databaseModule.db.select).mock.results[0]?.value as Record<
        string,
        ReturnType<typeof vi.fn>
      >;
      expect(listChain['limit']).toHaveBeenCalledWith(10);
      expect(listChain['offset']).toHaveBeenCalledWith(10);
    });

    it('returns the newest 50 without page and limit (older mobile apps)', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const listChain = vi.mocked(databaseModule.db.select).mock.results[0]?.value as Record<
        string,
        ReturnType<typeof vi.fn>
      >;
      expect(listChain['limit']).toHaveBeenCalledWith(50);
      expect(listChain['offset']).toHaveBeenCalledWith(0);
    });

    it('refuses a limit above 100', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations?limit=101',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
    });

    it('TC-T3-25 returns the gross cancellation fee and its tax rate of an open reservation', async () => {
      setupDbResults([
        {
          id: 'r1',
          reservationId: 1,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'active',
          startsAt: null,
          expiresAt: '2025-01-01',
          createdAt: '2024-12-01',
          stationDbId: VALID_STATION_ID,
          feeTaxBasis: 'net',
          feeTaxRate: '0.19',
          feePerMinute: null,
          feeCancellationCents: 300,
        },
        {
          id: 'r2',
          reservationId: 2,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'cancelled',
          startsAt: null,
          expiresAt: '2025-01-01',
          createdAt: '2024-11-01',
          stationDbId: VALID_STATION_ID,
          feeTaxBasis: 'net',
          feeTaxRate: '0.19',
          feePerMinute: null,
          feeCancellationCents: 300,
        },
      ]);
      vi.mocked(resolveReservationFeeTerms).mockResolvedValueOnce({
        basis: 'net',
        taxRate: '0.19',
        feePerMinute: null,
        cancellationFeeCents: 300,
      });
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const data = response.json().data as Array<Record<string, unknown>>;
      // 300 net at 19 %: the driver sees the 357 charged, not 300.
      expect(data[0]?.cancellationFee).toEqual({ grossCents: 357, taxRate: 0.19 });
      expect(data[1]?.cancellationFee).toBeNull();
      expect(data[0]).not.toHaveProperty('feeCancellationCents');
      expect(resolveReservationFeeTerms).toHaveBeenCalledWith(
        expect.objectContaining({
          stationId: VALID_STATION_ID,
          driverId: DRIVER_ID,
          feeTaxBasis: 'net',
          feeCancellationCents: 300,
        }),
      );
    });

    it('returns no cancellation fee when the fee terms cannot be read', async () => {
      setupDbResults([
        {
          id: 'r1',
          reservationId: 1,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'scheduled',
          startsAt: null,
          expiresAt: '2025-01-01',
          createdAt: '2024-12-01',
          stationDbId: VALID_STATION_ID,
          feeTaxBasis: null,
          feeTaxRate: null,
          feePerMinute: null,
          feeCancellationCents: null,
        },
      ]);
      vi.mocked(resolveReservationFeeTerms).mockRejectedValueOnce(new Error('db down'));
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data[0].cancellationFee).toBeNull();
      expect(response.json().data[0].noShowFee).toBeNull();
    });

    it('returns the no-show fee of an open reservation, tax included, from one terms lookup', async () => {
      setupDbResults([
        {
          id: 'r1',
          reservationId: 1,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'active',
          startsAt: '2026-10-09T10:00:00Z',
          expiresAt: '2026-10-09T10:30:00Z',
          createdAt: '2026-10-09T09:00:00Z',
          stationDbId: VALID_STATION_ID,
          feeTaxBasis: 'net',
          feeTaxRate: '0.19',
          feePerMinute: '0.10',
          feeCancellationCents: 0,
        },
        {
          id: 'r2',
          reservationId: 2,
          stationOcppId: 'CS-001',
          siteTimezone: null,
          status: 'expired',
          startsAt: null,
          expiresAt: '2026-10-09T10:30:00Z',
          createdAt: '2026-10-09T10:00:00Z',
          stationDbId: VALID_STATION_ID,
          feeTaxBasis: 'net',
          feeTaxRate: '0.19',
          feePerMinute: '0.10',
          feeCancellationCents: 0,
        },
      ]);
      vi.mocked(resolveReservationFeeTerms).mockClear();
      vi.mocked(resolveReservationFeeTerms).mockResolvedValueOnce({
        basis: 'net',
        taxRate: '0.19',
        feePerMinute: '0.10',
        cancellationFeeCents: 0,
      });
      const response = await app.inject({
        method: 'GET',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const data = response.json().data as Array<Record<string, unknown>>;
      // 30 held minutes at 0.10 net, 19 %: 300 net, 357 charged (TC-T3-20).
      expect(data[0]?.noShowFee).toEqual({ grossCents: 357, taxRate: 0.19 });
      expect(data[0]?.cancellationFee).toBeNull();
      // A closed reservation shows no fee and needs no lookup.
      expect(data[1]?.noShowFee).toBeNull();
      expect(resolveReservationFeeTerms).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /v1/portal/reservations', () => {
    it('returns 404 when station not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {
          stationId: 'CS-999',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 400 when station is offline', async () => {
      setupDbResults([
        {
          id: VALID_STATION_ID,
          isOnline: false,
          onboardingStatus: 'accepted',
          reservationsEnabled: true,
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {
          stationId: 'CS-001',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('STATION_OFFLINE');
    });

    it('returns 409 STATION_UNAVAILABLE when the station is disabled', async () => {
      setupDbResults([
        {
          id: VALID_STATION_ID,
          isOnline: true,
          onboardingStatus: 'accepted',
          reservationsEnabled: true,
          disabledReason: 'security',
          firmwareState: null,
          reportedStatus: null,
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/reservations',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {
          stationId: 'CS-001',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('STATION_UNAVAILABLE');
    });
  });

  describe('DELETE /v1/portal/reservations/:id', () => {
    it('returns 404 when reservation not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'DELETE',
        url: `/portal/reservations/${VALID_RESERVATION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('RESERVATION_NOT_FOUND');
    });

    it('returns 400 when reservation is not active', async () => {
      setupDbResults([
        { id: VALID_STATION_ID, reservationId: 1, status: 'expired', stationOcppId: 'CS-001' },
      ]);
      const response = await app.inject({
        method: 'DELETE',
        url: `/portal/reservations/${VALID_RESERVATION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('RESERVATION_NOT_ACTIVE');
    });

    it('cancels an active reservation', async () => {
      const startsAt = new Date(Date.now() + 30 * 60 * 1000);
      setupDbResults([
        {
          id: VALID_STATION_ID,
          reservationId: 1,
          status: 'active',
          stationOcppId: 'CS-001',
          siteTimezone: null,
          siteId: null,
          startsAt,
          createdAt: new Date('2024-01-01T00:00:00Z'),
        },
      ]);
      // The locked row still has the driver and the station that were shown. chargeFee=true, but the
      // default settings have cancellationFeeCents=0, so no fee is charged.
      vi.mocked(db.execute).mockResolvedValueOnce([
        {
          status_before: 'active',
          starts_at: startsAt,
          station_id: VALID_STATION_ID,
          station_ocpp_id: 'CS-001',
          driver_id: DRIVER_ID,
        },
      ] as never);
      const response = await app.inject({
        method: 'DELETE',
        url: `/portal/reservations/${VALID_RESERVATION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe('cancelled');
      // G7: the portal cancel waits for the station's answer.
      expect(sendOcppCommandAndWait).toHaveBeenCalledWith('CS-001', 'CancelReservation', {
        reservationId: 1,
      });
    });
  });

  describe('POST /v1/portal/chargers/:stationId/evse/:evseId/start - reservation buffer', () => {
    const stationRow = {
      id: VALID_STATION_ID,
      stationId: 'CS-001',
      siteId: null,
      isOnline: true,
      onboardingStatus: 'accepted',
      ocppProtocol: 'ocpp2.1',
    };
    const evseRow = { id: 'evs_000000000001' };
    const connectorRow = { status: 'available' };
    const existingSessionsEmpty: unknown[] = [];

    it('returns 409 when EVSE has a reservation starting within the buffer window', async () => {
      setupDbResults(
        [stationRow],
        [evseRow],
        [connectorRow],
        [{ id: 'rsv_1', driverId: 'drv_other', upcoming: true }],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('RESERVATION_BUFFER_ACTIVE');
    });

    it('allows session start when reservation starts outside the buffer window', async () => {
      setupDbResults(
        [stationRow],
        [evseRow],
        [connectorRow],
        existingSessionsEmpty, // active reservation gate (no reservation)
        existingSessionsEmpty, // EVSE active-session check
        existingSessionsEmpty, // driver active-session check
        [{ id: VALID_SESSION_ID }],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().chargingSessionId).toBe(VALID_SESSION_ID);
    });

    it('allows session start when buffer is disabled (bufferMinutes=0)', async () => {
      setupDbResults(
        [stationRow],
        [evseRow],
        [connectorRow],
        existingSessionsEmpty, // active reservation gate (no reservation)
        existingSessionsEmpty, // EVSE active-session check
        existingSessionsEmpty, // driver active-session check
        [{ id: VALID_SESSION_ID }],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
    });

    it('returns 409 EVSE_IN_USE when an active session already exists on the EVSE', async () => {
      // Defense-in-depth: even if the connector status reads 'available' (e.g. because
      // a manual StatusNotification refresh momentarily clobbered it), we must not
      // start a second session on top of an active one.
      setupDbResults(
        [stationRow],
        [evseRow],
        [connectorRow],
        [], // active reservation gate (no reservation)
        [{ id: 'ses_existing_evse' }], // EVSE active-session check returns an active session
      );

      const response = await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('EVSE_IN_USE');
    });
  });

  describe('one start per EVSE', () => {
    const station = {
      id: VALID_STATION_ID,
      stationId: 'CS-001',
      siteId: 'site-1',
      isOnline: true,
      ocppProtocol: 'ocpp2.1',
      onboardingStatus: 'accepted',
    };
    const evse = { id: 'evs_000000000001' };
    const rows = (reservation: unknown[], active: unknown[], ...rest: unknown[][]) => {
      setupDbResults([station], [evse], [{ status: 'available' }], reservation, active, ...rest);
    };
    const start = () =>
      app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
    const nothingSent = () => {
      expect(mockAuthorizeSessionHold).not.toHaveBeenCalled();
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    };

    it('is refused while a guest start is open', async () => {
      rows([], []);
      mockOtherGuestStartOpen.mockResolvedValueOnce(true);
      const res = await start();
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: 'EVSE_IN_USE',
        error: expect.stringContaining('No money was taken.') as string,
      });
      nothingSent();
    });

    it('is refused when another start was recorded first', async () => {
      rows([], [], [], [{ id: 'ses_other', driverId: 'drv_other', remoteStartId: 5 }]);
      mockTakeEvse.mockRejectedValueOnce(new EvseTakenError());
      const res = await start();
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('EVSE_IN_USE');
      nothingSent();
    });

    it('answers the own open start of a retry, before and under the lock', async () => {
      const own = { id: VALID_SESSION_ID, driverId: DRIVER_ID, remoteStartId: 5 };
      // The session is not ending.
      vi.mocked(db.execute)
        .mockResolvedValueOnce([] as never)
        .mockResolvedValueOnce([] as never);
      rows([], [own]);
      const retry = await start();
      expect(retry.statusCode).toBe(200);
      expect(retry.json()).toEqual({ chargingSessionId: VALID_SESSION_ID });

      rows([], [], [], [own]);
      mockTakeEvse.mockRejectedValueOnce(new EvseTakenError());
      const secondTap = await start();
      expect(secondTap.json()).toEqual({ chargingSessionId: VALID_SESSION_ID });
      nothingSent();
    });

    it('refuses a start on the own session that is ending', async () => {
      const own = { id: VALID_SESSION_ID, driverId: DRIVER_ID, remoteStartId: 5 };
      vi.mocked(db.execute).mockResolvedValueOnce([{}] as never);
      rows([], [own]);
      const res = await start();
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('EVSE_IN_USE');
      nothingSent();
    });

    it('keeps a replaced guest start until the station accepts the holder', async () => {
      const held = { id: 'rsv_1', driverId: DRIVER_ID, tokenId: null, status: 'scheduled' };
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'c',
        response: { status: 'Rejected' },
      });
      rows([held], [], [], [{ id: VALID_SESSION_ID, transactionId: 'tx' }]);
      expect((await start()).statusCode).toBe(502);
      expect(mockEndGuestStarts).not.toHaveBeenCalled();
    });

    it('starts after it closed an expired start', async () => {
      const expired = { id: 'ses_old', driverId: 'drv_other', remoteStartId: 5 };
      rows([], [expired], [], [{ id: VALID_SESSION_ID, transactionId: 'tx' }]);
      mockCloseExpiredRemoteStart.mockResolvedValueOnce(true);
      expect((await start()).statusCode).toBe(200);
      expect(mockCloseExpiredRemoteStart).toHaveBeenCalledWith(
        'ses_old',
        expect.anything(),
        expect.anything(),
      );
    });

    it('ends later guest starts only for the holder of a reservation', async () => {
      rows([], [], [], [{ id: VALID_SESSION_ID, transactionId: 'tx' }]);
      expect((await start()).statusCode).toBe(200);
      expect(mockEndGuestStarts).not.toHaveBeenCalled();

      const held = { id: 'rsv_1', driverId: DRIVER_ID, tokenId: null, status: 'scheduled' };
      rows([held], [], [], [{ id: VALID_SESSION_ID, transactionId: 'tx' }]);
      expect((await start()).statusCode).toBe(200);
      const place = {
        stationOcppId: 'CS-001',
        evseId: 1,
        driverId: DRIVER_ID,
        reservationId: 'rsv_1',
      };
      expect(mockTakeEvse).toHaveBeenLastCalledWith(expect.anything(), place);
      expect(mockEndGuestStarts).toHaveBeenCalledWith(place, expect.anything());
    });

    it('a guest who was let in keeps his start while the reservation has not begun', async () => {
      const early = { id: 'rsv_1', driverId: DRIVER_ID, status: 'scheduled', upcoming: true };
      rows([early], [], [], [{ id: VALID_SESSION_ID, transactionId: 'tx' }]);
      expect((await start()).statusCode).toBe(200);
      expect(mockTakeEvse).toHaveBeenLastCalledWith(expect.anything(), {
        stationOcppId: 'CS-001',
        evseId: 1,
        driverId: DRIVER_ID,
      });
      expect(mockEndGuestStarts).not.toHaveBeenCalled();
    });

    it('answers its own start again when the Buffer Time of another driver began', async () => {
      const others = { id: 'rsv_2', driverId: 'drv_other', status: 'scheduled', upcoming: true };
      // The session is not ending.
      vi.mocked(db.execute).mockResolvedValueOnce([] as never);
      rows([others], [{ id: VALID_SESSION_ID, driverId: DRIVER_ID, remoteStartId: 7 }]);
      const res = await start();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ chargingSessionId: VALID_SESSION_ID });
    });

    it.each([
      ['CONNECTOR_RESERVED' as const, 403],
      ['RESERVATION_BUFFER_ACTIVE' as const, 409],
    ])('answers %s decided under the lock, with nothing held or sent', async (code, status) => {
      rows([], [], []);
      mockTakeEvse.mockRejectedValueOnce(new EvseTakenError(code));
      const res = await start();
      expect(res.statusCode).toBe(status);
      expect(res.json().code).toBe(code);
      nothingSent();
    });
  });

  // A station taken out of the portal listings (portal_listed false) is left
  // out of the search, the map and the location pages, while its pages by OCPP
  // id (QR code, link, favorites) and the start keep serving it.
  describe('a station taken out of the portal listings', () => {
    const stationRow = {
      id: VALID_STATION_ID,
      stationId: 'CS-001',
      siteId: 'site-1',
      portalListed: true,
      model: 'M1',
      isOnline: true,
      isSimulator: false,
      siteName: 'Site A',
      siteAddress: '123 Main',
      siteCity: 'City',
      siteState: 'CA',
      hoursOfOperation: null,
      timezone: null,
      siteContactIsPublic: false,
      siteListed: true,
    };

    beforeEach(() => {
      mockPublicStationListed.mockClear();
      mockPublicStationServed.mockClear();
      mockPublicSiteListed.mockClear();
    });

    it('is left out of the search', async () => {
      setupDbResults([], []);
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/search?q=CS' });
      expect(response.statusCode).toBe(200);
      expect(mockPublicStationListed).toHaveBeenCalled();
      expect(mockPublicStationServed).not.toHaveBeenCalled();
    });

    it('is left out of the map and the nearby list', async () => {
      setupDbResults([], []);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/nearby?lat=30.2&lng=-97.7',
      });
      expect(response.statusCode).toBe(200);
      expect(mockPublicStationListed).toHaveBeenCalled();
      expect(mockPublicStationServed).not.toHaveBeenCalled();
    });

    it('is left out of the location page, and so is a site without a listed station', async () => {
      setupDbResults(
        [
          {
            id: 'site-1',
            name: 'Site A',
            address: null,
            city: null,
            state: null,
            postalCode: null,
            latitude: null,
            longitude: null,
            hoursOfOperation: null,
            timezone: null,
            contactName: null,
            contactEmail: null,
            contactPhone: null,
            contactIsPublic: false,
          },
        ],
        [{ stationCount: 0, evseCount: 0, availableCount: 0 }],
        [],
      );
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/location/site-1' });
      expect(response.statusCode).toBe(200);
      expect(mockPublicSiteListed).toHaveBeenCalled();
      expect(mockPublicStationListed).toHaveBeenCalledTimes(2);
      expect(mockPublicStationServed).not.toHaveBeenCalled();
    });

    it('keeps its station page, without a link to its location page', async () => {
      setupDbResults([{ ...stationRow, portalListed: false }], []);
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001' });
      expect(response.statusCode).toBe(200);
      expect(response.json().stationId).toBe('CS-001');
      expect(response.json().siteId).toBeNull();
      expect(response.json().siteAddress).toBe('123 Main');
      expect(mockPublicStationServed).toHaveBeenCalled();
      expect(mockPublicStationListed).not.toHaveBeenCalled();
    });

    it('names its site while another station of the site is listed', async () => {
      setupDbResults(
        [
          {
            ...stationRow,
            portalListed: false,
            siteContactIsPublic: true,
            siteContactName: 'Ops',
            siteContactEmail: null,
            siteContactPhone: null,
          },
        ],
        [],
      );
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001' });
      expect(response.statusCode).toBe(200);
      expect(response.json().siteName).toBe('Site A');
      expect(response.json().siteContactName).toBe('Ops');
      expect(mockPublicSiteListed).toHaveBeenCalled();
    });

    it('names no field of a site whose every station is hidden', async () => {
      const hiddenSite = {
        ...stationRow,
        portalListed: false,
        siteListed: false,
        siteContactIsPublic: true,
        siteContactName: 'Ops',
        siteContactEmail: 'ops@example.com',
        siteContactPhone: '+12015550177',
      };
      setupDbResults([hiddenSite], []);
      const station = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001' });
      expect(station.statusCode).toBe(200);
      expect(station.json()).toMatchObject({
        stationId: 'CS-001',
        siteId: null,
        siteName: null,
        siteAddress: null,
        siteCity: null,
        siteState: null,
        hoursOfOperation: null,
        timezone: null,
        siteContactName: null,
        siteContactEmail: null,
        siteContactPhone: null,
      });
      setupDbResults(
        [hiddenSite],
        [{ id: 'evs_000000000001', evseId: 1, status: 'available' }],
        [],
      );
      const evse = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001/evse/1' });
      expect(evse.statusCode).toBe(200);
      expect(evse.json()).toMatchObject({
        siteId: null,
        siteName: null,
        siteAddress: null,
        siteCity: null,
        siteState: null,
      });
    });

    it('counts only listed stations in the popular times', async () => {
      setupDbResults([{ id: 'site-1', timezone: 'UTC' }], []);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-1/popular-times',
      });
      expect(response.statusCode).toBe(200);
      expect(mockPublicSiteListed).toHaveBeenCalled();
      expect(mockPublicStationListed).toHaveBeenCalled();
    });

    it('links a listed station to its location page', async () => {
      setupDbResults([stationRow], []);
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001' });
      expect(response.statusCode).toBe(200);
      expect(response.json().siteId).toBe('site-1');
    });

    it('keeps its EVSE page (the QR landing page), without a link to its location page', async () => {
      setupDbResults(
        [{ ...stationRow, portalListed: false }],
        [{ id: 'evs_000000000001', evseId: 1, status: 'available' }],
        [],
      );
      const response = await app.inject({ method: 'GET', url: '/portal/chargers/CS-001/evse/1' });
      expect(response.statusCode).toBe(200);
      expect(response.json().siteId).toBeNull();
      expect(mockPublicStationServed).toHaveBeenCalled();
      expect(mockPublicStationListed).not.toHaveBeenCalled();
    });

    it('keeps its pricing and the start reached by OCPP id', async () => {
      setupDbResults([]);
      await app.inject({
        method: 'GET',
        url: '/portal/chargers/CS-001/pricing',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      setupDbResults([]);
      await app.inject({
        method: 'POST',
        url: '/portal/chargers/CS-001/evse/1/start',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: {},
      });
      expect(mockPublicStationServed).toHaveBeenCalledTimes(2);
      expect(mockPublicStationListed).not.toHaveBeenCalled();
    });
  });
});
