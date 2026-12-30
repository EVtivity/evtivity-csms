// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

const fleetUserSessions = vi.hoisted(() => ({
  end: vi.fn(() => Promise.resolve()),
}));
vi.mock('../lib/fleet-user-sessions.js', () => ({
  endDeletedFleetUserSessions: fleetUserSessions.end,
}));

vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const VALID_FLEET_ID = 'flt_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';
const VALID_SECONDARY_ID = 'drv_000000000001';

// The fleet billing profile every fleet row carries (fleetItem response).
const BILLING_PROFILE = {
  billingContactEmails: [] as string[],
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
};

// Mock the fleet service - use vi.hoisted so the object is available when vi.mock is hoisted
const mockFleetService = vi.hoisted(() => ({
  listFleets: vi.fn(),
  getFleet: vi.fn(),
  fleetHasPricingGroup: vi.fn().mockResolvedValue(false),
  createFleet: vi.fn(),
  updateFleet: vi.fn(),
  deleteFleet: vi.fn(),
  getFleetDrivers: vi.fn(),
  addDriverToFleet: vi.fn(),
  removeDriverFromFleet: vi.fn(),
  getFleetStations: vi.fn(),
  addStationToFleet: vi.fn(),
  removeStationFromFleet: vi.fn(),
  getFleetVehicles: vi.fn(),
  getFleetSessions: vi.fn(),
  getFleetSession: vi.fn(),
  listFleetSessionsForExport: vi.fn(),
  FLEET_SESSION_EXPORT_MAX_ROWS: 50000,
  getFleetMetrics: vi.fn(),
  getFleetEnergyHistory: vi.fn(),
  getFleetPricingGroup: vi.fn(),
  addPricingGroupToFleet: vi.fn(),
  removePricingGroupFromFleet: vi.fn(),
  setFleetAccountBilling: vi.fn(),
  updateFleetBillingProfile: vi.fn(),
  getFleetCreditLimit: vi.fn(),
  setFleetCreditLimit: vi.fn(),
  FleetBillingUpgradePendingError: class FleetBillingUpgradePendingError extends Error {
    readonly details: { reason: string };
    constructor(details: { reason: string }) {
      super('A process older than v0.1.41 is still connected.');
      this.details = details;
    }
  },
  setMemberBillingOptOut: vi.fn(),
  FleetAssignmentLostError: class FleetAssignmentLostError extends Error {},
  notifyMemberJoined: vi.fn(),
  notifyMemberLeft: vi.fn(),
}));

vi.mock('../services/fleet.service.js', () => mockFleetService);

const mockRefuseMembership = vi.hoisted(() => vi.fn());
vi.mock('../lib/fleet-billing-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/fleet-billing-access.js')>()),
  refuseSiteRestrictedFleetMembership: mockRefuseMembership,
}));

// Mock @evtivity/database so the FK pre-checks (POST drivers / stations /
// pricing-groups) find their target rows. Each pre-check does
// db.select(...).from(table).where(eq(table.id, ...)) and resolves with the
// returned array; mockResolvedValue provides a thenable matching that shape.
const mockDbResults = vi.hoisted(() => ({ findRow: true }));
const isOperatorStation = vi.hoisted(() => vi.fn(() => ({ predicate: 'isOperatorStation' })));
vi.mock('@evtivity/services/station-derived-status', () => ({
  buildDerivedStatusSubquery: vi.fn(() => 'status'),
  buildStatusReasonSubquery: vi.fn(() => null),
}));

vi.mock('@evtivity/database', () => {
  const buildChain = (): Record<string, unknown> => {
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
      'insert',
      'update',
    ];
    for (const m of methods) {
      chain[m] = vi.fn(() => chain);
    }
    chain['then'] = (
      onFulfilled?: (v: unknown) => unknown,
      onRejected?: (r: unknown) => unknown,
    ) => {
      // FK pre-checks expect a single-row [{id}] result; return a stub row
      // when findRow=true, empty array otherwise (covers the 404 path tests
      // that may be added later).
      const result = mockDbResults.findRow ? [{ id: 'mock-id' }] : [];
      return Promise.resolve(result).then(onFulfilled, onRejected);
    };
    chain['catch'] = (onRejected?: (r: unknown) => unknown) =>
      Promise.resolve([]).catch(onRejected);
    return chain;
  };
  return {
    SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
    evses: {},
    connectors: {},
    stationUnits: {},
    INVOICE_DATE_MODES: ['run_date', 'period_end'],
    db: {
      select: vi.fn(() => buildChain()),
      insert: vi.fn(() => buildChain()),
      update: vi.fn(() => buildChain()),
      delete: vi.fn(() => buildChain()),
    },
    drivers: {},
    chargingStations: {},
    isOperatorStation,
    pgErrorCode: (err: { code?: string }) => err.code,
    pgConstraintName: (err: { constraint_name?: string }) => err.constraint_name,
    PG_FOREIGN_KEY_VIOLATION: '23503',
    pricingGroups: {},
    // Read by the list sort definitions the routes import.
    fleets: {},
    driverTokens: {},
    vehicles: {},
    chargingSessions: {},
    fleetAuditLog: { name: 'fleet_audit_log' },
    driverAuditLog: { name: 'driver_audit_log' },
    pricingAssignmentAuditLog: {},
    writeAudit: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../middleware/rbac.js', () => ({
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
  requestHasPermission: vi.fn((_request: unknown, permission: string) =>
    Promise.resolve(
      permission.startsWith('fleetMembers:')
        ? heldPayments.fleetMembers.includes(permission)
        : permission.startsWith('fleetBilling:')
          ? heldPayments.fleetBilling
          : heldPayments.read,
    ),
  ),
}));
const heldPayments = vi.hoisted(() => ({
  read: true,
  fleetBilling: false,
  fleetMembers: [] as string[],
}));

import { LIST_SEARCH_MAX } from '@evtivity/lib/list-search';
import { registerAuth } from '../plugins/auth.js';
import { fleetRoutes } from '../routes/fleets.js';
import { writeAudit } from '@evtivity/database';
import {
  resetSiteAccessMock,
  setMockStationSites,
  setMockUserSiteIds,
} from './helpers/site-access-mock.js';
import { resetFleetScopeMock, setMockUserAccess } from './helpers/fleet-scope-mock.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(fleetRoutes);
  await app.ready();
  return app;
}

