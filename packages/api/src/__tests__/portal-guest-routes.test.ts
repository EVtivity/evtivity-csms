// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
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

vi.mock('@evtivity/database', async () => ({
  stationWebPaymentChanges: {},
  ...(await import('./helpers/legal-acceptance-mocks.js')).legalAcceptanceMocks(),
  // AC and DC tariffs: the charging kind readers (tested in the database package).
  loadStationEvseKinds: vi.fn(() => Promise.resolve(new Map())),
  startChargingKinds: vi.fn(() => Promise.resolve([null])),
  loadEvseChargingKind: vi.fn(() => Promise.resolve(null)),
  resolvableKind: vi.fn(() => null),
  stationDisplayKind: vi.fn(() => Promise.resolve(null)),
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  getGuestVelocityLimits: vi.fn(async () => ({ startsPerIpPerHour: 30, declinesPerIpPerHour: 5 })),
  writeAudit: vi.fn(() => Promise.resolve()),
  userAuditLog: { _table: 'user_audit_log' },
  driverAuditLog: { _table: 'driver_audit_log' },
  stationAuditLog: { _table: 'station_audit_log' },
  sessionAuditLog: { _table: 'session_audit_log' },
  apiKeyAuditLog: { _table: 'api_key_audit_log' },
  isStationLevelUnavailable: (
    await vi.importActual<typeof import('../../../database/src/lib/station-status.js')>(
      '../../../database/src/lib/station-status.js',
    )
  ).isStationLevelUnavailable,
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getCompanyCountry: vi.fn(() => Promise.resolve('NL')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('net')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    // The transaction runs on the same mocks, so a test reads its inserts from db.insert.
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn((await import('@evtivity/database')).db),
    ),
  },
  chargingStations: {},
  evses: {},
  connectors: {},
  stationUnits: {},
  guestSessions: {},
  chargingSessions: {},
  meterValues: {},
  paymentRecords: {},
  reservations: {},
  sites: { id: 'id', freeVendEnabled: 'freeVendEnabled' },
  client: {},
  resolveStationPricing: vi.fn().mockResolvedValue(null),
  getIdlingGracePeriodMinutes: vi.fn(() => Promise.resolve(10)),
  // The next price is tested in charge-prices.test.ts.
  getPricingHolidays: vi.fn(() => Promise.resolve([])),
  pickTariff: vi.fn(() => null),
  isSplitBillingEnabled: vi.fn(() => Promise.resolve(true)),
  remoteStartTimeoutDelayMs: vi.fn(() => Promise.resolve(180_000)),
  isStationChargingFree: vi.fn().mockResolvedValue(true),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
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
  mockAuthorizeGuestHold,
  mockClaimGuestStart,
  mockContinueGuestHold,
  mockHoldTerms,
  mockRollbackGuestStart,
  mockScheduleGuestStartTimeout,
} = vi.hoisted(() => ({
  mockActivePaymentProvider: vi.fn(),
  mockAuthorizeGuestHold: vi.fn(),
  mockClaimGuestStart: vi.fn(),
  mockContinueGuestHold: vi.fn(),
  mockHoldTerms: vi.fn(),
  mockRollbackGuestStart: vi.fn(),
  mockScheduleGuestStartTimeout: vi.fn(),
}));

vi.mock('../lib/remote-start-timeout.js', () => ({
  scheduleGuestStartTimeout: mockScheduleGuestStartTimeout,
}));

const mockOtherGuestStartOpen = vi.hoisted(() => vi.fn(() => Promise.resolve(false)));
vi.mock('@evtivity/payments', () => ({
  authorizeGuestHold: mockAuthorizeGuestHold,
  claimGuestStart: mockClaimGuestStart,
  continueGuestHold: mockContinueGuestHold,
  holdTerms: mockHoldTerms,
  guestHoldTerms: mockHoldTerms,
  rollbackGuestStart: mockRollbackGuestStart,
  EvseTakenError: class EvseTakenError extends Error {},
  closeExpiredRemoteStart: vi.fn(() => Promise.resolve(false)),
  otherGuestStartOpen: mockOtherGuestStartOpen,
  takeEvse: vi.fn(() => Promise.resolve()),
  lockEvseStarts: vi.fn(() => Promise.resolve()),
  // The start keys run against the database in 233-guest-start-key.
  findGuestStart: vi.fn(() => Promise.resolve(null)),
  isKeyOfGuestSession: vi.fn(() => Promise.resolve(true)),
  refusedStartHoldReleased: vi.fn(() => Promise.resolve(null)),
  receiveGuestStart: vi.fn(() => Promise.resolve(true)),
  resumeGuestStart: vi.fn(() => Promise.resolve()),
  settleGuestStart: vi.fn(() => Promise.resolve()),
}));

vi.mock('../lib/guest-session-link.js', () => ({
  sendGuestSessionLink: vi.fn(() => Promise.resolve()),
  hashGuestLinkToken: (token: string) => `hash-${token}`,
}));

vi.mock('../lib/payments.js', () => ({
  activePaymentProvider: mockActivePaymentProvider,
  paymentContext: vi.fn((logger: unknown) => ({ registry: 'registry', logger })),
}));

const { mockPublish } = vi.hoisted(() => ({
  mockPublish: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: mockPublish,
    subscribe: vi.fn().mockResolvedValue(undefined),
  })),
  setPubSub: vi.fn(),
}));

vi.mock('@evtivity/services/ocpp-command', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/ocpp-command')>()),
  sendOcppCommandAndWait: vi.fn().mockResolvedValue({
    commandId: 'mock-command-id',
    response: { status: 'Accepted' },
  }),
}));

vi.mock('../lib/station-status-check.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/station-status-check.js')>()),
  triggerAndWaitForStatus: vi
    .fn()
    .mockResolvedValue({ status: 'available', observedAt: '2026-06-04T00:00:00.000Z' }),
}));

vi.mock('../lib/session-limit.js', () => ({ sessionLimitReached: vi.fn(async () => null) }));

vi.mock('../lib/reservation-buffer.js', () => ({
  isEvseInReservationBuffer: vi.fn().mockResolvedValue(false),
}));

vi.mock('@evtivity/services/maintenance.service', () => ({
  getActiveMaintenanceForStation: vi.fn().mockResolvedValue(null),
}));

