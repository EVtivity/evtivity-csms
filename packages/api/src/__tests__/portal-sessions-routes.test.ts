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

vi.mock('../lib/session-limit.js', () => ({ sessionLimitReached: vi.fn(async () => null) }));

const fleetSwitch = vi.hoisted(() => ({ on: true }));

vi.mock('@evtivity/database', async () => ({
  standingPaymentSql: (alias: string) => `STANDING(${alias})`,
  // Takes its turn in the queued results, like the query it stands for.
  latestSessionPowerW: () =>
    (makeChain() as unknown as Promise<{ value: string; unit?: string }[]>).then(([row]) =>
      row == null ? null : Number(row.value) * (row.unit === 'kW' ? 1000 : 1),
    ),
  sessionPowerReadings: async () => (await makeChain()) as unknown,
  isFleetEnabled: async () => fleetSwitch.on,
  evses: {},
  connectors: {},
  stationUnits: {},
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  ACCOUNT_INVOICE_RECIPIENTS: ['fleet', 'member'],
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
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
  sessionTariffSegments: {},
  chargingSessions: {},
  chargingStations: {},
  sites: {},
  paymentRecords: {},
  meterValues: {},
  drivers: {},
  driverTokens: {},
  vehicles: {},
  vehicleEfficiencyLookup: {},
}));

vi.mock('drizzle-orm', () => {
  const sqlTag = (...args: unknown[]) => ({ __brand: 'SQL', args });
  return {
    isNull: vi.fn(),
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    sql: Object.assign(sqlTag, { raw: vi.fn() }),
    desc: vi.fn(),
    count: vi.fn(),
    asc: vi.fn(),
  };
});

import { registerAuth } from '../plugins/auth.js';
import { portalSessionRoutes } from '../routes/portal/sessions.js';

const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';
const DRIVER_ID = 'drv_000000000001';
const VALID_SESSION_ID = 'ses_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(portalSessionRoutes);
  await app.ready();
  return app;
}

