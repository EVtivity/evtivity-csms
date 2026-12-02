// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import type { FastifyInstance } from 'fastify';

const svc = vi.hoisted(() => ({
  listDriverInvitations: vi.fn(),
  acceptFleetInvitation: vi.fn(),
  declineFleetInvitation: vi.fn(),
  getInvitationByToken: vi.fn(),
  registerWithFleetInvitation: vi.fn(),
}));
vi.mock('../services/fleet-invitation.service.js', () => svc);
vi.mock('@evtivity/database', () => ({
  getPasswordPolicy: vi.fn(() =>
    Promise.resolve({
      minLength: 12,
      requireUppercase: true,
      requireLowercase: true,
      requireNumber: true,
      requireSymbol: false,
    }),
  ),
}));

import { AppError } from '@evtivity/lib';
import { registerAuth } from '../plugins/auth.js';
import { registerPortalCsrf } from '../plugins/csrf.js';
import { config } from '../lib/config.js';
import { portalFleetInvitationRoutes } from '../routes/portal/fleet-invitations.js';

const DRIVER = 'drv_000000000001';
const INVITATION = 'fiv_000000000001';
const TOKEN = 'a'.repeat(64);
const PASSWORD = 'Correct-Horse-9-Battery';

let app: FastifyInstance;
let driverAuth: Record<string, string>;
const routes = new Map<string, { rateLimit?: unknown }>();

beforeAll(async () => {
  app = Fastify();
  await app.register(cookie);
  await registerAuth(app);
  registerPortalCsrf(app);
  app.addHook('onRoute', (route) => {
    routes.set(`${String(route.method)} ${route.url}`, route.config ?? {});
  });
  await app.register(
    (v1, _opts, done) => {
      portalFleetInvitationRoutes(v1);
      done();
    },
    { prefix: '/v1' },
  );
  await app.ready();
  driverAuth = {
    authorization: `Bearer ${app.jwt.sign({ driverId: DRIVER, type: 'driver' })}`,
  };
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  svc.listDriverInvitations.mockResolvedValue([]);
  svc.acceptFleetInvitation.mockResolvedValue({
    id: INVITATION,
    status: 'accepted',
    fleetId: 'flt_000000000001',
  });
  svc.declineFleetInvitation.mockResolvedValue({ id: INVITATION, status: 'declined' });
  svc.registerWithFleetInvitation.mockResolvedValue({ fleetId: 'flt_000000000001' });
});