const {
  mockEvseHeldByScan,
  mockCheckRecaptcha,
  mockCountGuestStart,
  mockCheckGuestDeclines,
  mockCountGuestDecline,
} = vi.hoisted(() => ({
  mockEvseHeldByScan: vi.fn(),
  mockCheckRecaptcha: vi.fn(),
  mockCountGuestStart: vi.fn(),
  mockCheckGuestDeclines: vi.fn(),
  mockCountGuestDecline: vi.fn(),
}));

vi.mock('../services/web-payment-hold.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/web-payment-hold.service.js')>()),
  evseHeldByScan: mockEvseHeldByScan,
}));

vi.mock('../lib/recaptcha-check.js', () => ({ checkRecaptcha: mockCheckRecaptcha }));

vi.mock('../lib/guest-velocity.js', () => ({
  countGuestStart: mockCountGuestStart,
  checkGuestDeclines: mockCheckGuestDeclines,
  countGuestDecline: mockCountGuestDecline,
  guestVelocityClientIp: vi.fn((request: { ip: string }) => request.ip),
}));

import { registerAuth } from '../plugins/auth.js';
import { portalGuestRoutes } from '../routes/portal/guest.js';
import { isStationChargingFree, resolveStationPricing } from '@evtivity/database';
import { isEvseInReservationBuffer } from '../lib/reservation-buffer.js';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { triggerAndWaitForStatus } from '../lib/station-status-check.js';
import { db, writeAudit } from '@evtivity/database';
import { getActiveMaintenanceForStation } from '@evtivity/services/maintenance.service';
import { config as apiConfig } from '../lib/config.js';

const CTX = { registry: 'registry', logger: expect.anything() };

function stripeProvider(publishableKey: string) {
  return {
    id: 'stripe',
    clientConfig: vi.fn(() => ({ provider: 'stripe', publishableKey })),
  };
}

const PAID_STATION = {
  id: 'sta_000000000001',
  stationId: 'CS-001',
  siteId: 'site-1',
  isOnline: true,
  onboardingStatus: 'accepted',
  ocppProtocol: 'ocpp2.1',
};

/** Station, EVSE, connector, the empty gate checks and the free-vend lookup. */
function setupStartRows(...rest: unknown[][]): void {
  setupDbResults(
    [PAID_STATION],
    [{ id: 'evs_000000000001' }],
    [{ status: 'available' }],
    [], // active reservation gate (no reservation)
    [], // evse active session check (none)
    [{ freeVendEnabled: false }], // siteFreeVend lookup before tariff resolve
    ...rest,
  );
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(portalGuestRoutes);
  await app.ready();
  return app;
}

