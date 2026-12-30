// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const { state, svc, selectDistinctMock } = vi.hoisted(() => {
  class DuplicateTokenError extends Error {}
  class TokenDriverNotFoundError extends Error {}
  class TokenDriverInactiveError extends Error {}
  class PncContractTokenError extends Error {}
  class VehicleIdTokenInUseError extends Error {}
  class PrepaidBalanceConflictError extends Error {}
  class PrepaidBalanceExpectedError extends Error {}
  class TokenFleetNotFoundError extends Error {}
  class FleetCardNotBillableError extends Error {}
  class FleetCardDriverNotMemberError extends Error {}
  class FleetCardSiteScopeError extends Error {}
  class FleetCardPermissionError extends Error {}
  class DriverCardBindingError extends Error {}
  // A plain function (not a mock) so the per-test mockReset keeps it.
  function tokenActorOf(actor: { actorUserId: string | null }) {
    return { type: 'operator', userId: actor.actorUserId };
  }
  return {
    state: { results: [] as unknown[][], index: 0, allSites: true },
    svc: {
      DuplicateTokenError,
      TokenDriverNotFoundError,
      TokenDriverInactiveError,
      PncContractTokenError,
      VehicleIdTokenInUseError,
      PrepaidBalanceConflictError,
      PrepaidBalanceExpectedError,
      TokenFleetNotFoundError,
      FleetCardNotBillableError,
      FleetCardDriverNotMemberError,
      FleetCardSiteScopeError,
      FleetCardPermissionError,
      DriverCardBindingError,
      anyFleetCard: vi.fn(() => Promise.resolve(false)),
      tokenActorOf,
      listTokens: vi.fn(),
      getToken: vi.fn(),
      createToken: vi.fn(),
      updateToken: vi.fn(),
      deleteToken: vi.fn(),
      bulkSetActive: vi.fn(),
      exportTokensCsv: vi.fn(),
      importTokensCsv: vi.fn(),
    },
    selectDistinctMock: vi.fn(),
  };
});

function setupDbResults(...results: unknown[][]): void {
  state.results = results;
  state.index = 0;
}

function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'from', 'where', 'orderBy', 'limit', 'innerJoin', 'leftJoin']) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = state.results[state.index] ?? [];
      state.index++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  return chain;
}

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

vi.mock('@evtivity/database', () => ({
  SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
  vehicles: {},
  getSessionsAtOncePerCard: vi.fn(() => Promise.resolve(1)),
  evses: {},
  connectors: {},
  stationUnits: {},
  db: {
    select: vi.fn(() => makeChain()),
    selectDistinct: selectDistinctMock,
  },
  chargingSessions: { id: 'cs.id', tokenId: 'cs.token_id', status: 'cs.status' },
  chargingStations: {},
  drivers: {},
  sites: {},
  driverTokens: { tokenType: 'dt.token_type' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((col: unknown, value: unknown) => ({ eq: [col, value] })),
  and: vi.fn((...parts: unknown[]) => ({ and: parts })),
  desc: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

vi.mock('@evtivity/services/company-currency', () => ({ sessionCurrencySql: vi.fn() }));

vi.mock('../services/token.service.js', () => svc);
vi.mock('../lib/site-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/site-access.js')>()),
  isAllSiteUser: vi.fn(() => Promise.resolve(state.allSites)),
}));

import { registerAuth } from '../plugins/auth.js';
import { tokenRoutes } from '../routes/tokens.js';

const TOKEN_ID = 'dtk_000000000001';
const USER_ID = 'usr_000000000001';

