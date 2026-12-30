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

const { mockResolveAccountBilling, mockResolveDriverPricingSource, mockGetDriverDefaults } =
  vi.hoisted(() => ({
    mockGetDriverDefaults: vi.fn(() =>
      Promise.resolve({ timezone: 'Europe/Berlin', distanceUnit: 'km', language: 'de' }),
    ),
    mockResolveAccountBilling: vi.fn(() => Promise.resolve(null)),
    mockResolveDriverPricingSource: vi.fn(() => Promise.resolve(null)),
  }));

vi.mock('../services/mfa-factor.service.js', () => ({
  mfaFactorCounts: () => Promise.resolve({ recoveryCodesRemaining: 0, passkeyCount: 0 }),
  deleteRecoveryCodes: vi.fn(),
  deleteWebauthnCredentials: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  evses: {},
  connectors: {},
  stationUnits: {},
  ACCOUNT_INVOICE_RECIPIENTS: ['fleet', 'member'],
  SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
  resolveAccountBilling: mockResolveAccountBilling,
  resolveDriverPricingSource: mockResolveDriverPricingSource,
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getDriverDefaults: mockGetDriverDefaults,
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    // The transaction runs on the db mocks, so lastWrite sees writes made inside it.
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const { db } = await import('@evtivity/database');
      return fn(db);
    }),
  },
  client: {},
  drivers: {},
  driverTokens: {},
  fleets: {},
  fleetDrivers: {},
  vehicles: {},
  vehicleDepartures: {},
  vehicleDepartureSchedules: {},
  // Read by the list sort definitions the routes import.
  chargingStations: {},
  chargingSessions: {},
  reservations: {},
  users: {},
  tokenAuditLog: {},
  stationLocalAuthEntries: {},
  stationLocalAuthVersions: {},
  writeAudit: vi.fn().mockResolvedValue(undefined),
  siteAuditLog: {},
  stationAuditLog: {},
  driverAuditLog: {},
  fleetAuditLog: {},
  userAuditLog: {},
  vehicleAuditLog: {},
  supportCaseAuditLog: {},
  ocpiPartnerAuditLog: {},
  certificateAuditLog: {},
  roleAuditLog: {},
  apiKeyAuditLog: {},
  settingAuditLog: {},
  smartChargingTemplateAuditLog: {},
  configTemplateAuditLog: {},
  firmwareCampaignAuditLog: {},
  stationImageAuditLog: {},
  localAuthListAuditLog: {},
}));

// Vehicle writes go through the vehicle service (vehicle-service-mapping is
// checked here; the service itself runs against the database in
// __integration__/118-autocharge-vehicles).
const vehicleServiceMock = vi.hoisted(() => ({
  createVehicle: vi.fn(),
  updateVehicle: vi.fn(),
  deleteVehicle: vi.fn(),
  setVehicleBlocked: vi.fn(),
}));
vi.mock('../services/vehicle.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/vehicle.service.js')>()),
  ...vehicleServiceMock,
}));
vi.mock('../lib/vehicle-response.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/vehicle-response.js')>()),
  vehicleLastSeen: vi.fn(() => Promise.resolve(new Map())),
}));

vi.mock('@evtivity/services/invoice-template.service', () => ({
  assertAssignableTemplate: vi.fn(() => Promise.resolve()),
}));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  ne: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  // `sql.raw` builds the sort direction of a sorted list.
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  inArray: vi.fn(),
  notInArray: vi.fn(),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await (async () => {
    const actual = await importOriginal<typeof import('@evtivity/lib')>();
    return {
      ActorValue: actual.ActorValue,
      UI_LANGUAGES: actual.UI_LANGUAGES,
      DISTANCE_UNITS: actual.DISTANCE_UNITS,
      isValidTimezone: actual.isValidTimezone,
      newDriverPreferences: actual.newDriverPreferences,
    };
  })()),
  AppError: class AppError extends Error {
    constructor(
      message: string,
      public readonly statusCode: number,
      public readonly code: string,
    ) {
      super(message);
    }
  },
  dispatchDriverNotification: vi.fn().mockResolvedValue(undefined),
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
    close: vi.fn().mockResolvedValue(undefined),
  })),
  setPubSub: vi.fn(),
}));

const fleetCardsPerm = vi.hoisted(() => ({ granted: true }));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: (_request: unknown, permission: string) =>
    Promise.resolve(permission !== 'fleetCards:write' || fleetCardsPerm.granted),
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
  invalidatePermissionCache: vi.fn(),
}));