describe('Portal guest routes - handler logic', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    mockActivePaymentProvider.mockResolvedValue(null);
    mockHoldTerms.mockResolvedValue({
      preAuthAmountCents: 5000,
      sitePaymentConfigId: null,
      payoutAccountId: null,
    });
    mockRollbackGuestStart.mockResolvedValue(true);
    vi.mocked(isStationChargingFree).mockResolvedValue(true);
    vi.mocked(isEvseInReservationBuffer).mockResolvedValue(false);
    vi.mocked(getActiveMaintenanceForStation).mockResolvedValue(null);
    mockEvseHeldByScan.mockResolvedValue(false);
    mockCheckRecaptcha.mockResolvedValue(true);
    mockCountGuestStart.mockResolvedValue(null);
    mockCheckGuestDeclines.mockResolvedValue(null);
    mockCountGuestDecline.mockResolvedValue(undefined);
  });

  describe('GET /v1/portal/guest/charger-config/:stationId/:evseId', () => {
    it('returns 404 when station is not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 404 when EVSE does not exist', async () => {
      setupDbResults([{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }], []);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns paymentEnabled false when no payment provider is active', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }],
        [{ id: 'evs_000000000001' }],
      );

      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().paymentEnabled).toBe(false);
      expect(response.json().paymentProvider).toBeNull();
      expect(response.json().isFree).toBe(true);
      expect(response.json()).not.toHaveProperty('preAuthAmountCents');
      expect(mockHoldTerms).not.toHaveBeenCalled();
    });

    it('returns the Stripe client config and the site hold amount when Stripe is active', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: 'site-1', freeVendEnabled: false }],
        [{ id: 'evs_000000000001' }],
      );
      mockActivePaymentProvider.mockResolvedValue(stripeProvider('pk_test_abc'));
      mockHoldTerms.mockResolvedValue({
        preAuthAmountCents: 7500,
        sitePaymentConfigId: 4,
        payoutAccountId: null,
      });

      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.paymentEnabled).toBe(true);
      expect(body.publishableKey).toBe('pk_test_abc');
      expect(body.paymentProvider).toEqual({
        provider: 'stripe',
        publishableKey: 'pk_test_abc',
        onBehalfOf: null,
      });
      expect(body.currency).toBe('EUR');
      expect(body.preAuthAmountCents).toBe(7500);
      expect(mockHoldTerms).toHaveBeenCalledWith(CTX, 'site-1', 'CS-001');
    });

    it('names the payout account of a destination-charge hold for the Stripe Elements', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: 'site-1', freeVendEnabled: false }],
        [{ id: 'evs_000000000001' }],
      );
      mockActivePaymentProvider.mockResolvedValue(stripeProvider('pk_test_abc'));
      mockHoldTerms.mockResolvedValue({
        preAuthAmountCents: 7500,
        sitePaymentConfigId: 4,
        payoutAccountId: 'acct_payout_1',
      });

      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().paymentProvider.onBehalfOf).toBe('acct_payout_1');
    });

    it('returns the provider client config and no publishable key for a provider other than Stripe', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }],
        [{ id: 'evs_000000000001' }],
      );
      mockActivePaymentProvider.mockResolvedValue({
        id: 'simulated',
        clientConfig: vi.fn(() => ({ provider: 'simulated', resultMode: 'sync', testCards: [] })),
      });

      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.paymentEnabled).toBe(true);
      expect(body).not.toHaveProperty('publishableKey');
      expect(body.paymentProvider).toEqual({
        provider: 'simulated',
        resultMode: 'sync',
        testCards: [],
      });
      expect(body.preAuthAmountCents).toBe(5000);
      // Adyen Web needs the shopper country to start.
      expect(body.countryCode).toBe('NL');
      expect(mockHoldTerms).toHaveBeenCalledWith(CTX, null, 'CS-001');
    });

    it('names the unit and the connector type of the EVSE', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }],
        [{ id: 'evs_000000000001', unitName: 'Box 3' }],
        [{ connectorType: 'Type2' }],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/EM4-MASTER/6',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ unitName: 'Box 3', connectorType: 'Type2' });
    });

    it('names no unit and no connector type for an EVSE without them', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }],
        [{ id: 'evs_000000000001', unitName: null }],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.json()).toMatchObject({ unitName: null, connectorType: null });
    });

    it('returns tariff pricing in the company currency', async () => {
      setupDbResults(
        [{ id: 'sta_000000000001', siteId: null, freeVendEnabled: false }],
        [{ id: 'evs_000000000001' }],
      );
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      vi.mocked(resolveStationPricing).mockResolvedValueOnce({
        groupTariffs: [],
        tariff: {
          id: 'tar_001',
          name: 'Standard',
          pricePerKwh: '0.25',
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
          chargingType: 'both',
          pricingGroup: { id: 'pgr_1', name: 'Group', source: 'station' },
          timezone: 'UTC',
        },
      });

      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/charger-config/CS-001/1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().pricing).toEqual(
        expect.objectContaining({ currency: 'EUR', pricePerKwh: '0.25' }),
      );
    });
  });

  describe('POST /v1/portal/guest/start/:stationId/:evseId', () => {
    it('returns 404 when station not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 400 when station is offline', async () => {
      setupDbResults([
        {
          id: 'sta_000000000001',
          stationId: 'CS-001',
          siteId: null,
          isOnline: false,
          onboardingStatus: 'accepted',
          ocppProtocol: 'ocpp2.1',
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('STATION_OFFLINE');
    });

    it('returns 404 when EVSE not found', async () => {
      setupDbResults(
        [
          {
            id: 'sta_000000000001',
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
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns 400 when connector is not available', async () => {
      setupDbResults(
        [
          {
            id: 'sta_000000000001',
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'faulted' }],
        [], // active reservation gate (no reservation)
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('CONNECTOR_NOT_AVAILABLE');
    });

    it('starts free charging session when charging is free', async () => {
      setupDbResults(
        [
          {
            id: 'sta_000000000001',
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
        [], // evse active session check (none)
        [{ freeVendEnabled: false }], // siteFreeVend lookup before tariff resolve
        [], // guest session insert
        [{ id: 'sta_000000000001' }], // station lookup of the start audit row
      );
      vi.mocked(isStationChargingFree).mockResolvedValue(true);
      vi.mocked(writeAudit).mockClear();

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().sessionToken).toBeDefined();
      // A guest has no driver and no reservation; the site's free vend comes first.
      expect(vi.mocked(isStationChargingFree)).toHaveBeenCalledWith(
        {
          stationUuid: 'sta_000000000001',
          driverUuid: null,
          reserved: false,
          freeVend: false,
          chargingKinds: [null],
        },
        expect.anything(),
      );
      expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'station_id' }),
        expect.objectContaining({
          entityId: 'sta_000000000001',
          action: 'command_dispatched',
          actor: 'system',
          actorLabel: 'guest',
          after: expect.objectContaining({ action: 'RequestStartTransaction', evseId: 1 }),
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('returns 400 when payment is not configured', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({ outcome: 'not_configured' });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Payment not configured for this station',
        code: 'PAYMENT_NOT_CONFIGURED',
        details: { holdReleased: true },
      });
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('answers 400 LEGAL_ACCEPTANCE_REQUIRED when a version was published before the paid insert (LA-L3)', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      const owed = [
        { key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2, requirement: 'accept' },
      ];
      mockAuthorizeGuestHold.mockResolvedValueOnce({ outcome: 'legal_required', owed });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'LEGAL_ACCEPTANCE_REQUIRED',
        details: { owed },
      });
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
      expect(mockCountGuestDecline).not.toHaveBeenCalled();
    });

    it('answers 409 PAYMENT_SETUP_CHANGED when the payout account changed after the page loaded', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({ outcome: 'setup_changed' });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethodId: 'pm_test',
          guestEmail: 'guest@example.com',
          onBehalfOf: 'acct_old',
        },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: 'The payment setup of this charger changed. Reload the payment form',
        code: 'PAYMENT_SETUP_CHANGED',
        details: { holdReleased: true },
      });
      expect(mockAuthorizeGuestHold).toHaveBeenCalledWith(
        expect.objectContaining({ expectedPayoutAccountId: 'acct_old' }),
        expect.anything(),
      );
      expect(mockCountGuestDecline).not.toHaveBeenCalled();
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('passes a null onBehalfOf and compares nothing when it is left out', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold
        .mockResolvedValueOnce({ outcome: 'not_configured' })
        .mockResolvedValueOnce({ outcome: 'not_configured' });

      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com', onBehalfOf: null },
      });
      setupStartRows();
      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });

      expect(mockAuthorizeGuestHold.mock.calls[0]?.[0]).toMatchObject({
        expectedPayoutAccountId: null,
      });
      expect(mockAuthorizeGuestHold.mock.calls[1]?.[0]).not.toHaveProperty(
        'expectedPayoutAccountId',
      );
    });

    it('returns 400 PAYMENT_FAILED with the decline reason when the hold is declined', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'declined',
        reason: 'Card declined',
        code: 'card_declined',
        holdReleased: true,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Card declined',
        code: 'PAYMENT_FAILED',
        details: { reason: 'card_declined', holdReleased: true },
      });
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('returns 400 PAYMENT_METHOD_REQUIRED for paid charging without a payment method', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_METHOD_REQUIRED');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it('returns 400 EMAIL_REQUIRED for paid charging without an email', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('EMAIL_REQUIRED');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it('places the guest hold with the session limits and starts it as DirectPayment', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'pi_guest_123',
        preAuthAmountCents: 5000,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethodId: 'pm_test',
          guestEmail: 'guest@example.com',
          maxEnergyWh: 20000,
          maxCostCents: 9000,
        },
      });

      expect(response.statusCode).toBe(200);
      const sessionToken = response.json().sessionToken as string;
      expect(sessionToken).toHaveLength(20);
      // The service caps maxCostCents at the authorized amount and stores the row.
      expect(mockAuthorizeGuestHold).toHaveBeenCalledWith(
        {
          sessionToken,
          stationOcppId: 'CS-001',
          evseId: 1,
          siteId: 'site-1',
          methodPayload: 'pm_test',
          guestEmail: 'guest@example.com',
          language: null,
          maxCostCents: 9000,
          maxEnergyWh: 20000,
          maxTimeSeconds: null,
          legalAnswers: [],
          expiresAt: expect.any(Date),
        },
        CTX,
      );
      // The route stores no guest row itself on the paid path.
      expect(db.insert).not.toHaveBeenCalled();
      expect(vi.mocked(sendOcppCommandAndWait)).toHaveBeenCalledWith(
        'CS-001',
        'RequestStartTransaction',
        expect.objectContaining({
          idToken: { idToken: sessionToken, type: 'DirectPayment' },
        }),
        undefined,
        { noQueue: true },
      );
      expect(mockRollbackGuestStart).not.toHaveBeenCalled();
    });

    it('starts a paid session on an OCPP 2.0.1 station as Central', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupDbResults(
        [{ ...PAID_STATION, ocppProtocol: 'ocpp2.0.1' }],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [],
        [],
        [{ freeVendEnabled: false }],
      );
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'pi_guest_201',
        preAuthAmountCents: 5000,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });

      expect(response.statusCode).toBe(200);
      const sessionToken = response.json().sessionToken as string;
      expect(vi.mocked(sendOcppCommandAndWait)).toHaveBeenCalledWith(
        'CS-001',
        'RequestStartTransaction',
        expect.objectContaining({ idToken: { idToken: sessionToken, type: 'Central' } }),
        undefined,
        { noQueue: true },
      );
    });

    it('places the hold with a provider-tagged one-time card', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockActivePaymentProvider.mockResolvedValueOnce({ id: 'simulated' });
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'pi_sim_guest',
        preAuthAmountCents: 5000,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethod: { provider: 'simulated', payload: { testCard: '4242424242424242' } },
          guestEmail: 'guest@example.com',
        },
      });

      expect(response.statusCode).toBe(200);
      expect(mockAuthorizeGuestHold).toHaveBeenCalledWith(
        expect.objectContaining({ methodPayload: { testCard: '4242424242424242' } }),
        CTX,
      );
    });

    it('refuses a one-time card collected for another provider before any hold', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockActivePaymentProvider.mockResolvedValueOnce({ id: 'stripe' });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethod: { provider: 'simulated', payload: { testCard: '4242424242424242' } },
          guestEmail: 'guest@example.com',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_PROVIDER_NOT_CONFIGURED');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it.each(['pending', 'blocked'])(
      'refuses a %s station before the maintenance check (second layer)',
      async (onboardingStatus) => {
        vi.mocked(getActiveMaintenanceForStation).mockClear();
        setupDbResults([
          {
            id: 'sta_000000000001',
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus,
            ocppProtocol: 'ocpp2.1',
          },
        ]);
        const response = await app.inject({
          method: 'POST',
          url: '/portal/guest/start/CS-001/1',
          payload: { guestEmail: 'guest@example.com' },
        });
        expect(response.statusCode).toBe(403);
        expect(getActiveMaintenanceForStation).not.toHaveBeenCalled();
        expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
      },
    );

    it('refuses paymentMethodId and paymentMethod together', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethodId: 'pm_test',
          paymentMethod: { provider: 'stripe', payload: 'pm_test' },
          guestEmail: 'guest@example.com',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it('stores the QR code limits of a free session and starts it as Central', async () => {
      setupDbResults(
        [
          {
            id: 'sta_000000000001',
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
        [], // evse active session check (none)
        [{ freeVendEnabled: false }], // siteFreeVend lookup before tariff resolve
      );
      vi.mocked(isStationChargingFree).mockResolvedValue(true);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { maxEnergyWh: 20000, maxTimeSeconds: 3600 },
      });

      expect(response.statusCode).toBe(200);
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          maxCostCents: null,
          maxEnergyWh: 20000,
          maxTimeSeconds: 3600,
          startRequestedAt: expect.any(Date),
        }),
      );
      expect(vi.mocked(sendOcppCommandAndWait)).toHaveBeenCalledWith(
        'CS-001',
        'RequestStartTransaction',
        expect.objectContaining({
          idToken: { idToken: response.json().sessionToken as string, type: 'Central' },
        }),
        undefined,
        { noQueue: true },
      );
    });

    function freeStationResults(): void {
      setupDbResults(
        [
          {
            id: 'sta_000000000001',
            stationId: 'CS-001',
            siteId: null,
            isOnline: true,
            onboardingStatus: 'accepted',
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [],
        [],
        [{ freeVendEnabled: false }],
      );
      vi.mocked(isStationChargingFree).mockResolvedValue(true);
    }

    function captureTransaction(): { insert: ReturnType<typeof vi.fn> } {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      vi.mocked(db.transaction).mockImplementationOnce((async (
        fn: (t: unknown) => Promise<unknown>,
      ) => fn(tx)) as never);
      return tx;
    }

    it('stores the legal versions the guest accepted with the free session, checked in its transaction', async () => {
      const database = await import('@evtivity/database');
      const record = [
        {
          documentKey: 'terms_of_service',
          versionId: 'ldv_t1',
          versionNumber: 1,
          kind: 'accepted',
        },
      ];
      vi.mocked(database.guestLegalAcceptanceRecord).mockResolvedValue(record as never);
      freeStationResults();
      const tx = captureTransaction();
      const answers = [{ documentKey: 'terms_of_service', versionId: 'ldv_t1' }];
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { legalAcceptances: answers },
      });
      expect(response.statusCode).toBe(200);
      // The early check, then the check under the documents' locks in the insert's transaction.
      expect(database.guestLegalAcceptanceRecord).toHaveBeenCalledWith(answers);
      expect(database.guestLegalAcceptanceRecord).toHaveBeenCalledWith(answers, tx);
      const insertChain = tx.insert.mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({ legalAcceptances: record }),
      );
      vi.mocked(database.guestLegalAcceptanceRecord).mockReset();
    });

    it('refuses a free start whose version was replaced after the early check (LA-L3)', async () => {
      const database = await import('@evtivity/database');
      const owed = [
        { key: 'terms_of_service', versionId: 'ldv_t2', versionNumber: 2, requirement: 'accept' },
      ];
      vi.mocked(database.guestLegalAcceptanceRecord)
        .mockResolvedValueOnce([] as never)
        .mockRejectedValueOnce(new database.LegalAcceptanceRequiredError(owed as never));
      freeStationResults();
      const tx = captureTransaction();
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { legalAcceptances: [{ documentKey: 'terms_of_service', versionId: 'ldv_t1' }] },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'LEGAL_ACCEPTANCE_REQUIRED',
        details: { owed },
      });
      expect(tx.insert).not.toHaveBeenCalled();
      expect(vi.mocked(sendOcppCommandAndWait)).not.toHaveBeenCalled();
    });

    it('refuses a checkout without the legal answer before any station lookup', async () => {
      const database = await import('@evtivity/database');
      const owed = [
        { key: 'terms_of_service', versionId: 'ldv_t1', versionNumber: 1, requirement: 'accept' },
      ];
      vi.mocked(database.guestLegalAcceptanceRecord).mockRejectedValueOnce(
        new database.LegalAcceptanceRequiredError(owed as never),
      );
      vi.mocked(db.select).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Accept or acknowledge the legal documents to continue',
        code: 'LEGAL_ACCEPTANCE_REQUIRED',
        // Each owed document with its key again as type, for older clients.
        details: { owed: [{ ...owed[0], type: 'terms_of_service' }] },
      });
      expect(db.select).not.toHaveBeenCalled();
    });

    it('refuses a checkout with 503 when the documents cannot be read', async () => {
      const database = await import('@evtivity/database');
      vi.mocked(database.guestLegalAcceptanceRecord).mockRejectedValueOnce(new Error('down'));
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'LEGAL_ACCEPTANCE_UNAVAILABLE' });
    });

    it('returns 400 with invalid email', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'not-an-email' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 504 STATION_TIMEOUT and rolls back the free session when station does not ack', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(true);
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'mock-cmd',
        error: 'No response within 35s',
      });
      setupStartRows(
        [], // INSERT guest_sessions
      );

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });

      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe('STATION_TIMEOUT');
      expect(mockRollbackGuestStart).toHaveBeenCalledWith(
        { sessionToken: expect.any(String), paymentId: null },
        CTX,
      );
    });

    it('returns 502 STATION_REJECTED and rolls back the guest hold (paid path)', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'mock-cmd',
        response: { status: 'Rejected' },
      });
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'pi_guest_123',
        preAuthAmountCents: 5000,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });

      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({
        error: 'Station rejected start: Rejected',
        code: 'STATION_REJECTED',
        details: { holdReleased: true },
      });
      const [hold] = mockAuthorizeGuestHold.mock.calls[0] as [{ sessionToken: string }];
      expect(mockRollbackGuestStart).toHaveBeenCalledWith(
        { sessionToken: hold.sessionToken, paymentId: 'pi_guest_123' },
        CTX,
      );
    });
  });

  describe('POST /v1/portal/guest/start/:stationId/:evseId - QR scan, card testing, language', () => {
    beforeEach(() => {
      vi.mocked(db.select).mockClear();
      vi.mocked(db.insert).mockClear();
      vi.mocked(sendOcppCommandAndWait).mockClear();
      mockAuthorizeGuestHold.mockClear();
      mockCountGuestStart.mockClear();
      mockCountGuestDecline.mockClear();
      mockCheckRecaptcha.mockClear();
      mockEvseHeldByScan.mockReset().mockResolvedValue(false);
    });

    const FREE_START_ROWS = (): void => {
      setupDbResults(
        [PAID_STATION],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [], // active reservation gate (no reservation)
        [], // evse active session check (none)
        [{ freeVendEnabled: false }], // siteFreeVend lookup before tariff resolve
      );
    };

    it('refuses a start by the printed link while the scan of another driver holds the EVSE', async () => {
      FREE_START_ROWS();
      mockEvseHeldByScan.mockResolvedValueOnce(true);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('QR_SCAN_REQUIRED');
      expect(mockEvseHeldByScan).toHaveBeenCalledWith('sta_000000000001', {
        id: 'evs_000000000001',
        evseId: 1,
      });
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('refuses a paid start before any card hold during a scan hold or an open start', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      const paid = () =>
        app.inject({
          method: 'POST',
          url: '/portal/guest/start/CS-001/1',
          payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
        });
      FREE_START_ROWS();
      mockEvseHeldByScan.mockResolvedValueOnce(true);
      const held = await paid();
      expect(held.statusCode).toBe(403);
      expect(held.json().code).toBe('QR_SCAN_REQUIRED');

      FREE_START_ROWS();
      mockOtherGuestStartOpen.mockResolvedValueOnce(true);
      const open = await paid();
      expect(open.statusCode).toBe(409);
      expect(open.json().code).toBe('EVSE_IN_USE');
      // Neither text names a screen or a dynamic code.
      for (const res of [held, open]) expect(res.json().error).not.toMatch(/screen|QR|scan/i);
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
      expect(sendOcppCommandAndWait).not.toHaveBeenCalled();
    });

    it('refuses a scan token issued for another EVSE during a hold', async () => {
      FREE_START_ROWS();
      mockEvseHeldByScan.mockResolvedValueOnce(true);
      const { signGuestQrToken } = await import('../lib/guest-qr-token.js');
      const { token } = signGuestQrToken({ stationId: 'CS-001', evseId: 2 });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { qrToken: token },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('QR_SCAN_REQUIRED');
    });

    it('starts the driver who scanned while the scan holds the EVSE', async () => {
      FREE_START_ROWS();
      mockEvseHeldByScan.mockResolvedValueOnce(true);
      const { signGuestQrToken } = await import('../lib/guest-qr-token.js');
      const { token } = signGuestQrToken({ stationId: 'CS-001', evseId: 1 });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { qrToken: token },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe('started');
    });

    it('starts by the printed link while nobody holds the EVSE, also with an old token', async () => {
      const { signGuestQrToken } = await import('../lib/guest-qr-token.js');
      const expired = signGuestQrToken({ stationId: 'CS-001', evseId: 1 }, Date.now() - 3_600_000);
      for (const payload of [{}, { qrToken: expired.token }, { qrToken: 'not-a-token' }]) {
        FREE_START_ROWS();
        const response = await app.inject({
          method: 'POST',
          url: '/portal/guest/start/CS-001/1',
          payload,
        });
        expect(response.statusCode).toBe(200);
      }
    });

    it('stops at the reCAPTCHA check before any lookup', async () => {
      mockCheckRecaptcha.mockImplementationOnce(
        async (_token: string | undefined, reply: { status: (n: number) => unknown }) => {
          await (reply.status(400) as { send: (b: unknown) => Promise<unknown> }).send({
            error: 'reCAPTCHA token is required',
            code: 'RECAPTCHA_REQUIRED',
          });
          return false;
        },
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('RECAPTCHA_REQUIRED');
      expect(mockCountGuestStart).not.toHaveBeenCalled();
      expect(vi.mocked(db.select)).not.toHaveBeenCalled();
    });

    it('passes the reCAPTCHA token to the check', async () => {
      FREE_START_ROWS();
      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { recaptchaToken: 'rc-token' },
      });
      expect(mockCheckRecaptcha).toHaveBeenCalledWith('rc-token', expect.anything(), 'guest_start');
    });

    it('answers 429 RATE_LIMITED with Retry-After when the address made too many starts', async () => {
      mockCountGuestStart.mockResolvedValueOnce({ retryAfterSeconds: 1200 });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });
      expect(response.statusCode).toBe(429);
      expect(response.json().code).toBe('RATE_LIMITED');
      expect(response.headers['retry-after']).toBe('1200');
      expect(vi.mocked(db.select)).not.toHaveBeenCalled();
    });

    it('places no hold for an address with too many declined cards', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockCheckGuestDeclines.mockResolvedValueOnce({ retryAfterSeconds: 600 });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(429);
      expect(response.json().code).toBe('RATE_LIMITED');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it('counts a declined hold against the address', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'declined',
        reason: 'Declined',
        code: null,
        holdReleased: true,
      });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });
      expect(response.statusCode).toBe(400);
      expect(mockCountGuestDecline).toHaveBeenCalledTimes(1);
    });

    it('stores a supported UI language on the free guest session', async () => {
      FREE_START_ROWS();
      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { language: 'zh-TW' },
      });
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'zh-TW' }),
      );
    });

    it('stores no language for an unsupported value', async () => {
      FREE_START_ROWS();
      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { language: 'fr-FR' },
      });
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(expect.objectContaining({ language: null }));
    });

    it('passes the language to the guest hold', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'declined',
        reason: 'Declined',
        code: null,
        holdReleased: true,
      });
      await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com', language: 'de' },
      });
      expect(mockAuthorizeGuestHold).toHaveBeenCalledWith(
        expect.objectContaining({ language: 'de' }),
        expect.anything(),
      );
    });
  });

  describe('POST /v1/portal/guest/start/:stationId/:evseId - 3D Secure', () => {
    const ACTION = { provider: 'adyen', data: { type: 'redirect', url: 'https://issuer.test' } };
    const PORTAL_ORIGIN = new URL(apiConfig.PORTAL_URL).origin;

    it('passes the browser with a server-built return URL and answers the action', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockActivePaymentProvider.mockResolvedValueOnce({ id: 'adyen' });
      mockAuthorizeGuestHold.mockResolvedValueOnce({ outcome: 'action_required', action: ACTION });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethod: {
            provider: 'adyen',
            payload: { paymentMethod: { type: 'scheme' } },
            browser: { origin: PORTAL_ORIGIN, info: { userAgent: 'test' } },
          },
          guestEmail: 'guest@example.com',
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toEqual({
        status: 'action_required',
        sessionToken: expect.any(String),
        action: ACTION,
      });
      const returnUrl = new URL('/payments/return', apiConfig.PORTAL_URL);
      returnUrl.searchParams.set('flow', 'guest');
      returnUrl.searchParams.set('token', body.sessionToken as string);
      expect(mockAuthorizeGuestHold).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionToken: body.sessionToken,
          browser: {
            origin: PORTAL_ORIGIN,
            returnUrl: returnUrl.toString(),
            info: { userAgent: 'test' },
          },
        }),
        CTX,
      );
      // The station is started by the details route, not here.
      expect(vi.mocked(sendOcppCommandAndWait)).not.toHaveBeenCalled();
    });

    it('refuses a browser origin other than the portal before any hold', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {
          paymentMethod: {
            provider: 'adyen',
            payload: {},
            browser: { origin: 'https://attacker.example' },
          },
          guestEmail: 'guest@example.com',
        },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(mockAuthorizeGuestHold).not.toHaveBeenCalled();
    });

    it('answers status started for a hold authorized without an action', async () => {
      vi.mocked(isStationChargingFree).mockResolvedValue(false);
      setupStartRows();
      mockAuthorizeGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'pi_guest_123',
        preAuthAmountCents: 5000,
      });

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'started', sessionToken: expect.any(String) });
      // The accepted start is closed by the worker if the guest never plugs in.
      const token = response.json<{ sessionToken: string }>().sessionToken;
      expect(mockScheduleGuestStartTimeout).toHaveBeenCalledWith(token, expect.anything());
    });
  });

  describe('POST /v1/portal/guest/payment-details/:sessionToken', () => {
    const TOKEN = 'a1b2c3d4e5f6a7b8c9d0';
    const DETAILS = { details: { redirectResult: 'X6Xtf' } };

    function post(payload: unknown = { details: DETAILS }) {
      return app.inject({
        method: 'POST',
        url: `/portal/guest/payment-details/${TOKEN}`,
        payload: payload as Record<string, unknown>,
      });
    }

    it('continues the hold, claims the start and starts it as DirectPayment', async () => {
      setupDbResults([{ ocppProtocol: 'ocpp2.1' }]);
      mockContinueGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'PSP1',
        preAuthAmountCents: 5000,
      });
      mockClaimGuestStart.mockResolvedValueOnce({
        claim: 'claimed',
        stationOcppId: 'CS-001',
        evseId: 2,
        paymentId: 'PSP1',
      });

      const response = await post();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'started', sessionToken: TOKEN });
      expect(mockContinueGuestHold).toHaveBeenCalledWith(
        { sessionToken: TOKEN, details: DETAILS },
        CTX,
      );
      expect(mockClaimGuestStart).toHaveBeenCalledWith(TOKEN);
      expect(vi.mocked(sendOcppCommandAndWait)).toHaveBeenCalledWith(
        'CS-001',
        'RequestStartTransaction',
        expect.objectContaining({
          evseId: 2,
          idToken: { idToken: TOKEN, type: 'DirectPayment' },
        }),
        undefined,
        { noQueue: true },
      );
      expect(mockScheduleGuestStartTimeout).toHaveBeenCalledWith(TOKEN, expect.anything());
    });

    it('starts a claimed session on an OCPP 2.0.1 station as Central', async () => {
      setupDbResults([{ ocppProtocol: 'ocpp2.0.1' }]);
      mockContinueGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'PSP2',
        preAuthAmountCents: 5000,
      });
      mockClaimGuestStart.mockResolvedValueOnce({
        claim: 'claimed',
        stationOcppId: 'CS-201',
        evseId: 1,
        paymentId: 'PSP2',
      });

      const response = await post();

      expect(response.statusCode).toBe(200);
      expect(vi.mocked(sendOcppCommandAndWait)).toHaveBeenCalledWith(
        'CS-201',
        'RequestStartTransaction',
        expect.objectContaining({ idToken: { idToken: TOKEN, type: 'Central' } }),
        undefined,
        { noQueue: true },
      );
    });

    it('answers started without a second start when the start was already requested', async () => {
      mockContinueGuestHold.mockResolvedValueOnce({ outcome: 'not_pending' });
      mockClaimGuestStart.mockResolvedValueOnce({ claim: 'already_requested' });

      const response = await post();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'started', sessionToken: TOKEN });
      expect(vi.mocked(sendOcppCommandAndWait)).not.toHaveBeenCalled();
    });

    it('answers 404 SESSION_NOT_FOUND when no session waits for its payment', async () => {
      mockContinueGuestHold.mockResolvedValueOnce({ outcome: 'not_pending' });
      mockClaimGuestStart.mockResolvedValueOnce({ claim: 'not_startable' });

      const response = await post();

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
      expect(vi.mocked(sendOcppCommandAndWait)).not.toHaveBeenCalled();
    });

    it('answers a further action', async () => {
      const action = { provider: 'adyen', data: { type: 'threeDS2' } };
      mockContinueGuestHold.mockResolvedValueOnce({ outcome: 'action_required', action });

      const response = await post();

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'action_required', sessionToken: TOKEN, action });
      expect(mockClaimGuestStart).not.toHaveBeenCalled();
    });

    it('answers 400 PAYMENT_FAILED with the reason when the card is refused', async () => {
      mockContinueGuestHold.mockResolvedValueOnce({
        outcome: 'declined',
        reason: 'Refused',
        code: null,
        holdReleased: true,
      });

      const response = await post();

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Refused',
        code: 'PAYMENT_FAILED',
        details: { holdReleased: true },
      });
      expect(mockClaimGuestStart).not.toHaveBeenCalled();
    });

    it('answers 400 PAYMENT_NOT_CONFIGURED when the pinned provider is gone', async () => {
      mockContinueGuestHold.mockResolvedValueOnce({ outcome: 'not_configured' });

      const response = await post();

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PAYMENT_NOT_CONFIGURED');
    });

    it('rolls back the session and cancels the hold when the station rejects the start', async () => {
      mockContinueGuestHold.mockResolvedValueOnce({
        outcome: 'authorized',
        paymentId: 'PSP1',
        preAuthAmountCents: 5000,
      });
      mockClaimGuestStart.mockResolvedValueOnce({
        claim: 'claimed',
        stationOcppId: 'CS-001',
        evseId: 1,
        paymentId: 'PSP1',
      });
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'mock-cmd',
        response: { status: 'Rejected' },
      });

      const response = await post();

      expect(response.statusCode).toBe(502);
      expect(response.json().code).toBe('STATION_REJECTED');
      expect(mockRollbackGuestStart).toHaveBeenCalledWith(
        { sessionToken: TOKEN, paymentId: 'PSP1' },
        CTX,
      );
      expect(mockScheduleGuestStartTimeout).not.toHaveBeenCalled();
    });

    it('refuses a malformed session token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/payment-details/not-a-token',
        payload: { details: DETAILS },
      });

      expect(response.statusCode).toBe(400);
      expect(mockContinueGuestHold).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/portal/guest/status/:sessionToken', () => {
    it('returns 404 when session not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('names the unit (charger box) of the EVSE', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            stationOcppId: 'EM4-MASTER',
            guestEmail: '',
            evseId: 6,
            chargingSessionId: null,
          },
        ],
        [{ isSimulator: false }],
        [{ unitName: 'Box 3' }],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().unitName).toBe('Box 3');
    });

    it('returns guest session status without charging session', async () => {
      setupDbResults([
        {
          status: 'payment_authorized',
          stationOcppId: 'CS-001',
          guestEmail: '',
          evseId: 1,
          chargingSessionId: null,
        },
      ]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('payment_authorized');
      expect(body.stationOcppId).toBe('CS-001');
      expect(body.evseId).toBe(1);
    });

    it('returns guest session status with linked charging session data', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            stationOcppId: 'CS-001',
            guestEmail: '',
            evseId: 1,
            chargingSessionId: 'ses_000000000001',
          },
        ],
        // parent chargingStations.isSimulator lookup
        [{ isSimulator: false }],
        // the unit (charger box) of the EVSE: none
        [],
        [
          {
            energyDeliveredWh: 5000,
            currentCostCents: 250,
            finalCostCents: null,
            taxCents: 40,
            // A column the route no longer returns, even when a row carries it.
            tariffTaxRate: '0.19',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: null,
          },
        ],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('charging');
      expect(Number(body.energyDeliveredWh)).toBe(5000);
      expect(Number(body.currentCostCents)).toBe(250);
      expect(body.taxCents).toBe(40);
      expect(body).not.toHaveProperty('tariffTaxRate');
    });

    it('shows a guest whose charging session faulted as failed and unbilled', async () => {
      setupDbResults(
        // The guest row still reads charging (its fail step did not run).
        [
          {
            status: 'charging',
            stationOcppId: 'CS-001',
            guestEmail: '',
            evseId: 1,
            chargingSessionId: 'ses_000000000001',
          },
        ],
        [{ isSimulator: false }],
        // the unit (charger box) of the EVSE: none
        [],
        [
          {
            status: 'faulted',
            energyDeliveredWh: 1200,
            currentCostCents: 0,
            finalCostCents: 0,
            taxCents: 0,
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T00:20:00Z',
          },
        ],
        [], // payment record failure reason (none)
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('failed');
      expect(body.faulted).toBe(true);
      expect(body.finalCostCents).toBe(0);
    });

    it('keeps an expired guest expired and does not mark a completed session faulted', async () => {
      setupDbResults(
        [
          {
            status: 'completed',
            stationOcppId: 'CS-001',
            guestEmail: '',
            evseId: 1,
            chargingSessionId: 'ses_000000000001',
          },
        ],
        [{ isSimulator: false }],
        // the unit (charger box) of the EVSE: none
        [],
        [
          {
            status: 'completed',
            energyDeliveredWh: 1200,
            currentCostCents: 300,
            finalCostCents: 300,
            taxCents: 0,
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T00:20:00Z',
          },
        ],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/guest/status/abc123def456abc12345',
      });
      const body = response.json();
      expect(body.status).toBe('completed');
      expect(body).not.toHaveProperty('faulted');
    });
  });

  describe('POST /v1/portal/guest/stop/:sessionToken', () => {
    it('returns 404 when session not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('returns 400 when session is not charging', async () => {
      setupDbResults([
        {
          status: 'payment_authorized',
          chargingSessionId: null,
          stationOcppId: 'CS-001',
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('NOT_CHARGING');
    });

    it('returns 400 when no linked charging session', async () => {
      setupDbResults([
        {
          status: 'charging',
          chargingSessionId: null,
          stationOcppId: 'CS-001',
        },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('NO_CHARGING_SESSION');
    });

    it('returns 400 when linked charging session record not found', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            chargingSessionId: 'ses_000000000001',
            stationOcppId: 'CS-001',
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('refuses a stop after the charging session ended', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            chargingSessionId: 'ses_000000000001',
            stationOcppId: 'CS-001',
            evseId: 1,
          },
        ],
        [{ transactionId: 'tx-456', status: 'completed' }],
      );
      mockPublish.mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('NOT_CHARGING');
      expect(mockPublish.mock.calls.find((c) => c[0] === 'ocpp_commands')).toBeUndefined();
    });

    it('refuses a stop the offline station would never get', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            chargingSessionId: 'ses_000000000001',
            stationOcppId: 'CS-001',
            evseId: 1,
          },
        ],
        [{ transactionId: 'tx-456', status: 'active' }],
        [{ isOnline: false }],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('STATION_OFFLINE');
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('stops a charging guest session', async () => {
      setupDbResults(
        [
          {
            status: 'charging',
            chargingSessionId: 'ses_000000000001',
            stationOcppId: 'CS-001',
            evseId: 1,
          },
        ],
        [{ transactionId: 'tx-456', status: 'active' }],
        [{ isOnline: true }],
        [{ id: 'sta_000000000001' }], // station lookup of the audit row
      );
      vi.mocked(writeAudit).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/stop/abc123def456abc12345',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().success).toBe(true);
      const call = mockPublish.mock.calls.find((c) => c[0] === 'ocpp_commands');
      const message = JSON.parse(call?.[1] as string) as Record<string, unknown>;
      expect(Object.keys(message)).toEqual(['commandId', 'stationId', 'action', 'payload']);
      expect(message).toMatchObject({
        stationId: 'CS-001',
        action: 'RequestStopTransaction',
        payload: { transactionId: 'tx-456' },
      });
      // A guest stop is on the station history as a system action labelled guest.
      expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
        expect.objectContaining({ idColumn: 'station_id' }),
        expect.objectContaining({
          entityId: 'sta_000000000001',
          action: 'command_dispatched',
          actor: 'system',
          actorLabel: 'guest',
          after: {
            action: 'RequestStopTransaction',
            sessionId: 'ses_000000000001',
            evseId: 1,
            outcome: 'sent',
          },
        }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('POST /v1/portal/guest/start/:stationId/:evseId - reservation buffer', () => {
    const stationRow = {
      id: 'sta_000000000001',
      stationId: 'CS-001',
      siteId: null,
      isOnline: true,
      onboardingStatus: 'accepted',
      ocppProtocol: 'ocpp2.1',
    };

    it('returns 409 when EVSE has a reservation starting within the buffer window', async () => {
      setupDbResults([stationRow], [{ id: 'evs_000000000001' }], [{ status: 'available' }]);
      vi.mocked(isEvseInReservationBuffer).mockResolvedValue(true);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('RESERVATION_BUFFER_ACTIVE');
    });

    it('allows guest session start when reservation starts outside the buffer window', async () => {
      setupDbResults(
        [stationRow],
        [{ id: 'evs_000000000001' }],
        [{ status: 'available' }],
        [], // active reservation gate (no reservation)
        [], // evse active session check (none)
        [{ freeVendEnabled: false }], // siteFreeVend lookup before tariff resolve
      );
      vi.mocked(isEvseInReservationBuffer).mockResolvedValue(false);
      vi.mocked(isStationChargingFree).mockResolvedValue(true);

      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().sessionToken).toBeDefined();
    });
  });

  describe('POST /v1/portal/guest/check-status/:stationId/:evseId', () => {
    it('returns 400 STATION_OFFLINE for an offline station', async () => {
      setupDbResults([{ id: 'sta_off', stationId: 'CS-OFF', isOnline: false, ocppProtocol: null }]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-OFF/1',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'Station is offline', code: 'STATION_OFFLINE' });
    });

    it('returns 502 STATUS_CHECK_REJECTED when the station rejects the check', async () => {
      setupDbResults([
        { id: 'sta_rej', stationId: 'CS-REJ', isOnline: true, ocppProtocol: 'ocpp2.1' },
      ]);
      vi.mocked(db.execute).mockResolvedValueOnce([{ connector_id: 1 }] as never);
      vi.mocked(triggerAndWaitForStatus).mockResolvedValueOnce({
        status: null,
        errorCode: 'STATUS_CHECK_REJECTED',
        observedAt: '2026-06-04T00:00:00.000Z',
      });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-REJ/1',
      });
      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({
        error: 'Station rejected the status check',
        code: 'STATUS_CHECK_REJECTED',
      });
    });

    it('returns the refreshed status on success', async () => {
      setupDbResults([
        { id: 'sta_ok', stationId: 'CS-GOK', isOnline: true, ocppProtocol: 'ocpp1.6' },
      ]);
      vi.mocked(db.execute).mockResolvedValueOnce([{ connector_id: 1 }] as never);
      vi.mocked(triggerAndWaitForStatus).mockResolvedValueOnce({
        status: 'preparing',
        observedAt: '2026-06-04T00:00:00.000Z',
      });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-GOK/1',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ connectorStatus: 'preparing' });
    });
  });
});
