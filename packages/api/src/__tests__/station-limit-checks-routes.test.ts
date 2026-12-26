// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const { service, siteAccess, authorized, loadManagementRead, aiTool } = vi.hoisted(() => ({
  service: {
    startLimitCheck: vi.fn(),
    runLimitCheck: vi.fn(),
    cancelLimitCheck: vi.fn(),
    applyLimitCheckMethod: vi.fn(),
    getLimitCheck: vi.fn(),
    readLimitCheck: vi.fn(),
    listLimitChecks: vi.fn(),
    stationLimitMethodStatus: vi.fn(),
    stationLoadManagementContext: vi.fn(),
    stationLimitSwitchOver: vi.fn(),
    defaultLimitCheckDeps: vi.fn(() => ({})),
  },
  siteAccess: vi.fn(),
  authorized: [] as string[][],
  loadManagementRead: { allowed: true },
  aiTool: { active: false },
}));

vi.mock('@evtivity/database', () => ({ client: {} }));
vi.mock('@evtivity/services/station-limit-check.service', () => service);
vi.mock('../lib/site-access.js', () => ({ checkStationSiteAccess: siteAccess }));
vi.mock('../lib/user-management-scope.js', () => ({
  hideInvisibleUsers: (_request: unknown, rows: unknown[]) => Promise.resolve(rows),
}));
vi.mock('../services/ai/tools/execute.js', () => ({ isAiToolRequest: () => aiTool.active }));
vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: async () => Promise.resolve(loadManagementRead.allowed),
  authorize: (...perms: string[]) => {
    authorized.push(perms);
    return async (
      request: { jwtVerify: () => Promise<void>; user?: { perms?: string[] } },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
        return;
      }
      const held = request.user?.perms;
      if (held == null) return;
      const holds = (p: string): boolean =>
        held.includes(p) || (p.endsWith(':read') && held.includes(p.replace(':read', ':write')));
      if (!perms.every(holds)) {
        await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    };
  },
}));

import { registerAuth } from '../plugins/auth.js';
import { stationLimitCheckRoutes } from '../routes/station-limit-checks.js';

const STATION = 'sta_000000000001';
const CHECK = 'slc_000000000001';
const USER = 'usr_000000000001';

const check = {
  id: CHECK,
  stationId: STATION,
  status: 'running',
  incompleteReason: null,
  ocppProtocol: 'ocpp1.6',
  firmwareVersion: '1.0',
  startedBy: USER,
  startedAt: '2026-11-26T12:00:00.000Z',
  finishedAt: null,
  steps: [],
  awaitingConfirmation: true,
  pendingClears: [],
  result: null,
  appliedMethod: null,
  appliedBy: null,
  appliedAt: null,
  followState: 'pending',
  outOfDateAt: null,
};