describe('Fleet routes - handler logic', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --- GET /v1/fleets ---

  describe('GET /v1/fleets', () => {
    it('returns paginated fleet list', async () => {
      const fleetRow = {
        id: VALID_FLEET_ID,
        name: 'Fleet A',
        description: null,
        accountBillingEnabled: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        driverCount: 3,
        stationCount: 2,
      };
      mockFleetService.listFleets.mockResolvedValue({ data: [fleetRow], total: 1 });

      const response = await app.inject({
        method: 'GET',
        url: '/fleets',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0].name).toBe('Fleet A');
    });

    it('returns empty data when no fleets exist', async () => {
      mockFleetService.listFleets.mockResolvedValue({ data: [], total: 0 });

      const response = await app.inject({
        method: 'GET',
        url: '/fleets',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('passes search query to service', async () => {
      mockFleetService.listFleets.mockResolvedValue({ data: [], total: 0 });

      await app.inject({
        method: 'GET',
        url: '/fleets?search=test',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(mockFleetService.listFleets).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'test' }),
        { kind: 'sites', siteIds: null },
      );
    });

    it('accepts every sort key in both directions', async () => {
      mockFleetService.listFleets.mockResolvedValue({ data: [], total: 0 });
      for (const sort of ['name', 'description', 'driverCount', 'stationCount', 'createdAt']) {
        for (const order of ['asc', 'desc']) {
          const response = await app.inject({
            method: 'GET',
            url: `/fleets?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
          expect(mockFleetService.listFleets).toHaveBeenLastCalledWith(
            expect.objectContaining({ sort, order }),
            { kind: 'sites', siteIds: null },
          );
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=fleets.id', 'sort=name&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/fleets?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/fleets',
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- GET /v1/fleets/:id ---

  describe('GET /v1/fleets/:id', () => {
    it('returns a fleet when found', async () => {
      const fleet = {
        id: VALID_FLEET_ID,
        name: 'Fleet A',
        description: 'A fleet',
        accountBillingEnabled: false,
        ...BILLING_PROFILE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockFleetService.getFleet.mockResolvedValue(fleet);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('Fleet A');
    });

    it('returns 404 when fleet not found', async () => {
      mockFleetService.getFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it('returns 400 for invalid id param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/fleets/not-a-nanoid',
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}`,
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- POST /v1/fleets ---

  describe('POST /v1/fleets', () => {
    it('creates a fleet and returns 201', async () => {
      const created = {
        id: VALID_FLEET_ID,
        name: 'New Fleet',
        description: 'Desc',
        accountBillingEnabled: false,
        ...BILLING_PROFILE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockFleetService.createFleet.mockResolvedValue(created);

      const response = await app.inject({
        method: 'POST',
        url: '/fleets',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'New Fleet', description: 'Desc' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().name).toBe('New Fleet');
    });

    it('creates a fleet without description', async () => {
      const created = {
        id: VALID_FLEET_ID,
        name: 'Minimal Fleet',
        description: null,
        accountBillingEnabled: false,
        ...BILLING_PROFILE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockFleetService.createFleet.mockResolvedValue(created);

      const response = await app.inject({
        method: 'POST',
        url: '/fleets',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Minimal Fleet' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().name).toBe('Minimal Fleet');
    });

    it('returns 400 for missing name', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/fleets',
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/fleets',
        payload: { name: 'Fleet' },
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- PATCH /v1/fleets/:id ---

  describe('PATCH /v1/fleets/:id', () => {
    it('updates and returns the fleet', async () => {
      const updated = {
        id: VALID_FLEET_ID,
        name: 'Updated Fleet',
        description: 'Updated',
        accountBillingEnabled: false,
        ...BILLING_PROFILE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockFleetService.updateFleet.mockResolvedValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Updated Fleet' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('Updated Fleet');
    });

    it('returns 404 when fleet not found', async () => {
      mockFleetService.updateFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'X' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}`,
        payload: { name: 'X' },
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- DELETE /v1/fleets/:id ---

  describe('PATCH /v1/fleets/:id/billing', () => {
    const fleet = {
      id: VALID_FLEET_ID,
      name: 'Fleet A',
      description: null,
      accountBillingEnabled: true,
      ...BILLING_PROFILE,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    it('turns account billing on through the fleet service', async () => {
      mockFleetService.setFleetAccountBilling.mockResolvedValue(fleet);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountBillingEnabled: true },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().accountBillingEnabled).toBe(true);
      expect(mockFleetService.setFleetAccountBilling).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        { enabled: true, recipient: undefined },
        expect.objectContaining({ actor: expect.objectContaining({ actorUserId: VALID_USER_ID }) }),
      );
    });

    it('sets the invoice recipient through the fleet service', async () => {
      mockFleetService.setFleetAccountBilling.mockResolvedValue({
        ...fleet,
        accountInvoiceRecipient: 'member',
      });

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountInvoiceRecipient: 'member' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().accountInvoiceRecipient).toBe('member');
      expect(mockFleetService.setFleetAccountBilling).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        { enabled: undefined, recipient: 'member' },
        expect.anything(),
      );
    });

    it('rejects an unknown recipient', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountInvoiceRecipient: 'driver' },
      });

      expect(response.statusCode).toBe(400);
      expect(mockFleetService.setFleetAccountBilling).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown fleet', async () => {
      mockFleetService.setFleetAccountBilling.mockResolvedValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountBillingEnabled: false },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it('answers 409 FLEET_BILLING_OLD_PODS_CONNECTED with the guard details', async () => {
      const details = {
        reason: 'old_processes',
        oldConnections: 1,
        hosts: [],
        lastOldSeenAt: null,
        allowedFrom: null,
        watchCheckedAt: null,
      };
      mockFleetService.setFleetAccountBilling.mockRejectedValue(
        new mockFleetService.FleetBillingUpgradePendingError(details),
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountBillingEnabled: true },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'FLEET_BILLING_OLD_PODS_CONNECTED',
        details,
      });
    });

    it('answers 409 FLEET_BILLING_VERSION_CHECK_STALE when only the worker watch is stale', async () => {
      const details = {
        reason: 'version_check_stale',
        oldConnections: 0,
        hosts: [],
        lastOldSeenAt: null,
        allowedFrom: null,
        watchCheckedAt: null,
      };
      mockFleetService.setFleetAccountBilling.mockRejectedValue(
        new mockFleetService.FleetBillingUpgradePendingError(details),
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountInvoiceRecipient: 'member' },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'FLEET_BILLING_VERSION_CHECK_STALE',
        details,
      });
    });

    it('rejects a body without a field to change', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(mockFleetService.setFleetAccountBilling).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /v1/fleets/:id/billing-profile', () => {
    const fleet = {
      id: VALID_FLEET_ID,
      name: 'Fleet A',
      description: null,
      accountBillingEnabled: true,
      ...BILLING_PROFILE,
      billingContactEmails: ['ap@acme.example'],
      billingLegalName: 'Acme GmbH',
      billingTaxId: 'DE123456789',
      invoiceLanguage: 'de',
      paymentTermsDays: 14,
      autoInvoice: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    it('updates the profile through the fleet service', async () => {
      mockFleetService.updateFleetBillingProfile.mockResolvedValue(fleet);
      const payload = {
        billingContactEmails: ['ap@acme.example'],
        billingLegalName: 'Acme GmbH',
        billingTaxId: 'DE123456789',
        invoiceLanguage: 'de',
        paymentTermsDays: 14,
        autoInvoice: true,
      };

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: { authorization: 'Bearer ' + token },
        payload,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject(payload);
      expect(mockFleetService.updateFleetBillingProfile).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        payload,
        expect.objectContaining({ actor: expect.objectContaining({ actorUserId: VALID_USER_ID }) }),
      );
    });

    it('answers 400 FLEET_BILLING_CONTACT_REQUIRED', async () => {
      const { AppError } = await import('@evtivity/lib');
      mockFleetService.updateFleetBillingProfile.mockRejectedValue(
        new AppError(
          'Automatic invoicing needs at least one billing contact.',
          400,
          'FLEET_BILLING_CONTACT_REQUIRED',
        ),
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: { authorization: 'Bearer ' + token },
        payload: { autoInvoice: true },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('FLEET_BILLING_CONTACT_REQUIRED');
    });

    it('returns 404 for an unknown fleet', async () => {
      mockFleetService.updateFleetBillingProfile.mockResolvedValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: { authorization: 'Bearer ' + token },
        payload: { billingCity: 'Berlin' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it.each([
      ['an invalid email', { billingContactEmails: ['not-an-email'] }],
      [
        'too many contacts',
        { billingContactEmails: Array.from({ length: 11 }, (_, i) => `a${String(i)}@x.example`) },
      ],
      ['an unsupported language', { invoiceLanguage: 'fr' }],
      ['payment terms over 365 days', { paymentTermsDays: 366 }],
      ['negative payment terms', { paymentTermsDays: -1 }],
      ['a tax id over 50 characters', { billingTaxId: 'x'.repeat(51) }],
    ])('rejects %s', async (_label, payload) => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: { authorization: 'Bearer ' + token },
        payload,
      });

      expect(response.statusCode).toBe(400);
      expect(mockFleetService.updateFleetBillingProfile).not.toHaveBeenCalled();
    });
  });

  describe('/v1/fleets/:id/credit-limit', () => {
    const view = {
      creditLimitCents: 100_000,
      warningPercent: 80,
      exposure: {
        unbilledCents: 50_000,
        invoicedCents: 30_000,
        runningCents: 2_500,
        totalCents: 82_500,
        currency: 'EUR',
      },
      level: 'warning',
    };

    it('returns the limit and the exposure', async () => {
      mockFleetService.getFleetCreditLimit.mockResolvedValue(view);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(view);
      expect(mockFleetService.getFleetCreditLimit).toHaveBeenCalledWith(VALID_FLEET_ID);
    });

    it('returns 404 for an unknown fleet', async () => {
      mockFleetService.getFleetCreditLimit.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it('sets the limit and the warning percent through the fleet service', async () => {
      mockFleetService.setFleetCreditLimit.mockResolvedValue(view);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
        payload: { creditLimitCents: 100_000, warningPercent: 80 },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().level).toBe('warning');
      expect(mockFleetService.setFleetCreditLimit).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        { creditLimitCents: 100_000, warningPercent: 80 },
        expect.objectContaining({ actor: expect.objectContaining({ actorUserId: VALID_USER_ID }) }),
      );
    });

    it('removes the limit with null', async () => {
      mockFleetService.setFleetCreditLimit.mockResolvedValue({
        ...view,
        creditLimitCents: null,
        level: null,
      });

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
        payload: { creditLimitCents: null },
      });

      expect(response.statusCode).toBe(200);
      expect(mockFleetService.setFleetCreditLimit).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        { creditLimitCents: null, warningPercent: undefined },
        expect.anything(),
      );
    });

    it.each([
      ['a zero limit', { creditLimitCents: 0 }],
      ['a negative limit', { creditLimitCents: -5 }],
      ['a fractional limit', { creditLimitCents: 10.5 }],
      ['a limit above the highest one', { creditLimitCents: 2_147_483_648 }],
      ['a warning percent of 0', { warningPercent: 0 }],
      ['a warning percent of 100', { warningPercent: 100 }],
    ])('rejects %s', async (_name, payload) => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
        payload,
      });

      expect(response.statusCode).toBe(400);
      expect(mockFleetService.setFleetCreditLimit).not.toHaveBeenCalled();
    });

    it('returns 404 when setting the limit of an unknown fleet', async () => {
      mockFleetService.setFleetCreditLimit.mockResolvedValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
        headers: { authorization: 'Bearer ' + token },
        payload: { warningPercent: 90 },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('PATCH /v1/fleets/:id/drivers/:driverId', () => {
    it("sets a member's opt-out through the fleet service", async () => {
      const record = {
        fleetId: VALID_FLEET_ID,
        driverId: 'drv_000000000001',
        accountBillingOptOut: true,
      };
      mockFleetService.setMemberBillingOptOut.mockResolvedValue(record);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/drivers/drv_000000000001`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountBillingOptOut: true },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().accountBillingOptOut).toBe(true);
      expect(mockFleetService.setMemberBillingOptOut).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        'drv_000000000001',
        true,
        expect.anything(),
      );
    });

    it('returns 404 when the driver is not a member', async () => {
      mockFleetService.setMemberBillingOptOut.mockResolvedValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/drivers/drv_000000000001`,
        headers: { authorization: 'Bearer ' + token },
        payload: { accountBillingOptOut: false },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('DRIVER_NOT_FOUND');
    });
  });

  describe('DELETE /v1/fleets/:id', () => {
    it.each([
      'FLEET_HAS_OPEN_BILLING',
      'FLEET_HAS_INVOICES',
      'FLEET_HAS_RESERVATIONS',
      'FLEET_HAS_CARDS',
      'FLEET_HAS_DRIVERS',
      'FLEET_HAS_STATIONS',
    ])('returns 409 %s of the service', async (code) => {
      const { AppError } = await import('@evtivity/lib');
      mockFleetService.deleteFleet.mockRejectedValue(new AppError('Not empty', 409, code));

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'Not empty', code });
    });

    it('deletes fleet and returns it', async () => {
      const fleet = {
        id: VALID_FLEET_ID,
        name: 'Deleted Fleet',
        description: null,
        accountBillingEnabled: false,
        ...BILLING_PROFILE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      mockFleetService.deleteFleet.mockResolvedValue({ fleet, fleetUsers: new Map() });

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('Deleted Fleet');
    });

    it('ends the sessions of the fleet users the deleted fleet held', async () => {
      const held = new Map([['usr_000000000009', [VALID_FLEET_ID, 'flt_000000000077']]]);
      fleetUserSessions.end.mockClear();
      mockFleetService.deleteFleet.mockResolvedValue({
        fleet: {
          id: VALID_FLEET_ID,
          name: 'Gone',
          description: null,
          accountBillingEnabled: false,
          ...BILLING_PROFILE,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        fleetUsers: held,
      });
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
      expect(fleetUserSessions.end).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        held,
        expect.objectContaining({ actor: expect.any(String) }),
        expect.anything(),
      );
    });

    it('ends no session when the delete is refused', async () => {
      const { AppError } = await import('@evtivity/lib');
      fleetUserSessions.end.mockClear();
      mockFleetService.deleteFleet.mockRejectedValue(
        new AppError('The fleet owns RFID cards', 409, 'FLEET_HAS_CARDS'),
      );
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(409);
      expect(fleetUserSessions.end).not.toHaveBeenCalled();
    });

    it('returns 404 when fleet not found', async () => {
      mockFleetService.deleteFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('FLEET_NOT_FOUND');
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}`,
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- GET /v1/fleets/:id/drivers ---

  describe('GET /v1/fleets/:id/drivers', () => {
    it('returns list of fleet drivers', async () => {
      const drivers = [
        {
          id: VALID_SECONDARY_ID,
          firstName: 'John',
          lastName: 'Doe',
          email: 'john@test.com',
          phone: null,
          isActive: true,
          accountBillingOptOut: false,
          createdAt: new Date('2024-01-01'),
        },
      ];
      mockFleetService.getFleetDrivers.mockResolvedValue({ data: drivers, total: 1 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].firstName).toBe('John');
    });

    it('returns empty data when no drivers', async () => {
      mockFleetService.getFleetDrivers.mockResolvedValue({ data: [], total: 0 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('accepts every sort key in both directions', async () => {
      mockFleetService.getFleetDrivers.mockResolvedValue({ data: [], total: 0 });
      for (const sort of ['name', 'email', 'phone', 'status', 'createdAt']) {
        for (const order of ['asc', 'desc']) {
          const response = await app.inject({
            method: 'GET',
            url: `/fleets/${VALID_FLEET_ID}/drivers?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
          expect(mockFleetService.getFleetDrivers).toHaveBeenLastCalledWith(
            VALID_FLEET_ID,
            1,
            10,
            {
              sort,
              order,
            },
            { kind: 'sites', siteIds: null },
            { search: undefined, active: false },
          );
        }
      }
    });

    it('passes the member search and the active filter to the service', async () => {
      mockFleetService.getFleetDrivers.mockResolvedValue({ data: [], total: 0 });
      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/drivers?search=Ana&active=true&limit=10`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
      expect(mockFleetService.getFleetDrivers).toHaveBeenLastCalledWith(
        VALID_FLEET_ID,
        1,
        10,
        expect.any(Object),
        { kind: 'sites', siteIds: null },
        { search: 'Ana', active: true },
      );
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=drivers.id', 'sort=name&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/fleets/${VALID_FLEET_ID}/drivers?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });
  });

  // --- POST /v1/fleets/:id/drivers ---

  describe('POST /v1/fleets/:id/drivers', () => {
    it('adds driver to fleet and returns 201', async () => {
      const record = { fleetId: VALID_FLEET_ID, driverId: 'drv_000000000001' };
      mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });
      mockFleetService.addDriverToFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
        headers: { authorization: 'Bearer ' + token },
        payload: { driverId: 'drv_000000000001' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().driverId).toBe('drv_000000000001');
      expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
        { table: { name: 'driver_audit_log' }, idColumn: 'driver_id' },
        expect.objectContaining({
          entityId: 'drv_000000000001',
          action: 'fleet_assignment_changed',
          before: null,
          after: { fleetId: VALID_FLEET_ID },
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('refuses adding a member to an account-billing fleet without payments:write', async () => {
      heldPayments.read = false;
      try {
        mockFleetService.getFleet.mockResolvedValue({
          id: VALID_FLEET_ID,
          name: 'Fleet 1',
          accountBillingEnabled: true,
        });
        const refused = await app.inject({
          method: 'POST',
          url: `/fleets/${VALID_FLEET_ID}/drivers`,
          headers: { authorization: 'Bearer ' + token },
          payload: { driverId: 'drv_000000000001' },
        });
        expect(refused.statusCode).toBe(403);
        expect(refused.json().code).toBe('INSUFFICIENT_PERMISSIONS');
        expect(mockFleetService.addDriverToFleet).not.toHaveBeenCalled();

        mockFleetService.getFleet.mockResolvedValue({
          id: VALID_FLEET_ID,
          name: 'Fleet 1',
          accountBillingEnabled: false,
        });
        mockFleetService.addDriverToFleet.mockResolvedValue({
          fleetId: VALID_FLEET_ID,
          driverId: 'drv_000000000001',
        });
        const plain = await app.inject({
          method: 'POST',
          url: `/fleets/${VALID_FLEET_ID}/drivers`,
          headers: { authorization: 'Bearer ' + token },
          payload: { driverId: 'drv_000000000001' },
        });
        expect(plain.statusCode).toBe(201);
      } finally {
        heldPayments.read = true;
      }
    });

    it('returns 400 for missing driverId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for invalid driverId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/drivers`,
        headers: { authorization: 'Bearer ' + token },
        payload: { driverId: 'not-a-nanoid' },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  // --- DELETE /v1/fleets/:id/drivers/:driverId ---

  describe('DELETE /v1/fleets/:id/drivers/:driverId', () => {
    it('removes driver from fleet', async () => {
      const record = { fleetId: VALID_FLEET_ID, driverId: 'drv_000000000001' };
      mockFleetService.removeDriverFromFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/drivers/drv_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().driverId).toBe('drv_000000000001');
      // The member's fleet cards are taken back in the caller's name.
      expect(mockFleetService.removeDriverFromFleet).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        'drv_000000000001',
        expect.objectContaining({ type: 'operator' }),
        // An operator's removal re-checks no fleet assignment.
        {},
      );
      expect(mockFleetService.notifyMemberLeft).toHaveBeenCalledWith(record, expect.anything());
      expect(vi.mocked(writeAudit)).toHaveBeenCalledWith(
        { table: { name: 'driver_audit_log' }, idColumn: 'driver_id' },
        expect.objectContaining({
          entityId: 'drv_000000000001',
          action: 'fleet_assignment_changed',
          before: { fleetId: VALID_FLEET_ID },
          after: null,
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('returns 404 when driver not found in fleet', async () => {
      mockFleetService.removeDriverFromFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/drivers/drv_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('DRIVER_NOT_FOUND');
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/drivers/drv_000000000001`,
      });
      expect(response.statusCode).toBe(401);
    });
    describe('as a fleet user', () => {
      const FLEET_USER = 'usr_000000000009';
      const fleetUserAuth = () => ({
        authorization: `Bearer ${app.jwt.sign({ userId: FLEET_USER, roleId: VALID_ROLE_ID })}`,
      });
      const remove = (fleetId = VALID_FLEET_ID) =>
        app.inject({
          method: 'DELETE',
          url: `/fleets/${fleetId}/drivers/drv_000000000001`,
          headers: fleetUserAuth(),
        });

      beforeEach(() => {
        resetFleetScopeMock();
        setMockUserAccess(FLEET_USER, { kind: 'fleets', fleetIds: [VALID_FLEET_ID] });
        heldPayments.fleetMembers = ['fleetMembers:write'];
      });

      afterEach(() => {
        heldPayments.fleetMembers = [];
        resetFleetScopeMock();
      });

      it('removes a member of its own fleet, re-checking its assignment in the service', async () => {
        mockFleetService.removeDriverFromFleet.mockResolvedValue({
          fleetId: VALID_FLEET_ID,
          driverId: 'drv_000000000001',
        });
        const res = await remove();
        expect(res.statusCode).toBe(200);
        expect(mockFleetService.removeDriverFromFleet).toHaveBeenCalledWith(
          VALID_FLEET_ID,
          'drv_000000000001',
          expect.anything(),
          { fleetUserId: FLEET_USER },
        );
        expect(mockRefuseMembership).not.toHaveBeenCalled();
      });

      it('answers 403 INSUFFICIENT_PERMISSIONS without fleetMembers:write', async () => {
        heldPayments.fleetMembers = ['fleetMembers:read'];
        const res = await remove();
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
        expect(mockFleetService.removeDriverFromFleet).not.toHaveBeenCalled();
      });

      it('answers 404 FLEET_NOT_FOUND for another fleet', async () => {
        const res = await remove('flt_000000000099');
        expect(res.statusCode).toBe(404);
        expect(res.json().code).toBe('FLEET_NOT_FOUND');
        expect(mockFleetService.removeDriverFromFleet).not.toHaveBeenCalled();
      });

      it('answers 404 FLEET_NOT_FOUND when the assignment is gone in the delete transaction', async () => {
        mockFleetService.removeDriverFromFleet.mockRejectedValue(
          new mockFleetService.FleetAssignmentLostError(),
        );
        const res = await remove();
        expect(res.statusCode).toBe(404);
        expect(res.json().code).toBe('FLEET_NOT_FOUND');
        expect(vi.mocked(writeAudit)).not.toHaveBeenCalled();
      });
    });
  });

  // --- GET /v1/fleets/:id/stations ---

  describe('GET /v1/fleets/:id/stations', () => {
    it('returns list of fleet stations', async () => {
      const stations = [
        {
          id: VALID_SECONDARY_ID,
          stationId: 'CS001',
          siteId: null,
          siteName: null,
          model: 'Model X',
          securityProfile: null,
          ocppProtocol: null,
          onboardingStatus: 'accepted',
          status: 'online',
          statusReason: null,
          connectorCount: 2,
          connectorTypes: ['CCS2'],
          isOnline: true,
          lastHeartbeat: null,
          createdAt: new Date('2026-01-15T10:00:00Z'),
        },
      ];
      mockFleetService.getFleetStations.mockResolvedValue({ data: stations, total: 1 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.total).toBe(1);
      expect(body.data).toHaveLength(1);
      expect(body.data[0].stationId).toBe('CS001');
      expect(mockFleetService.getFleetStations).toHaveBeenCalledWith(VALID_FLEET_ID, null, {
        limit: 10,
        offset: 0,
      });
    });

    it('returns empty data when no stations', async () => {
      mockFleetService.getFleetStations.mockResolvedValue({ data: [], total: 0 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ data: [], total: 0 });
    });

    it('asks the service for page 2', async () => {
      mockFleetService.getFleetStations.mockResolvedValue({ data: [], total: 25 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/stations?page=2&limit=20`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(mockFleetService.getFleetStations).toHaveBeenCalledWith(VALID_FLEET_ID, null, {
        limit: 20,
        offset: 20,
      });
    });

    it('refuses a limit above 100', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/stations?limit=101`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  // --- POST /v1/fleets/:id/stations ---

  describe('POST /v1/fleets/:id/stations', () => {
    it('adds station to fleet and returns 201', async () => {
      const record = { fleetId: VALID_FLEET_ID, stationId: 'sta_000000000001' };
      mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });
      mockFleetService.addStationToFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'sta_000000000001' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().stationId).toBe('sta_000000000001');
      // No Local Controller and no conformance test station.
      expect(isOperatorStation).toHaveBeenCalled();
    });

    it('returns 400 for missing stationId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });
  });

  // --- DELETE /v1/fleets/:id/stations/:stationId ---

  describe('DELETE /v1/fleets/:id/stations/:stationId', () => {
    it('removes station from fleet', async () => {
      const record = { fleetId: VALID_FLEET_ID, stationId: 'sta_000000000001' };
      mockFleetService.removeStationFromFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/stations/sta_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().stationId).toBe('sta_000000000001');
    });

    it('returns 404 when station not found in fleet', async () => {
      mockFleetService.removeStationFromFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/stations/sta_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  // --- GET /v1/fleets/:id/vehicles ---

  describe('GET /v1/fleets/:id/vehicles', () => {
    it('returns list of fleet vehicles', async () => {
      const vehicles = [
        {
          id: VALID_SECONDARY_ID,
          driverId: 'drv_000000000001',
          driverName: 'John Doe',
          make: 'Tesla',
          model: 'Model 3',
          year: '2023',
          vin: 'ABC123',
          licensePlate: 'XYZ',
        },
      ];
      mockFleetService.getFleetVehicles.mockResolvedValue({ data: vehicles, total: 1 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/vehicles`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].make).toBe('Tesla');
    });

    it('returns empty data when no vehicles', async () => {
      mockFleetService.getFleetVehicles.mockResolvedValue({ data: [], total: 0 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/vehicles`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('accepts every sort key in both directions', async () => {
      mockFleetService.getFleetVehicles.mockResolvedValue({ data: [], total: 0 });
      for (const sort of ['make', 'model', 'driver', 'year', 'vin', 'licensePlate']) {
        for (const order of ['asc', 'desc']) {
          const response = await app.inject({
            method: 'GET',
            url: `/fleets/${VALID_FLEET_ID}/vehicles?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
          expect(mockFleetService.getFleetVehicles).toHaveBeenLastCalledWith(
            VALID_FLEET_ID,
            1,
            10,
            { sort, order },
            { kind: 'sites', siteIds: null },
            { search: undefined },
          );
        }
      }
    });

    it('passes the search on and refuses one longer than a search takes', async () => {
      mockFleetService.getFleetVehicles.mockResolvedValue({ data: [], total: 0 });
      const get = (search: string) =>
        app.inject({
          method: 'GET',
          url: `/fleets/${VALID_FLEET_ID}/vehicles?search=${search}`,
          headers: { authorization: 'Bearer ' + token },
        });
      expect((await get('BUS')).statusCode).toBe(200);
      expect(mockFleetService.getFleetVehicles.mock.lastCall?.at(-1)).toEqual({ search: 'BUS' });
      expect((await get('x'.repeat(LIST_SEARCH_MAX))).statusCode).toBe(200);
      expect((await get('x'.repeat(LIST_SEARCH_MAX + 1))).statusCode).toBe(400);
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=vehicles.id', 'sort=make&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/fleets/${VALID_FLEET_ID}/vehicles?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });
  });

  // --- GET /v1/fleets/:id/sessions ---

  describe('GET /v1/fleets/:id/sessions', () => {
    it('returns paginated sessions', async () => {
      const sessionRow = {
        id: 'sess-1',
        stationId: 'CS001',
        stationName: null,
        siteName: null,
        evseId: null,
        unitName: null,
        connectorId: null,
        connectorType: null,
        co2AvoidedKg: '0.74',
        transactionId: null,
        status: 'completed',
        startedAt: null,
        endedAt: null,
        idleStartedAt: null,
        energyDeliveredWh: 5000,
        currentCostCents: 0,
        finalCostCents: null,
        currency: null,
      };
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [sessionRow], total: 1 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
    });

    it('passes page and limit to service', async () => {
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });

      await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions?page=2&limit=5`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(mockFleetService.getFleetSessions).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        2,
        5,
        { kind: 'sites', siteIds: null },
        {
          sort: undefined,
          order: undefined,
        },
        { from: null, to: null, days: null, driverId: undefined, tokenId: undefined },
        true,
      );
    });

    it('passes picked days to the service, and refuses them beside times', async () => {
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
      const get = (query: string) =>
        app.inject({
          method: 'GET',
          url: `/fleets/flt_000000000001/sessions?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
      const days = await get('fromDay=2026-11-01&toDay=2026-11-10&timeZone=Europe/Berlin');
      expect(days.statusCode).toBe(200);
      expect(mockFleetService.getFleetSessions.mock.calls[0]?.[5]).toMatchObject({
        days: { fromDay: '2026-11-01', toDay: '2026-11-10', timeZone: 'Europe/Berlin' },
      });
      expect((await get('fromDay=2026-11-01&from=2026-11-01T00:00:00Z')).statusCode).toBe(400);
    });

    it('passes the date range, member and card filters to the service', async () => {
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions?from=2026-11-01T00:00:00.000Z&to=2026-11-10T23:59:59.999Z&driverId=drv_000000000001&tokenId=dtk_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
      expect(mockFleetService.getFleetSessions.mock.calls[0]?.[5]).toEqual({
        from: new Date('2026-11-01T00:00:00.000Z'),
        to: new Date('2026-11-10T23:59:59.999Z'),
        days: null,
        driverId: 'drv_000000000001',
        tokenId: 'dtk_000000000001',
      });
    });

    it('refuses a range that ends before it starts and an id of another kind', async () => {
      const reversed = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions?from=2026-11-10T00:00:00.000Z&to=2026-11-01T00:00:00.000Z`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(reversed.statusCode).toBe(400);
      const wrongId = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions?tokenId=drv_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(wrongId.statusCode).toBe(400);
      expect(mockFleetService.getFleetSessions).not.toHaveBeenCalled();
    });

    it('accepts every session sort key in both directions and passes it on', async () => {
      for (const sort of [
        'sessionId',
        'station',
        'status',
        'startedAt',
        'duration',
        'energy',
        'cost',
      ]) {
        for (const order of ['asc', 'desc']) {
          mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
          const response = await app.inject({
            method: 'GET',
            url: `/fleets/${VALID_FLEET_ID}/sessions?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
          expect(mockFleetService.getFleetSessions).toHaveBeenLastCalledWith(
            VALID_FLEET_ID,
            1,
            10,
            { kind: 'sites', siteIds: null },
            { sort, order },
            { from: null, to: null, days: null, driverId: undefined, tokenId: undefined },
            true,
          );
        }
      }
    });

    it('refuses a session sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=driver', 'sort=charging_sessions.id', 'sort=energy&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/fleets/${VALID_FLEET_ID}/sessions?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns empty data when no sessions', async () => {
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });
  });

  // --- GET /v1/fleets/:id/metrics ---

  describe('GET /v1/fleets/:id/metrics', () => {
    it('returns fleet metrics', async () => {
      const metrics = {
        totalSessions: 10,
        completedSessions: 8,
        faultedSessions: 1,
        endedSessions: 10,
        sessionSuccessPercent: 80,
        totalEnergyWh: 50000,
        avgSessionDurationMinutes: 45,
        activeDrivers: 3,
        totalDrivers: 5,
        totalVehicles: 4,
        periodMonths: 12,
      };
      mockFleetService.getFleetMetrics.mockResolvedValue(metrics);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/metrics`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('totalSessions');
      expect(body).toHaveProperty('periodMonths');
      expect(body.totalSessions).toBe(10);
    });

    it('passes months query to service', async () => {
      mockFleetService.getFleetMetrics.mockResolvedValue({
        totalSessions: 0,
        completedSessions: 0,
        faultedSessions: 0,
        endedSessions: 0,
        sessionSuccessPercent: 0,
        totalEnergyWh: 0,
        avgSessionDurationMinutes: 0,
        activeDrivers: 0,
        totalDrivers: 0,
        totalVehicles: 0,
        periodMonths: 6,
      });

      await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/metrics?months=6`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(mockFleetService.getFleetMetrics).toHaveBeenCalledWith(VALID_FLEET_ID, 6, {
        kind: 'sites',
        siteIds: null,
      });
    });
  });

  // --- GET /v1/fleets/:id/energy-history ---

  describe('GET /v1/fleets/:id/energy-history', () => {
    it('returns energy history data', async () => {
      const rows = [
        { date: '2025-01-01', energyWh: 10000 },
        { date: '2025-01-02', energyWh: 15000 },
      ];
      mockFleetService.getFleetEnergyHistory.mockResolvedValue(rows);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/energy-history`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(2);
      expect(body[0]).toHaveProperty('date');
      expect(body[0]).toHaveProperty('energyWh');
    });

    it('passes days query to service', async () => {
      mockFleetService.getFleetEnergyHistory.mockResolvedValue([]);

      await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/energy-history?days=30`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(mockFleetService.getFleetEnergyHistory).toHaveBeenCalledWith(VALID_FLEET_ID, 30, {
        kind: 'sites',
        siteIds: null,
      });
    });
  });

  // --- GET /v1/fleets/:id/pricing-groups ---

  describe('GET /v1/fleets/:id/pricing-groups', () => {
    it('returns a single pricing group when one is assigned', async () => {
      const group = {
        id: VALID_SECONDARY_ID,
        name: 'Standard',
        description: 'Default',
        isDefault: true,
        tariffCount: 2,
      };
      mockFleetService.getFleetPricingGroup.mockResolvedValue(group);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.name).toBe('Standard');
      expect(body.tariffCount).toBe(2);
    });

    it('returns null when no pricing group assigned', async () => {
      mockFleetService.getFleetPricingGroup.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toBeNull();
    });
  });

  // --- POST /v1/fleets/:id/pricing-groups ---

  describe('POST /v1/fleets/:id/pricing-groups', () => {
    it('adds pricing group to fleet and returns 201', async () => {
      const record = { fleetId: VALID_FLEET_ID, pricingGroupId: 'pgr_000000000001' };
      mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });
      mockFleetService.addPricingGroupToFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
        payload: { pricingGroupId: 'pgr_000000000001' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().pricingGroupId).toBe('pgr_000000000001');
    });

    it.each([
      ['pricing_group_fleets_fleet_id_fleets_id_fk', 'FLEET_NOT_FOUND'],
      ['pricing_group_fleets_pricing_group_id_pricing_groups_id_fk', 'PRICING_GROUP_NOT_FOUND'],
    ])('names what was deleted meanwhile (%s)', async (constraint, code) => {
      mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });
      mockFleetService.addPricingGroupToFleet.mockRejectedValueOnce(
        Object.assign(new Error('fk'), { code: '23503', constraint_name: constraint }),
      );
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
        payload: { pricingGroupId: 'pgr_000000000001' },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe(code);
    });

    it('returns 400 for missing pricingGroupId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for invalid pricingGroupId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups`,
        headers: { authorization: 'Bearer ' + token },
        payload: { pricingGroupId: 'not-a-nanoid' },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  // --- DELETE /v1/fleets/:id/pricing-groups/:pricingGroupId ---

  describe('DELETE /v1/fleets/:id/pricing-groups/:pricingGroupId', () => {
    it('removes pricing group from fleet', async () => {
      const record = { fleetId: VALID_FLEET_ID, pricingGroupId: 'pgr_000000000001' };
      mockFleetService.removePricingGroupFromFleet.mockResolvedValue(record);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups/pgr_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().pricingGroupId).toBe('pgr_000000000001');
    });

    it('returns 404 when pricing group not found for fleet', async () => {
      mockFleetService.removePricingGroupFromFleet.mockResolvedValue(null);

      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups/pgr_000000000001`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('PRICING_ASSIGNMENT_NOT_FOUND');
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/pricing-groups/pgr_000000000001`,
      });
      expect(response.statusCode).toBe(401);
    });
  });

  // --- Site access: a user restricted to site OWN_SITE ---

  describe('site-restricted users', () => {
    const OWN_SITE = 'sit_000000000001';
    const OWN_STATION = 'sta_000000000001';
    const FOREIGN_STATION = 'sta_000000000002';
    const auth = () => ({ authorization: 'Bearer ' + token });

    beforeEach(() => {
      setMockUserSiteIds([OWN_SITE]);
      setMockStationSites({
        [OWN_STATION]: OWN_SITE,
        [FOREIGN_STATION]: 'sit_000000000002',
        sta_000000000003: null,
      });
    });
    afterEach(() => {
      resetSiteAccessMock();
    });

    it.each([
      ['PATCH', 'billing', { accountBillingEnabled: true }],
      ['PATCH', 'billing-profile', { autoInvoice: false }],
      ['GET', 'credit-limit', undefined],
      ['PATCH', 'credit-limit', { creditLimitCents: 1000, warningPercent: 80 }],
    ] as const)(
      'answers 404 FLEET_NOT_FOUND on %s /fleets/:id/%s',
      async (method, path, payload) => {
        const response = await app.inject({
          method,
          url: `/fleets/${VALID_FLEET_ID}/${path}`,
          headers: auth(),
          ...(payload != null ? { payload } : {}),
        });

        expect(response.statusCode).toBe(404);
        expect(response.json().code).toBe('FLEET_NOT_FOUND');
        expect(mockFleetService.setFleetAccountBilling).not.toHaveBeenCalled();
        expect(mockFleetService.updateFleetBillingProfile).not.toHaveBeenCalled();
        expect(mockFleetService.getFleetCreditLimit).not.toHaveBeenCalled();
        expect(mockFleetService.setFleetCreditLimit).not.toHaveBeenCalled();
      },
    );

    it.each([FOREIGN_STATION, 'sta_000000000003'])(
      'answers 404 STATION_NOT_FOUND when adding station %s outside its sites',
      async (stationId) => {
        mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });

        const response = await app.inject({
          method: 'POST',
          url: `/fleets/${VALID_FLEET_ID}/stations`,
          headers: auth(),
          payload: { stationId },
        });

        expect(response.statusCode).toBe(404);
        expect(response.json().code).toBe('STATION_NOT_FOUND');
        expect(mockFleetService.addStationToFleet).not.toHaveBeenCalled();
      },
    );

    it('adds a station at its own site', async () => {
      mockFleetService.getFleet.mockResolvedValue({ id: VALID_FLEET_ID, name: 'Fleet 1' });
      mockFleetService.addStationToFleet.mockResolvedValue({
        fleetId: VALID_FLEET_ID,
        stationId: OWN_STATION,
      });

      const response = await app.inject({
        method: 'POST',
        url: `/fleets/${VALID_FLEET_ID}/stations`,
        headers: auth(),
        payload: { stationId: OWN_STATION },
      });

      expect(response.statusCode).toBe(201);
    });

    it('answers 404 STATION_NOT_FOUND when removing a station outside its sites', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/fleets/${VALID_FLEET_ID}/stations/${FOREIGN_STATION}`,
        headers: auth(),
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
      expect(mockFleetService.removeStationFromFleet).not.toHaveBeenCalled();
    });

    it("scopes the stations, sessions, metrics and energy history to the user's sites", async () => {
      mockFleetService.getFleetStations.mockResolvedValue({ data: [], total: 0 });
      mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
      mockFleetService.getFleetMetrics.mockResolvedValue({
        totalSessions: 0,
        completedSessions: 0,
        faultedSessions: 0,
        endedSessions: 0,
        sessionSuccessPercent: 100,
        totalEnergyWh: 0,
        avgSessionDurationMinutes: 0,
        activeDrivers: 0,
        totalDrivers: 0,
        totalVehicles: 0,
        periodMonths: 6,
      });
      mockFleetService.getFleetEnergyHistory.mockResolvedValue([]);

      for (const path of ['stations', 'sessions', 'metrics', 'energy-history']) {
        const response = await app.inject({
          method: 'GET',
          url: `/fleets/${VALID_FLEET_ID}/${path}`,
          headers: auth(),
        });
        expect(response.statusCode).toBe(200);
      }

      expect(mockFleetService.getFleetStations).toHaveBeenCalledWith(VALID_FLEET_ID, [OWN_SITE], {
        limit: 10,
        offset: 0,
      });
      expect(mockFleetService.getFleetSessions).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        1,
        expect.any(Number),
        { kind: 'sites', siteIds: [OWN_SITE] },
        expect.any(Object),
        expect.any(Object),
        true,
      );
      expect(mockFleetService.getFleetMetrics).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        expect.any(Number),
        { kind: 'sites', siteIds: [OWN_SITE] },
      );
      expect(mockFleetService.getFleetEnergyHistory).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        expect.any(Number),
        { kind: 'sites', siteIds: [OWN_SITE] },
      );
    });
  });
});

describe('Fleet routes - site-restricted user', () => {
  let app: FastifyInstance;
  let token: string;
  const auth = () => ({ authorization: 'Bearer ' + token });
  const fleet = {
    id: VALID_FLEET_ID,
    name: 'Fleet A',
    description: null,
    accountBillingEnabled: true,
    ...BILLING_PROFILE,
    creditLimitCents: 5000,
    creditLimitWarningPercent: 80,
    accountInvoiceRecipient: 'member',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteAccessMock();
    mockRefuseMembership.mockResolvedValue(false);
  });

  it('GET /fleets passes the user sites so the station count is scoped', async () => {
    setMockUserSiteIds(['sit_a']);
    mockFleetService.listFleets.mockResolvedValue({ data: [], total: 0 });
    await app.inject({ method: 'GET', url: '/fleets', headers: auth() });
    expect(mockFleetService.listFleets).toHaveBeenCalledWith(expect.anything(), {
      kind: 'sites',
      siteIds: ['sit_a'],
    });
  });

  it('GET /fleets/:id omits the billing profile and credit limit for a restricted user', async () => {
    setMockUserSiteIds(['sit_a']);
    mockFleetService.getFleet.mockResolvedValue(fleet);
    mockFleetService.fleetHasPricingGroup.mockResolvedValue(true);
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      id: VALID_FLEET_ID,
      accountBillingEnabled: true,
      hasPricingGroup: true,
    });
    for (const key of [
      'billingContactEmails',
      'billingLegalName',
      'billingTaxId',
      'paymentTermsDays',
      'autoInvoice',
      'creditLimitCents',
      'creditLimitWarningPercent',
      'accountInvoiceRecipient',
    ]) {
      expect(body).not.toHaveProperty(key);
    }
  });

  it('GET /fleets/:id keeps the billing fields for an all-site user', async () => {
    mockFleetService.getFleet.mockResolvedValue(fleet);
    mockFleetService.fleetHasPricingGroup.mockResolvedValue(false);
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}`,
      headers: auth(),
    });
    expect(res.json()).toMatchObject({
      creditLimitCents: 5000,
      accountInvoiceRecipient: 'member',
      hasPricingGroup: false,
    });
    expect(res.json()).toHaveProperty('billingContactEmails');
  });

  it('DELETE /fleets/:id answers 404 FLEET_NOT_FOUND and deletes nothing', async () => {
    setMockUserSiteIds(['sit_a']);
    const res = await app.inject({
      method: 'DELETE',
      url: `/fleets/${VALID_FLEET_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(mockFleetService.deleteFleet).not.toHaveBeenCalled();
  });

  it('PATCH /fleets/:id/drivers/:driverId (opt-out) answers 404 FLEET_NOT_FOUND', async () => {
    setMockUserSiteIds(['sit_a']);
    const res = await app.inject({
      method: 'PATCH',
      url: `/fleets/${VALID_FLEET_ID}/drivers/${VALID_SECONDARY_ID}`,
      headers: auth(),
      payload: { accountBillingOptOut: true },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(mockFleetService.setMemberBillingOptOut).not.toHaveBeenCalled();
  });

  it('POST /fleets/:id/drivers stops when the membership guard refuses', async () => {
    setMockUserSiteIds(['sit_a']);
    mockRefuseMembership.mockImplementation(
      async (
        _req: unknown,
        reply: { status: (c: number) => { send: (b: unknown) => unknown } },
      ) => {
        await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
        return true;
      },
    );
    const res = await app.inject({
      method: 'POST',
      url: `/fleets/${VALID_FLEET_ID}/drivers`,
      headers: auth(),
      payload: { driverId: VALID_SECONDARY_ID },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(mockRefuseMembership).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      VALID_FLEET_ID,
    );
    expect(mockFleetService.addDriverToFleet).not.toHaveBeenCalled();
  });

  it('DELETE /fleets/:id/drivers/:driverId stops when the membership guard refuses', async () => {
    setMockUserSiteIds(['sit_a']);
    mockRefuseMembership.mockImplementation(
      async (
        _req: unknown,
        reply: { status: (c: number) => { send: (b: unknown) => unknown } },
      ) => {
        await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
        return true;
      },
    );
    const res = await app.inject({
      method: 'DELETE',
      url: `/fleets/${VALID_FLEET_ID}/drivers/${VALID_SECONDARY_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(mockFleetService.removeDriverFromFleet).not.toHaveBeenCalled();
  });
});

describe('Fleet feature toggle guard', () => {
  it('returns 403 FLEET_DISABLED when fleet is disabled', async () => {
    const guardApp = Fastify();
    await registerAuth(guardApp);
    await guardApp.register(fleetRoutes);
    guardApp.addHook('onRequest', async (_request, reply) => {
      await reply.status(403).send({ error: 'Fleet is disabled', code: 'FLEET_DISABLED' });
    });
    await guardApp.ready();

    const token = guardApp.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
    const response = await guardApp.inject({
      method: 'GET',
      url: '/fleets',
      headers: { authorization: 'Bearer ' + token },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().code).toBe('FLEET_DISABLED');
    await guardApp.close();
  });
});

describe('Fleet routes - fleet user (access scope fleets)', () => {
  const OTHER_FLEET_ID = 'flt_000000000099';
  const FLEET_READER = { kind: 'fleets', fleetIds: [VALID_FLEET_ID], paymentsRead: true };
  let app: FastifyInstance;
  let token: string;
  const auth = () => ({ authorization: 'Bearer ' + token });
  const fleet = {
    id: VALID_FLEET_ID,
    name: 'Fleet A',
    description: null,
    accountBillingEnabled: true,
    ...BILLING_PROFILE,
    creditLimitCents: 5000,
    creditLimitWarningPercent: 80,
    accountInvoiceRecipient: 'fleet',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteAccessMock();
    resetFleetScopeMock();
    // A fleet user has no sites (getUserSiteIds answers []).
    setMockUserSiteIds([]);
    setMockUserAccess(VALID_USER_ID, { kind: 'fleets', fleetIds: [VALID_FLEET_ID] });
  });

  it('exports the fleet sessions without RFID card values, and refuses another fleet', async () => {
    mockFleetService.listFleetSessionsForExport.mockResolvedValue({
      limited: 'rows',
      rows: [
        {
          id: 'ses_000000000001',
          status: 'completed',
          startedAt: new Date('2026-11-02T10:00:00Z'),
          endedAt: null,
          energyDeliveredWh: 1000,
          siteName: 'Depot',
          stationName: 'CS-1',
          unitName: null,
          evseId: 1,
          connectorId: 1,
          connectorType: 'CCS2',
          driverName: 'Ana Lopez',
          cardLabel: null,
          idToken: null,
          transactionId: null,
          currentCostCents: null,
          finalCostCents: 500,
          currency: 'USD',
        },
      ],
    });
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/sessions/export?driverId=drv_000000000001`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body).toContain('ses_000000000001');
    expect(res.body).toContain('cost,currency');
    expect(res.body).not.toContain('rfidCard');
    expect(res.headers['x-export-limited']).toBe('rows');
    const [fleetArg, reader, range, filters] = mockFleetService.listFleetSessionsForExport.mock
      .calls[0] as [string, unknown, { from: Date; to: Date }, { driverId: string }];
    expect(fleetArg).toBe(VALID_FLEET_ID);
    expect(reader).toEqual(FLEET_READER);
    expect(filters.driverId).toBe('drv_000000000001');
    expect(range.to.getTime() - range.from.getTime()).toBe(366 * 86_400_000);

    const other = await app.inject({
      method: 'GET',
      url: `/fleets/${OTHER_FLEET_ID}/sessions/export`,
      headers: auth(),
    });
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('FLEET_NOT_FOUND');

    const tooLong = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/sessions/export?from=2025-01-01T00:00:00Z&to=2026-11-01T00:00:00Z`,
      headers: auth(),
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json().code).toBe('SESSION_EXPORT_RANGE_TOO_LONG');
  });

  it('lists only the assigned fleets through the fleet reader', async () => {
    mockFleetService.listFleets.mockResolvedValue({ data: [], total: 0 });
    const res = await app.inject({ method: 'GET', url: '/fleets', headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(mockFleetService.listFleets).toHaveBeenCalledWith(expect.anything(), FLEET_READER);
  });

  it('reads its own fleet without the billing profile and credit fields', async () => {
    mockFleetService.getFleet.mockResolvedValue(fleet);
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.name).toBe('Fleet A');
    expect(body).not.toHaveProperty('billingContactEmails');
    expect(body).not.toHaveProperty('creditLimitCents');
    expect(body).not.toHaveProperty('accountInvoiceRecipient');
  });

  describe('billing profile (fleetBilling:write)', () => {
    afterEach(() => {
      heldPayments.fleetBilling = false;
      heldPayments.read = true;
    });

    it('reads the billing profile fields it may edit, never the credit or terms', async () => {
      heldPayments.fleetBilling = true;
      mockFleetService.getFleet.mockResolvedValue(fleet);
      const res = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveProperty('billingContactEmails');
      expect(body).toHaveProperty('billingTaxId');
      expect(body).toHaveProperty('invoiceLanguage');
      expect(body).not.toHaveProperty('paymentTermsDays');
      expect(body).not.toHaveProperty('autoInvoice');
      expect(body).not.toHaveProperty('creditLimitCents');
      expect(body).not.toHaveProperty('accountInvoiceRecipient');
    });

    it('updates the contacts and the VAT ID of its own fleet, checked on the locked row', async () => {
      heldPayments.fleetBilling = true;
      heldPayments.read = false;
      mockFleetService.updateFleetBillingProfile.mockResolvedValue(fleet);
      const res = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: auth(),
        payload: { billingContactEmails: ['ap@fleet.example'], billingTaxId: 'DE123456789' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).not.toHaveProperty('creditLimitCents');
      expect(res.json()).not.toHaveProperty('paymentTermsDays');
      expect(mockFleetService.updateFleetBillingProfile).toHaveBeenCalledWith(
        VALID_FLEET_ID,
        { billingContactEmails: ['ap@fleet.example'], billingTaxId: 'DE123456789' },
        expect.objectContaining({ fleetUserId: VALID_USER_ID }),
      );
    });

    it('refuses the payment terms, automatic invoicing and the invoice date', async () => {
      heldPayments.fleetBilling = true;
      for (const payload of [
        { paymentTermsDays: 30 },
        { autoInvoice: true },
        { invoiceDateMode: 'period_end' },
      ]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
          headers: auth(),
          payload,
        });
        expect(res.statusCode).toBe(403);
        expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
      }
      expect(mockFleetService.updateFleetBillingProfile).not.toHaveBeenCalled();
    });

    it('refuses a fleet user without fleetBilling:write, and another fleet', async () => {
      heldPayments.read = false;
      const res = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: auth(),
        payload: { billingTaxId: 'X' },
      });
      expect(res.statusCode).toBe(403);
      heldPayments.fleetBilling = true;
      const other = await app.inject({
        method: 'PATCH',
        url: `/fleets/${OTHER_FLEET_ID}/billing-profile`,
        headers: auth(),
        payload: { billingTaxId: 'X' },
      });
      expect(other.statusCode).toBe(404);
      expect(other.json().code).toBe('FLEET_NOT_FOUND');
      expect(mockFleetService.updateFleetBillingProfile).not.toHaveBeenCalled();
    });

    it('answers 404 when the service finds the assignment gone under the lock', async () => {
      heldPayments.fleetBilling = true;
      mockFleetService.updateFleetBillingProfile.mockResolvedValue(null);
      const res = await app.inject({
        method: 'PATCH',
        url: `/fleets/${VALID_FLEET_ID}/billing-profile`,
        headers: auth(),
        payload: { billingTaxId: 'X' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('FLEET_NOT_FOUND');
    });
  });

  it.each([
    '',
    '/drivers',
    '/vehicles',
    '/sessions',
    '/metrics',
    '/energy-history',
    '/credit-limit',
  ])('answers 404 FLEET_NOT_FOUND for another fleet on GET /fleets/:id%s', async (suffix) => {
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${OTHER_FLEET_ID}${suffix}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(mockFleetService.getFleet).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetDrivers).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetVehicles).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetSessions).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetMetrics).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetEnergyHistory).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetCreditLimit).not.toHaveBeenCalled();
  });

  it('refuses to sort by a field a fleet user is not shown, before any read', async () => {
    for (const url of [
      `/fleets/${VALID_FLEET_ID}/drivers?sort=email`,
      `/fleets/${VALID_FLEET_ID}/drivers?sort=phone&order=desc`,
      `/fleets/${VALID_FLEET_ID}/vehicles?sort=vin`,
    ]) {
      const res = await app.inject({ method: 'GET', url, headers: auth() });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
    }
    expect(mockFleetService.getFleetDrivers).not.toHaveBeenCalled();
    expect(mockFleetService.getFleetVehicles).not.toHaveBeenCalled();
    // Cost is shown with payments:read, so it sorts then, and not without it.
    mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
    const withPayments = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/sessions?sort=cost`,
      headers: auth(),
    });
    expect(withPayments.statusCode).toBe(200);
    heldPayments.read = false;
    try {
      const without = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}/sessions?sort=cost`,
        headers: auth(),
      });
      expect(without.statusCode).toBe(400);
    } finally {
      heldPayments.read = true;
    }
    mockFleetService.getFleetDrivers.mockResolvedValue({ data: [], total: 0 });
    const byName = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/drivers?sort=name`,
      headers: auth(),
    });
    expect(byName.statusCode).toBe(200);
  });

  it('lists the members of its fleet with the fleet reader (no contact fields)', async () => {
    mockFleetService.getFleetDrivers.mockResolvedValue({
      data: [{ id: VALID_SECONDARY_ID, firstName: 'Ana', lastName: 'Lee', isActive: true }],
      total: 1,
    });
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/drivers`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data[0]).toEqual({
      id: VALID_SECONDARY_ID,
      firstName: 'Ana',
      lastName: 'Lee',
      isActive: true,
    });
    expect(mockFleetService.getFleetDrivers).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      1,
      expect.any(Number),
      expect.any(Object),
      FLEET_READER,
      { search: undefined, active: false },
    );
  });

  it('reads the sessions, metrics and energy history of its fleet as a fleet reader', async () => {
    mockFleetService.getFleetSessions.mockResolvedValue({ data: [], total: 0 });
    mockFleetService.getFleetMetrics.mockResolvedValue({
      totalSessions: 0,
      completedSessions: 0,
      faultedSessions: 0,
      endedSessions: 0,
      sessionSuccessPercent: 100,
      totalEnergyWh: 0,
      avgSessionDurationMinutes: 0,
      activeDrivers: 0,
      totalDrivers: 0,
      totalVehicles: 0,
      periodMonths: 6,
    });
    mockFleetService.getFleetEnergyHistory.mockResolvedValue([]);
    for (const suffix of ['/sessions', '/metrics', '/energy-history']) {
      const res = await app.inject({
        method: 'GET',
        url: `/fleets/${VALID_FLEET_ID}${suffix}`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
    }
    expect(mockFleetService.getFleetSessions).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      1,
      expect.any(Number),
      FLEET_READER,
      expect.any(Object),
      expect.any(Object),
      true,
    );
    expect(mockFleetService.getFleetMetrics).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      expect.any(Number),
      FLEET_READER,
    );
    expect(mockFleetService.getFleetEnergyHistory).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      expect.any(Number),
      FLEET_READER,
    );
  });

  it('reads the credit limit of its own fleet without access to every site', async () => {
    mockFleetService.getFleetCreditLimit.mockResolvedValue({
      creditLimitCents: 5000,
      warningPercent: 80,
      exposure: {
        unbilledCents: 0,
        invoicedCents: 0,
        runningCents: 0,
        totalCents: 0,
        currency: 'EUR',
      },
      level: 'ok',
    });
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/credit-limit`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().creditLimitCents).toBe(5000);
  });

  it('marks exactly the fleet user read routes as fleet scope', () => {
    const scoped: string[] = [];
    const probe = Fastify();
    probe.addHook('onRoute', (route) => {
      const config = route.config as { fleetScope?: boolean } | undefined;
      if (config?.fleetScope === true && route.method !== 'HEAD') {
        scoped.push(`${String(route.method)} ${route.url}`);
      }
    });
    fleetRoutes(probe);
    expect(scoped.sort()).toEqual(
      [
        'GET /fleets',
        'GET /fleets/:id',
        'GET /fleets/:id/credit-limit',
        'GET /fleets/:id/drivers',
        'GET /fleets/:id/energy-history',
        'GET /fleets/:id/metrics',
        'GET /fleets/:id/sessions',
        'GET /fleets/:id/sessions/:sessionId',
        'GET /fleets/:id/sessions/export',
        'GET /fleets/:id/vehicles',
        'PATCH /fleets/:id/billing-profile',
        // Fleet users with fleetMembers:write remove members of their own fleets.
        'DELETE /fleets/:id/drivers/:driverId',
      ].sort(),
    );
  });
});

describe('Fleet routes - reduced session view for fleet users', () => {
  const SESSION_ID = 'ses_000000000001';
  let app: FastifyInstance;
  let token: string;
  const auth = () => ({ authorization: 'Bearer ' + token });
  const view = {
    id: SESSION_ID,
    status: 'completed',
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T11:00:00.000Z',
    energyDeliveredWh: 12000,
    siteName: 'Depot',
    stationName: 'CS-1',
    unitName: null,
    evseId: 1,
    connectorId: 1,
    connectorType: 'CCS2',
    driverName: null,
    cardLabel: 'Van 12',
  };

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteAccessMock();
    resetFleetScopeMock();
    heldPayments.read = false;
    setMockUserSiteIds([]);
    setMockUserAccess(VALID_USER_ID, { kind: 'fleets', fleetIds: [VALID_FLEET_ID] });
  });
  afterAll(() => {
    heldPayments.read = true;
  });

  it('reads a session of its fleet without the cost when it lacks payments:read', async () => {
    mockFleetService.getFleetSession.mockResolvedValue(view);
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/sessions/${SESSION_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(view);
    expect(mockFleetService.getFleetSession).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      SESSION_ID,
      { kind: 'fleets', fleetIds: [VALID_FLEET_ID], paymentsRead: false },
      false,
    );
  });

  it('answers 404 SESSION_NOT_FOUND for a session outside its fleet session list', async () => {
    mockFleetService.getFleetSession.mockResolvedValue(null);
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/sessions/${SESSION_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('SESSION_NOT_FOUND');
  });

  it('answers 404 FLEET_NOT_FOUND for a session of another fleet', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/flt_000000000099/sessions/${SESSION_ID}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(mockFleetService.getFleetSession).not.toHaveBeenCalled();
  });

  it('passes the fleet reader to the vehicle list', async () => {
    mockFleetService.getFleetVehicles.mockResolvedValue({ data: [], total: 0 });
    const res = await app.inject({
      method: 'GET',
      url: `/fleets/${VALID_FLEET_ID}/vehicles`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(mockFleetService.getFleetVehicles).toHaveBeenCalledWith(
      VALID_FLEET_ID,
      1,
      expect.any(Number),
      expect.any(Object),
      { kind: 'fleets', fleetIds: [VALID_FLEET_ID], paymentsRead: false },
      { search: undefined },
    );
  });
});
