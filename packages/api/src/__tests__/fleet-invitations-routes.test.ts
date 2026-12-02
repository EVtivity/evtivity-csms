// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const { state, svc, refuseMembership } = vi.hoisted(() => ({
  state: {
    permissions: new Map<string, string[]>(),
    fleetsOn: true,
    fleetExists: true,
  },
  svc: {
    createFleetInvitation: vi.fn(),
    listFleetInvitations: vi.fn(),
    revokeFleetInvitation: vi.fn(),
  },
  refuseMembership: vi.fn(),
}));

vi.mock('drizzle-orm', () => ({
  eq: (a: unknown, b: unknown) => ({ a, b }),
}));

vi.mock('@evtivity/database', () => {
  const userPermissions = { __t: 'user_permissions', userId: 'up.user_id', permission: 'up.p' };
  const fleets = { __t: 'fleets', id: 'fleets.id' };
  return {
    userPermissions,
    fleets,
    isFleetEnabled: vi.fn(() => Promise.resolve(state.fleetsOn)),
    db: {
      select: () => {
        let table = '';
        const chain = {
          from: (t: { __t: string }) => ((table = t.__t), chain),
          where: (w: { b: string }) =>
            Promise.resolve(
              table === 'user_permissions'
                ? (state.permissions.get(w.b) ?? []).map((permission) => ({ permission }))
                : state.fleetExists
                  ? [{ id: w.b }]
                  : [],
            ),
        };
        return chain;
      },
    },
  };
});
vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: vi.fn(() => Promise.resolve()) }),
}));
vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);
vi.mock('../lib/fleet-billing-access.js', () => ({
  refuseSiteRestrictedFleetMembership: refuseMembership,
}));
vi.mock('../services/fleet-invitation.service.js', () => svc);

import { AppError } from '@evtivity/lib';
import { registerAuth } from '../plugins/auth.js';
import { clearPermissionCacheLocal } from '../middleware/rbac.js';
import { fleetInvitationRoutes } from '../routes/fleet-invitations.js';
import { resetFleetScopeMock, setMockUserAccess } from './helpers/fleet-scope-mock.js';

const OPERATOR = 'usr_000000000001';
const FLEET_USER = 'usr_000000000002';
const FLEET = 'flt_000000000001';
const OTHER_FLEET = 'flt_000000000002';
const INVITATION = 'fiv_000000000001';
const EXPIRES = new Date('2026-12-08T12:00:00.000Z');

let app: FastifyInstance;
const routes = new Map<string, { fleetScope?: unknown; rateLimit?: unknown }>();
const headers = (userId: string) => ({
  authorization: `Bearer ${app.jwt.sign({ userId, roleId: 'rol_000000000001' })}`,
});

function grant(userId: string, ...permissions: string[]): void {
  state.permissions.set(userId, permissions);
}

