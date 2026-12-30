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
    '$dynamic',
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

const rebill = vi.hoisted(() => ({
  authorizeCalls: [] as string[][],
  rebillSession: vi.fn(),
  getSessionRebillState: vi.fn(),
}));

const billingMove = vi.hoisted(() => ({ moveSessionsBilling: vi.fn() }));
vi.mock('../services/session-billing-recipient.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/session-billing-recipient.service.js')>()),
  moveSessionsBilling: billingMove.moveSessionsBilling,
}));

vi.mock('../services/session-rebill.service.js', async () => {
  const { AppError } = await import('@evtivity/lib');
  class SessionRebillRefusedError extends AppError {
    readonly reason: string;
    constructor(reason: string) {
      super('Session cannot be re-billed', 409, 'SESSION_REBILL_NOT_ELIGIBLE');
      this.reason = reason;
    }
  }
  return {
    rebillSession: rebill.rebillSession,
    getSessionRebillState: rebill.getSessionRebillState,
    SessionRebillRefusedError,
  };
});

const sessionEnd = vi.hoisted(() => ({
  requestSessionEnd: vi.fn(),
  writeAudit: vi.fn(),
}));

const payments = vi.hoisted(() => ({
  activePaymentProvider: vi.fn(),
}));

vi.mock('../lib/payments.js', () => ({
  activePaymentProvider: payments.activePaymentProvider,
}));

vi.mock('../lib/session-end.js', () => ({
  requestSessionEnd: sessionEnd.requestSessionEnd,
}));

vi.mock('../middleware/rbac.js', () => ({
  authorize: (...permissions: string[]) => {
    rebill.authorizeCalls.push(permissions);
    return async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    };
  },
  invalidatePermissionCache: vi.fn(),
  // The list search reads the driver email only with drivers:read.
  requestHasPermission: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('@evtivity/database', async () => ({
  evses: {},
  connectors: {},
  stationUnits: {},
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  chargingSessions: {},
  chargingStations: {},
  sites: {},
  drivers: {},
  driverTokens: {},
  transactionEvents: {},
  transactionEventTypeEnum: {
    enumValues: ['Started', 'Updated', 'Ended'] as const,
  },
  paymentRecords: {},
  paymentStatusEnum: {
    enumValues: [
      'pending',
      'pre_authorized',
      'captured',
      'partially_refunded',
      'refunded',
      'failed',
      'cancelled',
    ] as const,
  },
  meterValues: {},
  guestSessions: {},
  vehicles: {},
  sessionStatusEnum: {
    enumValues: ['active', 'completed', 'invalid', 'faulted', 'failed'] as const,
  },
  SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'] as const,
  SESSION_END_FAILED_REASON: 'EndRequestFailed',
  sessionAuditLog: {},
  sessionTariffSegments: {},
  tariffs: {},
  pricingGroups: {},
  writeAudit: sessionEnd.writeAudit,
}));

vi.mock('drizzle-orm', () => {
  const sqlTag = (..._args: unknown[]) => ({ as: vi.fn() });
  const sqlFn = Object.assign(sqlTag, { raw: vi.fn(() => ({ as: vi.fn() })) });
  return {
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    isNotNull: vi.fn(),
    inArray: vi.fn(),
    sql: sqlFn,
    desc: vi.fn(),
    count: vi.fn(),
    asc: vi.fn(),
  };
});

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
}));

import { registerAuth } from '../plugins/auth.js';
import { sessionRoutes } from '../routes/sessions.js';
import { requestHasPermission } from '../middleware/rbac.js';
import * as drizzleOrmModule from 'drizzle-orm';

const VALID_STATION_ID = 'sta_000000000001';
const VALID_SESSION_ID = 'ses_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  app.register(async (instance) => {
    sessionRoutes(instance);
  });
  await app.ready();
  return app;
}