function token(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: TOKEN_ID,
    driverId: null,
    idToken: 'RFID-1',
    tokenType: 'ISO14443',
    isActive: true,
    expiresAt: null,
    revokedAt: null,
    revokedReason: null,
    label: null,
    deactivatedBy: null,
    prepaidBalanceCents: null,
    vehicleId: null,
    fleetId: null,
    chargeScope: 'network',
    dailySessionLimit: null,
    concurrentSessionLimit: null,
    monthlyEnergyLimitKwh: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('token routes (cov2)', () => {
  let app: FastifyInstance;
  let auth: { authorization: string };

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    tokenRoutes(app);
    await app.ready();
    auth = { authorization: `Bearer ${app.jwt.sign({ userId: USER_ID, roleId: 'rol_1' })}` };
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    state.allSites = true;
    for (const fn of Object.values(svc)) {
      if (typeof fn === 'function' && 'mockReset' in fn) fn.mockReset();
    }
  });

  it('GET /tokens/filter-options lists the distinct token types', async () => {
    const chain = {
      from: vi.fn(() => chain),
      orderBy: vi.fn(() => Promise.resolve([{ tokenType: 'Central' }, { tokenType: 'ISO14443' }])),
    };
    selectDistinctMock.mockReturnValueOnce(chain);
    const res = await app.inject({ method: 'GET', url: '/tokens/filter-options', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tokenTypes: ['Central', 'ISO14443'] });
    expect(selectDistinctMock).toHaveBeenCalledWith({ tokenType: 'dt.token_type' });
    expect(chain.orderBy).toHaveBeenCalledWith('dt.token_type');
  });

  it('POST /tokens/bulk-active forwards ids and state with the operator as actor', async () => {
    svc.bulkSetActive.mockResolvedValue({ updated: 2 });
    const res = await app.inject({
      method: 'POST',
      url: '/tokens/bulk-active',
      headers: auth,
      payload: { ids: [TOKEN_ID, 'dtk_000000000002'], isActive: false },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ updated: 2 });
    expect(svc.bulkSetActive).toHaveBeenCalledWith(
      [TOKEN_ID, 'dtk_000000000002'],
      false,
      { type: 'operator', userId: USER_ID },
      { fleetCardsWrite: true },
    );
  });

  it('POST /tokens/bulk-active refuses an empty id list', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/tokens/bulk-active',
      headers: auth,
      payload: { ids: [], isActive: true },
    });
    expect(res.statusCode).toBe(400);
    expect(svc.bulkSetActive).not.toHaveBeenCalled();
  });

  it('POST /tokens rethrows unexpected service errors as 500', async () => {
    svc.createToken.mockRejectedValue(new Error('db down'));
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-1', tokenType: 'ISO14443' },
    });
    expect(res.statusCode).toBe(500);
  });

  it('POST /tokens passes the label to the token service', async () => {
    svc.createToken.mockResolvedValueOnce(token({ label: 'Spare card' }));
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-1', tokenType: 'ISO14443', label: 'Spare card' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().label).toBe('Spare card');
    expect(svc.createToken).toHaveBeenCalledWith(
      expect.objectContaining({ idToken: 'RFID-1', label: 'Spare card' }),
      expect.anything(),
      { fleetCardsWrite: true },
    );
  });

  it('POST /tokens passes the fleet of a fleet card to the token service', async () => {
    svc.createToken.mockResolvedValueOnce(token({ fleetId: 'flt_000000000001' }));
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-1', tokenType: 'ISO14443', fleetId: 'flt_000000000001' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().fleetId).toBe('flt_000000000001');
    expect(svc.createToken).toHaveBeenCalledWith(
      expect.objectContaining({ fleetId: 'flt_000000000001' }),
      expect.anything(),
      { fleetCardsWrite: true },
    );
  });

  it('refuses a fleet from a site-restricted operator on POST /tokens with 403, before any write', async () => {
    state.allSites = false;
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-1', tokenType: 'ISO14443', fleetId: 'flt_000000000001' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
    expect(svc.createToken).not.toHaveBeenCalled();
  });

  it('lets a site-restricted operator create a card without a fleet', async () => {
    state.allSites = false;
    svc.createToken.mockResolvedValueOnce(token());
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-1', tokenType: 'ISO14443', fleetId: null },
    });
    expect(res.statusCode).toBe(201);
  });

  it('refuses a site-restricted operator a fleet change on PATCH /tokens/:id with 403', async () => {
    state.allSites = false;
    const moveIn = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { fleetId: 'flt_000000000001' },
    });
    expect(moveIn.statusCode).toBe(403);
    expect(moveIn.json().code).toBe('FORBIDDEN');
    svc.getToken.mockResolvedValueOnce(token({ fleetId: 'flt_000000000001' }));
    const moveOut = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { fleetId: null },
    });
    expect(moveOut.statusCode).toBe(403);
    expect(svc.updateToken).not.toHaveBeenCalled();
  });

  it('lets a site-restricted operator send fleetId null for a card without a fleet', async () => {
    state.allSites = false;
    svc.getToken.mockResolvedValueOnce(token());
    svc.updateToken.mockResolvedValueOnce(token());
    const res = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { fleetId: null, label: 'Spare' },
    });
    expect(res.statusCode).toBe(200);
  });

  it('refuses a site-restricted operator any change or delete of a fleet card with 403', async () => {
    state.allSites = false;
    svc.getToken.mockResolvedValue(token({ fleetId: 'flt_000000000001' }));
    const rename = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { label: 'Renamed' },
    });
    expect(rename.statusCode).toBe(403);
    const removed = await app.inject({
      method: 'DELETE',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
    });
    expect(removed.statusCode).toBe(403);
    expect(removed.json().code).toBe('FORBIDDEN');
    expect(svc.updateToken).not.toHaveBeenCalled();
    expect(svc.deleteToken).not.toHaveBeenCalled();
  });

  it('maps the bulk refusal of a fleet card to 403', async () => {
    svc.bulkSetActive.mockRejectedValueOnce(new svc.FleetCardSiteScopeError());
    const res = await app.inject({
      method: 'POST',
      url: '/tokens/bulk-active',
      headers: auth,
      payload: { ids: [TOKEN_ID], isActive: false },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it('maps the token service refusal of a fleet write to 403', async () => {
    svc.updateToken.mockRejectedValueOnce(new svc.FleetCardSiteScopeError());
    const res = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { fleetId: 'flt_000000000001' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it('PATCH /tokens/:id moves a card out of its fleet with fleetId null', async () => {
    svc.updateToken.mockResolvedValueOnce(token());
    const res = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { fleetId: null },
    });
    expect(res.statusCode).toBe(200);
    expect(svc.updateToken).toHaveBeenCalledWith(
      TOKEN_ID,
      expect.objectContaining({ fleetId: null }),
      expect.anything(),
      { fleetCardsWrite: true, driverCardsWrite: true },
    );
  });

  it('GET /tokens filters by fleet and returns the fleet name', async () => {
    svc.listTokens.mockResolvedValueOnce({
      data: [
        {
          ...token({ fleetId: 'flt_000000000001' }),
          fleetName: 'Acme Vans',
          driverFirstName: null,
          driverLastName: null,
          driverEmail: null,
        },
      ],
      total: 1,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/tokens?fleetId=flt_000000000001',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data[0]).toMatchObject({
      fleetId: 'flt_000000000001',
      fleetName: 'Acme Vans',
    });
    expect(svc.listTokens).toHaveBeenCalledWith(
      expect.objectContaining({ fleetId: 'flt_000000000001' }),
      { canReadDrivers: true },
    );
  });

  it('GET /tokens/export applies the same search and filters as the list', async () => {
    svc.exportTokensCsv.mockResolvedValue('idToken,tokenType,driverEmail,isActive,expiresAt');
    const res = await app.inject({
      method: 'GET',
      url: '/tokens/export?search=RF&tokenType=ISO14443&status=inactive',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(svc.exportTokensCsv).toHaveBeenCalledWith(
      { search: 'RF', tokenType: 'ISO14443', status: 'inactive' },
      { canReadDrivers: true },
    );
  });

  it('POST /tokens/bulk-active answers 409 DRIVER_INACTIVE for a deactivated driver', async () => {
    svc.bulkSetActive.mockRejectedValue(new svc.TokenDriverInactiveError('drv'));
    const res = await app.inject({
      method: 'POST',
      url: '/tokens/bulk-active',
      headers: auth,
      payload: { ids: [TOKEN_ID], isActive: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Driver is inactive', code: 'DRIVER_INACTIVE' });
  });

  it('PATCH /tokens/:id answers 409 DRIVER_INACTIVE when reactivating for a deactivated driver', async () => {
    svc.updateToken.mockRejectedValue(new svc.TokenDriverInactiveError('drv'));
    const res = await app.inject({
      method: 'PATCH',
      url: `/tokens/${TOKEN_ID}`,
      headers: auth,
      payload: { isActive: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('DRIVER_INACTIVE');
  });

  it('POST /tokens answers 404 DRIVER_NOT_FOUND for an unknown driver', async () => {
    svc.createToken.mockRejectedValue(new svc.TokenDriverNotFoundError('missing'));
    const res = await app.inject({
      method: 'POST',
      url: '/tokens',
      headers: auth,
      payload: { idToken: 'RFID-9', tokenType: 'VIN', driverId: 'drv_000000000009' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
  });

  describe('PATCH /tokens/:id', () => {
    it('answers 404 DRIVER_NOT_FOUND when assigning an unknown driver', async () => {
      svc.updateToken.mockRejectedValue(new svc.TokenDriverNotFoundError('missing'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/tokens/${TOKEN_ID}`,
        headers: auth,
        payload: { driverId: 'drv_000000000009' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('DRIVER_NOT_FOUND');
    });

    it('sets and clears the label', async () => {
      for (const label of ['Pool card fleet 3', null]) {
        svc.updateToken.mockResolvedValueOnce(token({ label }));
        const res = await app.inject({
          method: 'PATCH',
          url: `/tokens/${TOKEN_ID}`,
          headers: auth,
          payload: { label },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().label).toBe(label);
        expect(svc.updateToken).toHaveBeenLastCalledWith(TOKEN_ID, { label }, expect.anything(), {
          fleetCardsWrite: true,
          driverCardsWrite: true,
        });
      }
    });

    it('refuses a label over the request limit or with a control or bidi character', async () => {
      for (const label of [
        'x'.repeat(1001),
        'Pool\u0000card',
        'Pool\u202Ecard',
        'Pool\u009Bcard',
      ]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/tokens/${TOKEN_ID}`,
          headers: auth,
          payload: { label },
        });
        expect(res.statusCode).toBe(400);
      }
      expect(svc.updateToken).not.toHaveBeenCalled();
    });

    it('passes a label of 100 characters with surrounding spaces to the service', async () => {
      svc.updateToken.mockResolvedValue({ id: TOKEN_ID });
      const label = `  ${'x'.repeat(100)}   `;
      await app.inject({
        method: 'PATCH',
        url: `/tokens/${TOKEN_ID}`,
        headers: auth,
        payload: { label },
      });
      expect(svc.updateToken).toHaveBeenCalledWith(
        TOKEN_ID,
        expect.objectContaining({ label }),
        expect.anything(),
        { fleetCardsWrite: true, driverCardsWrite: true },
      );
    });

    it('answers 409 TOKEN_DUPLICATE when the new idToken is taken', async () => {
      svc.updateToken.mockRejectedValue(new svc.DuplicateTokenError('dup'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/tokens/${TOKEN_ID}`,
        headers: auth,
        payload: { idToken: 'RFID-2' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'Token already registered', code: 'TOKEN_DUPLICATE' });
      expect(svc.updateToken).toHaveBeenCalledWith(
        TOKEN_ID,
        { idToken: 'RFID-2' },
        { type: 'operator', userId: USER_ID },
        { fleetCardsWrite: true, driverCardsWrite: true },
      );
    });

    it('rethrows unexpected service errors as 500', async () => {
      svc.updateToken.mockRejectedValue(new Error('db down'));
      const res = await app.inject({
        method: 'PATCH',
        url: `/tokens/${TOKEN_ID}`,
        headers: auth,
        payload: { isActive: false },
      });
      expect(res.statusCode).toBe(500);
    });
  });

  describe('DELETE /tokens/:id', () => {
    it('refuses to delete a token in use by an active session', async () => {
      setupDbResults([{ id: 'ses_active' }]);
      const res = await app.inject({ method: 'DELETE', url: `/tokens/${TOKEN_ID}`, headers: auth });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({
        error: 'Token is currently in use by an active charging session',
        code: 'TOKEN_IN_USE',
      });
      expect(svc.deleteToken).not.toHaveBeenCalled();
    });

    it('answers 404 when the token does not exist', async () => {
      setupDbResults([]);
      svc.deleteToken.mockResolvedValue(null);
      const res = await app.inject({ method: 'DELETE', url: `/tokens/${TOKEN_ID}`, headers: auth });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Token not found', code: 'TOKEN_NOT_FOUND' });
    });

    it('deletes an idle token and returns it', async () => {
      setupDbResults([]);
      svc.deleteToken.mockResolvedValue(token());
      const res = await app.inject({ method: 'DELETE', url: `/tokens/${TOKEN_ID}`, headers: auth });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: TOKEN_ID, idToken: 'RFID-1' });
      expect(svc.deleteToken).toHaveBeenCalledWith(
        TOKEN_ID,
        { type: 'operator', userId: USER_ID },
        { fleetCardsWrite: true },
      );
    });
  });
});