beforeAll(async () => {
  app = Fastify();
  await registerAuth(app);
  app.addHook('onRoute', (route) => {
    routes.set(`${String(route.method)} ${route.url}`, route.config ?? {});
  });
  fleetInvitationRoutes(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  state.permissions = new Map();
  state.fleetsOn = true;
  state.fleetExists = true;
  clearPermissionCacheLocal(OPERATOR);
  clearPermissionCacheLocal(FLEET_USER);
  resetFleetScopeMock();
  setMockUserAccess(FLEET_USER, { kind: 'fleets', fleetIds: [FLEET] });
  refuseMembership.mockResolvedValue(false);
  svc.listFleetInvitations.mockResolvedValue({ data: [], total: 0 });
  svc.createFleetInvitation.mockResolvedValue({
    invitation: { id: INVITATION, expiresAt: EXPIRES },
    deliver: vi.fn(() => Promise.resolve()),
  });
  svc.revokeFleetInvitation.mockResolvedValue({ id: INVITATION, status: 'revoked' });
});

const list = (userId: string, fleetId = FLEET) =>
  app.inject({ method: 'GET', url: `/fleets/${fleetId}/invitations`, headers: headers(userId) });
const invite = (userId: string, email = 'ana@example.com', fleetId = FLEET) =>
  app.inject({
    method: 'POST',
    url: `/fleets/${fleetId}/invitations`,
    headers: headers(userId),
    payload: { email },
  });
const revoke = (userId: string, fleetId = FLEET) =>
  app.inject({
    method: 'DELETE',
    url: `/fleets/${fleetId}/invitations/${INVITATION}`,
    headers: headers(userId),
  });

describe('route config', () => {
  it('opens the three routes to fleet users and limits invites to 30 a minute', () => {
    const get = routes.get('GET /fleets/:id/invitations');
    const post = routes.get('POST /fleets/:id/invitations');
    const del = routes.get('DELETE /fleets/:id/invitations/:invitationId');
    expect([get?.fleetScope, post?.fleetScope, del?.fleetScope]).toEqual([true, true, true]);
    expect(post?.rateLimit).toEqual({ max: 30, timeWindow: '1 minute' });
  });
});

describe('GET /fleets/:id/invitations', () => {
  it('lists for an operator with fleets:read', async () => {
    grant(OPERATOR, 'fleets:read');
    const res = await list(OPERATOR);
    expect(res.statusCode).toBe(200);
    expect(svc.listFleetInvitations).toHaveBeenCalledWith(FLEET, 1, expect.any(Number), undefined);
  });

  it('answers 403 to an operator without fleets:read', async () => {
    grant(OPERATOR, 'sessions:read');
    const res = await list(OPERATOR);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
    expect(svc.listFleetInvitations).not.toHaveBeenCalled();
  });

  it('answers 404 FLEET_NOT_FOUND to an operator for a missing fleet', async () => {
    grant(OPERATOR, 'fleets:read');
    state.fleetExists = false;
    const res = await list(OPERATOR);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(svc.listFleetInvitations).not.toHaveBeenCalled();
  });

  it('stops when the site-restricted membership guard refuses', async () => {
    grant(OPERATOR, 'fleets:read');
    refuseMembership.mockImplementation(
      async (_r: unknown, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
        await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
        return true;
      },
    );
    const res = await list(OPERATOR);
    expect(res.statusCode).toBe(404);
    expect(refuseMembership).toHaveBeenCalledWith(expect.anything(), expect.anything(), FLEET);
    expect(svc.listFleetInvitations).not.toHaveBeenCalled();
  });

  it('lists for a fleet user with fleetMembers:read on its own fleet, without the site guard', async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:read');
    const res = await list(FLEET_USER);
    expect(res.statusCode).toBe(200);
    expect(refuseMembership).not.toHaveBeenCalled();
  });

  it('answers 403 INSUFFICIENT_PERMISSIONS to a fleet user without fleetMembers:read', async () => {
    grant(FLEET_USER, 'fleets:read');
    const res = await list(FLEET_USER);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
    expect(svc.listFleetInvitations).not.toHaveBeenCalled();
  });

  it('answers 404 FLEET_NOT_FOUND to a fleet user for another fleet', async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:read');
    const res = await list(FLEET_USER, OTHER_FLEET);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('FLEET_NOT_FOUND');
    expect(svc.listFleetInvitations).not.toHaveBeenCalled();
  });

  it('answers 403 FLEET_DISABLED to a fleet user while Fleets is off', async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:read');
    state.fleetsOn = false;
    const res = await list(FLEET_USER);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FLEET_DISABLED');
  });
});