const { getPortalAccessMock, inviteDriverToPortalMock } = vi.hoisted(() => ({
  getPortalAccessMock: vi.fn(),
  inviteDriverToPortalMock: vi.fn(),
}));

vi.mock('../services/driver-portal-access.service.js', () => ({
  getPortalAccess: getPortalAccessMock,
  inviteDriverToPortal: inviteDriverToPortalMock,
}));

const { getDriverBillingAddressMock, updateDriverBillingAddressMock } = vi.hoisted(() => ({
  getDriverBillingAddressMock: vi.fn(),
  updateDriverBillingAddressMock: vi.fn(),
}));

vi.mock('../services/driver-erasure.service.js', () => ({ eraseDriver: vi.fn() }));

vi.mock('../lib/driver-email-verification.js', () => ({
  sendDriverEmailVerification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/driver-status.service.js', () => ({
  applyDriverDeactivation: vi.fn().mockResolvedValue({ tokensDeactivated: 0 }),
}));
vi.mock(
  '../services/driver-email.service.js',
  async () => (await import('./helpers/driver-email-mock.js')).driverEmailMock,
);

vi.mock('../services/driver-billing.service.js', () => ({
  DRIVER_BILLING_ADDRESS_MAX_LENGTHS: {
    billingName: 255,
    billingStreet: 255,
    billingCity: 100,
    billingState: 100,
    billingZip: 20,
    billingCountry: 100,
  },
  getDriverBillingAddress: getDriverBillingAddressMock,
  updateDriverBillingAddress: updateDriverBillingAddressMock,
}));

import { AppError } from '@evtivity/lib';
import { db } from '@evtivity/database';
import { registerAuth } from '../plugins/auth.js';
import { driverRoutes } from '../routes/drivers.js';

const VALID_DRIVER_ID = 'drv_000000000001';

const now = new Date().toISOString();

function makeDriver(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_DRIVER_ID,
    firstName: 'John',
    lastName: 'Doe',
    email: 'john@example.com',
    phone: '+12015550134',
    language: 'en',
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** The `values` or `set` argument of the last db.insert or db.update chain. */
function lastWrite(kind: 'insert' | 'update'): unknown {
  const chain = vi.mocked(db[kind]).mock.results.at(-1)?.value as
    | Record<string, { mock: { calls: unknown[][] } }>
    | undefined;
  const method = kind === 'insert' ? 'values' : 'set';
  return chain?.[method]?.mock.calls.at(-1)?.[0];
}

function makeToken(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_DRIVER_ID,
    driverId: VALID_DRIVER_ID,
    idToken: 'RFID-ABC-123',
    tokenType: 'ISO14443',
    label: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const VALID_VEHICLE_ID = 'veh_000000000001';

function makeVehicle(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_VEHICLE_ID,
    driverId: VALID_DRIVER_ID,
    make: 'Tesla',
    model: 'Model 3',
    year: '2024',
    vin: '5YJ3E1EA1PF000001',
    licensePlate: 'ABC123',
    color: null,
    bodyType: null,
    evccid: null,
    autochargeEnabled: false,
    autochargeBlockedAt: null,
    batteryCapacityKwh: null,
    maxChargePowerKw: null,
    acPhases: null,
    preconditioningPowerKw: null,
    preconditioningMinutes: 30,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      void reply.status(error.statusCode).send({ error: error.message, code: error.code });
      return;
    }
    void reply.send(error);
  });
  await registerAuth(app);
  driverRoutes(app);
  await app.ready();
  return app;
}

