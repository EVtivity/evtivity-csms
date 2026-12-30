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
  getReservationSettings: vi.fn().mockResolvedValue({ bufferMinutes: 0 }),
  // Takes its turn in the queued results, like the query it stands for.
  latestSessionPowerW: () =>
    (makeChain() as unknown as Promise<{ value: string; unit?: string }[]>).then(([row]) =>
      row == null ? null : Number(row.value) * (row.unit === 'kW' ? 1000 : 1),
    ),
  sessionPowerReadings: async () => (await makeChain()) as unknown,
  stationWebPaymentChanges: {},
  ...(await import('./helpers/legal-acceptance-mocks.js')).legalAcceptanceMocks(),
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  getGuestVelocityLimits: vi.fn(async () => ({ startsPerIpPerHour: 30, declinesPerIpPerHour: 5 })),
  isStationLevelUnavailable: (await import('@evtivity/lib/charger-status'))
    .isStationLevelUnavailable,
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getCompanyCountry: vi.fn(() => Promise.resolve('NL')),
  getCompanyTaxBasis: vi.fn(() => Promise.resolve('net')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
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
  inArray: vi.fn(),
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
  EvseTakenError: class EvseTakenError extends Error {
    reservation = null;
  },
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

vi.mock('@evtivity/services/maintenance.service', () => ({
  getActiveMaintenanceForStation: vi.fn().mockResolvedValue(null),
}));

const {
  mockIsGuestSessionRateLimited,
  mockIsStationCheckRateLimited,
  mockGetCachedConnectorStatus,
  mockSetCachedConnectorStatus,
} = vi.hoisted(() => ({
  mockIsGuestSessionRateLimited: vi.fn(),
  mockIsStationCheckRateLimited: vi.fn(),
  mockGetCachedConnectorStatus: vi.fn(),
  mockSetCachedConnectorStatus: vi.fn(),
}));

vi.mock('../lib/rate-limiters.js', () => ({
  isGuestSessionRateLimited: mockIsGuestSessionRateLimited,
  isStationCheckRateLimited: mockIsStationCheckRateLimited,
  getCachedConnectorStatus: mockGetCachedConnectorStatus,
  setCachedConnectorStatus: mockSetCachedConnectorStatus,
  // A status check runs alone here: no check is in flight.
  pendingStatusCheck: () => null,
  shareStatusCheck: (_station: string, _evse: number, run: () => Promise<unknown>) => run(),
}));

// The start protections have their own tests (portal-guest-routes.test.ts):
// allow every start here and let no scan hold an EVSE.
vi.mock('../services/web-payment-hold.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/web-payment-hold.service.js')>()),
  evseHeldByScan: vi.fn(async () => false),
}));
vi.mock('../lib/recaptcha-check.js', () => ({ checkRecaptcha: vi.fn(async () => true) }));
vi.mock('../lib/guest-velocity.js', () => ({
  countGuestStart: vi.fn(async () => null),
  checkGuestDeclines: vi.fn(async () => null),
  countGuestDecline: vi.fn(async () => undefined),
  guestVelocityClientIp: vi.fn((request: { ip: string }) => request.ip),
}));

import { registerAuth } from '../plugins/auth.js';
import { portalGuestRoutes } from '../routes/portal/guest.js';
import { db } from '@evtivity/database';
import { triggerAndWaitForStatus } from '../lib/station-status-check.js';
import { getActiveMaintenanceForStation } from '@evtivity/services/maintenance.service';
import { sessionLimitReached } from '../lib/session-limit.js';

const TOKEN = 'abc123def456abc12345';
const START_BODY = { paymentMethodId: 'pm_test', guestEmail: 'guest@example.com' };

const ONLINE_STATION = {
  id: 'sta_000000000001',
  stationId: 'CS-001',
  siteId: null,
  isOnline: true,
  onboardingStatus: 'accepted',
  ocppProtocol: 'ocpp2.1',
  disabledReason: null,
  firmwareState: null,
  reportedStatus: null,
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(portalGuestRoutes);
  await app.ready();
  return app;
}

