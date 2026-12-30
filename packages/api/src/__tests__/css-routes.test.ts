// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// -- DB mock helpers --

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
    'onConflictDoNothing',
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

// The OCPP server URL the simulator targets of this file are on.
vi.hoisted(() => {
  process.env['OCPP_SERVER_URL'] = 'ws://localhost:3003';
});

const { mockAuditStationChange } = vi.hoisted(() => ({
  mockAuditStationChange: vi.fn(() => Promise.resolve()),
}));
vi.mock('@evtivity/services/certificate-install', () => ({
  certificateSignIn: vi.fn(() => Promise.resolve('no')),
  mayStillSwitch: vi.fn(() => Promise.resolve(false)),
  openCertificateInstall: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../lib/station-audit.js', () => ({ auditStationChange: mockAuditStationChange }));

vi.mock('@evtivity/database', () => {
  const dbMock: Record<string, unknown> = {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  };
  dbMock['transaction'] = vi.fn((cb: (tx: unknown) => Promise<unknown>) => cb(dbMock));
  return {
    db: dbMock,
    cssStations: {},
    cssEvses: {},
    cssConfigVariables: {},
    cssTransactions: {},
    chargingStations: {},
    stationAuditLog: {},
  };
});

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
}));

// -- PubSub mock --
//
// The css action route subscribes to css_command_results and waits for a
// matching commandId. Mock simulates a successful round-trip: capture the
// result channel handler when subscribe is called, then invoke it inline
// when publish is called for css_commands.

const { mockPublish, mockSubscribe, mockState } = vi.hoisted(() => {
  const state: {
    handler: ((raw: string) => void) | null;
    publishCalls: Array<[string, string]>;
    // The simulator's answer per command action (default: success).
    reply: ((cmd: { action?: string }) => Record<string, unknown>) | null;
  } = { handler: null, publishCalls: [], reply: null };
  const publish = async (channel: string, raw: string): Promise<void> => {
    state.publishCalls.push([channel, raw]);
    if (channel !== 'css_commands') return;
    const cmd = JSON.parse(raw) as { commandId?: string; action?: string };
    if (cmd.commandId != null && state.handler != null) {
      const answer = state.reply?.(cmd) ?? { success: true };
      state.handler(JSON.stringify({ commandId: cmd.commandId, ...answer }));
    }
  };
  const subscribe = async (channel: string, handler: (raw: string) => void) => {
    if (channel === 'css_command_results') {
      state.handler = handler;
    }
    return {
      unsubscribe: async (): Promise<void> => {
        if (channel === 'css_command_results') state.handler = null;
      },
    };
  };
  return { mockPublish: publish, mockSubscribe: subscribe, mockState: state };
});

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: mockPublish,
    subscribe: mockSubscribe,
  })),
  setPubSub: vi.fn(),
}));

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
}));

// CSS routes now gate every endpoint through isCssStationAccessible(), which
// calls getUserSiteIds(). The full helper would query the mocked db chain and
// throw off the dbResults sequencing these tests rely on. Stub the helper to
// return null (full site access) so the access check short-circuits and the
// tests exercise only the CSS-specific code path.
vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(async () => null),
}));

import { registerAuth } from '../plugins/auth.js';
import { cssRoutes } from '../routes/css.js';
import {
  ACTION_VERSIONS,
  cssActionFitsProtocol,
  OCPP21_ONLY_CSS_ACTIONS,
  SIMULATED_DEVICE_ACTIONS,
  HIGH_LEVEL_ACTIONS,
  STATION_MESSAGE_ACTIONS,
} from '../routes/css.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(cssRoutes);
  await app.ready();
  return app;
}

// ===================================================================
// ACTION_VERSIONS unit tests (no HTTP needed)
// ===================================================================