describe('Driver routes (operator)', () => {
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
    getPortalAccessMock.mockResolvedValue({ status: 'none', inviteExpiresAt: null });
  });

  // -------------------------------------------------------
  // GET /v1/drivers
  // -------------------------------------------------------

  describe('GET /v1/drivers', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/drivers' });
      expect(res.statusCode).toBe(401);
    });

    it('returns the generated avatar of a driver without its raw columns', async () => {
      const options = { style: 'avataaars', seed: 'abc', options: { topVariant: 'bob' } };
      setupDbResults(
        [
          {
            ...makeDriver(),
            avatarKind: 'generated',
            avatarOptions: options,
            avatarS3Key: null,
            avatarS3Bucket: null,
            avatarUpdatedAt: null,
          },
        ],
        [{ count: 1 }],
      );
      const res = await app.inject({
        method: 'GET',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const [row] = res.json().data as Array<Record<string, unknown>>;
      expect(row?.['avatar']).toEqual({ kind: 'generated', updatedAt: null, ...options });
      expect(row).not.toHaveProperty('avatarKind');
      expect(row).not.toHaveProperty('avatarS3Key');
    });

    it('returns 200 with no search param', async () => {
      const driver = makeDriver();
      // First result: data rows, second result: count rows
      setupDbResults([driver], [{ count: 1 }]);

      const res = await app.inject({
        method: 'GET',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toEqual([{ ...driver, avatar: null }]);
      expect(body.total).toBe(1);
    });

    it('returns 200 with search param', async () => {
      const driver = makeDriver({ firstName: 'Jane' });
      setupDbResults([driver], [{ count: 1 }]);

      const res = await app.inject({
        method: 'GET',
        url: '/drivers?search=Jane',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toEqual([{ ...driver, avatar: null }]);
      expect(body.total).toBe(1);
    });

    it('returns total 0 when count row is missing', async () => {
      setupDbResults([], []);

      const res = await app.inject({
        method: 'GET',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of ['name', 'email', 'phone', 'status', 'createdAt']) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const res = await app.inject({
            method: 'GET',
            url: `/drivers?sort=${sort}&order=${order}&status=active`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=drivers.id', 'sort=name&order=up']) {
        const res = await app.inject({
          method: 'GET',
          url: `/drivers?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode, query).toBe(400);
      }
    });
  });

  // -------------------------------------------------------
  // GET /v1/drivers/:id
  // -------------------------------------------------------

  describe('GET /v1/drivers/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: `/drivers/${VALID_DRIVER_ID}` });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when driver not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Driver not found');
      expect(body.code).toBe('DRIVER_NOT_FOUND');
    });

    it('returns 200 when driver found', async () => {
      const driver = makeDriver();
      setupDbResults([driver]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.id).toBe(VALID_DRIVER_ID);
      expect(body.firstName).toBe('John');
    });

    it('includes the driver portal access state', async () => {
      const inviteExpiresAt = new Date('2026-10-08T12:00:00.000Z');
      setupDbResults([makeDriver()]);
      getPortalAccessMock.mockResolvedValueOnce({ status: 'invited', inviteExpiresAt });

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(getPortalAccessMock).toHaveBeenCalledWith(VALID_DRIVER_ID);
      expect(res.json().portalAccess).toEqual({
        status: 'invited',
        inviteExpiresAt: inviteExpiresAt.toISOString(),
      });
    });

    it('includes the billing mode, the billing fleet and the pricing fleet', async () => {
      setupDbResults([makeDriver()]);
      mockResolveAccountBilling.mockResolvedValueOnce({
        fleetId: 'flt_000000000001',
        fleetName: 'Acme',
        recipient: 'member',
      } as never);
      mockResolveDriverPricingSource.mockResolvedValueOnce({
        source: 'fleet',
        fleetId: 'flt_000000000002',
        fleetName: 'Priced',
        pricingGroupId: 'pgr_000000000001',
        pricingGroupName: 'Fleet prices',
      } as never);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().billing).toEqual({
        mode: 'account',
        billingFleet: { id: 'flt_000000000001', name: 'Acme' },
        invoicedTo: 'member',
        pricingFleet: { id: 'flt_000000000002', name: 'Priced' },
        pricingSource: 'fleet',
        pricingGroup: { id: 'pgr_000000000001', name: 'Fleet prices' },
      });
    });

    it('reports a driver pricing group that overrides fleet pricing', async () => {
      setupDbResults([makeDriver()]);
      mockResolveDriverPricingSource.mockResolvedValueOnce({
        source: 'driver',
        pricingGroupId: 'pgr_000000000003',
        pricingGroupName: 'VIP',
      } as never);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.json().billing).toMatchObject({
        pricingFleet: null,
        pricingSource: 'driver',
        pricingGroup: { id: 'pgr_000000000003', name: 'VIP' },
      });
    });

    it('reports card billing without a qualifying fleet', async () => {
      setupDbResults([makeDriver()]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.json().billing).toEqual({
        mode: 'card',
        billingFleet: null,
        invoicedTo: null,
        pricingFleet: null,
        pricingSource: null,
        pricingGroup: null,
      });
    });
  });

  // -------------------------------------------------------
  // POST /v1/drivers/:id/portal-invite
  // -------------------------------------------------------

  describe('POST /v1/drivers/:id/portal-invite', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/portal-invite`,
      });
      expect(res.statusCode).toBe(401);
      expect(inviteDriverToPortalMock).not.toHaveBeenCalled();
    });

    it('invites the driver as the operator and returns the expiry', async () => {
      const expiresAt = new Date('2026-10-08T12:00:00.000Z');
      inviteDriverToPortalMock.mockResolvedValueOnce({ expiresAt });

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/portal-invite`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ expiresAt: expiresAt.toISOString() });
      expect(inviteDriverToPortalMock).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        expect.objectContaining({
          actor: expect.objectContaining({ actor: 'operator', actorUserId: 'test-id' }),
        }),
      );
    });

    it.each([
      [404, 'DRIVER_NOT_FOUND'],
      [409, 'DRIVER_INACTIVE'],
      [400, 'DRIVER_EMAIL_REQUIRED'],
      [409, 'PORTAL_ALREADY_ACTIVE'],
    ])('returns %i %s from the service', async (status, code) => {
      inviteDriverToPortalMock.mockRejectedValueOnce(new AppError('rejected', status, code));

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/portal-invite`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(status);
      expect(res.json().code).toBe(code);
    });

    it('rejects a malformed driver id', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/drivers/not-an-id/portal-invite',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
      expect(inviteDriverToPortalMock).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------
  // GET/PATCH /v1/drivers/:id/billing-address
  // -------------------------------------------------------

  describe('/v1/drivers/:id/billing-address', () => {
    const address = {
      billingName: null,
      billingStreet: 'Hauptstrasse 1',
      billingCity: 'Berlin',
      billingState: null,
      billingZip: '10115',
      billingCountry: 'Germany',
    };

    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/billing-address`,
      });
      expect(res.statusCode).toBe(401);
      expect(getDriverBillingAddressMock).not.toHaveBeenCalled();
    });

    it('returns the address', async () => {
      getDriverBillingAddressMock.mockResolvedValueOnce(address);
      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/billing-address`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(address);
      expect(getDriverBillingAddressMock).toHaveBeenCalledWith(VALID_DRIVER_ID);
    });

    it('updates the address as the operator', async () => {
      updateDriverBillingAddressMock.mockResolvedValueOnce({ ...address, billingCity: 'Hamburg' });
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/billing-address`,
        headers: { authorization: `Bearer ${token}` },
        payload: { billingCity: ' Hamburg ', billingState: null },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().billingCity).toBe('Hamburg');
      expect(updateDriverBillingAddressMock).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        { billingCity: ' Hamburg ', billingState: null },
        expect.objectContaining({
          actor: expect.objectContaining({ actor: 'operator', actorUserId: 'test-id' }),
        }),
      );
    });

    it('rejects a field longer than its column', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/billing-address`,
        headers: { authorization: `Bearer ${token}` },
        payload: { billingZip: 'x'.repeat(21) },
      });
      expect(res.statusCode).toBe(400);
      expect(updateDriverBillingAddressMock).not.toHaveBeenCalled();
    });

    it('returns 404 DRIVER_NOT_FOUND from the service', async () => {
      updateDriverBillingAddressMock.mockRejectedValueOnce(
        new AppError('Driver not found', 404, 'DRIVER_NOT_FOUND'),
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/billing-address`,
        headers: { authorization: `Bearer ${token}` },
        payload: { billingCity: 'Berlin' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('DRIVER_NOT_FOUND');
    });
  });

  // -------------------------------------------------------
  // POST /v1/drivers
  // -------------------------------------------------------

  describe('POST /v1/drivers', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        payload: { firstName: 'John', lastName: 'Doe' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 201 on success', async () => {
      const driver = makeDriver();
      setupDbResults([], [driver]);

      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
        payload: { firstName: 'John', lastName: 'Doe', email: 'john@example.com' },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.id).toBe(VALID_DRIVER_ID);
      expect(body.firstName).toBe('John');
    });

    it('stores the language and returns it', async () => {
      const driver = makeDriver({ language: 'zh-TW' });
      setupDbResults([], [driver]);

      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          firstName: 'John',
          lastName: 'Doe',
          email: 'john@example.com',
          language: 'zh-TW',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json().language).toBe('zh-TW');
      expect(lastWrite('insert')).toMatchObject({ language: 'zh-TW' });
    });

    it('returns 400 for an unsupported language', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
        payload: { firstName: 'John', lastName: 'Doe', language: 'fr' },
      });

      expect(res.statusCode).toBe(400);
    });

    it('gives a driver created without preferences the company defaults', async () => {
      setupDbResults([], [makeDriver()]);

      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
        payload: { firstName: 'John', lastName: 'Doe', email: 'john@example.com' },
      });

      expect(res.statusCode).toBe(201);
      expect(lastWrite('insert')).toMatchObject({
        timezone: 'Europe/Berlin',
        distanceUnit: 'km',
        language: 'de',
      });
    });

    it('keeps the preferences the request sends', async () => {
      setupDbResults([], [makeDriver()]);

      const res = await app.inject({
        method: 'POST',
        url: '/drivers',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          firstName: 'John',
          lastName: 'Doe',
          language: 'zh',
          timezone: 'Asia/Seoul',
          distanceUnit: 'miles',
        },
      });

      expect(res.statusCode).toBe(201);
      expect(lastWrite('insert')).toMatchObject({
        timezone: 'Asia/Seoul',
        distanceUnit: 'miles',
        language: 'zh',
      });
    });

    it('returns 400 for an unknown timezone or distance unit', async () => {
      for (const payload of [
        { firstName: 'John', lastName: 'Doe', timezone: 'Mars/Olympus' },
        { firstName: 'John', lastName: 'Doe', distanceUnit: 'furlongs' },
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/drivers',
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode).toBe(400);
      }
    });
  });

  describe('GET /v1/drivers/defaults', () => {
    it('returns the preferences new drivers start with', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/drivers/defaults',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ timezone: 'Europe/Berlin', distanceUnit: 'km', language: 'de' });
    });
  });

  // -------------------------------------------------------
  // PATCH /v1/drivers/:id
  // -------------------------------------------------------

  describe('PATCH /v1/drivers/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        payload: { firstName: 'Jane' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when update returns empty', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { firstName: 'Jane' },
      });

      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Driver not found');
      expect(body.code).toBe('DRIVER_NOT_FOUND');
    });

    it('returns 200 with all fields updated', async () => {
      const updated = makeDriver({
        firstName: 'Jane',
        lastName: 'Smith',
        email: 'jane@example.com',
        phone: '+12015550143',
        isActive: false,
      });
      // 1: before SELECT, 2: email-collision pre-check (no collision), 3: UPDATE returning
      setupDbResults([makeDriver()], [], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          firstName: 'Jane',
          lastName: 'Smith',
          email: 'jane@example.com',
          phone: '+12015550143',
          isActive: false,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.firstName).toBe('Jane');
      expect(body.lastName).toBe('Smith');
      expect(body.email).toBe('jane@example.com');
      expect(body.phone).toBe('+12015550143');
      expect(body.isActive).toBe(false);
    });

    it('changes the distance unit and audits it', async () => {
      const { writeAudit } = await import('@evtivity/database');
      vi.mocked(writeAudit).mockClear();
      const updated = makeDriver({ distanceUnit: 'km' });
      setupDbResults([makeDriver({ distanceUnit: 'miles' })], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { distanceUnit: 'km' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().distanceUnit).toBe('km');
      expect(lastWrite('update')).toMatchObject({ distanceUnit: 'km' });
      expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'updated',
          before: { distanceUnit: 'miles' },
          after: { distanceUnit: 'km' },
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('returns 400 for an unknown distance unit', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { distanceUnit: 'furlongs' },
      });

      expect(res.statusCode).toBe(400);
    });

    it('returns 200 with only firstName', async () => {
      const updated = makeDriver({ firstName: 'Updated' });
      setupDbResults([updated], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { firstName: 'Updated' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().firstName).toBe('Updated');
    });

    it('returns 200 with only lastName', async () => {
      const updated = makeDriver({ lastName: 'Updated' });
      setupDbResults([updated], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { lastName: 'Updated' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().lastName).toBe('Updated');
    });

    it('returns 200 with only email', async () => {
      const updated = makeDriver({ email: 'new@example.com' });
      // 1: before SELECT, 2: email-collision pre-check (no collision), 3: UPDATE returning
      setupDbResults([makeDriver()], [], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { email: 'new@example.com' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().email).toBe('new@example.com');
    });

    it('returns 200 with only phone', async () => {
      const updated = makeDriver({ phone: '+12015550100' });
      setupDbResults([updated], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { phone: '+12015550100' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().phone).toBe('+12015550100');
    });

    it('returns 200 with only isActive', async () => {
      const updated = makeDriver({ isActive: false });
      setupDbResults([updated], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { isActive: false },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().isActive).toBe(false);
    });

    it('returns 200 with only language', async () => {
      const updated = makeDriver({ language: 'zh' });
      setupDbResults([updated], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { language: 'zh' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().language).toBe('zh');
      expect(lastWrite('update')).toMatchObject({ language: 'zh' });
    });

    it('returns 400 for an unsupported language', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { language: 'EN' },
      });

      expect(res.statusCode).toBe(400);
    });
  });

  // -------------------------------------------------------
  // GET /v1/drivers/:id/tokens
  // -------------------------------------------------------

  describe('GET /v1/drivers/:id/tokens', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/tokens`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 with tokens', async () => {
      const driverToken = makeToken({ fleetId: 'flt_000000000001' });
      setupDbResults([{ token: driverToken, fleetName: 'Acme' }]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/tokens`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual([{ ...driverToken, fleetName: 'Acme' }]);
    });
  });

  // -------------------------------------------------------
  // POST /v1/drivers/:id/tokens
  // -------------------------------------------------------

  describe('POST /v1/drivers/:id/tokens', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/tokens`,
        payload: { idToken: 'RFID-XYZ', tokenType: 'ISO14443' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 201 on success', async () => {
      const driverToken = makeToken({ idToken: 'RFID-XYZ' });
      // tokenService.createToken: dup-check (empty) -> the driver (active)
      // -> insert returning
      setupDbResults([], [{ isActive: true }], [], [driverToken]);

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/tokens`,
        headers: { authorization: `Bearer ${token}` },
        payload: { idToken: 'RFID-XYZ', tokenType: 'ISO14443' },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.idToken).toBe('RFID-XYZ');
      expect(body.tokenType).toBe('ISO14443');
    });

    it('returns the label of the new token', async () => {
      const driverToken = makeToken({ idToken: 'RFID-XYZ', label: 'Spare card' });
      setupDbResults([], [{ isActive: true }], [], [driverToken]);

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/tokens`,
        headers: { authorization: `Bearer ${token}` },
        payload: { idToken: 'RFID-XYZ', tokenType: 'ISO14443', label: 'Spare card' },
      });

      expect(res.statusCode).toBe(201);
      expect(res.json().label).toBe('Spare card');
    });

    it('returns 400 for a label over the request limit or with a control character', async () => {
      for (const label of ['x'.repeat(1001), 'Pool\ncard', 'Pool\u202Ecard']) {
        const res = await app.inject({
          method: 'POST',
          url: `/drivers/${VALID_DRIVER_ID}/tokens`,
          headers: { authorization: `Bearer ${token}` },
          payload: { idToken: 'RFID-XYZ', tokenType: 'ISO14443', label },
        });

        expect(res.statusCode).toBe(400);
      }
    });
  });

  // -------------------------------------------------------
  // DELETE /v1/drivers/:id
  // -------------------------------------------------------

  describe('DELETE /v1/drivers/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when driver not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Driver not found');
      expect(body.code).toBe('DRIVER_NOT_FOUND');
    });

    it('returns 204 on success (soft delete)', async () => {
      const driver = makeDriver();
      // First query: select to check existence, second query: update (soft delete)
      setupDbResults([driver], []);

      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    });
  });

  // -------------------------------------------------------
  // GET /v1/drivers/:id/vehicles
  // -------------------------------------------------------

  describe('GET /v1/drivers/:id/vehicles', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 with vehicles', async () => {
      const vehicle = makeVehicle();
      setupDbResults([vehicle]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual([{ ...vehicle, lastSeen: null }]);
    });

    it('returns 200 with empty array', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });
  });

  // -------------------------------------------------------
  // POST /v1/drivers/:id/vehicles
  // -------------------------------------------------------

  describe('POST /v1/drivers/:id/vehicles', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        payload: { make: 'Tesla', model: 'Model 3' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 201 on success', async () => {
      const vehicle = makeVehicle();
      // The route pre-checks that the driver exists, then the service inserts.
      setupDbResults([{ id: VALID_DRIVER_ID }]);
      vehicleServiceMock.createVehicle.mockResolvedValueOnce(vehicle);

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: { make: 'Tesla', model: 'Model 3' },
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.make).toBe('Tesla');
      expect(body.model).toBe('Model 3');
    });

    it('returns 201 with all optional fields', async () => {
      const vehicle = makeVehicle();
      setupDbResults([{ id: VALID_DRIVER_ID }]);
      vehicleServiceMock.createVehicle.mockResolvedValueOnce(vehicle);

      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          make: 'Tesla',
          model: 'Model 3',
          year: '2024',
          vin: '5YJ3E1EA1PF000001',
          licensePlate: 'ABC123',
        },
      });

      expect(res.statusCode).toBe(201);
    });

    it('answers the service conflict and id errors with their codes', async () => {
      const { VehicleIdInUseError, VehicleIdRequiredError } =
        await import('../services/vehicle.service.js');
      setupDbResults([{ id: VALID_DRIVER_ID }]);
      vehicleServiceMock.createVehicle.mockRejectedValueOnce(new VehicleIdInUseError());
      const conflict = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          make: 'Tesla',
          model: 'Model 3',
          evccid: '92D50A693F80',
          autochargeEnabled: true,
        },
      });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().code).toBe('VEHICLE_ID_IN_USE');

      setupDbResults([{ id: VALID_DRIVER_ID }]);
      vehicleServiceMock.createVehicle.mockRejectedValueOnce(new VehicleIdRequiredError());
      const required = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: { make: 'Tesla', model: 'Model 3', autochargeEnabled: true },
      });
      expect(required.statusCode).toBe(400);
      expect(required.json().code).toBe('VEHICLE_ID_REQUIRED');
    });

    it('returns 400 when make is missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: { model: 'Model 3' },
      });

      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when model is missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles`,
        headers: { authorization: `Bearer ${token}` },
        payload: { make: 'Tesla' },
      });

      expect(res.statusCode).toBe(400);
    });
  });

  // -------------------------------------------------------
  // PATCH /v1/drivers/:id/vehicles/:vehicleId
  // -------------------------------------------------------

  describe('PATCH /v1/drivers/:id/vehicles/:vehicleId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        payload: { make: 'BMW' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 on success', async () => {
      const updated = makeVehicle({ make: 'BMW' });
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(updated);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { make: 'BMW' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().make).toBe('BMW');
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { make: 'BMW' },
        expect.objectContaining({ actor: 'operator' }),
        expect.anything(),
      );
    });

    it('passes a color and body type to the service and returns them', async () => {
      const updated = makeVehicle({ color: 'red', bodyType: 'suv' });
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(updated);

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { color: 'red', bodyType: 'suv' },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ color: 'red', bodyType: 'suv' });
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { color: 'red', bodyType: 'suv' },
        expect.anything(),
        expect.anything(),
      );
    });

    it('passes null to remove the color and body type', async () => {
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(makeVehicle());
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { color: null, bodyType: null },
      });
      expect(res.statusCode).toBe(200);
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { color: null, bodyType: null },
        expect.anything(),
        expect.anything(),
      );
    });

    it('passes the battery capacity and max charge power and returns them as numbers', async () => {
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(
        makeVehicle({ batteryCapacityKwh: '75.50', maxChargePowerKw: '150.00' }),
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { batteryCapacityKwh: 75.5, maxChargePowerKw: 150 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ batteryCapacityKwh: 75.5, maxChargePowerKw: 150 });
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { batteryCapacityKwh: 75.5, maxChargePowerKw: 150 },
        expect.anything(),
        expect.anything(),
      );
    });

    it('passes the AC phases, returns them and refuses a phase count other than 1 or 3', async () => {
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(makeVehicle({ acPhases: 1 }));
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { acPhases: 1 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ acPhases: 1 });
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { acPhases: 1 },
        expect.anything(),
        expect.anything(),
      );
      vehicleServiceMock.updateVehicle.mockClear();
      const bad = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { acPhases: 2 },
      });
      expect(bad.statusCode).toBe(400);
      expect(vehicleServiceMock.updateVehicle).not.toHaveBeenCalled();
    });

    it('passes the preconditioning power and minutes and returns them as numbers', async () => {
      vehicleServiceMock.updateVehicle.mockResolvedValueOnce(
        makeVehicle({ preconditioningPowerKw: '12.50', preconditioningMinutes: 45 }),
      );
      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { preconditioningPowerKw: 12.5, preconditioningMinutes: 45 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        preconditioningPowerKw: 12.5,
        preconditioningMinutes: 45,
      });
      expect(vehicleServiceMock.updateVehicle).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        { preconditioningPowerKw: 12.5, preconditioningMinutes: 45 },
        expect.anything(),
        expect.anything(),
      );
    });

    it('refuses preconditioning values out of range', async () => {
      for (const payload of [
        { preconditioningPowerKw: 0.4 },
        { preconditioningPowerKw: 501 },
        { preconditioningMinutes: 4 },
        { preconditioningMinutes: 241 },
        { preconditioningMinutes: 30.5 },
        { preconditioningMinutes: null },
      ]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode).toBe(400);
      }
      expect(vehicleServiceMock.updateVehicle).not.toHaveBeenCalled();
    });

    it('refuses a battery capacity or max charge power out of range', async () => {
      for (const payload of [
        { batteryCapacityKwh: 0 },
        { batteryCapacityKwh: 2001 },
        { maxChargePowerKw: 0.5 },
        { maxChargePowerKw: 3751 },
      ]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode).toBe(400);
      }
      expect(vehicleServiceMock.updateVehicle).not.toHaveBeenCalled();
    });

    it('refuses a color or body type off the list', async () => {
      for (const payload of [{ color: 'Blue' }, { bodyType: 'coupe' }]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode).toBe(400);
      }
      expect(vehicleServiceMock.updateVehicle).not.toHaveBeenCalled();
    });

    it('returns 404 when vehicle not found', async () => {
      const { VehicleNotFoundError } = await import('../services/vehicle.service.js');
      vehicleServiceMock.updateVehicle.mockRejectedValueOnce(new VehicleNotFoundError());

      const res = await app.inject({
        method: 'PATCH',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { make: 'BMW' },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('VEHICLE_NOT_FOUND');
    });
  });

  // -------------------------------------------------------
  // GET /v1/drivers/:id/vehicles/:vehicleId
  // -------------------------------------------------------

  describe('GET /v1/drivers/:id/vehicles/:vehicleId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 when vehicle found', async () => {
      const vehicle = makeVehicle();
      setupDbResults([vehicle]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.id).toBe(VALID_VEHICLE_ID);
      expect(body.make).toBe('Tesla');
      expect(body.model).toBe('Model 3');
    });

    it('returns 404 when vehicle not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('VEHICLE_NOT_FOUND');
    });
  });

  // -------------------------------------------------------
  // DELETE /v1/drivers/:id/vehicles/:vehicleId
  // -------------------------------------------------------

  describe('DELETE /v1/drivers/:id/vehicles/:vehicleId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 204 on success', async () => {
      vehicleServiceMock.deleteVehicle.mockResolvedValueOnce(undefined);

      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    });

    it('returns 404 when vehicle not found', async () => {
      const { VehicleNotFoundError } = await import('../services/vehicle.service.js');
      vehicleServiceMock.deleteVehicle.mockRejectedValueOnce(new VehicleNotFoundError());

      const res = await app.inject({
        method: 'DELETE',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('VEHICLE_NOT_FOUND');
    });
  });

  describe('POST /v1/drivers/:id/vehicles/:vehicleId/block and /unblock', () => {
    it.each([
      ['block', true],
      ['unblock', false],
    ] as const)('%s calls the service as the operator', async (suffix, blocked) => {
      vehicleServiceMock.setVehicleBlocked.mockResolvedValueOnce(
        makeVehicle({ autochargeBlockedAt: blocked ? now : null }),
      );
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}/${suffix}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(vehicleServiceMock.setVehicleBlocked).toHaveBeenCalledWith(
        VALID_DRIVER_ID,
        VALID_VEHICLE_ID,
        blocked,
        expect.objectContaining({ actor: 'operator' }),
        expect.anything(),
      );
      expect(res.json().lastSeen).toBeNull();
    });

    it('answers 404 for a vehicle of another driver', async () => {
      const { VehicleNotFoundError } = await import('../services/vehicle.service.js');
      vehicleServiceMock.setVehicleBlocked.mockRejectedValueOnce(new VehicleNotFoundError());
      const res = await app.inject({
        method: 'POST',
        url: `/drivers/${VALID_DRIVER_ID}/vehicles/${VALID_VEHICLE_ID}/block`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('VEHICLE_NOT_FOUND');
    });
  });
});
