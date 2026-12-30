// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// PUT /v1/local-controllers/:id/station-certificate-organization against a
// mocked database and service: the body checks, both permissions, the
// controller site scope and the Local Controllers switch. The store, the
// offline and refused deliveries and the audit row run against a real
// database in integration 225.

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  siteIds: null as string[] | null,
  controller: [{ siteId: 'sit_000000000001' }] as Array<{ siteId: string | null }>,
  enabled: true,
  set: vi.fn(),
}));

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => Promise.resolve(state.controller),
  };
  return {
    ...actual,
    db: { select: () => chain },
    isLocalControllerEnabled: () => Promise.resolve(state.enabled),
  };
});

vi.mock('../services/local-controller.service.js', () => ({
  setStationCertificateOrganization: state.set,
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(() => Promise.resolve(state.siteIds)),
}));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn(() => Promise.resolve(true)),
  authorize:
    (...required: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      if (required.some((p) => !state.permissions.has(p))) {
        await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import { localControllerRoutes, localControllerSwitchHook } from '../routes/local-controllers.js';

const URL = '/v1/local-controllers/sta_lc0000000001/station-certificate-organization';
const BOTH = ['stations:write', 'settings.stationConfig:write'];

describe('PUT /local-controllers/:id/station-certificate-organization', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(
      (v1, _opts, done) => {
        v1.addHook('preHandler', localControllerSwitchHook);
        localControllerRoutes(v1);
        done();
      },
      { prefix: '/v1' },
    );
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.permissions = new Set(BOTH);
    state.siteIds = null;
    state.controller = [{ siteId: 'sit_000000000001' }];
    state.enabled = true;
    state.set.mockReset();
    state.set.mockResolvedValue({ csoName: 'Example CPO', delivery: 'accepted' });
  });

  const put = (body: unknown) =>
    app.inject({
      method: 'PUT',
      url: URL,
      headers: { authorization: `Bearer ${token}` },
      payload: body as Record<string, unknown>,
    });

  it('stores through the service and replies with the value and the delivery', async () => {
    const res = await put({ csoName: '  Example CPO ' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ csoName: 'Example CPO', delivery: 'accepted' });
    expect(state.set).toHaveBeenCalledWith(
      'sta_lc0000000001',
      '  Example CPO ',
      expect.objectContaining({ actor: expect.anything() }),
      undefined,
    );
  });

  it('hands over the organization the caller loaded and refuses any other base', async () => {
    const res = await put({ csoName: 'Example CPO', base: { csoName: 'First CPO' } });
    expect(res.statusCode).toBe(200);
    expect(state.set).toHaveBeenCalledWith(
      'sta_lc0000000001',
      'Example CPO',
      expect.anything(),
      'First CPO',
    );
    state.set.mockClear();
    expect((await put({ csoName: 'Example CPO', base: {} })).statusCode).toBe(400);
    expect(state.set).not.toHaveBeenCalled();
  });

  it('replies a null delivery while the controller is offline', async () => {
    state.set.mockResolvedValue({ csoName: null, delivery: null });
    const res = await put({ csoName: '' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ csoName: null, delivery: null });
  });

  it('refuses a value over 64 characters, outside printable ASCII or missing', async () => {
    for (const csoName of ['A'.repeat(65), 'Caf\u00e9', 'A\nB', 'A\tB']) {
      const res = await put({ csoName });
      expect(res.statusCode, csoName).toBe(400);
    }
    expect((await put({})).statusCode).toBe(400);
    expect(state.set).not.toHaveBeenCalled();
    expect((await put({ csoName: 'A'.repeat(64) })).statusCode).toBe(200);
  });

  it('needs both stations:write and settings.stationConfig:write', async () => {
    for (const only of BOTH) {
      state.permissions = new Set([only]);
      expect((await put({ csoName: 'Example CPO' })).statusCode).toBe(403);
    }
    expect(state.set).not.toHaveBeenCalled();
  });

  it('answers 404 for a controller outside the caller sites or an unknown one', async () => {
    state.siteIds = ['sit_000000000002'];
    const outside = await put({ csoName: 'Example CPO' });
    expect(outside.statusCode).toBe(404);
    expect(outside.json()).toMatchObject({ code: 'LOCAL_CONTROLLER_NOT_FOUND' });
    state.siteIds = null;
    state.controller = [];
    expect((await put({ csoName: 'Example CPO' })).statusCode).toBe(404);
    expect(state.set).not.toHaveBeenCalled();
  });

  it('answers 400 LOCAL_CONTROLLER_DISABLED while Local Controllers are off', async () => {
    state.enabled = false;
    const res = await put({ csoName: 'Example CPO' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'LOCAL_CONTROLLER_DISABLED' });
    expect(state.set).not.toHaveBeenCalled();
  });
});