describe('ACTION_VERSIONS', () => {
  it('contains all high-level actions as version "all"', () => {
    for (const action of HIGH_LEVEL_ACTIONS) {
      expect(ACTION_VERSIONS[action]).toBe('all');
    }
  });

  it('contains OCPP 2.1 only actions', () => {
    const ocpp21Actions = [
      'sendTransactionEvent',
      'sendLogStatusNotification',
      'sendSecurityEventNotification',
      'sendNotifyEvent',
      'sendNotifyReport',
      'sendSignCertificate',
    ];
    for (const action of ocpp21Actions) {
      expect(ACTION_VERSIONS[action]).toBe('ocpp2.1');
    }
  });

  it('contains OCPP 1.6 only actions', () => {
    expect(ACTION_VERSIONS['sendStartTransaction']).toBe('ocpp1.6');
    expect(ACTION_VERSIONS['sendStopTransaction']).toBe('ocpp1.6');
    expect(ACTION_VERSIONS['sendDiagnosticsStatusNotification']).toBe('ocpp1.6');
  });

  it('has no undefined version values', () => {
    for (const [, version] of Object.entries(ACTION_VERSIONS)) {
      expect(['all', 'ocpp1.6', 'ocpp2.1']).toContain(version);
    }
  });

  it('station message actions are not in ACTION_VERSIONS (registered per-version)', () => {
    // STATION_MESSAGE_ACTIONS are registered under both v16/ and v21/ prefixes,
    // not in ACTION_VERSIONS with version "all"
    for (const action of STATION_MESSAGE_ACTIONS) {
      expect(ACTION_VERSIONS[action]).toBeUndefined();
    }
  });
});

// ===================================================================
// CSS route tests
// ===================================================================