describe('Portal sessions routes - handler logic', () => {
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
  });

  describe('GET /v1/portal/sessions', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 403 with operator token', async () => {
      const operatorToken = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(403);
    });

    it('returns paginated sessions for authenticated driver', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'completed',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T01:00:00Z',
            energyDeliveredWh: 10000,
            finalCostCents: 500,
            taxCents: 80,
            currency: 'USD',
            stationName: 'CS-001',
            siteName: 'Site A',
            evseId: 5,
            unitName: 'Box 3',
            connectorId: 1,
            connectorType: 'CCS2',
            siteAddress: '123 Main St',
            siteCity: 'Austin',
            siteState: 'TX',
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            payment: null,
            stoppedReason: null,
            reservationId: null,
            autocharge: false,
          },
        ],
        [{ count: 1 }],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions?page=1&limit=10',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.data[0].id).toBe(VALID_SESSION_ID);
      expect(body.data[0].status).toBe('completed');
      expect(body.data[0].taxCents).toBe(80);
      // The charging point the driver sees: unit, EVSE number and connector.
      expect(body.data[0].unitName).toBe('Box 3');
      expect(body.data[0].evseId).toBe(5);
      expect(body.data[0].connectorId).toBe(1);
      expect(body.data[0].connectorType).toBe('CCS2');
    });

    it('returns the account billing state of a session billed to a fleet', async () => {
      const base = {
        transactionId: 'tx-1',
        status: 'completed',
        startedAt: '2024-01-01T00:00:00Z',
        endedAt: '2024-01-01T01:00:00Z',
        energyDeliveredWh: 10000,
        finalCostCents: 500,
        taxCents: null,
        currency: 'EUR',
        stationName: 'CS-001',
        siteName: null,
        evseId: null,
        unitName: null,
        connectorId: null,
        connectorType: null,
        siteAddress: null,
        siteCity: null,
        siteState: null,
        co2AvoidedKg: null,
        currentPrice: null,
        pausedBy: null,
        payment: null,
        stoppedReason: null,
        reservationId: null,
        autocharge: false,
      };
      setupDbResults(
        [
          {
            ...base,
            id: 'ses_a',
            billingMode: 'account',
            billingFleetName: 'Acme',
            billingInvoiceStatus: 'issued',
            billingHasPaymentRecord: false,
          },
          {
            ...base,
            id: 'ses_b',
            billingMode: 'account',
            billingFleetName: 'Acme',
            billingInvoiceStatus: null,
            billingHasPaymentRecord: true,
          },
          {
            ...base,
            id: 'ses_c',
            billingMode: 'card',
            billingFleetName: null,
            billingInvoiceStatus: null,
            billingHasPaymentRecord: true,
          },
        ],
        [{ count: 3 }],
      );
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const [a, b, c] = response.json().data;
      expect(a.accountBilling).toEqual({
        state: 'invoiced',
        fleetName: 'Acme',
        invoicedTo: 'fleet',
        invoiceId: null,
        invoiceNumber: null,
      });
      // A payment record means the session was paid by card (an operator hold).
      expect(b.accountBilling).toBeNull();
      expect(c.accountBilling).toBeNull();
      // The fleet invoice is the fleet's document: no invoice field reaches the driver.
      expect(a).not.toHaveProperty('billingInvoiceStatus');
      expect(a).not.toHaveProperty('invoiceId');
    });

    it('names no fleet on a session billed to a fleet while Fleets is off', async () => {
      fleetSwitch.on = false;
      try {
        setupDbResults(
          [
            {
              transactionId: 'tx-1',
              status: 'completed',
              startedAt: '2024-01-01T00:00:00Z',
              endedAt: '2024-01-01T01:00:00Z',
              energyDeliveredWh: 10000,
              finalCostCents: 500,
              taxCents: null,
              currency: 'EUR',
              stationName: 'CS-001',
              siteName: null,
              evseId: null,
              unitName: null,
              connectorId: null,
              connectorType: null,
              siteAddress: null,
              siteCity: null,
              siteState: null,
              co2AvoidedKg: null,
              currentPrice: null,
              pausedBy: null,
              payment: null,
              stoppedReason: null,
              reservationId: null,
              autocharge: false,
              id: 'ses_a',
              billingMode: 'account',
              billingFleetName: 'Acme',
              billingInvoiceStatus: 'issued',
              billingHasPaymentRecord: false,
            },
          ],
          [{ count: 1 }],
        );
        const response = await app.inject({
          method: 'GET',
          url: '/portal/sessions',
          headers: { authorization: `Bearer ${driverToken}` },
        });
        expect(response.statusCode).toBe(200);
        const [a] = response.json().data;
        expect(a.accountBilling).toMatchObject({
          state: 'invoiced',
          fleetName: null,
          invoicedTo: 'fleet',
        });
        expect(response.body).not.toContain('Acme');
      } finally {
        fleetSwitch.on = true;
      }
    });

    it('returns empty data with zero total when no sessions', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('never lists a session at a conformance station', async () => {
      const database = await import('@evtivity/database');
      vi.mocked(database.inOperatorStation).mockClear();
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(vi.mocked(database.inOperatorStation)).toHaveBeenCalled();
    });

    it('uses default pagination when no query params', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
    });

    it('returns 400 for a month outside 01-12', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions?month=2024-13',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 with invalid page parameter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions?page=0',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 with invalid limit parameter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions?limit=999',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('GET /v1/portal/sessions/:id', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when session not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('returns 404 when the session belongs to another driver (filtered by the query)', async () => {
      // The driver id is part of the WHERE: another driver's session reads as
      // no row, so its existence is not revealed.
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SESSION_NOT_FOUND');
    });

    it('returns session detail with payment when session belongs to driver', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'completed',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T01:00:00Z',
            energyDeliveredWh: 10000,
            currentCostCents: null,
            finalCostCents: 500,
            // The split stored with the final cost (as read back from jsonb).
            costBreakdown: {
              basis: 'net',
              netCents: 420,
              taxCents: 80,
              grossCents: 500,
              taxLines: [{ taxRate: 0.19, netCents: 420, taxCents: 80 }],
              components: null,
            },
            currency: 'USD',
            meterStart: 0,
            meterStop: 10000,
            stoppedReason: 'EVDisconnected',
            stationName: 'CS-001',
            siteName: 'Site A',
            evseId: null,
            unitName: null,
            connectorId: null,
            connectorType: null,
            siteAddress: '123 Main St',
            siteCity: 'Austin',
            siteState: 'TX',
            driverId: DRIVER_ID,
            updatedAt: '2024-01-01T01:00:00Z',
            idleStartedAt: null,
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            reservationId: null,
            autocharge: false,
          },
        ],
        [
          {
            id: 1,
            status: 'captured',
            paymentSource: 'stripe',
            currency: 'USD',
            preAuthAmountCents: 5000,
            capturedAmountCents: null,
            refundedAmountCents: 0,
            failureReason: null,
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.id).toBe(VALID_SESSION_ID);
      expect(body.status).toBe('completed');
      expect(body.netCents).toBe(420);
      expect(body.taxCents).toBe(80);
      expect(body.taxRate).toBe('0.19');
      // The stored breakdown is not part of the response.
      expect(body).not.toHaveProperty('costBreakdown');
      expect(body.payment).toBeDefined();
      expect(body.payment.status).toBe('captured');
    });

    it('says that nothing was captured of a payment that failed', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'completed',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T01:00:00Z',
            energyDeliveredWh: 10000,
            currentCostCents: null,
            finalCostCents: 500,
            // The split stored with the final cost (as read back from jsonb).
            costBreakdown: {
              basis: 'net',
              netCents: 420,
              taxCents: 80,
              grossCents: 500,
              taxLines: [{ taxRate: 0.19, netCents: 420, taxCents: 80 }],
              components: null,
            },
            currency: 'USD',
            meterStart: 0,
            meterStop: 10000,
            stoppedReason: 'EVDisconnected',
            stationName: 'CS-001',
            siteName: 'Site A',
            evseId: null,
            unitName: null,
            connectorId: null,
            connectorType: null,
            siteAddress: '123 Main St',
            siteCity: 'Austin',
            siteState: 'TX',
            driverId: DRIVER_ID,
            updatedAt: '2024-01-01T01:00:00Z',
            idleStartedAt: null,
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            reservationId: null,
            autocharge: false,
          },
        ],
        [
          {
            id: 1,
            status: 'failed',
            paymentSource: 'stripe',
            currency: 'USD',
            preAuthAmountCents: 5000,
            // The record keeps the amount that failed.
            capturedAmountCents: 500,
            refundedAmountCents: 0,
            failureReason: 'Top-up declined: Acquirer 4711 says no; shortfall 400c',
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.payment).toMatchObject({
        status: 'failed',
        capturedAmountCents: 0,
        // The kind, never the text of the payment provider.
        failureReason: 'other',
      });
    });

    it('returns no tax split when the cost contains no tax or the split is not known', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'active',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: null,
            energyDeliveredWh: 10000,
            currentCostCents: 350,
            finalCostCents: null,
            // A breakdown stored for another amount is not used.
            costBreakdown: {
              basis: 'net',
              netCents: 252,
              taxCents: 48,
              grossCents: 300,
              taxLines: [{ taxRate: 0.19, netCents: 252, taxCents: 48 }],
              components: null,
            },
            currency: 'USD',
            meterStart: 0,
            meterStop: null,
            stoppedReason: null,
            stationName: 'CS-001',
            siteName: null,
            evseId: null,
            unitName: null,
            connectorId: null,
            connectorType: null,
            siteAddress: null,
            siteCity: null,
            siteState: null,
            driverId: DRIVER_ID,
            updatedAt: '2024-01-01T01:00:00Z',
            idleStartedAt: null,
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            reservationId: null,
            autocharge: false,
          },
        ],
        [],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.netCents).toBeNull();
      expect(body.taxCents).toBeNull();
      expect(body.taxRate).toBeNull();
    });

    it('returns session detail with null payment when no payment record', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'completed',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T01:00:00Z',
            energyDeliveredWh: 10000,
            currentCostCents: null,
            finalCostCents: 0,
            currency: 'USD',
            meterStart: 0,
            meterStop: 10000,
            stoppedReason: null,
            stationName: 'CS-001',
            siteName: null,
            evseId: null,
            unitName: null,
            connectorId: null,
            connectorType: null,
            siteAddress: null,
            siteCity: null,
            siteState: null,
            driverId: DRIVER_ID,
            updatedAt: '2024-01-01T01:00:00Z',
            idleStartedAt: null,
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            reservationId: null,
            autocharge: false,
          },
        ],
        [],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.id).toBe(VALID_SESSION_ID);
      expect(body.payment).toBeNull();
    });

    it('returns the paid account billing of a session on a paid fleet invoice', async () => {
      setupDbResults(
        [
          {
            id: VALID_SESSION_ID,
            transactionId: 'tx-1',
            status: 'completed',
            startedAt: '2024-01-01T00:00:00Z',
            endedAt: '2024-01-01T01:00:00Z',
            energyDeliveredWh: 10000,
            currentCostCents: null,
            finalCostCents: 900,
            currency: 'EUR',
            meterStart: 0,
            meterStop: 10000,
            stoppedReason: null,
            stationName: 'CS-001',
            siteName: null,
            evseId: null,
            unitName: null,
            connectorId: null,
            connectorType: null,
            siteAddress: null,
            siteCity: null,
            siteState: null,
            driverId: DRIVER_ID,
            updatedAt: '2024-01-01T01:00:00Z',
            idleStartedAt: null,
            co2AvoidedKg: null,
            currentPrice: null,
            pausedBy: null,
            reservationId: null,
            autocharge: false,
            billingMode: 'account',
            billingFleetName: 'Acme',
            billingInvoiceStatus: 'paid',
            billingHasPaymentRecord: false,
          },
        ],
        [],
        [],
      );
      const response = await app.inject({
        method: 'GET',
        url: `/portal/sessions/${VALID_SESSION_ID}`,
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.accountBilling).toEqual({
        state: 'paid',
        fleetName: 'Acme',
        invoicedTo: 'fleet',
        invoiceId: null,
        invoiceNumber: null,
      });
      expect(body).not.toHaveProperty('billingMode');
      expect(body).not.toHaveProperty('billingInvoiceStatus');
    });

    it('returns 400 with invalid id parameter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/portal/sessions/not-a-nanoid',
        headers: { authorization: `Bearer ${driverToken}` },
      });
      expect(response.statusCode).toBe(400);
    });
  });
});
