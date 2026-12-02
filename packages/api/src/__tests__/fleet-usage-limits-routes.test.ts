// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// GET and PATCH /v1/fleets/:id/usage-limits: permissions (decision D5), the
// spend values hidden without payments:read, the 404 of a site-restricted
// operator and of a fleet user outside its fleets, and the value bounds.

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { USAGE_LIMIT_BOUNDS } from '@evtivity/lib/fleet-usage-limits';

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);
vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);
vi.mock('../middleware/rbac.js', async () =>
  (await import('./helpers/rbac-permission-mock.js')).rbacPermissionMock(),
);

const { getFleetUsageLimits, setFleetUsageLimits } = vi.hoisted(() => ({
  getFleetUsageLimits: vi.fn(),
  setFleetUsageLimits: vi.fn(),
}));
vi.mock('../services/fleet.service.js', () => ({ getFleetUsageLimits, setFleetUsageLimits }));

import { registerAuth } from '../plugins/auth.js';
import { fleetUsageLimitRoutes } from '../routes/fleet-usage-limits.js';
import { setMockPermissions } from './helpers/rbac-permission-mock.js';
import { resetSiteAccessMock, setMockUserSiteIds } from './helpers/site-access-mock.js';
import { resetFleetScopeMock, setMockUserAccess } from './helpers/fleet-scope-mock.js';

const FLEET = 'flt_000000000001';
const OTHER_FLEET = 'flt_000000000002';
const USER = 'usr_000000000001';
const URL = `/fleets/${FLEET}/usage-limits`;

const VIEW = {
  dailySessionLimit: 10,
  concurrentSessionLimit: 3,
  monthlyEnergyLimitKwh: 500,
  monthlySpendLimitCents: 100_000,
  memberMonthlySpendLimitCents: 20_000,
  usageAlertPercent: 80,
  usage: [
    { kind: 'daily_sessions', limit: 10, used: 4 },
    { kind: 'energy', limit: 500, used: 123.456 },
    { kind: 'pool_spend', limit: 100_000, used: 81_000 },
  ],
};