describe('Charging Limit Check routes', () => {
  let app: FastifyInstance;
  let auth: { authorization: string };

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    stationLimitCheckRoutes(app);
    await app.ready();
    auth = { authorization: `Bearer ${app.jwt.sign({ userId: USER, roleId: 'rol_1' })}` };
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const fn of Object.values(service)) fn.mockReset();
    service.defaultLimitCheckDeps.mockReturnValue({});
    siteAccess.mockReset().mockResolvedValue(true);
  });

  it('guards views with loadManagement:read, runs and apply with loadManagement:write, the status with smartCharging:read', () => {
    expect(authorized.length).toBe(7);
    expect(authorized.filter((p) => p.join() === 'loadManagement:read')).toHaveLength(2);
    expect(authorized.filter((p) => p.join() === 'loadManagement:write')).toHaveLength(4);
    expect(authorized.filter((p) => p.join() === 'smartCharging:read')).toHaveLength(1);
    expect(authorized.some((p) => p.join() === 'smartCharging:write')).toBe(false);
  });

  it('refuses a view, run or apply without the load management permission, both ways', async () => {
    const as = (perms: string[]): { authorization: string } => ({
      authorization: `Bearer ${app.jwt.sign({ userId: USER, roleId: 'rol_1', perms } as never)}`,
    });
    const smartChargingOnly = as(['smartCharging:write', 'stations:write']);
    const view = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: smartChargingOnly,
    });
    expect(view.statusCode).toBe(403);
    const history = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks`,
      headers: smartChargingOnly,
    });
    expect(history.statusCode).toBe(403);
    const run = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: as(['loadManagement:read', 'smartCharging:write']),
      payload: {},
    });
    expect(run.statusCode).toBe(403);
    const send = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/run`,
      headers: smartChargingOnly,
      payload: {},
    });
    expect(send.statusCode).toBe(403);
    const apply = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/apply`,
      headers: as(['loadManagement:read', 'smartCharging:write']),
      payload: { method: 'station_max' },
    });
    expect(apply.statusCode).toBe(403);
    expect(service.startLimitCheck).not.toHaveBeenCalled();
    expect(service.runLimitCheck).not.toHaveBeenCalled();
    expect(service.applyLimitCheckMethod).not.toHaveBeenCalled();
    expect(service.getLimitCheck).not.toHaveBeenCalled();

    service.getLimitCheck.mockResolvedValue(check);
    const viewAllowed = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: as(['loadManagement:read']),
    });
    expect(viewAllowed.statusCode).toBe(200);
    service.startLimitCheck.mockResolvedValue({ ok: true, check });
    const runAllowed = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: as(['loadManagement:write']),
      payload: {},
    });
    expect(runAllowed.statusCode).toBe(200);
    service.applyLimitCheckMethod.mockResolvedValue({ ok: true, check });
    const applyAllowed = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/apply`,
      headers: as(['loadManagement:write']),
      payload: { method: 'station_max' },
    });
    expect(applyAllowed.statusCode).toBe(200);
  });

  it('starts without a shape choice: a shapes field reaches no service', async () => {
    service.startLimitCheck.mockResolvedValue({ ok: true, check });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
      payload: { shapes: ['connector_default_l0'] },
    });
    expect(res.statusCode).toBe(200);
    const input = service.startLimitCheck.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(input).sort()).toEqual(['actor', 'stationId']);
  });

  it('refuses Apply of the Whole-Station Limit on a box station balanced per EVSE with 409', async () => {
    service.applyLimitCheckMethod.mockResolvedValue({ ok: false, error: 'evse_defaults_only' });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/apply`,
      headers: auth,
      payload: { method: 'station_max' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'LOAD_LIMIT_METHOD_NEEDS_STATION_MODE' });
  });

  it('applies the method named in the body and refuses a body without one', async () => {
    service.applyLimitCheckMethod.mockResolvedValue({ ok: false, error: 'method_not_passed' });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/apply`,
      headers: auth,
      payload: { method: 'evse_defaults_l1' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'LIMIT_CHECK_METHOD_NOT_PASSED' });
    expect(service.applyLimitCheckMethod).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ method: 'evse_defaults_l1', checkId: CHECK }),
    );
    const missing = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/apply`,
      headers: auth,
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    expect(service.applyLimitCheckMethod).toHaveBeenCalledTimes(1);
  });

  it('adds the switch-over to a run that applied a method', async () => {
    service.getLimitCheck.mockResolvedValue({ ...check, appliedMethod: 'station_max' });
    service.stationLimitSwitchOver.mockResolvedValue({
      managed: true,
      method: 'station_max',
      newLimits: { kind: 'station_limit', inForce: 1, total: 1, problems: [] },
      oldLimitsWaiting: 2,
      done: false,
    });
    const res = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: auth,
    });
    expect(res.json()).toMatchObject({ switchOver: { oldLimitsWaiting: 2, done: false } });
    service.getLimitCheck.mockResolvedValue(check);
    const none = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: auth,
    });
    expect(none.json()).toMatchObject({ switchOver: null });
    expect(service.stationLimitSwitchOver).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for a station outside the caller sites before the service runs', async () => {
    siteAccess.mockResolvedValue(false);
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
      payload: {},
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'STATION_NOT_FOUND' });
    expect(service.startLimitCheck).not.toHaveBeenCalled();
  });

  it('starts a check with the caller as the actor', async () => {
    service.startLimitCheck.mockResolvedValue({ ok: true, check });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: CHECK, status: 'running' });
    expect(service.startLimitCheck).toHaveBeenCalledWith(
      {},
      { stationId: STATION, actor: expect.objectContaining({ userId: USER }) },
    );
  });

  it.each([
    ['station_charging', 409, 'STATION_HAS_ACTIVE_SESSION'],
    ['station_offline', 400, 'STATION_OFFLINE'],
    ['check_running', 409, 'LIMIT_CHECK_RUNNING'],
  ])('maps %s to %i %s', async (error, status, code) => {
    service.startLimitCheck.mockResolvedValue({ ok: false, error });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
      payload: {},
    });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ code });
  });

  it('runs the sending steps with the confirmation flag and has no per-step send route', async () => {
    service.runLimitCheck.mockResolvedValue({ ok: false, error: 'confirmation_required' });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/run`,
      headers: auth,
      payload: { confirmUnchecked: true },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'LIMIT_CHECK_CONFIRMATION_REQUIRED' });
    expect(service.runLimitCheck).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ confirmUnchecked: true, checkId: CHECK }),
    );
    service.runLimitCheck.mockResolvedValue({ ok: false, error: 'step_not_ready' });
    const notWaiting = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/run`,
      headers: auth,
      payload: {},
    });
    expect(notWaiting.statusCode).toBe(409);
    expect(notWaiting.json()).toMatchObject({ code: 'LIMIT_CHECK_STEP_NOT_READY' });
    expect(service.runLimitCheck).toHaveBeenLastCalledWith(
      {},
      expect.objectContaining({ confirmUnchecked: false }),
    );
    const stepRoute = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks/${CHECK}/steps/station_limit/send`,
      headers: auth,
      payload: {},
    });
    expect(stepRoute.statusCode).toBe(404);
  });

  it('answers 404 LIMIT_CHECK_NOT_FOUND for an unknown run', async () => {
    service.getLimitCheck.mockResolvedValue(null);
    const res = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: auth,
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'LIMIT_CHECK_NOT_FOUND' });
  });

  it('reads a run through the AI assistant without changing it', async () => {
    aiTool.active = true;
    service.readLimitCheck.mockResolvedValue(check);
    const res = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: auth,
    });
    aiTool.active = false;
    expect(res.statusCode).toBe(200);
    expect(service.readLimitCheck).toHaveBeenCalledWith({}, { stationId: STATION, checkId: CHECK });
    expect(service.getLimitCheck).not.toHaveBeenCalled();
    service.getLimitCheck.mockResolvedValue(check);
    const operator = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/${CHECK}`,
      headers: auth,
    });
    expect(operator.statusCode).toBe(200);
    expect(service.getLimitCheck).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ stationId: STATION, checkId: CHECK, actor: expect.anything() }),
    );
  });

  it.each([
    ['station_not_idle', 'LIMIT_CHECK_STATION_NOT_IDLE'],
    ['no_profile_id', 'LIMIT_CHECK_NO_PROFILE_ID'],
    ['check_outdated', 'LIMIT_CHECK_NOT_NEWEST'],
  ])('answers 409 %s as %s', async (error, code) => {
    service.startLimitCheck.mockResolvedValue({ ok: false, error });
    const res = await app.inject({
      method: 'POST',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code });
  });

  it('lists the runs and the method status', async () => {
    service.listLimitChecks.mockResolvedValue({ data: [check], total: 1 });
    const list = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks`,
      headers: auth,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ total: 1, data: [{ id: CHECK }] });
    service.stationLimitMethodStatus.mockResolvedValue({
      status: 'not_confirmed',
      method: null,
      checkId: null,
      appliedAt: null,
      appliedBy: null,
      followState: null,
      runningCheckId: CHECK,
      pendingClears: 0,
    });
    service.stationLoadManagementContext.mockResolvedValue({
      siteId: 'sit_1',
      siteName: 'Depot',
      circuitId: 'cir_1',
      circuitName: 'C1',
      enabled: true,
    });
    const status = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/status`,
      headers: auth,
    });
    expect(status.json()).toMatchObject({
      status: 'not_confirmed',
      runningCheckId: CHECK,
      loadManagement: { enabled: true, onCircuit: true, siteId: 'sit_1', circuitName: 'C1' },
    });
    loadManagementRead.allowed = false;
    const hidden = await app.inject({
      method: 'GET',
      url: `/stations/${STATION}/limit-checks/status`,
      headers: auth,
    });
    loadManagementRead.allowed = true;
    expect(hidden.json()).toMatchObject({
      loadManagement: {
        enabled: true,
        onCircuit: true,
        siteId: null,
        siteName: null,
        circuitName: null,
      },
    });
  });
});