describe('driver invitation routes', () => {
  it('lists the invitations of the signed-in driver', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/portal/fleet-invitations',
      headers: driverAuth,
    });
    expect(res.statusCode).toBe(200);
    expect(svc.listDriverInvitations).toHaveBeenCalledWith(DRIVER);
  });

  it('refuses an operator token and no token', async () => {
    const operator = `Bearer ${app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_1' })}`;
    const cases: Array<[string | undefined, number]> = [
      [operator, 403],
      // No bearer token: the CSRF check refuses the cookie-less write first.
      [undefined, 403],
    ];
    for (const [authorization, status] of cases) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/portal/fleet-invitations/${INVITATION}/accept`,
        headers: authorization == null ? {} : { authorization },
      });
      expect(res.statusCode).toBe(status);
    }
    expect(svc.acceptFleetInvitation).not.toHaveBeenCalled();
    const list = await app.inject({ method: 'GET', url: '/v1/portal/fleet-invitations' });
    expect(list.statusCode).toBe(401);
    expect(svc.listDriverInvitations).not.toHaveBeenCalled();
  });

  it('accepts as the driver of the token and answers only the id and status', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/portal/fleet-invitations/${INVITATION}/accept`,
      headers: driverAuth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: INVITATION, status: 'accepted' });
    expect(svc.acceptFleetInvitation).toHaveBeenCalledWith(INVITATION, DRIVER, expect.anything());
  });

  it("answers 404 for another driver's invitation", async () => {
    svc.acceptFleetInvitation.mockRejectedValueOnce(
      new AppError('Fleet invitation not found', 404, 'FLEET_INVITATION_NOT_FOUND'),
    );
    svc.declineFleetInvitation.mockRejectedValueOnce(
      new AppError('Fleet invitation not found', 404, 'FLEET_INVITATION_NOT_FOUND'),
    );
    for (const action of ['accept', 'decline']) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/portal/fleet-invitations/${INVITATION}/${action}`,
        headers: driverAuth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('FLEET_INVITATION_NOT_FOUND');
    }
  });

  it('declines as the driver of the token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/portal/fleet-invitations/${INVITATION}/decline`,
      headers: driverAuth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: INVITATION, status: 'declined' });
    expect(svc.declineFleetInvitation).toHaveBeenCalledWith(INVITATION, DRIVER, expect.anything());
  });

  it('keeps CSRF on accept for a cookie session', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/portal/fleet-invitations/${INVITATION}/accept`,
      headers: driverAuth,
      cookies: { portal_token: 'x' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('CSRF_INVALID');
    expect(svc.acceptFleetInvitation).not.toHaveBeenCalled();
  });
});

describe('public invitation routes', () => {
  it('reads the invitation by a token in the body, CSRF-exempt and with the auth rate limit', async () => {
    svc.getInvitationByToken.mockResolvedValueOnce({
      id: INVITATION,
      fleetName: 'Northwind',
      companyName: 'Northwind',
      operatorName: 'Charge Co',
      inviterName: null,
      expiresAt: new Date('2026-12-08T00:00:00Z'),
      billing: { mode: 'card', fleetName: null, invoicedTo: null },
      email: 'ana@example.com',
      accountExists: false,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/fleet-invitation',
      cookies: { portal_token: 'x' },
      payload: { token: TOKEN },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: INVITATION, email: 'ana@example.com' });
    expect(svc.getInvitationByToken).toHaveBeenCalledWith(TOKEN);
    expect(routes.get('POST /v1/portal/auth/fleet-invitation')?.rateLimit).toEqual({
      max: config.AUTH_RATE_LIMIT_MAX,
      timeWindow: config.AUTH_RATE_LIMIT_WINDOW,
    });
  });

  it('has no GET form that would put the token in a URL', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/portal/auth/fleet-invitation?token=${TOKEN}`,
    });
    expect(res.statusCode).toBe(404);
    expect(svc.getInvitationByToken).not.toHaveBeenCalled();
  });

  it('refuses a token that is not 64 hex characters before the service', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/fleet-invitation',
      payload: { token: 'nothex' },
    });
    expect(res.statusCode).toBe(400);
    expect(svc.getInvitationByToken).not.toHaveBeenCalled();
  });

  it('answers INVALID_TOKEN with the same generic body for every bad token', async () => {
    svc.getInvitationByToken.mockRejectedValue(
      new AppError('Invalid or expired invitation link', 400, 'INVALID_TOKEN'),
    );
    const a = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/fleet-invitation',
      payload: { token: TOKEN },
    });
    const b = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/fleet-invitation',
      payload: { token: 'b'.repeat(64) },
    });
    expect(a.statusCode).toBe(400);
    expect(a.json().code).toBe('INVALID_TOKEN');
    expect(b.body).toBe(a.body);
    svc.getInvitationByToken.mockReset();
  });

  it('registers through the invitation without a session, CSRF-exempt and rate limited', async () => {
    const payload = { token: TOKEN, firstName: 'Ana', lastName: 'Lee', password: PASSWORD };
    const res = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/register-invitation',
      cookies: { portal_token: 'x' },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true });
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(svc.registerWithFleetInvitation).toHaveBeenCalledWith(payload, expect.anything());
    expect(routes.get('POST /v1/portal/auth/register-invitation')?.rateLimit).toEqual({
      max: config.AUTH_RATE_LIMIT_MAX,
      timeWindow: config.AUTH_RATE_LIMIT_WINDOW,
    });
  });

  it('passes 409 FLEET_INVITATION_ACCOUNT_EXISTS through', async () => {
    svc.registerWithFleetInvitation.mockRejectedValueOnce(
      new AppError('exists', 409, 'FLEET_INVITATION_ACCOUNT_EXISTS'),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/v1/portal/auth/register-invitation',
      payload: { token: TOKEN, firstName: 'Ana', lastName: 'Lee', password: PASSWORD },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('FLEET_INVITATION_ACCOUNT_EXISTS');
  });
});
