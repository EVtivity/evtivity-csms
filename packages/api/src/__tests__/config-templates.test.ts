// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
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
    'selectDistinct',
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

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  db: {
    transaction: vi.fn((fn: (tx: unknown) => unknown) => fn({ insert: () => makeChain() })),
    select: vi.fn(() => makeChain()),
    selectDistinct: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  configTemplates: {},
  effectiveDataPlanSql: {},
  configTemplateInForce: vi.fn(() => ({ inForce: true })),
  configTemplatePushes: {},
  configTemplatePushStations: {},
  chargingStations: {},
  stationConfigurations: {},
  sites: {},
  vendors: {},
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

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  isNotNull: vi.fn(),
  notInArray: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
}));

const mockPublish = vi.fn().mockResolvedValue(undefined);

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: mockPublish,
    subscribe: vi.fn(),
  })),
  setPubSub: vi.fn(),
}));

/** A station that accepts every command, and names every variable it took. */
const acceptAll = (
  _stationId: string,
  _action: string,
  payload: { setVariableData?: Array<Record<string, unknown>> },
): Promise<unknown> =>
  Promise.resolve({
    commandId: 'cmd-1',
    response: {
      status: 'Accepted',
      setVariableResult: payload.setVariableData?.map(({ component, variable }) => ({
        attributeStatus: 'Accepted',
        component,
        variable,
      })),
    },
  });
const mockSendOcppCommand = vi.fn();

vi.mock('@evtivity/services/ocpp-command', () => ({
  sendOcppCommandAndWait: (...args: unknown[]) => mockSendOcppCommand(...args),
}));