describe('fleet usage limit routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    fleetUsageLimitRoutes(app);
    await app.ready();
    token = app.jwt.sign({ userId: USER, roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetSiteAccessMock();
    resetFleetScopeMock();
    getFleetUsageLimits.mockResolvedValue(structuredClone(VIEW));
    setFleetUsageLimits.mockResolvedValue(structuredClone(VIEW));
  });

  const get = () =>
    app.inject({ method: 'GET', url: URL, headers: { authorization: `Bearer ${token}` } });
  const patch = (payload: Record<string, unknown>, url = URL) =>
    app.inject({ method: 'PATCH', url, headers: { authorization: `Bearer ${token}` }, payload });

  describe('GET', () => {
    it('returns every value with payments:read', async () => {
      setMockPermissions(['fleets:read', 'payments:read']);
      const res = await get();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(VIEW);
      expect(getFleetUsageLimits).toHaveBeenCalledWith(FLEET);
    });

    it('nulls the spend limits and the pool spend use without payments:read', async () => {
      setMockPermissions(['fleets:read']);
      const res = await get();
      expect(res.statusCode).toBe(200);
      const body = res.json<typeof VIEW>();
      expect(body.monthlySpendLimitCents).toBeNull();
      expect(body.memberMonthlySpendLimitCents).toBeNull();
      expect(body.usage).toEqual([
        { kind: 'daily_sessions', limit: 10, used: 4 },
        { kind: 'energy', limit: 500, used: 123.456 },
        { kind: 'pool_spend', limit: null, used: null },
      ]);
      expect(body.dailySessionLimit).toBe(10);
    });

    it('needs fleets:read', async () => {
      setMockPermissions([]);
      const res = await get();
      expect(res.statusCode).toBe(403);
      expect(getFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('answers 404 FLEET_NOT_FOUND to a site-restricted operator without reading', async () => {
      setMockPermissions(['fleets:read', 'payments:read']);
      setMockUserSiteIds(['sit_000000000001']);
      const res = await get();
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
      expect(getFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('lets a fleet user read only its assigned fleet', async () => {
      setMockPermissions(['fleets:read']);
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [OTHER_FLEET] });
      const res = await get();
      expect(res.statusCode).toBe(404);
      expect(getFleetUsageLimits).not.toHaveBeenCalled();

      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      expect((await get()).statusCode).toBe(200);
    });

    it('answers 404 for a missing fleet', async () => {
      setMockPermissions(['fleets:read']);
      getFleetUsageLimits.mockResolvedValue(null);
      const res = await get();
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
    });
  });

  describe('PATCH permissions (D5)', () => {
    it.each([
      [['fleets:read']],
      [['fleets:write']],
      [['fleets:read', 'payments:write']],
      [['fleets:read', 'fleetBilling:write']],
    ])('refuses an operator with %j', async (perms) => {
      setMockPermissions(perms);
      const res = await patch({ dailySessionLimit: 5 });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('lets an operator with fleets:write and payments:write set the limits', async () => {
      setMockPermissions(['fleets:write', 'payments:write']);
      const res = await patch({ dailySessionLimit: 5, monthlySpendLimitCents: null });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(VIEW);
      expect(setFleetUsageLimits).toHaveBeenCalledWith(
        FLEET,
        {
          dailySessionLimit: 5,
          concurrentSessionLimit: undefined,
          monthlyEnergyLimitKwh: undefined,
          monthlySpendLimitCents: null,
          memberMonthlySpendLimitCents: undefined,
          usageAlertPercent: undefined,
        },
        expect.objectContaining({ fleetUserId: undefined }),
      );
    });

    it('refuses a fleet user without fleetBilling:write', async () => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      setMockPermissions(['fleets:read', 'fleets:write', 'payments:write']);
      const res = await patch({ dailySessionLimit: 5 });
      expect(res.statusCode).toBe(403);
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('lets a fleet user with fleetBilling:write set its own fleet, under the lock', async () => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      setMockPermissions(['fleets:read', 'fleetBilling:write']);
      const res = await patch({ usageAlertPercent: 90 });
      expect(res.statusCode).toBe(200);
      expect(setFleetUsageLimits).toHaveBeenCalledWith(
        FLEET,
        expect.objectContaining({ usageAlertPercent: 90 }),
        expect.objectContaining({ fleetUserId: USER }),
      );
    });

    it('answers 404 to a fleet user on another fleet', async () => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [OTHER_FLEET] });
      setMockPermissions(['fleets:read', 'fleetBilling:write']);
      const res = await patch({ dailySessionLimit: 5 });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('answers 404 to a site-restricted operator', async () => {
      setMockPermissions(['fleets:write', 'payments:write']);
      setMockUserSiteIds(['sit_000000000001']);
      const res = await patch({ dailySessionLimit: 5 });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('answers 404 when the writer finds no fleet (or no assignment under the lock)', async () => {
      setMockPermissions(['fleets:write', 'payments:write']);
      setFleetUsageLimits.mockResolvedValue(null);
      const res = await patch({ dailySessionLimit: 5 });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
    });

    it.each([
      [{ monthlySpendLimitCents: 5000 }],
      [{ memberMonthlySpendLimitCents: null }],
      [{ dailySessionLimit: 5, monthlySpendLimitCents: null }],
    ])('refuses a spend write %j from a fleet user without payments:read (L-F4)', async (body) => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      setMockPermissions(['fleets:read', 'fleetBilling:write']);
      const res = await patch(body);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('lets a fleet user with payments:read write the spend limits', async () => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      setMockPermissions(['fleets:read', 'fleetBilling:write', 'payments:read']);
      const res = await patch({ memberMonthlySpendLimitCents: 2500 });
      expect(res.statusCode).toBe(200);
      expect(setFleetUsageLimits).toHaveBeenCalledWith(
        FLEET,
        expect.objectContaining({ memberMonthlySpendLimitCents: 2500 }),
        expect.objectContaining({ fleetUserId: USER }),
      );
    });

    it('hides the spend values in the reply without payments:read', async () => {
      setMockUserAccess(USER, { kind: 'fleets', fleetIds: [FLEET] });
      setMockPermissions(['fleets:read', 'fleetBilling:write']);
      const body = (await patch({ dailySessionLimit: 5 })).json<typeof VIEW>();
      expect(body.monthlySpendLimitCents).toBeNull();
      expect(body.memberMonthlySpendLimitCents).toBeNull();
      expect(body.usage.find((s) => s.kind === 'pool_spend')).toEqual({
        kind: 'pool_spend',
        limit: null,
        used: null,
      });
    });
  });

  describe('PATCH bounds', () => {
    const fields = [
      ['dailySessionLimit', USAGE_LIMIT_BOUNDS.fleetDailySessions],
      ['concurrentSessionLimit', USAGE_LIMIT_BOUNDS.fleetConcurrentSessions],
      ['monthlyEnergyLimitKwh', USAGE_LIMIT_BOUNDS.fleetMonthlyEnergyKwh],
      ['monthlySpendLimitCents', USAGE_LIMIT_BOUNDS.fleetMonthlySpendCents],
      ['memberMonthlySpendLimitCents', USAGE_LIMIT_BOUNDS.memberMonthlySpendCents],
      ['usageAlertPercent', USAGE_LIMIT_BOUNDS.alertPercent],
    ] as const;

    beforeEach(() => {
      setMockPermissions(['fleets:write', 'payments:write']);
    });

    it.each(fields)('%s accepts its min and max', async (field, bounds) => {
      expect((await patch({ [field]: bounds.min })).statusCode).toBe(200);
      expect((await patch({ [field]: bounds.max })).statusCode).toBe(200);
    });

    it.each(fields)('%s refuses below min, above max and a fraction', async (field, bounds) => {
      for (const value of [bounds.min - 1, bounds.max + 1, bounds.min + 0.5]) {
        expect((await patch({ [field]: value })).statusCode).toBe(400);
      }
      expect(setFleetUsageLimits).not.toHaveBeenCalled();
    });

    it('accepts null on each limit but not on the alert percent', async () => {
      for (const [field] of fields.slice(0, 5)) {
        expect((await patch({ [field]: null })).statusCode).toBe(200);
      }
      expect((await patch({ usageAlertPercent: null })).statusCode).toBe(400);
    });
  });
});