describe('Session routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'test-id', roleId: 'test-role' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
  });

  describe('GET /v1/sessions', () => {
    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'sessionId',
        'station',
        'driver',
        'vehicle',
        'status',
        'startedAt',
        'duration',
        'energy',
        'co2Avoided',
        'cost',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/sessions?sort=${sort}&order=${order}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of [
        'sort=guestSession',
        'sort=id',
        'sort=charging_sessions.id',
        'sort=energy&order=up',
      ]) {
        const response = await app.inject({
          method: 'GET',
          url: `/sessions?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns paginated sessions with defaults', async () => {
      const sessions = [
        {
          id: VALID_SESSION_ID,
          stationId: VALID_STATION_ID,
          stationName: 'Station-01',
          siteName: 'Site A',
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          driverId: null,
          driverName: null,
          transactionId: 'txn-001',
          status: 'active',
          startedAt: '2024-06-01T10:00:00Z',
          endedAt: null,
          idleStartedAt: null,
          energyDeliveredWh: '5000',
          currentCostCents: 250,
          finalCostCents: null,
          currency: 'USD',
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-01T10:00:00Z',
        },
      ];
      setupDbResults(sessions, [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.data[0].id).toBe(VALID_SESSION_ID);
      expect(body.data[0].stationName).toBe('Station-01');
      expect(body.data[0].siteName).toBe('Site A');
      expect(body.data[0].transactionId).toBe('txn-001');
      expect(body.data[0].status).toBe('active');
    });

    it('returns the unit, EVSE number, connector number and connector type of each session', async () => {
      const sessions = [
        {
          id: VALID_SESSION_ID,
          stationId: VALID_STATION_ID,
          stationName: 'Station-01',
          siteName: 'Site A',
          evseId: 5,
          unitName: 'Box 3',
          connectorId: 1,
          connectorType: 'CCS2',
          driverId: null,
          driverName: null,
          transactionId: 'txn-001',
          status: 'active',
          startedAt: '2024-06-01T10:00:00Z',
          endedAt: null,
          idleStartedAt: null,
          energyDeliveredWh: '5000',
          currentCostCents: 250,
          finalCostCents: null,
          currency: 'USD',
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-01T10:00:00Z',
        },
      ];
      setupDbResults(sessions, [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const item = response.json().data[0];
      expect(item.evseId).toBe(5);
      expect(item.unitName).toBe('Box 3');
      expect(item.connectorId).toBe(1);
      expect(item.connectorType).toBe('CCS2');
    });

    it('never lists a session at a conformance station', async () => {
      const database = await import('@evtivity/database');
      vi.mocked(database.inOperatorStation).mockClear();
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(vi.mocked(database.inOperatorStation)).toHaveBeenCalled();
    });

    it('returns empty list when no sessions exist', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('returns total 0 when count row is missing', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('accepts page and limit query params', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?page=2&limit=5',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('applies search filter via ilike on transactionId', async () => {
      const { ilike } = drizzleOrmModule;

      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?search=txn-123',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(ilike).toHaveBeenCalled();
    });

    it('returns multiple sessions with correct pagination total', async () => {
      const sessions = [
        {
          id: 'ses_000000000002',
          stationId: VALID_STATION_ID,
          stationName: 'Station-01',
          siteName: 'Site A',
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          driverId: null,
          driverName: null,
          transactionId: 'txn-001',
          status: 'completed',
          startedAt: '2024-06-01T10:00:00Z',
          endedAt: '2024-06-01T11:00:00Z',
          idleStartedAt: null,
          energyDeliveredWh: '15000',
          currentCostCents: null,
          finalCostCents: 750,
          currency: 'USD',
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-01T10:00:00Z',
        },
        {
          id: 'ses_000000000003',
          stationId: VALID_STATION_ID,
          stationName: 'Station-02',
          siteName: null,
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          driverId: null,
          driverName: null,
          transactionId: null,
          status: 'active',
          startedAt: '2024-06-02T08:00:00Z',
          endedAt: null,
          idleStartedAt: null,
          energyDeliveredWh: null,
          currentCostCents: 100,
          finalCostCents: null,
          currency: null,
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-02T08:00:00Z',
        },
      ];
      setupDbResults(sessions, [{ count: 25 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?page=1&limit=2',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(2);
      expect(body.total).toBe(25);
      expect(body.data[0].status).toBe('completed');
      expect(body.data[1].siteName).toBeNull();
    });

    it('returns 400 for invalid page param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sessions?page=0',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for invalid limit param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sessions?limit=200',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(400);
    });

    it('handles search with no matching results', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?search=nonexistent',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('handles search combined with pagination', async () => {
      const sessions = [
        {
          id: VALID_SESSION_ID,
          stationId: VALID_STATION_ID,
          stationName: 'Station-01',
          siteName: 'Site A',
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          driverId: null,
          driverName: null,
          transactionId: 'txn-match-001',
          status: 'completed',
          startedAt: '2024-06-01T10:00:00Z',
          endedAt: '2024-06-01T11:00:00Z',
          idleStartedAt: null,
          energyDeliveredWh: '10000',
          currentCostCents: null,
          finalCostCents: 500,
          currency: 'EUR',
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-01T10:00:00Z',
        },
      ];
      setupDbResults(sessions, [{ count: 3 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?search=txn-match&page=1&limit=1',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(3);
    });

    it('accepts idling status filter', async () => {
      const { eq, isNotNull } = drizzleOrmModule;

      const sessions = [
        {
          id: VALID_SESSION_ID,
          stationId: VALID_STATION_ID,
          stationName: 'Station-01',
          siteName: 'Site A',
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          driverId: null,
          driverName: null,
          transactionId: 'txn-001',
          status: 'active',
          startedAt: '2024-06-01T10:00:00Z',
          endedAt: null,
          idleStartedAt: '2024-06-01T10:30:00Z',
          energyDeliveredWh: '5000',
          currentCostCents: 250,
          finalCostCents: null,
          currency: 'USD',
          freeVend: false,
          vehicleId: null,
          deletedVehicleName: null,
          vehicleName: null,
          vehicleIdValue: null,
          vehicleIdType: null,
          vehicleIdSource: null,
          autocharge: false,
          billingMode: null,
          billingFleetId: null,
          billingFleetName: null,
          invoiceId: null,
          invoiceStatus: null,
          rebillStatus: null,
          checkBilling: false,
          implausible: null,
          implausibleDetails: null,
          implausibleCheckedAt: null,
          rebillClaimedAt: null,
          co2AvoidedKg: null,
          electricityCostCents: null,
          createdAt: '2024-06-01T10:00:00Z',
        },
      ];
      setupDbResults(sessions, [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sessions?status=idling',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].idleStartedAt).toBe('2024-06-01T10:30:00Z');
      expect(eq).toHaveBeenCalled();
      expect(isNotNull).toHaveBeenCalled();
    });
  });

  describe('GET /v1/sessions/:id', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns session details when found', async () => {
      const session = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: 'Site A',
        connectorId: 2,
        connectorType: 'Type2',
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: 'txn-001',
        status: 'completed',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: '2024-06-01T11:00:00Z',
        idleStartedAt: null,
        energyDeliveredWh: '20000',
        currentCostCents: null,
        finalCostCents: 1000,
        currency: 'USD',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: null,
        billingFleetId: null,
        billingFleetName: null,
        invoiceId: null,
        invoiceStatus: null,
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: 'evt-1',
        stationCostCents: 1010,
        stationCostDifferenceCents: 10,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: null,
        guestEmail: null,
        guestStatus: null,
        guestPreAuthAmountCents: null,
        guestProvider: null,
        guestProviderPaymentId: null,
        guestExpiresAt: null,
        guestCreatedAt: null,
      };
      // session query, transaction events query, payment records query
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.id).toBe(VALID_SESSION_ID);
      expect(body.transactionId).toBe('txn-001');
      // The OCPP EVSE number the CSMS session page stops the session on.
      expect(body.evseId).toBe(1);
      // The connector the session charged through, for its charging point.
      expect(body.connectorId).toBe(2);
      expect(body.connectorType).toBe('Type2');
      expect(body.status).toBe('completed');
      expect(body.finalCostCents).toBe(1000);
      expect(body.stationTariffId).toBe('evt-1');
      expect(body.stationCostCents).toBe(1010);
      expect(body.stationCostDifferenceCents).toBe(10);
      expect(body.currency).toBe('USD');
      expect(body.paymentRecord).toBeNull();
      // No driver and no guest checkout.
      expect(body.noPaymentReason).toBe('anonymous');
      expect(body.rebillable).toBe(false);
      expect(body.rebillBlockedReason).toBe('status');
      expect(rebill.getSessionRebillState).not.toHaveBeenCalled();
    });

    /** A completed session row of the detail query without a payment record. */
    const detailRow = {
      id: VALID_SESSION_ID,
      stationId: VALID_STATION_ID,
      stationName: 'Station-01',
      evseId: 1,
      unitName: null,
      stationOnline: true,
      waitingCents: 0,
      siteName: 'Site A',
      connectorId: null,
      connectorType: null,
      siteId: null,
      driverId: null,
      driverName: null,
      transactionId: 'txn-001',
      status: 'completed',
      startedAt: '2024-06-01T10:00:00Z',
      endedAt: '2024-06-01T11:00:00Z',
      idleStartedAt: null,
      energyDeliveredWh: '20000',
      currentCostCents: null,
      finalCostCents: 1000,
      currency: 'USD',
      stoppedReason: null,
      reservationId: null,
      freeVend: false,
      vehicleIdValue: null,
      vehicleIdType: null,
      vehicleIdSource: null,
      autocharge: false,
      billingMode: null,
      billingFleetId: null,
      billingFleetName: null,
      invoiceId: null,
      invoiceStatus: null,
      rebillStatus: null,
      checkBilling: false,
      implausible: null,
      implausibleDetails: null,
      implausibleCheckedAt: null,
      rebillClaimedAt: null,
      stationTariffId: 'evt-1',
      stationCostCents: 1010,
      stationCostDifferenceCents: 10,
      co2AvoidedKg: null,
      electricityCostCents: null,
      metadata: null,
      tokenId: null,
      tokenIdToken: null,
      tokenType: null,
      vehicleId: null,
      deletedVehicleName: null,
      vehicleMake: null,
      vehicleModel: null,
      vehicleYear: null,
      paymentId: null,
      paymentOwedCents: 0,
      paymentStatus: null,
      paymentSource: null,
      paymentCurrency: null,
      preAuthAmountCents: null,
      capturedAmountCents: null,
      refundedAmountCents: null,
      failureReason: null,
      guestSessionToken: null,
      guestEmail: null,
      guestStatus: null,
      guestPreAuthAmountCents: null,
      guestProvider: null,
      guestProviderPaymentId: null,
      guestExpiresAt: null,
      guestCreatedAt: null,
    };

    it('says nothing about a re-bill without payments:read, in the detail and in the list', async () => {
      const billed = { rebillStatus: 'manual', rebillClaimedAt: '2024-06-02T10:00:00Z' };
      const read = async (url: string): Promise<Record<string, unknown>> =>
        (
          await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })
        ).json();
      const rows = async () => {
        setupDbResults([{ ...detailRow, ...billed }], [], []);
        const detail = await read(`/sessions/${VALID_SESSION_ID}`);
        setupDbResults(
          [
            {
              ...detailRow,
              ...billed,
              vehicleName: null,
              createdAt: '2024-06-01T10:00:00Z',
              manualBilling: true,
            },
          ],
          [{ count: 1 }],
        );
        const list = (await read('/sessions')) as { data: Record<string, unknown>[] };
        return { detail, item: list.data[0] };
      };
      const shown = await rows();
      expect(shown.detail).toMatchObject({ rebillStatus: 'manual' });
      expect(shown.detail['rebillClaimedAt']).not.toBeNull();
      expect(shown.item).toMatchObject({ rebillStatus: 'manual', manualBilling: true });

      vi.mocked(requestHasPermission).mockImplementation((_request, permission) =>
        Promise.resolve(permission !== 'payments:read'),
      );
      const hidden = await rows();
      vi.mocked(requestHasPermission).mockImplementation(() => Promise.resolve(true));
      expect(hidden.detail).toMatchObject({ rebillStatus: null, rebillClaimedAt: null });
      expect(hidden.item).toMatchObject({ rebillStatus: null, manualBilling: null });
    });

    it('explains a card session without a payment record when payments are off', async () => {
      payments.activePaymentProvider.mockResolvedValueOnce(null);
      setupDbResults([
        {
          ...detailRow,
          driverId: 'drv_000000000001',
          status: 'completed',
          finalCostCents: 359,
          currentCostCents: 359,
          currency: 'USD',
          stoppedReason: 'EVDisconnected',
          freeVend: false,
          isRoaming: false,
          billingMode: 'card',
          tokenPrepaid: false,
          paymentId: null,
          guestSessionToken: null,
        },
      ]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.paymentRecord).toBeNull();
      expect(body.noPaymentReason).toBe('payments_off');
      expect(payments.activePaymentProvider).toHaveBeenCalledOnce();
    });

    it('returns a null reason and skips the provider check when a payment record exists', async () => {
      payments.activePaymentProvider.mockClear();
      setupDbResults([
        {
          ...detailRow,
          driverId: 'drv_000000000001',
          status: 'completed',
          finalCostCents: 359,
          currentCostCents: 359,
          currency: 'USD',
          freeVend: false,
          isRoaming: false,
          tokenPrepaid: false,
          paymentId: 7,
          paymentOwedCents: 0,
          paymentStatus: 'captured',
          paymentSource: 'web_portal',
          paymentCurrency: 'USD',
          refundedAmountCents: 0,
          guestSessionToken: null,
        },
      ]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.paymentRecord.id).toBe('7');
      expect(body.noPaymentReason).toBeNull();
      expect(payments.activePaymentProvider).not.toHaveBeenCalled();
    });

    it('returns the billing stamp, billing fleet and invoice of an account session', async () => {
      const session = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: 'Site A',
        connectorId: null,
        connectorType: null,
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: 'txn-001',
        status: 'completed',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: '2024-06-01T11:00:00Z',
        idleStartedAt: null,
        energyDeliveredWh: '20000',
        currentCostCents: null,
        finalCostCents: 1000,
        currency: 'USD',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: 'account',
        billingFleetId: 'flt_000000000001',
        billingFleetName: 'Acme',
        invoiceId: 'inv_000000000001',
        invoiceStatus: 'issued',
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: null,
        stationCostCents: null,
        stationCostDifferenceCents: null,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: null,
        guestEmail: null,
        guestStatus: null,
        guestPreAuthAmountCents: null,
        guestProvider: null,
        guestProviderPaymentId: null,
        guestExpiresAt: null,
        guestCreatedAt: null,
      };
      // session query, transaction events query, payment records query
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        billingMode: 'account',
        billingFleetId: 'flt_000000000001',
        billingFleetName: 'Acme',
        invoiceId: 'inv_000000000001',
        invoiceStatus: 'issued',
      });
    });

    it('reports whether a session the CSMS gave up ending can be re-billed now', async () => {
      const session: Record<string, unknown> = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: 'Site A',
        connectorId: null,
        connectorType: null,
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: 'txn-001',
        status: 'completed',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: '2024-06-01T11:00:00Z',
        idleStartedAt: null,
        energyDeliveredWh: '20000',
        currentCostCents: null,
        finalCostCents: 1000,
        currency: 'USD',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: null,
        billingFleetId: null,
        billingFleetName: null,
        invoiceId: null,
        invoiceStatus: null,
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: null,
        stationCostCents: null,
        stationCostDifferenceCents: null,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: null,
        guestEmail: null,
        guestStatus: null,
        guestPreAuthAmountCents: null,
        guestProvider: null,
        guestProviderPaymentId: null,
        guestExpiresAt: null,
        guestCreatedAt: null,
      };
      Object.assign(session, {
        status: 'faulted',
        stoppedReason: 'EndRequestFailed',
        rebillStatus: 'in_progress',
        rebillClaimedAt: '2026-10-01T10:00:00.000Z',
      });
      rebill.getSessionRebillState.mockResolvedValueOnce({
        rebillable: true,
        blockedReason: null,
        preview: { amountCents: 720, passesLimit: true },
      });
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(rebill.getSessionRebillState).toHaveBeenCalledWith(VALID_SESSION_ID, {
        withPreview: true,
      });
      expect(body.rebillable).toBe(true);
      expect([body.rebillAmountCents, body.rebillPassesLimit]).toEqual([720, true]);
      expect(body.rebillBlockedReason).toBeNull();
      expect(body.rebillClaimedAt).toBe('2026-10-01T10:00:00.000Z');
    });

    it('returns the pending operation and refund ledger of the payment', async () => {
      const session: Record<string, unknown> = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: 'Site A',
        connectorId: null,
        connectorType: null,
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: 'txn-001',
        status: 'completed',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: '2024-06-01T11:00:00Z',
        idleStartedAt: null,
        energyDeliveredWh: '20000',
        currentCostCents: null,
        finalCostCents: 1000,
        currency: 'USD',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: null,
        billingFleetId: null,
        billingFleetName: null,
        invoiceId: null,
        invoiceStatus: null,
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: null,
        stationCostCents: null,
        stationCostDifferenceCents: null,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: null,
        guestEmail: null,
        guestStatus: null,
        guestPreAuthAmountCents: null,
        guestProvider: null,
        guestProviderPaymentId: null,
        guestExpiresAt: null,
        guestCreatedAt: null,
      };
      Object.assign(session, {
        paymentId: 'pr_1',
        paymentOwedCents: 0,
        paymentStatus: 'captured',
        paymentSource: 'card_on_file',
        paymentCurrency: 'USD',
        preAuthAmountCents: 5000,
        capturedAmountCents: 3000,
        refundedAmountCents: 0,
        pendingOperation: 'capture',
        providerRefunds: [
          {
            refundId: 'REF_1',
            paymentId: 'PSP_1',
            amountCents: 500,
            state: 'pending',
            requestedAt: '2026-10-01T10:00:00.000Z',
          },
        ],
      });
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.paymentRecord.pendingOperation).toBe('capture');
      expect(body.paymentRecord.providerRefunds).toEqual([
        expect.objectContaining({ refundId: 'REF_1', state: 'pending', amountCents: 500 }),
      ]);
    });

    it('returns 404 when session not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(404);
      const body = response.json();
      expect(body.error).toBe('Session not found');
      expect(body.code).toBe('SESSION_NOT_FOUND');
    });

    it('returns 400 for invalid id param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sessions/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns session with null optional fields', async () => {
      const session = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: null,
        connectorId: null,
        connectorType: null,
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: null,
        status: 'active',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: null,
        idleStartedAt: null,
        energyDeliveredWh: null,
        currentCostCents: null,
        finalCostCents: null,
        currency: 'EUR',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: null,
        billingFleetId: null,
        billingFleetName: null,
        invoiceId: null,
        invoiceStatus: null,
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: null,
        stationCostCents: null,
        stationCostDifferenceCents: null,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: null,
        guestEmail: null,
        guestStatus: null,
        guestPreAuthAmountCents: null,
        guestProvider: null,
        guestProviderPaymentId: null,
        guestExpiresAt: null,
        guestCreatedAt: null,
      };
      // session query, transaction events query, payment records query
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.id).toBe(VALID_SESSION_ID);
      expect(body.transactionId).toBeNull();
      expect(body.endedAt).toBeNull();
      expect(body.energyDeliveredWh).toBeNull();
      expect(body.currentCostCents).toBeNull();
      expect(body.finalCostCents).toBeNull();
      expect(body.currency).toBe('EUR');
      expect(body.paymentRecord).toBeNull();
    });
    it('returns the guest provider fields next to the deprecated Stripe field', async () => {
      const session = {
        id: VALID_SESSION_ID,
        stationId: VALID_STATION_ID,
        stationName: 'Station-01',
        evseId: 1,
        unitName: null,
        stationOnline: true,
        waitingCents: 0,
        siteName: null,
        connectorId: null,
        connectorType: null,
        siteId: null,
        driverId: null,
        driverName: null,
        transactionId: 'txn-guest',
        status: 'completed',
        startedAt: '2024-06-01T10:00:00Z',
        endedAt: '2024-06-01T11:00:00Z',
        idleStartedAt: null,
        energyDeliveredWh: '10000',
        currentCostCents: null,
        finalCostCents: 800,
        currency: 'USD',
        stoppedReason: null,
        reservationId: null,
        freeVend: false,
        vehicleIdValue: null,
        vehicleIdType: null,
        vehicleIdSource: null,
        autocharge: false,
        billingMode: null,
        billingFleetId: null,
        billingFleetName: null,
        invoiceId: null,
        invoiceStatus: null,
        rebillStatus: null,
        checkBilling: false,
        implausible: null,
        implausibleDetails: null,
        implausibleCheckedAt: null,
        rebillClaimedAt: null,
        stationTariffId: null,
        stationCostCents: null,
        stationCostDifferenceCents: null,
        co2AvoidedKg: null,
        electricityCostCents: null,
        metadata: null,
        tokenId: null,
        tokenIdToken: null,
        tokenType: null,
        vehicleId: null,
        deletedVehicleName: null,
        vehicleMake: null,
        vehicleModel: null,
        vehicleYear: null,
        paymentId: null,
        paymentOwedCents: 0,
        paymentStatus: null,
        paymentSource: null,
        paymentCurrency: null,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        refundedAmountCents: null,
        failureReason: null,
        guestSessionToken: 'tok_guest',
        guestEmail: 'guest@example.com',
        guestStatus: 'completed',
        guestPreAuthAmountCents: 2000,
        guestProvider: 'stripe',
        guestProviderPaymentId: 'pi_guest',
        guestExpiresAt: '2024-06-02T10:00:00Z',
        guestCreatedAt: '2024-06-01T09:55:00Z',
      };
      setupDbResults([session], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().guestSession).toMatchObject({
        sessionToken: 'tok_guest',
        provider: 'stripe',
        providerPaymentId: 'pi_guest',
      });
      expect(response.json().guestSession).not.toHaveProperty('stripePaymentIntentId');
    });
  });

  describe('GET /v1/sessions/:id/meter-values', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}/meter-values`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 for unknown session', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}/meter-values`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(404);
      const body = response.json();
      expect(body.code).toBe('SESSION_NOT_FOUND');
    });

    it('returns paginated meter values with correct shape', async () => {
      const meterValue = {
        id: 1,
        timestamp: '2024-06-01T10:05:00Z',
        measurand: 'Energy.Active.Import.Register',
        value: '5000',
        unit: 'Wh',
        phase: null,
        location: 'Outlet',
        context: 'Sample.Periodic',
        source: 'MeterValues',
      };
      // session lookup, meter values data, meter values count
      setupDbResults([{ id: VALID_SESSION_ID }], [meterValue], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}/meter-values`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.data[0].measurand).toBe('Energy.Active.Import.Register');
      expect(body.data[0].value).toBe('5000');
      expect(body.data[0].source).toBe('MeterValues');
    });

    it('accepts measurand filter', async () => {
      const { eq } = drizzleOrmModule;

      setupDbResults([{ id: VALID_SESSION_ID }], [], [{ count: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/sessions/${VALID_SESSION_ID}/meter-values?measurand=Voltage`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
      // eq should be called for both session_id filter and measurand filter
      expect(eq).toHaveBeenCalled();
    });
  });

  describe('POST /v1/sessions/:id/end', () => {
    beforeEach(() => {
      sessionEnd.requestSessionEnd.mockReset();
      sessionEnd.requestSessionEnd.mockResolvedValue(true);
      sessionEnd.writeAudit.mockReset();
      sessionEnd.writeAudit.mockResolvedValue(undefined);
    });

    const end = () =>
      app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/end`,
        headers: { authorization: `Bearer ${token}` },
      });

    it('requires sessions:write', () => {
      expect(rebill.authorizeCalls).toContainEqual(['sessions:write']);
    });

    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/end`,
      });
      expect(response.statusCode).toBe(401);
      expect(sessionEnd.requestSessionEnd).not.toHaveBeenCalled();
    });

    it('ends an active session of an offline station without the station, and audits it', async () => {
      setupDbResults([
        {
          siteId: 'sit_000000000001',
          status: 'active',
          transactionId: 'tx-1',
          stationOnline: false,
        },
      ]);
      const response = await end();
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ sessionId: VALID_SESSION_ID, transactionId: 'tx-1' });
      expect(sessionEnd.requestSessionEnd).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        'OperatorEnded',
        expect.anything(),
      );
      expect(sessionEnd.writeAudit).toHaveBeenCalledTimes(1);
      expect(sessionEnd.writeAudit.mock.calls[0]?.[1]).toMatchObject({
        entityId: VALID_SESSION_ID,
        action: 'stopped_by_csms',
        actor: 'operator',
        actorUserId: 'test-id',
        facts: { action: 'EndSession', endRequestReason: 'OperatorEnded', stationOnline: false },
      });
    });

    it('answers 404 for an unknown session', async () => {
      setupDbResults([]);
      const response = await end();
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
      expect(sessionEnd.requestSessionEnd).not.toHaveBeenCalled();
    });

    it("answers 404 for another site's session", async () => {
      const { getUserSiteIds } = await import('../lib/site-access.js');
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['sit_000000000002']);
      setupDbResults([
        {
          siteId: 'sit_000000000001',
          status: 'active',
          transactionId: 'tx-1',
          stationOnline: false,
        },
      ]);
      const response = await end();
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
      expect(sessionEnd.requestSessionEnd).not.toHaveBeenCalled();
    });

    it('answers 409 SESSION_NOT_ACTIVE for an ended session', async () => {
      setupDbResults([
        {
          siteId: 'sit_000000000001',
          status: 'completed',
          transactionId: 'tx-1',
          stationOnline: false,
        },
      ]);
      const response = await end();
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SESSION_NOT_ACTIVE');
      expect(sessionEnd.requestSessionEnd).not.toHaveBeenCalled();
      expect(sessionEnd.writeAudit).not.toHaveBeenCalled();
    });

    it('answers 409 STATION_ONLINE when the station is connected', async () => {
      setupDbResults([
        {
          siteId: 'sit_000000000001',
          status: 'active',
          transactionId: 'tx-1',
          stationOnline: true,
        },
      ]);
      const response = await end();
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('STATION_ONLINE');
      expect(sessionEnd.requestSessionEnd).not.toHaveBeenCalled();
    });

    it('answers 409 SESSION_NOT_ACTIVE without an audit when the session ended meanwhile', async () => {
      sessionEnd.requestSessionEnd.mockResolvedValueOnce(false);
      setupDbResults([
        {
          siteId: 'sit_000000000001',
          status: 'active',
          transactionId: 'tx-1',
          stationOnline: false,
        },
      ]);
      const response = await end();
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SESSION_NOT_ACTIVE');
      expect(sessionEnd.writeAudit).not.toHaveBeenCalled();
    });
  });

  describe('POST /v1/sessions/:id/rebill', () => {
    const result = {
      sessionId: VALID_SESSION_ID,
      rebillStatus: 'billed',
      result: 'charged',
      manualReason: null,
      finalCostCents: 1190,
      currency: 'EUR',
      endedAt: new Date('2026-06-04T01:00:00Z'),
      paymentRecordId: 9,
      failureReason: null,
    };

    beforeEach(() => {
      rebill.rebillSession.mockReset();
    });

    it('requires both sessions:write and payments:write', () => {
      expect(rebill.authorizeCalls).toContainEqual(['sessions:write', 'payments:write']);
    });

    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/rebill`,
      });
      expect(response.statusCode).toBe(401);
      expect(rebill.rebillSession).not.toHaveBeenCalled();
    });

    it('bills the session through the service with the actor and site scope', async () => {
      rebill.rebillSession.mockResolvedValueOnce(result);
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/rebill`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ...result, endedAt: '2026-06-04T01:00:00.000Z' });
      expect(rebill.rebillSession).toHaveBeenCalledWith(
        VALID_SESSION_ID,
        expect.objectContaining({
          siteIds: null,
          actor: expect.objectContaining({ actor: 'operator', actorUserId: 'test-id' }) as unknown,
        }),
      );
    });

    it('answers 409 with the refusal reason', async () => {
      const { SessionRebillRefusedError } = await import('../services/session-rebill.service.js');
      rebill.rebillSession.mockRejectedValueOnce(new SessionRebillRefusedError('paid'));
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/rebill`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: 'Session cannot be re-billed',
        code: 'SESSION_REBILL_NOT_ELIGIBLE',
        details: { reason: 'paid' },
      });
    });

    it('answers 400 when the payment provider cannot be reached', async () => {
      const { PaymentProviderUnavailableError } = await import('@evtivity/payments');
      rebill.rebillSession.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${VALID_SESSION_ID}/rebill`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'PAYMENT_PROVIDER_CONNECTION_FAILED' });
    });

    it('rejects an invalid session id', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sessions/not-a-session/rebill',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
      expect(rebill.rebillSession).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /v1/sessions/:id/billing-recipient', () => {
    function patch(body: Record<string, unknown>) {
      return app.inject({
        method: 'PATCH',
        url: `/sessions/${VALID_SESSION_ID}/billing-recipient`,
        headers: { authorization: `Bearer ${token}` },
        payload: body,
      });
    }

    beforeEach(() => {
      billingMove.moveSessionsBilling.mockReset();
    });

    it('moves the session to the member invoice', async () => {
      billingMove.moveSessionsBilling.mockResolvedValueOnce([
        {
          sessionId: VALID_SESSION_ID,
          outcome: 'moved',
          driverId: 'd',
          fleetId: 'f',
          from: 'fleet',
        },
      ]);
      const response = await patch({ recipient: 'member' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        sessionId: VALID_SESSION_ID,
        recipient: 'member',
        memberBilled: true,
        moved: true,
      });
      expect(billingMove.moveSessionsBilling).toHaveBeenCalledWith(
        [VALID_SESSION_ID],
        'member',
        expect.objectContaining({ actor: expect.anything() }),
      );
    });

    it('answers moved false for a session already billed to the recipient', async () => {
      billingMove.moveSessionsBilling.mockResolvedValueOnce([
        {
          sessionId: VALID_SESSION_ID,
          outcome: 'unchanged',
          driverId: 'd',
          fleetId: 'f',
          from: 'fleet',
        },
      ]);
      const response = await patch({ recipient: 'fleet' });
      expect(response.json()).toMatchObject({ moved: false, memberBilled: false });
    });

    it.each([
      ['invoiced', 409, 'SESSION_ALREADY_INVOICED'],
      ['not_member', 409, 'DRIVER_NOT_FLEET_MEMBER'],
      ['billing_off', 409, 'FLEET_ACCOUNT_BILLING_OFF'],
      ['not_on_account', 409, 'SESSION_NOT_ON_ACCOUNT'],
      ['not_found', 404, 'SESSION_NOT_FOUND'],
    ])('refuses a %s session with %i %s', async (outcome, status, code) => {
      billingMove.moveSessionsBilling.mockResolvedValueOnce([
        { sessionId: VALID_SESSION_ID, outcome, driverId: null, fleetId: null, from: null },
      ]);
      const response = await patch({ recipient: 'member' });
      expect(response.statusCode).toBe(status);
      expect(response.json().code).toBe(code);
    });

    it('answers 404 to a site-restricted user and 400 to an unknown recipient', async () => {
      const { getUserSiteIds } = await import('../lib/site-access.js');
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['sit_1']);
      expect((await patch({ recipient: 'member' })).statusCode).toBe(404);
      expect((await patch({ recipient: 'driver' })).statusCode).toBe(400);
      expect(billingMove.moveSessionsBilling).not.toHaveBeenCalled();
    });
  });
});

describe('GET /v1/sessions/:id stays closed to fleet users', () => {
  it('does not open the session detail to fleet users (the route gate answers 404)', () => {
    const opened: string[] = [];
    const probe = Fastify();
    probe.addHook('onRoute', (route) => {
      const config = route.config as { fleetScope?: boolean } | undefined;
      if (config?.fleetScope === true) opened.push(`${String(route.method)} ${route.url}`);
    });
    sessionRoutes(probe);
    // The detail carries the RFID value, the PnC contract, the plate and the
    // payment record: fleet users read GET /v1/fleets/:id/sessions/:sessionId.
    expect(opened).toEqual([]);
  });
});