const mockIsActiveFreeVendTemplate = vi.hoisted(() => vi.fn(() => Promise.resolve(false)));
vi.mock('@evtivity/services/free-vend-push', () => ({
  isActiveFreeVendTemplate: mockIsActiveFreeVendTemplate,
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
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

import { registerAuth } from '../plugins/auth.js';
import { configTemplateRoutes } from '../routes/config-templates.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(configTemplateRoutes, { prefix: '/v1' });
  await app.ready();
  return app;
}

// Identity columns of a reported value with no instance, EVSE, or connector
// (the row a template variable targets).
const TOP_LEVEL = {
  instance: null,
  evseId: null,
  connectorId: null,
  variableInstance: null,
  attributeType: 'Actual',
};

describe('Config template routes', () => {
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
    mockPublish.mockResolvedValue(undefined);
    mockSendOcppCommand.mockImplementation(acceptAll);
  });

  // ===================================================================
  // GET /v1/config-templates/filter-options
  // ===================================================================

  describe('GET /v1/config-templates/filter-options', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/filter-options',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 with filter options', async () => {
      const siteRows = [{ id: 'site-1', name: 'Site A' }];
      const vendorRows = [{ id: 'vnd-1', name: 'Vendor X' }];
      const modelRows = [{ model: 'Model Y' }];
      setupDbResults(siteRows, vendorRows, modelRows);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/filter-options',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.sites).toHaveLength(1);
      expect(body.vendors).toHaveLength(1);
      expect(body.models).toEqual(['Model Y']);
    });
  });

  // ===================================================================
  // GET /v1/config-templates
  // ===================================================================

  describe('GET /v1/config-templates', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 200 with paginated templates', async () => {
      const templates = [
        {
          id: 'tpl-1',
          name: 'Default Config',
          description: 'Default station config',
          ocppVersion: '2.1',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: null,
          stationId: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ];
      setupDbResults(templates, [{ total: 1 }]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toHaveLength(1);
      expect(body.data[0].name).toBe('Default Config');
      expect(body.total).toBe(1);
    });

    it('returns 200 with empty data when no templates exist', async () => {
      setupDbResults([], [{ total: 0 }]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });
  });

  // ===================================================================
  // GET /v1/config-templates/:id
  // ===================================================================

  describe('GET /v1/config-templates/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/tpl-1',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when template not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/nonexistent',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Template not found');
      expect(body.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('returns 200 with template', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Default Config',
        description: 'Default station config',
        ocppVersion: '2.1',
        variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
        targetFilter: { siteId: 'site-1' },
        stationId: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      setupDbResults([template]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/tpl-1',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.name).toBe('Default Config');
      expect(body.targetFilter).toEqual({ siteId: 'site-1' });
    });
  });

  // ===================================================================
  // POST /v1/config-templates
  // ===================================================================

  describe('POST /v1/config-templates', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        payload: { name: 'Test', variables: [] },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 201 with created template', async () => {
      const created = {
        id: 'tpl-new',
        name: 'New Template',
        description: 'A new config template',
        ocppVersion: '2.1',
        variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
        targetFilter: { siteId: 'site-1' },
        stationId: null,
        createdAt: '2026-01-15T00:00:00Z',
        updatedAt: '2026-01-15T00:00:00Z',
      };
      setupDbResults([created]);

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'New Template',
          description: 'A new config template',
          ocppVersion: '2.1',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: { siteId: 'site-1' },
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.id).toBe('tpl-new');
      expect(body.name).toBe('New Template');
      expect(body.ocppVersion).toBe('2.1');
    });

    it('returns 201 with 1.6 template', async () => {
      const created = {
        id: 'tpl-16',
        name: '1.6 Template',
        description: null,
        ocppVersion: '1.6',
        variables: [{ component: '', variable: 'LocalPreAuthorize', value: 'true' }],
        targetFilter: null,
        stationId: null,
        createdAt: '2026-01-15T00:00:00Z',
        updatedAt: '2026-01-15T00:00:00Z',
      };
      setupDbResults([created]);

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: '1.6 Template',
          ocppVersion: '1.6',
          variables: [{ component: '', variable: 'LocalPreAuthorize', value: 'true' }],
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.ocppVersion).toBe('1.6');
    });

    it('refuses the boot-owned settings with DATA_PLAN_SETTING_IN_TEMPLATE', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Boot values',
          ocppVersion: '2.1',
          variables: [
            { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', value: '60' },
            { component: 'SampledDataCtrlr', variable: ' TxUpdatedInterval ', value: '30' },
            { component: 'OCPPCommCtrlr', variable: 'WebSocketPingInterval', value: '300' },
          ],
        },
      });
      // The test app has no app.ts error handler: the API also sends the message
      // and details.variables (139-data-plan-template-guard).
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'DATA_PLAN_SETTING_IN_TEMPLATE' });
    });

    it('refuses an OCPP 1.6 boot-owned key and a 1.6 variable instance', async () => {
      const boot = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: '1.6',
          ocppVersion: '1.6',
          variables: [{ component: '', variable: 'ClockAlignedDataInterval', value: '0' }],
        },
      });
      expect(boot.statusCode).toBe(400);
      expect(boot.json().code).toBe('DATA_PLAN_SETTING_IN_TEMPLATE');

      const instance = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: '1.6',
          ocppVersion: '1.6',
          variables: [
            { component: '', variable: 'WebSocketPingInterval', variableInstance: 'X', value: '1' },
          ],
        },
      });
      expect(instance.statusCode).toBe(400);
      expect(instance.json().code).toBe('VALIDATION_ERROR');
    });

    it('refuses a variable listed twice with the same instance, accepts other instances', async () => {
      const twice = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Twice',
          variables: [
            {
              component: 'OCPPCommCtrlr',
              variable: 'MessageTimeout',
              variableInstance: 'Default',
              value: '30',
            },
            {
              component: 'OCPPCommCtrlr',
              variable: 'MessageTimeout',
              variableInstance: 'Default',
              value: '60',
            },
          ],
        },
      });
      expect(twice.statusCode).toBe(400);
      expect(twice.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { variables: 'OCPPCommCtrlr.MessageTimeout[Default] is listed more than once' },
      });

      const created = {
        id: 'tpl-i',
        name: 'Instances',
        description: null,
        ocppVersion: '2.1',
        variables: [
          {
            component: 'OCPPCommCtrlr',
            variable: 'MessageTimeout',
            variableInstance: 'Default',
            value: '30',
          },
          { component: 'OCPPCommCtrlr', variable: 'MessageTimeout', value: '60' },
        ],
        targetFilter: { dataPlan: 'cellular' },
        stationId: null,
        createdAt: '2026-01-15T00:00:00Z',
        updatedAt: '2026-01-15T00:00:00Z',
      };
      setupDbResults([created]);
      const ok = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Instances',
          variables: created.variables,
          targetFilter: { dataPlan: 'cellular' },
        },
      });
      expect(ok.statusCode).toBe(201);
      expect(ok.json().variables[0].variableInstance).toBe('Default');
      expect(ok.json().targetFilter).toEqual({ dataPlan: 'cellular' });
    });

    it('refuses an unknown data plan in the target filter', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Plan',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: { dataPlan: 'lte' },
        },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when name is empty', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: '',
          variables: [],
        },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ===================================================================
  // PATCH /v1/config-templates/:id
  // ===================================================================

  describe('PATCH /v1/config-templates/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/v1/config-templates/tpl-1',
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when template not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'PATCH',
        url: '/v1/config-templates/nonexistent',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Template not found');
      expect(body.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('returns 200 on successful update', async () => {
      const existing = { id: 'tpl-1' };
      const updated = {
        id: 'tpl-1',
        name: 'Updated Config',
        description: 'Updated description',
        ocppVersion: '1.6',
        variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '64' }],
        targetFilter: { vendorId: 'vnd-1' },
        stationId: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-02-01T00:00:00Z',
      };
      setupDbResults([existing], [updated]);

      const res = await app.inject({
        method: 'PATCH',
        url: '/v1/config-templates/tpl-1',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Updated Config',
          ocppVersion: '1.6',
          targetFilter: { vendorId: 'vnd-1' },
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.name).toBe('Updated Config');
      expect(body.ocppVersion).toBe('1.6');
    });
  });

  // ===================================================================
  // DELETE /v1/config-templates/:id
  // ===================================================================

  describe('DELETE /v1/config-templates/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/v1/config-templates/tpl-1',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when template not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'DELETE',
        url: '/v1/config-templates/nonexistent',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Template not found');
      expect(body.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('returns 204 on successful deletion', async () => {
      const existing = { id: 'tpl-1' };
      setupDbResults([existing], []);

      const res = await app.inject({
        method: 'DELETE',
        url: '/v1/config-templates/tpl-1',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(204);
    });
  });

  // ===================================================================
  // GET /v1/config-templates/:id/matching-stations
  // ===================================================================

  describe('GET /v1/config-templates/:id/matching-stations', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/tpl-1/matching-stations',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when template not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/nonexistent/matching-stations',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
    });

    it('returns 200 with matching stations', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Config',
        targetFilter: { siteId: 'site-1' },
      };
      const stations = [
        {
          id: 'sta-1',
          stationId: 'STATION-001',
          model: 'Model X',
          isOnline: true,
          siteName: 'Site A',
          vendorName: 'Vendor Y',
        },
      ];
      // DB calls: 1. template, 2. stations, 3. count
      setupDbResults([template], stations, [{ total: 1 }]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/config-templates/tpl-1/matching-stations',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
    });
  });

  // ===================================================================
  // POST /v1/config-templates/:id/push
  // ===================================================================

  describe('POST /v1/config-templates/:id/push', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-1/push',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when template not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/nonexistent/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      const body = res.json();
      expect(body.error).toBe('Template not found');
      expect(body.code).toBe('TEMPLATE_NOT_FOUND');
    });

    it('returns 200 with success when template has no variables', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Empty',
        variables: [],
        targetFilter: null,
      };
      setupDbResults([template]);

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-1/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('returns 200 and publishes commands for matching stations', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Config',
        variables: [
          { component: 'EVSE', variable: 'MaxCurrent', value: '32' },
          { component: 'ChargingStation', variable: 'HeartbeatInterval', value: '60' },
        ],
        targetFilter: { siteId: 'site-1' },
      };
      const onlineStations = [{ id: 'sta-1', stationId: 'STATION-001' }];
      // DB calls: 1. select template, 2. select matching online stations,
      // 3. insert push record (returning), 4. insert push station rows, then the station's
      // row checked before the send and at the result
      const held = [{ id: 1 }];
      setupDbResults(
        [template],
        onlineStations,
        [{ id: 'push-1' }],
        [{ rowId: 1, id: 'sta-1' }],
        held,
        held,
      );

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-1/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);

      // processConfigPush runs fire-and-forget; wait for it
      // 1 SetVariables + 1 GetBaseReport (auto-refresh) = 2 calls
      await vi.waitFor(() => {
        expect(mockSendOcppCommand).toHaveBeenCalledTimes(2);
      });
      expect(mockSendOcppCommand).toHaveBeenCalledWith(
        'STATION-001',
        'SetVariables',
        expect.objectContaining({
          setVariableData: expect.arrayContaining([
            expect.objectContaining({
              component: { name: 'EVSE' },
              variable: { name: 'MaxCurrent' },
              attributeValue: '32',
            }),
          ]),
        }),
        undefined,
        { noQueue: false },
      );
    });

    it('returns 200 and targets all online stations when no filter set', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Config',
        variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
        targetFilter: null,
      };
      const onlineStations = [
        { id: 'sta-1', stationId: 'STATION-001' },
        { id: 'sta-2', stationId: 'STATION-002' },
      ];
      // DB calls: 1. template, 2. online stations, 3. insert push, 4. insert push stations,
      // then each station's row checked before the send and at the result
      const held = [{ id: 1 }];
      setupDbResults(
        [template],
        onlineStations,
        [{ id: 'push-1' }],
        [
          { rowId: 1, id: 'sta-1' },
          { rowId: 2, id: 'sta-2' },
        ],
        ...Array.from({ length: 4 }, () => held),
      );

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-1/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      // processConfigPush runs fire-and-forget; wait for it
      // 2 stations x (1 SetVariables + 1 GetBaseReport) = 4 calls
      await vi.waitFor(() => {
        expect(mockSendOcppCommand).toHaveBeenCalledTimes(4);
      });
    });

    it('dispatches individual commands for 1.6 templates', async () => {
      const template = {
        id: 'tpl-16',
        name: '1.6 Config',
        ocppVersion: '1.6',
        variables: [
          { component: '', variable: 'LocalPreAuthorize', value: 'true' },
          { component: '', variable: 'ConnectionTimeOut', value: '30' },
        ],
        targetFilter: null,
      };
      const onlineStations = [{ id: 'sta-1', stationId: 'STATION-001' }];
      // DB calls: 1. template, 2. online stations, 3. insert push, 4. insert push stations,
      // then the station's row checked before each variable and at the result
      const held = [{ id: 1 }];
      setupDbResults(
        [template],
        onlineStations,
        [{ id: 'push-1' }],
        [{ rowId: 1, id: 'sta-1' }],
        ...Array.from({ length: 3 }, () => held),
      );

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-16/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().success).toBe(true);

      // 1.6 dispatches one command per variable (2 variables) + 1 GetConfiguration (auto-refresh) = 3 calls
      // processConfigPush runs fire-and-forget; wait for it
      await vi.waitFor(() => {
        expect(mockSendOcppCommand).toHaveBeenCalledTimes(3);
      });

      expect(mockSendOcppCommand.mock.calls[0]?.[2]).toEqual(
        expect.objectContaining({
          setVariableData: [expect.objectContaining({ variable: { name: 'LocalPreAuthorize' } })],
        }),
      );
      expect(mockSendOcppCommand.mock.calls[1]?.[2]).toEqual(
        expect.objectContaining({
          setVariableData: [expect.objectContaining({ variable: { name: 'ConnectionTimeOut' } })],
        }),
      );
    });

    it('refuses a saved template that names a boot-owned setting', async () => {
      const template = {
        id: 'tpl-old',
        name: 'Old',
        ocppVersion: '1.6',
        variables: [
          { component: '', variable: 'HeartbeatInterval', value: '300' },
          { component: '', variable: 'LocalPreAuthorize', value: 'true' },
        ],
        targetFilter: null,
        stationId: null,
      };
      setupDbResults([template]);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-old/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'DATA_PLAN_SETTING_IN_TEMPLATE' });
      expect(mockSendOcppCommand).not.toHaveBeenCalled();
    });

    it('sends a 2.x variable instance in the SetVariables variable', async () => {
      const template = {
        id: 'tpl-i',
        name: 'Instances',
        ocppVersion: '2.1',
        variables: [
          {
            component: 'OCPPCommCtrlr',
            variable: 'MessageTimeout',
            variableInstance: 'Default',
            value: '30',
          },
          { component: 'OCPPCommCtrlr', variable: 'QueueAllMessages', value: 'true' },
        ],
        targetFilter: null,
        stationId: null,
      };
      setupDbResults(
        [template],
        [{ id: 'sta-1', stationId: 'STATION-001' }],
        [{ id: 'push-1' }],
        [{ rowId: 1, id: 'sta-1' }],
        [{ id: 1 }],
      );
      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-i/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(mockSendOcppCommand).toHaveBeenCalled();
      });
      expect(mockSendOcppCommand.mock.calls[0]?.[2]).toEqual({
        setVariableData: [
          {
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'MessageTimeout', instance: 'Default' },
            attributeValue: '30',
          },
          {
            component: { name: 'OCPPCommCtrlr' },
            variable: { name: 'QueueAllMessages' },
            attributeValue: 'true',
          },
        ],
      });
    });

    it('returns 200 with no publish when no stations are online', async () => {
      const template = {
        id: 'tpl-1',
        name: 'Config',
        variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
        targetFilter: { siteId: 'site-1' },
      };
      // No online stations match
      setupDbResults([template], []);

      const res = await app.inject({
        method: 'POST',
        url: '/v1/config-templates/tpl-1/push',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(mockPublish).not.toHaveBeenCalled();
    });
  });

  // ===================================================================
  // GET /v1/stations/:id/config-drift
  // ===================================================================

  describe('GET /v1/stations/:id/config-drift', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when the station is not found', async () => {
      setupDbResults([]);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'STATION_NOT_FOUND' });
    });

    it('returns 200 with empty array when no templates match', async () => {
      const station = { id: 'sta-1', siteId: 'site-1', vendorId: 'vnd-1', model: 'Model X' };
      const templates = [
        {
          id: 'tpl-1',
          name: 'Config',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: { siteId: 'site-other' },
        },
      ];
      // DB calls: 1. station, 2. templates
      setupDbResults([station], templates);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual([]);
    });

    it('ignores a template of another OCPP version than the station', async () => {
      const station = {
        id: 'sta-1',
        siteId: 'site-1',
        vendorId: 'vnd-1',
        model: 'Model X',
        ocppProtocol: 'ocpp1.6',
      };
      const templates = [
        {
          id: 'tpl-1',
          name: 'Config',
          ocppVersion: '2.1',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: null,
          stationId: null,
        },
      ];
      setupDbResults([station], templates);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it('returns 200 with drift items when values differ', async () => {
      const station = {
        id: 'sta-1',
        siteId: 'site-1',
        vendorId: 'vnd-1',
        model: 'Model X',
        ocppProtocol: 'ocpp2.1',
      };
      const templates = [
        {
          id: 'tpl-1',
          name: 'Config',
          ocppVersion: '2.1',
          variables: [
            { component: 'EVSE', variable: 'MaxCurrent', value: '32' },
            { component: 'ChargingStation', variable: 'HeartbeatInterval', value: '60' },
            { component: 'EVSE', variable: 'MinCurrent', value: '6' },
          ],
          targetFilter: { siteId: 'site-1' },
        },
      ];
      const actualVars = [
        { ...TOP_LEVEL, component: 'EVSE', variable: 'MaxCurrent', value: '16' },
        { ...TOP_LEVEL, component: 'EVSE', variable: 'MinCurrent', value: '6' },
        // Another instance of HeartbeatInterval is not the value the template sets.
        {
          ...TOP_LEVEL,
          component: 'ChargingStation',
          variable: 'HeartbeatInterval',
          variableInstance: 'Other',
          value: '60',
        },
      ];
      // DB calls: 1. station, 2. templates, 3. station variables
      setupDbResults([station], templates, actualVars);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveLength(2);

      // MaxCurrent: expected 32, actual 16
      expect(body[0]).toEqual({
        templateId: 'tpl-1',
        templateName: 'Config',
        component: 'EVSE',
        variable: 'MaxCurrent',
        variableInstance: null,
        expectedValue: '32',
        actualValue: '16',
        hasDrift: true,
      });

      // HeartbeatInterval: expected 60, actual null (missing)
      expect(body[1]).toEqual({
        templateId: 'tpl-1',
        templateName: 'Config',
        component: 'ChargingStation',
        variable: 'HeartbeatInterval',
        variableInstance: null,
        expectedValue: '60',
        actualValue: null,
        hasDrift: true,
      });
    });

    it('never reports boot-owned values and matches the variable instance', async () => {
      const station = {
        id: 'sta-1',
        siteId: 'site-1',
        vendorId: 'vnd-1',
        model: 'Model X',
        ocppProtocol: 'ocpp2.1',
        dataPlan: 'cellular',
      };
      const templates = [
        {
          id: 'tpl-1',
          name: 'Old',
          ocppVersion: '2.1',
          variables: [
            { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', value: '60' },
            {
              component: 'OCPPCommCtrlr',
              variable: 'MessageTimeout',
              variableInstance: 'Default',
              value: '60',
            },
          ],
          targetFilter: { dataPlan: 'cellular' },
          stationId: null,
        },
        {
          id: 'tpl-2',
          name: 'Wired only',
          ocppVersion: '2.1',
          variables: [{ component: 'EVSE', variable: 'MaxCurrent', value: '32' }],
          targetFilter: { dataPlan: 'wifi_or_wired' },
          stationId: null,
        },
      ];
      const actualVars = [
        {
          ...TOP_LEVEL,
          component: 'OCPPCommCtrlr',
          variable: 'MessageTimeout',
          variableInstance: 'Default',
          value: '60',
        },
      ];
      setupDbResults([station], templates, actualVars);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it('returns 200 with empty array when all values match', async () => {
      const station = { id: 'sta-1', siteId: 'site-1', vendorId: 'vnd-1', model: 'Model X' };
      const templates = [
        {
          id: 'tpl-1',
          name: 'Config',
          variables: [
            { component: 'EVSE', variable: 'MaxCurrent', value: '32' },
            { component: 'EVSE', variable: 'MinCurrent', value: '6' },
          ],
          targetFilter: null,
        },
      ];
      const actualVars = [
        { ...TOP_LEVEL, component: 'EVSE', variable: 'MaxCurrent', value: '32' },
        { ...TOP_LEVEL, component: 'EVSE', variable: 'MinCurrent', value: '6' },
      ];
      setupDbResults([station], templates, actualVars);

      const res = await app.inject({
        method: 'GET',
        url: '/v1/stations/sta-1/config-drift',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual([]);
    });
  });

  // ===================================================================
  // List sorting
  // ===================================================================

  describe('list sorting', () => {
    const template = { id: 'tpl-1', name: 'Config', ocppVersion: '2.1', targetFilter: null };
    const lists: Array<{ url: string; keys: string[]; results: () => unknown[][] }> = [
      {
        url: '/v1/config-templates',
        keys: ['name', 'description', 'variableCount', 'createdAt'],
        results: () => [[], [{ total: 0 }]],
      },
      {
        url: '/v1/config-templates/tpl-1/pushes',
        keys: ['createdAt', 'status'],
        results: () => [[template], [], [{ total: 0 }]],
      },
      {
        url: '/v1/config-templates/tpl-1/matching-stations',
        keys: ['station', 'site', 'vendor', 'model', 'firmwareVersion', 'status'],
        results: () => [[template], [], [{ total: 0 }]],
      },
      {
        url: '/v1/config-template-pushes/push-1',
        keys: ['station', 'status', 'updatedAt'],
        results: () => [
          [
            {
              id: 'push-1',
              templateId: 'tpl-1',
              status: 'active',
              stationCount: 0,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        ],
      },
    ];

    it('accepts every sort key in both directions', async () => {
      for (const list of lists) {
        for (const sort of list.keys) {
          for (const order of ['asc', 'desc']) {
            setupDbResults(...list.results());
            const res = await app.inject({
              method: 'GET',
              url: `${list.url}?sort=${sort}&order=${order}`,
              headers: { authorization: `Bearer ${token}` },
            });
            expect(res.statusCode, `${list.url} ${sort} ${order}`).toBe(200);
          }
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const list of lists) {
        for (const query of [
          'sort=id',
          'sort=charging_stations.id',
          `sort=${String(list.keys[0])}&order=up`,
        ]) {
          const res = await app.inject({
            method: 'GET',
            url: `${list.url}?${query}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(res.statusCode, `${list.url} ${query}`).toBe(400);
        }
      }
    });
  });
});