describe('Portal guest routes - gates and history', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    mockIsGuestSessionRateLimited.mockReturnValue(false);
    mockIsStationCheckRateLimited.mockReturnValue(false);
    mockGetCachedConnectorStatus.mockReturnValue(null);
    vi.mocked(db.execute).mockResolvedValue([] as never);
    vi.mocked(getActiveMaintenanceForStation).mockResolvedValue(null);
    vi.mocked(sessionLimitReached).mockResolvedValue(null);
  });

  describe('POST /portal/guest/qr/validate', () => {
    it('refuses a URL that does not parse', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/qr/validate',
        payload: { url: 'not a url' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ valid: false, reason: 'malformed_url' });
    });

    it('refuses a URL without the qr path parameters', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/qr/validate',
        payload: { url: 'https://portal.example.com/qr/CS-001' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ valid: false, reason: 'missing_parameter' });
    });

    it('rejects an empty url with 400', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/qr/validate',
        payload: { url: '' },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('POST /portal/guest/check-status/:stationId/:evseId', () => {
    it('returns 404 STATION_NOT_FOUND for an unknown station', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-NONE/1',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
    });

    it.each([
      [false, 403, 'CONNECTOR_RESERVED'],
      [true, 409, 'RESERVATION_BUFFER_ACTIVE'],
    ])('refuses before a cached status (upcoming: %s)', async (upcoming, status, code) => {
      setupDbResults(
        [{ id: 'sta_c', stationId: 'CS-C', isOnline: true, ocppProtocol: null }],
        [{ id: 'rsv_000000000001', driverId: 'drv_000000000001', upcoming }],
      );
      mockGetCachedConnectorStatus.mockReturnValue({ status: 'occupied', cachedAt: Date.now() });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-C/2',
      });
      expect(response.statusCode).toBe(status);
      expect(response.json().code).toBe(code);
      expect(mockGetCachedConnectorStatus).not.toHaveBeenCalled();
      expect(triggerAndWaitForStatus).not.toHaveBeenCalled();
    });

    it('serves a cached status without triggering the station or charging the rate limit', async () => {
      setupDbResults([{ id: 'sta_c', stationId: 'CS-C', isOnline: true, ocppProtocol: null }]);
      mockGetCachedConnectorStatus.mockReturnValue({ status: 'charging', cachedAt: Date.now() });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-C/2',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ connectorStatus: 'charging' });
      expect(mockGetCachedConnectorStatus).toHaveBeenCalledWith('CS-C', 2);
      expect(mockIsStationCheckRateLimited).not.toHaveBeenCalled();
      expect(triggerAndWaitForStatus).not.toHaveBeenCalled();
    });

    it('replays a cached error code', async () => {
      setupDbResults([{ id: 'sta_c', stationId: 'CS-C', isOnline: true, ocppProtocol: null }]);
      mockGetCachedConnectorStatus.mockReturnValue({
        status: null,
        errorCode: 'STATUS_CHECK_REJECTED',
        cachedAt: Date.now(),
      });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-C/1',
      });
      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({
        error: 'Station rejected the status check',
        code: 'STATUS_CHECK_REJECTED',
      });
      expect(triggerAndWaitForStatus).not.toHaveBeenCalled();
    });

    it('returns 429 RATE_LIMITED when the station check budget is spent', async () => {
      setupDbResults([{ id: 'sta_r', stationId: 'CS-R', isOnline: true, ocppProtocol: null }]);
      mockIsStationCheckRateLimited.mockReturnValue(true);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-R/1',
      });
      expect(response.statusCode).toBe(429);
      expect(response.json()).toEqual({
        error: 'Too many status checks for this station',
        code: 'RATE_LIMITED',
      });
      expect(mockIsStationCheckRateLimited).toHaveBeenCalledWith('CS-R', '127.0.0.1');
      expect(db.execute).not.toHaveBeenCalled();
    });

    it('returns 404 CONNECTOR_NOT_FOUND when the EVSE has no connector', async () => {
      setupDbResults([{ id: 'sta_n', stationId: 'CS-N', isOnline: true, ocppProtocol: null }]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-N/3',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        error: 'Connector not found',
        code: 'CONNECTOR_NOT_FOUND',
      });
      expect(triggerAndWaitForStatus).not.toHaveBeenCalled();
    });

    it('caches the fresh result for the next caller', async () => {
      setupDbResults([{ id: 'sta_ok', stationId: 'CS-OK', isOnline: true, ocppProtocol: null }]);
      vi.mocked(db.execute).mockResolvedValueOnce([{ connector_id: 2 }] as never);
      vi.mocked(triggerAndWaitForStatus).mockResolvedValueOnce({
        status: 'available',
        observedAt: '2026-06-04T00:00:00.000Z',
      });
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/check-status/CS-OK/1',
      });
      expect(response.statusCode).toBe(200);
      expect(triggerAndWaitForStatus).toHaveBeenCalledWith('CS-OK', 1, 2, 'sta_ok', undefined);
      expect(mockSetCachedConnectorStatus).toHaveBeenCalledWith('CS-OK', 1, {
        status: 'available',
        observedAt: '2026-06-04T00:00:00.000Z',
      });
    });
  });

  describe('POST /portal/guest/start/:stationId/:evseId - gates', () => {
    it('returns 409 MAINTENANCE_ACTIVE with the planned end during maintenance', async () => {
      setupDbResults([ONLINE_STATION]);
      vi.mocked(getActiveMaintenanceForStation).mockResolvedValue({
        plannedEndAt: new Date('2030-01-02T03:04:05.000Z'),
      } as never);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'MAINTENANCE_ACTIVE',
        plannedEndAt: '2030-01-02T03:04:05.000Z',
      });
      expect(getActiveMaintenanceForStation).toHaveBeenCalledWith('sta_000000000001');
    });

    it('returns 403 STATION_PENDING for a station awaiting approval', async () => {
      setupDbResults([{ ...ONLINE_STATION, onboardingStatus: 'pending' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: 'Station is pending approval',
        code: 'STATION_PENDING',
      });
    });

    it('returns 403 STATION_BLOCKED for a blocked station', async () => {
      setupDbResults([{ ...ONLINE_STATION, onboardingStatus: 'blocked' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('STATION_BLOCKED');
    });

    it('returns 409 STATION_UNAVAILABLE for an operator-disabled station', async () => {
      setupDbResults([{ ...ONLINE_STATION, disabledReason: 'operator' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: 'Station is unavailable',
        code: 'STATION_UNAVAILABLE',
      });
    });

    it('returns 403 CONNECTOR_RESERVED when a reservation covers the EVSE', async () => {
      setupDbResults(
        [ONLINE_STATION],
        [{ id: 'evs_000000000001' }],
        [{ status: 'reserved' }],
        [{ id: 'rsv_000000000001' }],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({
        error: 'Connector is reserved for another driver',
        code: 'CONNECTOR_RESERVED',
      });
    });

    it('returns 409 EVSE_IN_USE when a session is already active on the EVSE', async () => {
      setupDbResults(
        [ONLINE_STATION],
        [{ id: 'evs_000000000001' }],
        [{ status: 'occupied' }],
        [],
        [{ id: 'ses_000000000009' }],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/portal/guest/start/CS-001/1',
        payload: START_BODY,
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: 'Another session is already active on this connector',
        code: 'EVSE_IN_USE',
      });
      expect(mockPublish).not.toHaveBeenCalled();
    });
  });

  describe('GET /portal/guest/status/:sessionToken', () => {
    it('returns 429 RATE_LIMITED for a client over its budget', async () => {
      mockIsGuestSessionRateLimited.mockReturnValue(true);
      const response = await app.inject({ method: 'GET', url: `/portal/guest/status/${TOKEN}` });
      expect(response.statusCode).toBe(429);
      expect(response.json()).toEqual({ error: 'Too many requests', code: 'RATE_LIMITED' });
      expect(db.select).not.toHaveBeenCalled();
      // Limited per IP and session token (finding G4).
      expect(mockIsGuestSessionRateLimited).toHaveBeenCalledWith(expect.any(String), TOKEN);
    });

    it('includes the payment failure reason of a failed session', async () => {
      setupDbResults(
        [
          {
            status: 'failed',
            stationOcppId: 'CS-001',
            guestEmail: '',
            evseId: 1,
            chargingSessionId: 'ses_1',
          },
        ],
        [{ isSimulator: true }],
        // the unit (charger box) of the EVSE: none
        [],
        [
          {
            energyDeliveredWh: 0,
            currentCostCents: 0,
            finalCostCents: 0,
            taxCents: 0,
            currency: 'EUR',
            startedAt: null,
            endedAt: null,
            idleStartedAt: null,
          },
        ],
        [{ failureReason: 'Acquirer 4711 says no' }],
      );
      const response = await app.inject({ method: 'GET', url: `/portal/guest/status/${TOKEN}` });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('failed');
      expect(body.isSimulator).toBe(true);
      expect(body.currency).toBe('EUR');
      // The kind, never the text of the payment provider.
      expect(body.failureReason).toBe('other');
    });

    it('omits the failure reason when the payment record has none', async () => {
      setupDbResults(
        [
          {
            status: 'failed',
            stationOcppId: 'CS-001',
            guestEmail: '',
            evseId: 1,
            chargingSessionId: 'ses_1',
          },
        ],
        [],
        [],
        [],
        [{ failureReason: null }],
      );
      const response = await app.inject({ method: 'GET', url: `/portal/guest/status/${TOKEN}` });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.isSimulator).toBe(false);
      expect(body).not.toHaveProperty('failureReason');
      expect(body).not.toHaveProperty('energyDeliveredWh');
    });
  });

  describe.each([['power-history'], ['energy-history']])(
    'GET /portal/guest/%s/:sessionToken',
    (route) => {
      it('returns 429 RATE_LIMITED for a client over its budget', async () => {
        mockIsGuestSessionRateLimited.mockReturnValue(true);
        const response = await app.inject({
          method: 'GET',
          url: `/portal/guest/${route}/${TOKEN}`,
        });
        expect(response.statusCode).toBe(429);
        expect(response.json().code).toBe('RATE_LIMITED');
      });

      it('returns 404 SESSION_NOT_FOUND for an unknown token', async () => {
        setupDbResults([]);
        const response = await app.inject({
          method: 'GET',
          url: `/portal/guest/${route}/${TOKEN}`,
        });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
      });

      it('returns an empty series before a charging session is linked', async () => {
        setupDbResults([{ chargingSessionId: null }]);
        const response = await app.inject({
          method: 'GET',
          url: `/portal/guest/${route}/${TOKEN}`,
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ data: [] });
        expect(db.select).toHaveBeenCalledTimes(1);
      });

      it('refuses a malformed token', async () => {
        const response = await app.inject({ method: 'GET', url: `/portal/guest/${route}/nothex` });
        expect(response.statusCode).toBe(400);
        expect(db.select).not.toHaveBeenCalled();
      });
    },
  );

  it('returns the power samples of the linked session', async () => {
    setupDbResults(
      [{ chargingSessionId: 'ses_1' }],
      [
        { timestamp: '2026-01-01T10:00:00.000Z', powerW: 7000 },
        { timestamp: '2026-01-01T10:01:00.000Z', powerW: 7200 },
      ],
    );
    const response = await app.inject({
      method: 'GET',
      url: `/portal/guest/power-history/${TOKEN}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [
        { timestamp: '2026-01-01T10:00:00.000Z', powerW: 7000 },
        { timestamp: '2026-01-01T10:01:00.000Z', powerW: 7200 },
      ],
    });
  });

  it('returns the energy samples of the linked session', async () => {
    setupDbResults(
      [{ chargingSessionId: 'ses_1' }],
      [{ meterStart: 1000 }],
      [{ timestamp: '2026-01-01T10:00:00.000Z', energyWh: 250 }],
    );
    const response = await app.inject({
      method: 'GET',
      url: `/portal/guest/energy-history/${TOKEN}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: [{ timestamp: '2026-01-01T10:00:00.000Z', energyWh: 250 }],
    });
  });

  it('reads the energy samples even when the session row is gone', async () => {
    setupDbResults([{ chargingSessionId: 'ses_1' }], [], []);
    const response = await app.inject({
      method: 'GET',
      url: `/portal/guest/energy-history/${TOKEN}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ data: [] });
    expect(db.select).toHaveBeenCalledTimes(3);
  });
});