describe('POST /fleets/:id/invitations', () => {
  it('needs fleets:write for an operator', async () => {
    grant(OPERATOR, 'fleets:read');
    const res = await invite(OPERATOR);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
    expect(svc.createFleetInvitation).not.toHaveBeenCalled();
  });

  it('answers 202 with only success and expiresAt, then sends the email', async () => {
    grant(OPERATOR, 'fleets:write');
    const deliver = vi.fn(() => Promise.resolve());
    svc.createFleetInvitation.mockResolvedValueOnce({
      invitation: { id: INVITATION, expiresAt: EXPIRES },
      deliver,
    });
    const res = await invite(OPERATOR);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ success: true, expiresAt: EXPIRES.toISOString() });
    expect(svc.createFleetInvitation).toHaveBeenCalledWith(
      FLEET,
      'ana@example.com',
      expect.objectContaining({ userId: OPERATOR }),
    );
    await vi.waitFor(() => {
      expect(deliver).toHaveBeenCalledTimes(1);
    });
  });

  it('answers a known and an unknown email with the same body', async () => {
    grant(OPERATOR, 'fleets:write');
    const known = await invite(OPERATOR, 'ana@example.com');
    const unknown = await invite(OPERATOR, 'nobody@example.com');
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(unknown.body).toBe(known.body);
  });

  it('refuses an invalid email with 400', async () => {
    grant(OPERATOR, 'fleets:write');
    const res = await invite(OPERATOR, 'not-an-email');
    expect(res.statusCode).toBe(400);
    expect(svc.createFleetInvitation).not.toHaveBeenCalled();
  });

  it('passes the service 429 FLEET_INVITATION_RATE_LIMITED through', async () => {
    grant(OPERATOR, 'fleets:write');
    svc.createFleetInvitation.mockRejectedValueOnce(
      new AppError('Too many', 429, 'FLEET_INVITATION_RATE_LIMITED'),
    );
    const res = await invite(OPERATOR);
    expect(res.statusCode).toBe(429);
    expect(res.json().code).toBe('FLEET_INVITATION_RATE_LIMITED');
  });

  it('needs fleetMembers:write and its own fleet for a fleet user', async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:read');
    expect((await invite(FLEET_USER)).statusCode).toBe(403);
    clearPermissionCacheLocal(FLEET_USER);
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:write');
    expect((await invite(FLEET_USER)).statusCode).toBe(202);
    const other = await invite(FLEET_USER, 'ana@example.com', OTHER_FLEET);
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('FLEET_NOT_FOUND');
    expect(svc.createFleetInvitation).toHaveBeenCalledTimes(1);
  });

  it('refuses a fleet user while Fleets is off', async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:write');
    state.fleetsOn = false;
    const res = await invite(FLEET_USER);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FLEET_DISABLED');
    expect(svc.createFleetInvitation).not.toHaveBeenCalled();
  });
});

describe('DELETE /fleets/:id/invitations/:invitationId', () => {
  it('revokes for an operator with fleets:write', async () => {
    grant(OPERATOR, 'fleets:write');
    const res = await revoke(OPERATOR);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: INVITATION, status: 'revoked' });
    expect(svc.revokeFleetInvitation).toHaveBeenCalledWith(
      FLEET,
      INVITATION,
      expect.objectContaining({ userId: OPERATOR }),
    );
  });

  it('needs fleets:write for an operator and fleetMembers:write for a fleet user', async () => {
    grant(OPERATOR, 'fleets:read');
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:read');
    expect((await revoke(OPERATOR)).statusCode).toBe(403);
    expect((await revoke(FLEET_USER)).statusCode).toBe(403);
    expect(svc.revokeFleetInvitation).not.toHaveBeenCalled();
  });

  it("revokes for a fleet user on its own fleet and answers 404 on another's", async () => {
    grant(FLEET_USER, 'fleets:read', 'fleetMembers:write');
    expect((await revoke(FLEET_USER)).statusCode).toBe(200);
    expect((await revoke(FLEET_USER, OTHER_FLEET)).statusCode).toBe(404);
    expect(svc.revokeFleetInvitation).toHaveBeenCalledTimes(1);
  });

  it('passes 409 FLEET_INVITATION_NOT_PENDING through', async () => {
    grant(OPERATOR, 'fleets:write');
    svc.revokeFleetInvitation.mockRejectedValueOnce(
      new AppError('closed', 409, 'FLEET_INVITATION_NOT_PENDING'),
    );
    const res = await revoke(OPERATOR);
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('FLEET_INVITATION_NOT_PENDING');
  });
});