describe('CSS routes', () => {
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
    dbResults = [];
    dbCallIndex = 0;
    vi.clearAllMocks();
    mockState.publishCalls = [];
    mockState.handler = null;
    mockState.reply = null;
  });

  // ===================================================================
  // POST /css/actions/comeOnline - a simulator that is turned off
  // ===================================================================

  describe('POST /css/actions/comeOnline', () => {
    const station = {
      id: 'css-1',
      stationId: 'TEST-001',
      ocppProtocol: 'ocpp2.1',
      chargingStationId: 'sta-1',
      enabled: false,
      securityProfile: 1,
      hasClientCertificate: false,
    };

    function commands(): Array<{ action: string; stationId: string }> {
      return mockState.publishCalls
        .filter(([channel]) => channel === 'css_commands')
        .map(([, raw]) => JSON.parse(raw) as { action: string; stationId: string });
    }

    async function comeOnline(): Promise<{ statusCode: number; body: Record<string, unknown> }> {
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/comeOnline',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-001' },
      });
      return { statusCode: response.statusCode, body: JSON.parse(response.payload) };
    }

    it('turns a disabled simulator on, audits it, then publishes comeOnline', async () => {
      const { db } = await import('@evtivity/database');
      setupDbResults([station], [{ ...station, enabled: true }], [{ id: 'sta-1' }]);
      let updatesBeforePublish = -1;
      mockState.reply = () => {
        updatesBeforePublish = vi.mocked(db.update).mock.calls.length;
        return { success: true };
      };

      const res = await comeOnline();

      expect(res.statusCode).toBe(200);
      expect(vi.mocked(db.update)).toHaveBeenCalledTimes(1);
      expect(mockAuditStationChange).toHaveBeenCalledWith(
        expect.anything(),
        'sta-1',
        'simulator_toggled',
        { after: { simulatorEnabled: true }, notes: 'Simulator enabled by Come Online' },
      );
      expect(commands()).toEqual([expect.objectContaining({ action: 'comeOnline' })]);
      // Turned on before the command goes out, so the simulator finds an enabled row.
      expect(updatesBeforePublish).toBe(1);
    });

    it('leaves an enabled simulator unchanged and publishes comeOnline', async () => {
      const { db } = await import('@evtivity/database');
      setupDbResults([{ ...station, enabled: true }]);

      const res = await comeOnline();

      expect(res.statusCode).toBe(200);
      expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      expect(mockAuditStationChange).not.toHaveBeenCalled();
      expect(commands().map((c) => c.action)).toEqual(['comeOnline']);
    });

    it('refuses a profile 3 simulator without a certificate on its row or in the deployment', async () => {
      const { db } = await import('@evtivity/database');
      setupDbResults([{ ...station, securityProfile: 3 }]);
      mockState.reply = (cmd) =>
        cmd.action === 'clientCertificateStatus'
          ? { success: true, data: { available: false } }
          : { success: true };

      const res = await comeOnline();

      expect(res.statusCode).toBe(409);
      expect(res.body['code']).toBe('SIMULATOR_CLIENT_CERTIFICATE_REQUIRED');
      expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      expect(mockAuditStationChange).not.toHaveBeenCalled();
      // Only the certificate question went out, no comeOnline.
      expect(commands().map((c) => c.action)).toEqual(['clientCertificateStatus']);
    });

    it('turns on a profile 3 simulator whose deployment holds a client certificate', async () => {
      const { db } = await import('@evtivity/database');
      setupDbResults(
        [{ ...station, securityProfile: 3 }],
        [{ ...station, enabled: true }],
        [{ id: 'sta-1' }],
      );
      mockState.reply = (cmd) =>
        cmd.action === 'clientCertificateStatus'
          ? { success: true, data: { available: true } }
          : { success: true };

      const res = await comeOnline();

      expect(res.statusCode).toBe(200);
      expect(vi.mocked(db.update)).toHaveBeenCalledTimes(1);
      expect(commands().map((c) => c.action)).toEqual(['clientCertificateStatus', 'comeOnline']);
    });

    it('asks nothing of a profile 3 simulator with a certificate on its row', async () => {
      setupDbResults(
        [{ ...station, securityProfile: 3, hasClientCertificate: true }],
        [{ ...station, enabled: true }],
        [{ id: 'sta-1' }],
      );

      const res = await comeOnline();

      expect(res.statusCode).toBe(200);
      expect(commands().map((c) => c.action)).toEqual(['comeOnline']);
    });

    it('keeps 404 for a station without a simulator row', async () => {
      setupDbResults([]);

      const res = await comeOnline();

      expect(res.statusCode).toBe(404);
      expect(res.body['code']).toBe('STATION_NOT_FOUND');
      expect(commands()).toEqual([]);
    });
  });

  // ===================================================================
  // POST /css/actions/:action - Action dispatch
  // ===================================================================

  describe('POST /css/actions/:action', () => {
    // Actions use body { stationId, ...params } instead of URL params
    const plugInPayload = { stationId: 'TEST-001', evseId: 1 };
    const sendTransactionEventPayload = {
      stationId: 'TEST-001',
      evseId: 1,
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionId: 'tx-1',
    };
    const sendStartTransactionPayload = {
      stationId: 'TEST-001',
      connectorId: 1,
      idTag: 'TAG001',
      meterStart: 0,
      timestamp: '2024-01-01T00:00:00Z',
    };

    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/plugIn',
        payload: plugInPayload,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/plugIn',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'NONEXISTENT', evseId: 1 },
      });
      expect(response.statusCode).toBe(404);
    });

    it('returns 404 for unknown action (no matching route)', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/nonExistentAction',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-001' },
      });
      // No route registered for nonExistentAction, Fastify returns 404
      expect(response.statusCode).toBe(404);
    });

    it('returns 400 for version mismatch (2.1 action on 1.6 station)', async () => {
      const station = { id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' };
      setupDbResults([station]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/sendTransactionEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { ...sendTransactionEventPayload, stationId: 'TEST-16' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.code).toBe('OCPP_VERSION_MISMATCH');
    });

    it('refuses a 2.1-only action on a 2.0.1 station', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-201', ocppProtocol: 'ocpp2.0.1' }]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/sendBatterySwap',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          stationId: 'TEST-201',
          eventType: 'BatteryIn',
          requestId: 1,
          idToken: { idToken: 'TOKEN-1', type: 'ISO14443' },
          batteryData: [],
        },
      });
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.payload).code).toBe('OCPP_VERSION_MISMATCH');
    });

    it('returns 400 for version mismatch (1.6 action on 2.1 station)', async () => {
      const station = { id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.1' };
      setupDbResults([station]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v16/sendStartTransaction',
        headers: { authorization: `Bearer ${token}` },
        payload: { ...sendStartTransactionPayload, stationId: 'TEST-21' },
      });
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.payload);
      expect(body.code).toBe('OCPP_VERSION_MISMATCH');
    });

    it('returns 200 for valid global action', async () => {
      const station = { id: 'id-1', stationId: 'TEST-001', ocppProtocol: 'ocpp2.1' };
      setupDbResults([station]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/plugIn',
        headers: { authorization: `Bearer ${token}` },
        payload: plugInPayload,
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.payload);
      expect(body.commandId).toBeDefined();
      expect(typeof body.commandId).toBe('string');
      const publishCall = mockState.publishCalls.find(
        ([ch, raw]) => ch === 'css_commands' && raw.includes('"action":"plugIn"'),
      );
      expect(publishCall).toBeDefined();
    });

    it('passes the EV battery of a plug-in to the simulator', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-001', ocppProtocol: 'ocpp2.1' }]);
      const ev = {
        batteryKwh: 400,
        socPercent: 12.5,
        bodyType: 'bus',
        evPhases: 1,
        maxAcCurrentA: 16,
        maxDcPowerKw: 50,
      };
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/plugIn',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-001', evseId: 1, ev },
      });
      expect(response.statusCode).toBe(200);
      const publishCall = mockState.publishCalls.find(
        ([ch, raw]) => ch === 'css_commands' && raw.includes('"action":"plugIn"'),
      );
      expect(JSON.parse(String(publishCall?.[1])).params.ev).toEqual(ev);
    });

    it.each([
      [{ batteryKwh: 0 }],
      [{ batteryKwh: 2001 }],
      [{ socPercent: -1 }],
      [{ socPercent: 101 }],
      [{ bodyType: 'tractor' }],
      [{ evPhases: 2 }],
      [{ maxAcCurrentA: 5.9 }],
      [{ maxAcCurrentA: 80.1 }],
      [{ maxDcPowerKw: 0.5 }],
      [{ maxDcPowerKw: 1001 }],
    ])('refuses an EV battery or car limit out of range (%j)', async (ev) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-001', ocppProtocol: 'ocpp2.1' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/plugIn',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-001', evseId: 1, ev },
      });
      expect(response.statusCode).toBe(400);
    });

    it.each([
      ['ocpp1.6', 'SOCLimitReached'],
      ['ocpp2.1', 'HardReset'],
    ])('refuses a stop reason the %s station does not have (%s)', async (protocol, reason) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-X', ocppProtocol: protocol }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/stopCharging',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-X', evseId: 1, reason },
      });
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.payload).code).toBe('VALIDATION_ERROR');
      expect(mockState.publishCalls).toHaveLength(0);
    });

    it('accepts a stop reason of the station version', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/stopCharging',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-16', evseId: 1, reason: 'HardReset' },
      });
      expect(response.statusCode).toBe(200);
    });

    it.each([
      ['suspendCharging', { evseId: 1, by: 'EV' }],
      ['resumeCharging', { evseId: 1 }],
      ['evFull', { evseId: 1 }],
      ['powerCycle', { powerOffMs: 2000, preserveTransactions: true }],
      ['injectFault', { evseId: 1, errorCode: 'GroundFailure', mode: 'suspend' }],
    ])('publishes the journey action %s with its params', async (action, params) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.1' }]);
      const response = await app.inject({
        method: 'POST',
        url: `/css/actions/${action}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-21', ...params },
      });
      expect(response.statusCode).toBe(200);
      const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
      expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({ action, params });
    });

    it.each([
      ['ocpp2.1', 'InvalidCsmsCertificate'],
      ['ocpp2.0.1', 'MaintenanceLoginFailed'],
      ['ocpp1.6', 'InvalidCentralSystemCertificate'],
      ['ocpp1.6', 'TiltDetected'],
      ['ocpp2.1', 'CableCutDetected'],
    ])('publishes a %s security event %s with its tech info', async (ocppProtocol, type) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-SEC', ocppProtocol }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/securityEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SEC', type, techInfo: 'door sensor' },
      });
      expect(response.statusCode).toBe(200);
      const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
      expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({
        action: 'securityEvent',
        params: { type, techInfo: 'door sensor' },
      });
    });

    it.each([
      ['ocpp1.6', 'InvalidCsmsCertificate'],
      ['ocpp2.1', 'InvalidChargePointCertificate'],
      ['ocpp2.1', 'SomethingMadeUp'],
    ])('refuses a %s security event %s outside its list', async (ocppProtocol, type) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-SEC', ocppProtocol }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/securityEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SEC', type },
      });
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.payload).code).toBe('VALIDATION_ERROR');
      expect(mockState.publishCalls).toHaveLength(0);
    });

    it('refuses a security event tech info over 255 characters', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/securityEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SEC', type: 'TiltDetected', techInfo: 'x'.repeat(256) },
      });
      expect(response.statusCode).toBe(400);
    });

    it('publishes the High Temperature fault', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.0.1' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/injectFault',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-21', evseId: 1, errorCode: 'HighTemperature', mode: 'end' },
      });
      expect(response.statusCode).toBe(200);
      const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
      expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({
        action: 'injectFault',
        params: { errorCode: 'HighTemperature' },
      });
    });

    it('audits a simulated security event on the station in the caller name', async () => {
      mockAuditStationChange.mockClear();
      setupDbResults([
        { id: 'id-1', stationId: 'TEST-SEC', ocppProtocol: 'ocpp2.1', chargingStationId: 'sta_1' },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/securityEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SEC', type: 'TamperDetectionActivated' },
      });
      expect(response.statusCode).toBe(200);
      expect(mockAuditStationChange).toHaveBeenCalledWith(
        expect.anything(),
        'sta_1',
        'updated',
        expect.objectContaining({
          after: {
            simulatedSecurityEvent: { type: 'TamperDetectionActivated', severity: 'critical' },
          },
        }),
      );
    });

    it('audits the High Temperature fault on the station', async () => {
      mockAuditStationChange.mockClear();
      setupDbResults([
        { id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.1', chargingStationId: 'sta_2' },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/injectFault',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-21', evseId: 1, errorCode: 'HighTemperature' },
      });
      expect(response.statusCode).toBe(200);
      expect(mockAuditStationChange).toHaveBeenCalledWith(
        expect.anything(),
        'sta_2',
        'updated',
        expect.objectContaining({
          after: { simulatedFault: { errorCode: 'HighTemperature', evseId: 1 } },
        }),
      );
    });

    it('sends a v21 SecurityEventNotification of the station list and audits it', async () => {
      mockAuditStationChange.mockClear();
      setupDbResults([
        { id: 'id-1', stationId: 'TEST-SEC', ocppProtocol: 'ocpp2.1', chargingStationId: 'sta_3' },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/sendSecurityEventNotification',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          stationId: 'TEST-SEC',
          type: 'SettingSystemTime',
          timestamp: '2026-11-10T10:00:00Z',
          techInfo: 'clock',
        },
      });
      expect(response.statusCode).toBe(200);
      expect(mockAuditStationChange).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a type outside the station list', { type: 'AnyText', timestamp: '2026-11-10T10:00:00Z' }],
      ['a type over 50 characters', { type: 'T'.repeat(51), timestamp: '2026-11-10T10:00:00Z' }],
      [
        'a tech info over 255 characters',
        { type: 'TiltDetected', timestamp: '2026-11-10T10:00:00Z', techInfo: 'x'.repeat(256) },
      ],
      ['a time that is no date-time', { type: 'TiltDetected', timestamp: 'yesterday' }],
    ])('refuses a v21 sendSecurityEventNotification with %s', async (_name, body) => {
      setupDbResults([
        { id: 'id-1', stationId: 'TEST-SEC', ocppProtocol: 'ocpp2.1', chargingStationId: 'sta_3' },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/sendSecurityEventNotification',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SEC', ...body },
      });
      // The route answers VALIDATION_ERROR; a schema refusal is mapped to it by
      // the app error handler, which this test app does not install.
      expect(response.statusCode).toBe(400);
      expect(['VALIDATION_ERROR', 'FST_ERR_VALIDATION']).toContain(
        JSON.parse(response.payload).code,
      );
      expect(mockState.publishCalls.filter(([ch]) => ch === 'css_commands')).toHaveLength(0);
    });

    it.each(['ocpp2.1', 'ocpp2.0.1'])(
      'publishes setSignalStrength for a %s station',
      async (ocppProtocol) => {
        setupDbResults([{ id: 'id-1', stationId: 'TEST-SIG', ocppProtocol }]);
        const response = await app.inject({
          method: 'POST',
          url: '/css/actions/v21/setSignalStrength',
          headers: { authorization: `Bearer ${token}` },
          payload: { stationId: 'TEST-SIG', dbm: -104 },
        });
        expect(response.statusCode).toBe(200);
        const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
        expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({
          action: 'setSignalStrength',
          params: { dbm: -104 },
        });
      },
    );

    it('refuses setSignalStrength out of range and on an OCPP 1.6 station', async () => {
      const outOfRange = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/setSignalStrength',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-SIG', dbm: -20 },
      });
      expect(outOfRange.statusCode).toBe(400);
      setupDbResults([{ id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' }]);
      const v16 = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/setSignalStrength',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-16', dbm: -90 },
      });
      expect(v16.statusCode).toBe(400);
      expect(v16.json<{ code: string }>().code).toBe('OCPP_VERSION_MISMATCH');
    });

    it.each([
      ['ocpp2.1', 'NoReply'],
      ['ocpp1.6', 'Occupied'],
    ])('TC-RES-29: publishes reservationReply on a %s station', async (ocppProtocol, reply) => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-R', ocppProtocol }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/reservationReply',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-R', reply },
      });
      expect(response.statusCode).toBe(200);
      const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
      expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({
        action: 'reservationReply',
        params: { reply },
      });
    });

    it('TC-RES-29: refuses an unknown reservationReply value', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/reservationReply',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-R', reply: 'Faulted' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('registers the Plug and Charge actions for OCPP 2.1 stations only', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' }]);
      const refused = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/createPncEv',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-16', evseId: 1 },
      });
      expect(JSON.parse(refused.payload).code).toBe('OCPP_VERSION_MISMATCH');

      setupDbResults([{ id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.1' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/createPncEv',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-21', evseId: 1, edition: 20 },
      });
      expect(response.statusCode).toBe(200);
      const published = mockState.publishCalls.find(([ch]) => ch === 'css_commands');
      expect(JSON.parse(published?.[1] ?? '{}')).toMatchObject({
        action: 'createPncEv',
        params: { evseId: 1, edition: 20 },
      });
    });

    it('rejects an invalid suspendCharging party and power off time', async () => {
      const bad = [
        ['suspendCharging', { evseId: 1, by: 'Driver' }],
        ['powerCycle', { powerOffMs: -1 }],
        ['injectFault', { evseId: 1, errorCode: 'GroundFailure', mode: 'later' }],
      ] as const;
      for (const [action, params] of bad) {
        const response = await app.inject({
          method: 'POST',
          url: `/css/actions/${action}`,
          headers: { authorization: `Bearer ${token}` },
          payload: { stationId: 'TEST-21', ...params },
        });
        expect(response.statusCode).toBe(400);
      }
    });

    it('returns 200 for version-specific action matching station protocol', async () => {
      const station = { id: 'id-1', stationId: 'TEST-21', ocppProtocol: 'ocpp2.1' };
      setupDbResults([station]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v21/sendTransactionEvent',
        headers: { authorization: `Bearer ${token}` },
        payload: { ...sendTransactionEventPayload, stationId: 'TEST-21' },
      });
      expect(response.statusCode).toBe(200);
    });

    it('v16 sendMeterValues takes OCPP 1.6 sampled values (string value, flat unit)', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' }]);
      const sampledValues = [
        { value: '0', measurand: 'Power.Active.Import', unit: 'W' },
        { value: '1250', measurand: 'Energy.Active.Import.Register', unit: 'Wh' },
      ];

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v16/sendMeterValues',
        headers: { authorization: `Bearer ${token}` },
        payload: { stationId: 'TEST-16', evseId: 1, transactionId: '21', sampledValues },
      });

      expect(response.statusCode).toBe(200);
      const publishCall = mockState.publishCalls.find(
        ([ch, raw]) => ch === 'css_commands' && raw.includes('"action":"sendMeterValues"'),
      );
      expect(publishCall?.[1]).toContain('"value":"0"');
      expect(publishCall?.[1]).toContain('"unit":"W"');
    });

    it('v16 sendMeterValues sends a numeric value as the 1.6 string', async () => {
      setupDbResults([{ id: 'id-1', stationId: 'TEST-16', ocppProtocol: 'ocpp1.6' }]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/actions/v16/sendMeterValues',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          stationId: 'TEST-16',
          evseId: 1,
          sampledValues: [{ value: 7000, measurand: 'Power.Active.Import', unit: 'W' }],
        },
      });

      expect(response.statusCode).toBe(200);
      const publishCall = mockState.publishCalls.find(
        ([ch, raw]) => ch === 'css_commands' && raw.includes('"action":"sendMeterValues"'),
      );
      expect(publishCall?.[1]).toContain('"value":"7000"');
    });
  });

  // ===================================================================
  // POST /css/stations - Create station
  // ===================================================================

  describe('POST /css/stations', () => {
    it('returns 409 for duplicate stationId', async () => {
      setupDbResults([{ id: 'existing-id' }]);

      const response = await app.inject({
        method: 'POST',
        url: '/css/stations',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          stationId: 'DUPLICATE',
          targetUrl: 'ws://localhost:3003',
          evses: [{ evseId: 1 }],
        },
      });
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.payload);
      expect(body.code).toBe('DUPLICATE_STATION_ID');
    });

    // L1
    it('refuses a new simulator on profile 3 without a client certificate', async () => {
      const { db } = await import('@evtivity/database');
      setupDbResults([], []);
      mockState.reply = () => ({ success: true, data: { available: false } });
      const response = await app.inject({
        method: 'POST',
        url: '/css/stations',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          stationId: 'SIM-3',
          securityProfile: 3,
          targetUrl: 'ws://localhost:3003',
          evses: [{ evseId: 1 }],
        },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SIMULATOR_CLIENT_CERTIFICATE_REQUIRED');
      expect(vi.mocked(db.insert)).not.toHaveBeenCalled();
    });
  });

  // ===================================================================
  // GET /css/stations/:stationId - Get station
  // ===================================================================

  describe('GET /css/stations/:stationId', () => {
    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/css/stations/NONEXISTENT',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
    });
  });

  // ===================================================================
  // DELETE /css/stations/:stationId - Delete station
  // ===================================================================

  describe('DELETE /css/stations/:stationId', () => {
    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'DELETE',
        url: '/css/stations/NONEXISTENT',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
    });
  });
});

describe('cssActionFitsProtocol', () => {
  it('runs the shared 2.x actions on 2.0.1 and 2.1 stations', () => {
    expect(cssActionFitsProtocol('sendTransactionEvent', 'ocpp2.1', 'ocpp2.0.1')).toBe(true);
    expect(cssActionFitsProtocol('sendTransactionEvent', 'ocpp2.1', 'ocpp2.1')).toBe(true);
    expect(cssActionFitsProtocol('sendTransactionEvent', 'ocpp2.1', 'ocpp1.6')).toBe(false);
  });

  it('runs the 2.1-only actions on 2.1 stations only', () => {
    expect(cssActionFitsProtocol('sendNotifyDERAlarm', 'ocpp2.1', 'ocpp2.0.1')).toBe(false);
    expect(cssActionFitsProtocol('sendNotifyDERAlarm', 'ocpp2.1', 'ocpp2.1')).toBe(true);
  });

  it('lists as 2.1-only exactly the 2.1 actions whose message OCPP 2.0.1 does not define', () => {
    const schemas201 = new URL('../../../../schemas/ocpp-2.0.1/', import.meta.url);
    const in201 = (action: string): boolean =>
      existsSync(new URL(`${action.replace(/^send/, '')}Request.json`, schemas201));
    const actions21 = Object.entries(ACTION_VERSIONS)
      .filter(([, version]) => version === 'ocpp2.1')
      .map(([action]) => action)
      .filter((action) => !SIMULATED_DEVICE_ACTIONS.includes(action));

    expect(actions21.filter((a) => !in201(a)).sort()).toEqual([...OCPP21_ONLY_CSS_ACTIONS].sort());
    expect(existsSync(new URL('TransactionEventRequest.json', schemas201))).toBe(true);
  });

  it('runs the 1.6 actions on 1.6 stations and the high-level actions anywhere', () => {
    expect(cssActionFitsProtocol('sendStartTransaction', 'ocpp1.6', 'ocpp1.6')).toBe(true);
    expect(cssActionFitsProtocol('sendStartTransaction', 'ocpp1.6', 'ocpp2.0.1')).toBe(false);
    expect(cssActionFitsProtocol('plugIn', 'all', 'ocpp2.0.1')).toBe(true);
  });
});
