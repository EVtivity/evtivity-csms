// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// Real self-signed test PEM so the X509Certificate check accepts it.
const TEST_PEM_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDYTCCAkmgAwIBAgIUTRwcMo/cq2a8TDMda6I+GpAzyJQwDQYJKoZIhvcNAQEL
BQAwQDELMAkGA1UEBhMCVVMxFjAUBgNVBAoMDUVWdGl2aXR5IFRlc3QxGTAXBgNV
BAMMEEVWdGl2aXR5IFRlc3QgQ0EwHhcNMjYwMjIxMTgxNjEzWhcNMzYwMjE5MTgx
NjEzWjBAMQswCQYDVQQGEwJVUzEWMBQGA1UECgwNRVZ0aXZpdHkgVGVzdDEZMBcG
A1UEAwwQRVZ0aXZpdHkgVGVzdCBDQTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCC
AQoCggEBANsDGoiIRlgTFls3z+pPNTFTG9lxQlXwBhlw9i/wV3yQJPdqSgxFDgp7
PHCev7IHSgP0nBBfHQ560gFjtgMP+8Pgmeqtt8RGknxZPeSMePxwuzvkf1+XYfta
Bg6QAgoChDJkdFbXlqANzE6BB685h+OKI6wDbvOqxFGReQHodBX2ENGk/c0p2BXn
I/9IydpRL5FC918ex++GE9DAf9gZHO35J12WWp5QDmmZHBGrowFLv0nTuISZ0bQw
U/vDGOVR8s/KJ4r0jyb9MuSQFJkg1VBM6j36Ge8vMrQmWoi2yZLGYYaKp+R1zN+V
8DwkbXeQRy4jiqyBYApET5txG2uGuLECAwEAAaNTMFEwHQYDVR0OBBYEFH1zUD3V
8/aR7jGSi5ptHCmMWIUDMB8GA1UdIwQYMBaAFH1zUD3V8/aR7jGSi5ptHCmMWIUD
MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBADQ2+W8418Zkytha
LIilVOLJdK+AKpWrZWRNYkb/JnEu/husUfZXaxxOUQB+/gEhh4EeFcTSWkEh2GiU
XZbZ9zXDVqKLNBgubMKRjJh7XA4uASdP2dKt7u/aerYdBGPd2Uuku6IBLVNWxHap
GYQS+sRDqF0Qhk6ZnPUUuqpEFcP7/Ib3/Bna1XC/6nitqfoF5jMPZcahQY9eOVR2
2t30h0+FJcLlHC2Sit+scgqcNsIH7dLrn/DGBqRGuNDbLr0en7Gwr1AXUOSpc8/W
43o8KYRCfMwahBKbuSBXvueAXJNpWYEPGxEcZc+sH/IqssqdzsqB8ZGZghiLh6uI
qf/5BbM=
-----END CERTIFICATE-----`;
const TEST_SIGNATURE = 'c2lnbmF0dXJlLWJ5dGVz';

// -- DB mock helpers --

let mockShowsSecrets = false;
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
    select: vi.fn(() => makeChain()),
    selectDistinct: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    // The transaction runs on the same mocked db.
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn((await import('@evtivity/database')).db),
    ),
  },
  firmwareCampaigns: { id: 'id', createdAt: 'createdAt', status: 'status' },
  firmwareCampaignStatusEnum: {
    enumValues: ['draft', 'active', 'completed', 'cancelled'] as const,
  },
  firmwareCampaignPublications: {
    id: 'fcp.id',
    campaignId: 'fcp.campaign_id',
    controllerStationId: 'fcp.controller_station_id',
    status: 'fcp.status',
    location: 'fcp.location',
    updatedAt: 'fcp.updated_at',
  },
  createFirmwareCampaignPublications: vi.fn().mockResolvedValue([]),
  recordFirmwarePublicationStatus: vi.fn().mockResolvedValue(null),
  failFirmwarePublicationMembers: vi.fn().mockResolvedValue([]),
  isLocalControllerEnabled: vi.fn().mockResolvedValue(false),
  firmwareCampaignStations: {
    id: 'id',
    campaignId: 'campaignId',
    stationId: 'stationId',
    status: 'status',
    errorInfo: 'errorInfo',
    updatedAt: 'updatedAt',
  },
  chargingStations: {
    id: 'id',
    stationId: 'stationId',
    isOnline: 'isOnline',
    siteId: 'siteId',
    vendorId: 'vendorId',
    model: 'model',
    firmwareVersion: 'firmwareVersion',
    onboardingStatus: 'onboardingStatus',
  },
  firmwareUpdates: {},
  client: {},
  rejectFirmwareUpdate: vi.fn().mockResolvedValue(null),
  dropQueuedCampaignFirmwareUpdates: vi.fn().mockResolvedValue([]),
  isFirmwareCampaignActive: vi.fn().mockResolvedValue(true),
  endUnsentCampaignUpdate: vi.fn().mockResolvedValue(undefined),
  publishFirmwareCampaignChanges: vi.fn().mockResolvedValue(undefined),
  newFirmwareRequestId: vi.fn(() => 4242),
  applyFirmwareCampaignStationStatus: vi
    .fn()
    .mockResolvedValue({ changed: true, campaignCompleted: false }),
  sites: { id: 'id', name: 'name' },
  vendors: { id: 'id', name: 'name' },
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
  ne: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  notInArray: vi.fn(),
  isNull: vi.fn(),
  isNotNull: vi.fn(),
  inArray: vi.fn(),
  exists: vi.fn(),
  notExists: vi.fn(),
}));

const mockPublish = vi.fn().mockResolvedValue(undefined);

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: mockPublish,
    subscribe: vi.fn(),
  })),
  setPubSub: vi.fn(),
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
  requestHasPermission: vi.fn(() => Promise.resolve(mockShowsSecrets)),
  invalidatePermissionCache: vi.fn(),
}));

import { registerAuth } from '../plugins/auth.js';
import { firmwareCampaignRoutes } from '../routes/firmware-campaigns.js';
import * as databaseModule from '@evtivity/database';
import { eq } from 'drizzle-orm';
import { getUserSiteIds } from '../lib/site-access.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(firmwareCampaignRoutes, { prefix: '/v1' });
  await app.ready();
  return app;
}

describe('Firmware campaign routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'test-user-id', roleId: 'test-role' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    dbResults = [];
    dbCallIndex = 0;
    vi.clearAllMocks();
    mockPublish.mockResolvedValue(undefined);
  });

  // ===================================================================
  // GET /v1/firmware-campaigns/filter-options
  // ===================================================================

  describe('GET /v1/firmware-campaigns/filter-options', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/filter-options',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 200 with sites, vendors, and models', async () => {
      const siteRows = [{ id: 'site-1', name: 'Downtown' }];
      const vendorRows = [{ id: 'vnd-1', name: 'ABB' }];
      const modelRows = [{ model: 'Terra AC' }];

      // 1. select sites, 2. select vendors, 3. selectDistinct models
      setupDbResults(siteRows, vendorRows, modelRows);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/filter-options',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.sites).toHaveLength(1);
      expect(body.sites[0].name).toBe('Downtown');
      expect(body.vendors).toHaveLength(1);
      expect(body.vendors[0].name).toBe('ABB');
      expect(body.models).toEqual(['Terra AC']);
    });
  });

  // ===================================================================
  // GET /v1/firmware-campaigns
  // ===================================================================

  describe('GET /v1/firmware-campaigns', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 200 with data and total', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Firmware v2.0 rollout',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '2.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaigns, 2. select count
      setupDbResults([campaign], [{ total: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.data).toHaveLength(1);
      expect(body.data[0].name).toBe('Firmware v2.0 rollout');
      expect(body.total).toBe(1);
    });

    it('returns 200 with empty data when no campaigns exist', async () => {
      // 1. select campaigns, 2. select count
      setupDbResults([], [{ total: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });
  });

  // ===================================================================
  // GET /v1/firmware-campaigns/:id
  // ===================================================================

  describe('GET /v1/firmware-campaigns/:id', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-001',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      // 1. select campaign by id
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-999',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 200 with campaign and stations', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Firmware v2.0 rollout',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '2.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'active',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const stationRow = {
        id: 'cs-001',
        stationId: 'sta-uuid-001',
        stationName: 'STATION-001',
        status: 'pending',
        errorInfo: null,
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign, 2. select campaign stations joined with charging stations
      setupDbResults([campaign], [stationRow]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.name).toBe('Firmware v2.0 rollout');
      expect(body.stations).toHaveLength(1);
      expect(body.stations[0].stationName).toBe('STATION-001');
    });
  });

  // ===================================================================
  // POST /v1/firmware-campaigns
  // ===================================================================

  describe('POST /v1/firmware-campaigns', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Test campaign',
          firmwareUrl: 'https://example.com/fw.bin',
        }),
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 201 with created campaign', async () => {
      const created = {
        id: 'camp-new',
        name: 'New campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '1.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. insert returning
      setupDbResults([created]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name: 'New campaign',
          firmwareUrl: 'https://example.com/fw.bin',
          version: '1.0.0',
          signingCertificate: null,
          signature: null,
        }),
      });
      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.id).toBe('camp-new');
      expect(body.name).toBe('New campaign');
      expect(body.status).toBe('draft');
    });

    it.each([
      ['negative retries', { retries: -1 }],
      ['too many retries', { retries: 101 }],
      ['a zero retry interval', { retryInterval: 0 }],
      ['a retry interval over a day', { retryInterval: 86_401 }],
      ['an install time without a zone', { installDateTime: '2030-01-01T02:00:00' }],
      ['a name over 200 characters', { name: 'n'.repeat(201) }],
      ['a version over 100 characters', { version: 'v'.repeat(101) }],
      ['a file URL', { firmwareUrl: 'file:///etc/passwd' }],
      ['a URL without a host', { firmwareUrl: 'https:///fw.bin' }],
    ])('refuses %s', async (_label, fields) => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad campaign',
          firmwareUrl: 'https://example.com/fw.bin',
          targetFilter: { siteId: 'site-001' },
          ...fields,
        }),
      });
      expect(response.statusCode).toBe(400);
    });

    it('stores the retries, retry interval and install time', async () => {
      const created = {
        id: 'camp-sched',
        name: 'Scheduled',
        firmwareUrl: 'https://example.com/fw.bin',
        version: null,
        signingCertificate: null,
        signature: null,
        retries: 2,
        retryInterval: 300,
        installDateTime: '2030-01-01T02:00:00.000Z',
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults([created]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Scheduled',
          firmwareUrl: 'https://example.com/fw.bin',
          retries: 2,
          retryInterval: 300,
          installDateTime: '2030-01-01T02:00:00Z',
        }),
      });
      expect(response.statusCode).toBe(201);
      const { db } = databaseModule;
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          retries: 2,
          retryInterval: 300,
          installDateTime: new Date('2030-01-01T02:00:00Z'),
        }),
      );
      expect(JSON.parse(response.body).retryInterval).toBe(300);
    });

    it('stores the signing certificate and signature of a secure update', async () => {
      const created = {
        id: 'camp-signed',
        name: 'Signed campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: null,
        signingCertificate: TEST_PEM_CERTIFICATE,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: TEST_SIGNATURE,
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults([created]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Signed campaign',
          firmwareUrl: 'https://example.com/fw.bin',
          signingCertificate: TEST_PEM_CERTIFICATE,
          signature: TEST_SIGNATURE,
        }),
      });

      expect(response.statusCode).toBe(201);
      const { db } = databaseModule;
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      expect(insertChain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          signingCertificate: TEST_PEM_CERTIFICATE,
          signature: TEST_SIGNATURE,
        }),
      );
      expect(JSON.parse(response.body).signature).toBe(TEST_SIGNATURE);
    });

    it.each([
      ['a signature without a certificate', { signature: TEST_SIGNATURE }],
      ['a certificate without a signature', { signingCertificate: TEST_PEM_CERTIFICATE }],
      ['a certificate that is not PEM', { signingCertificate: 'abc', signature: TEST_SIGNATURE }],
      [
        'a PEM block that is not a certificate',
        {
          signingCertificate: '-----BEGIN CERTIFICATE-----\nTUlJQg==\n-----END CERTIFICATE-----',
          signature: TEST_SIGNATURE,
        },
      ],
      [
        'a signature that is not base64',
        { signingCertificate: TEST_PEM_CERTIFICATE, signature: 'not base64!' },
      ],
    ])('returns 400 for %s', async (_label, fields) => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Signed campaign',
          firmwareUrl: 'https://example.com/fw.bin',
          ...fields,
        }),
      });

      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
      const { db } = databaseModule;
      expect(db.insert).not.toHaveBeenCalled();
    });
  });

  // ===================================================================
  // PATCH /v1/firmware-campaigns/:id
  // ===================================================================

  describe('PATCH /v1/firmware-campaigns/:id', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Updated' }),
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      // 1. select campaign
      setupDbResults([]);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-999',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Updated' }),
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 409 when campaign is not draft', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Active campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign
      setupDbResults([campaign]);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Updated' }),
      });
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('NOT_DRAFT');
    });

    it('returns 200 on successful update', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '1.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const updated = {
        ...campaign,
        name: 'Updated campaign',
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign, 2. update returning
      setupDbResults([campaign], [updated]);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Updated campaign' }),
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.name).toBe('Updated campaign');
    });

    it.each([
      ['a name over 200 characters', { name: 'n'.repeat(201) }],
      ['a version over 100 characters', { version: 'v'.repeat(101) }],
      ['a URL a station cannot download from', { firmwareUrl: 'javascript:alert(1)' }],
    ])('refuses %s', async (_label, fields) => {
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(fields),
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 409 NOT_DRAFT when a Start commits between the read and the update', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '1.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: null,
        createdById: 'test-user-id',
        serveFromLocalController: false,
        firmwareChecksum: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      // 1. select campaign (draft), 2. draft-guarded update matches nothing
      setupDbResults([campaign], []);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ firmwareUrl: 'https://example.com/other.bin' }),
      });
      expect(response.statusCode).toBe(409);
      expect(JSON.parse(response.body).code).toBe('NOT_DRAFT');
    });

    const signedDraft = {
      id: 'camp-001',
      name: 'Draft campaign',
      firmwareUrl: 'https://example.com/fw.bin',
      version: null,
      signingCertificate: TEST_PEM_CERTIFICATE,
      retries: null,
      retryInterval: null,
      installDateTime: null,
      signature: TEST_SIGNATURE,
      status: 'draft',
      targetFilter: null,
      createdById: 'test-user-id',
      serveFromLocalController: false,
      firmwareChecksum: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    it('returns 400 when an update leaves only one signing field', async () => {
      setupDbResults([signedDraft]);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ signature: null }),
      });

      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
    });

    it('clears both signing fields', async () => {
      setupDbResults(
        [signedDraft],
        [{ ...signedDraft, signingCertificate: null, signature: null }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ signingCertificate: null, signature: null }),
      });

      expect(response.statusCode).toBe(200);
      const { db } = databaseModule;
      const updateChain = vi.mocked(db.update).mock.results[0]?.value as {
        set: ReturnType<typeof vi.fn>;
      };
      expect(updateChain.set).toHaveBeenCalledWith(
        expect.objectContaining({ signingCertificate: null, signature: null }),
      );
    });

    it('keeps the stored signing fields when the update does not name them', async () => {
      setupDbResults([signedDraft], [{ ...signedDraft, name: 'Renamed' }]);

      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });

      expect(response.statusCode).toBe(200);
      const { db } = databaseModule;
      const updateChain = vi.mocked(db.update).mock.results[0]?.value as {
        set: ReturnType<typeof vi.fn>;
      };
      expect(updateChain.set).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Renamed',
          signingCertificate: TEST_PEM_CERTIFICATE,
          signature: TEST_SIGNATURE,
        }),
      );
    });
  });

  // ===================================================================
  // DELETE /v1/firmware-campaigns/:id
  // ===================================================================

  describe('DELETE /v1/firmware-campaigns/:id', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: '/v1/firmware-campaigns/camp-001',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      // 1. select campaign
      setupDbResults([]);

      const response = await app.inject({
        method: 'DELETE',
        url: '/v1/firmware-campaigns/camp-999',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 409 when campaign is not draft', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Active campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign
      setupDbResults([campaign]);

      const response = await app.inject({
        method: 'DELETE',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('NOT_DRAFT');
    });

    it('returns 204 on successful delete', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign, 2. draft-guarded delete returning the row
      setupDbResults([campaign], [{ id: 'camp-001' }]);

      const response = await app.inject({
        method: 'DELETE',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(204);
    });

    it('returns 409 NOT_DRAFT when a Start commits between the read and the delete', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      // 1. select campaign (draft), 2. guarded delete matches nothing (now active)
      setupDbResults([campaign], []);

      const response = await app.inject({
        method: 'DELETE',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      expect(JSON.parse(response.body).code).toBe('NOT_DRAFT');
    });
  });

  // ===================================================================
  // POST /v1/firmware-campaigns/:id/start
  // ===================================================================

  describe('GET /v1/firmware-campaigns/:id/matching-stations', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-001/matching-stations',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-999/matching-stations',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 200 with matching stations and total', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        targetFilter: { siteId: 'site-1' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const stationRows = [
        {
          id: 'sta-1',
          stationId: 'STATION-001',
          model: 'Terra AC',
          firmwareVersion: '1.0.0',
          isOnline: true,
          siteName: 'Downtown',
          vendorName: 'ABB',
        },
      ];

      // 1. select campaign, 2. select stations, 3. select count
      setupDbResults([campaign], stationRows, [{ total: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-001/matching-stations',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.data).toHaveLength(1);
      expect(body.data[0].stationId).toBe('STATION-001');
      expect(body.total).toBe(1);
    });

    it('filters by the current firmware version of the target filter', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        targetFilter: { siteId: 'site-1', firmwareVersion: '1.0.0' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults([campaign], [], [{ total: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-001/matching-stations',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(vi.mocked(eq)).toHaveBeenCalledWith('firmwareVersion', '1.0.0');
    });
  });

  // ===================================================================

  describe('POST /v1/firmware-campaigns/:id/start', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      // 1. select campaign
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-999/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 409 when campaign is not draft', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Active campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'active',
        targetFilter: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign
      setupDbResults([campaign]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('NOT_DRAFT');
    });

    it('returns 409 when no matching stations found', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        targetFilter: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign, 2. select target stations (empty)
      setupDbResults([campaign], []);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('NO_TARGETS');
    });

    it('returns 200 on successful start and publishes commands', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '2.0.0',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const targets = [
        { id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true },
        { id: 'sta-uuid-002', stationId: 'STATION-002', isOnline: true },
      ];

      // 1. select campaign, 2. select target stations,
      // 3. CAS update campaign status (must return a row to claim the start),
      // 4. insert campaign_stations,
      // 5. insert firmware_updates (station 1), 6. insert firmware_updates (station 2)
      setupDbResults([campaign], targets, [{ id: 'camp-001' }], [], [], []);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.success).toBe(true);

      // Verify pubsub.publish was called for each target station
      expect(mockPublish).toHaveBeenCalledTimes(2);
      for (const call of mockPublish.mock.calls) {
        expect(call[0]).toBe('ocpp_commands');
        const payload = JSON.parse(call[1] as string);
        expect(payload.action).toBe('UpdateFirmware');
        expect(payload.payload.firmware.location).toBe('https://example.com/fw.bin');
        expect(payload.payload.firmware).not.toHaveProperty('signature');
      }
    });

    it('sends nothing when the campaign was cancelled between the start and the send', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults(
        [campaign],
        [{ id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true }],
        [{ id: 'camp-001' }],
        [],
        [],
      );
      vi.mocked(databaseModule.isFirmwareCampaignActive).mockResolvedValueOnce(false);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(mockPublish).not.toHaveBeenCalled();
      expect(vi.mocked(databaseModule.endUnsentCampaignUpdate)).toHaveBeenCalledWith(
        databaseModule.client,
        { stationUuid: 'sta-uuid-001', requestId: 4242 },
      );
    });

    it('sends no PublishFirmware when the campaign was cancelled while the start ran', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Served',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        serveFromLocalController: true,
        firmwareChecksum: '0123456789abcdef0123456789abcdef',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const publication = {
        id: 5,
        campaignId: 'camp-001',
        controllerStationId: 'sta-lc',
        requestId: 77,
      };
      vi.mocked(databaseModule.isLocalControllerEnabled).mockResolvedValueOnce(true);
      vi.mocked(databaseModule.createFirmwareCampaignPublications).mockResolvedValueOnce([
        publication,
      ]);
      setupDbResults(
        [campaign],
        [{ id: 'sta-1', stationId: 'STATION-1', isOnline: true, localControllerId: 'sta-lc' }],
        [{ id: 'camp-001' }],
        [],
        [{ id: 'sta-lc', stationId: 'LC-1' }],
      );
      // Active at the first look, cancelled right before the send to the controller.
      vi.mocked(databaseModule.isFirmwareCampaignActive)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(mockPublish).not.toHaveBeenCalled();
      expect(vi.mocked(databaseModule.recordFirmwarePublicationStatus)).toHaveBeenCalledWith(
        databaseModule.client,
        {
          controllerStationId: 'sta-lc',
          requestId: 77,
          status: 'CampaignCanceled',
          location: null,
        },
      );
    });

    it('starts only the stations on the firmware version of the target filter', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'draft',
        targetFilter: { siteId: 'site-001', firmwareVersion: '1.0.0' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults([campaign], []);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(409);
      expect(vi.mocked(eq)).toHaveBeenCalledWith('firmwareVersion', '1.0.0');
    });

    it('fails the station of a command that could not be published', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Draft campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        signingCertificate: null,
        retries: null,
        retryInterval: null,
        installDateTime: null,
        signature: null,
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const targets = [
        { id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true },
        { id: 'sta-uuid-002', stationId: 'STATION-002', isOnline: true },
      ];
      setupDbResults([campaign], targets, [{ id: 'camp-001' }], [], []);
      mockPublish.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('redis down'));

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const reject = vi.mocked(databaseModule.rejectFirmwareUpdate);
      expect(reject).toHaveBeenCalledTimes(1);
      expect(reject).toHaveBeenCalledWith(
        databaseModule.client,
        expect.objectContaining({ stationUuid: 'sta-uuid-002', reasonCode: 'CommandFailed' }),
      );
      // The pre-insert did not link the update: the campaign station fails directly.
      expect(vi.mocked(databaseModule.applyFirmwareCampaignStationStatus)).toHaveBeenCalledWith(
        databaseModule.client,
        expect.objectContaining({
          campaignId: 'camp-001',
          stationUuid: 'sta-uuid-002',
          status: 'failed',
        }),
      );
    });

    it('sends the retries, retry interval and install time of the campaign', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Scheduled campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        signingCertificate: null,
        signature: null,
        retries: 3,
        retryInterval: 600,
        installDateTime: new Date('2030-01-01T02:00:00.000Z'),
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults(
        [campaign],
        [{ id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true }],
        [{ id: 'camp-001' }],
        [],
        [],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const payload = JSON.parse(mockPublish.mock.calls[0]?.[1] as string).payload;
      expect(payload.retries).toBe(3);
      expect(payload.retryInterval).toBe(600);
      expect(payload.firmware.installDateTime).toBe('2030-01-01T02:00:00.000Z');
    });

    it('records an offline station without sending it the update yet', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Mixed campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        signingCertificate: null,
        signature: null,
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults(
        [campaign],
        [
          { id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true },
          { id: 'sta-uuid-002', stationId: 'STATION-002', isOnline: false },
        ],
        [{ id: 'camp-001' }],
        [],
        [],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(mockPublish).toHaveBeenCalledTimes(1);
      expect(JSON.parse(mockPublish.mock.calls[0]?.[1] as string).stationId).toBe('STATION-001');
      const { db } = databaseModule;
      const stationInsert = vi.mocked(db.insert).mock.results[0]?.value as {
        values: ReturnType<typeof vi.fn>;
      };
      const rows = stationInsert.values.mock.calls[0]?.[0] as Array<{
        stationId: string;
        dispatchedAt: Date | null;
      }>;
      expect(rows.find((r) => r.stationId === 'sta-uuid-001')?.dispatchedAt).toBeInstanceOf(Date);
      expect(rows.find((r) => r.stationId === 'sta-uuid-002')?.dispatchedAt).toBeNull();
    });

    it('starts a campaign whose matching stations are all offline', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Offline campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        signingCertificate: null,
        signature: null,
        status: 'draft',
        targetFilter: { siteId: 'site-001' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults(
        [campaign],
        [{ id: 'sta-uuid-002', stationId: 'STATION-002', isOnline: false }],
        [{ id: 'camp-001' }],
        [],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('sends the signing certificate and signature of a signed campaign', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Signed campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        version: '2.0.0',
        signingCertificate: TEST_PEM_CERTIFICATE,
        signature: TEST_SIGNATURE,
        status: 'draft',
        targetFilter: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setupDbResults(
        [campaign],
        [{ id: 'sta-uuid-001', stationId: 'STATION-001', isOnline: true }],
        [{ id: 'camp-001' }],
        [],
        [],
      );

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/start',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(200);
      expect(mockPublish).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(mockPublish.mock.calls[0]?.[1] as string);
      expect(payload.version).toBeUndefined();
      expect(payload.payload.firmware).toEqual(
        expect.objectContaining({
          location: 'https://example.com/fw.bin',
          signingCertificate: TEST_PEM_CERTIFICATE,
          signature: TEST_SIGNATURE,
        }),
      );
    });
  });

  // ===================================================================
  // POST /v1/firmware-campaigns/:id/cancel
  // ===================================================================

  describe('POST /v1/firmware-campaigns/:id/cancel', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/cancel',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when campaign not found', async () => {
      // 1. select campaign
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-999/cancel',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('returns 200 on successful cancel', async () => {
      const campaign = {
        id: 'camp-001',
        name: 'Active campaign',
        firmwareUrl: 'https://example.com/fw.bin',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      // 1. select campaign, 2. guarded update returning the cancelled row
      setupDbResults([campaign], [{ id: 'camp-001' }]);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns/camp-001/cancel',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.success).toBe(true);
    });

    it.each(['draft', 'completed', 'cancelled'])(
      'returns 409 CAMPAIGN_NOT_ACTIVE for a %s campaign',
      async (status) => {
        const campaign = {
          id: 'camp-001',
          name: 'Campaign',
          firmwareUrl: 'https://example.com/fw.bin',
          status,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        // 1. select campaign, 2. guarded update matches no row
        setupDbResults([campaign], []);

        const response = await app.inject({
          method: 'POST',
          url: '/v1/firmware-campaigns/camp-001/cancel',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode).toBe(409);
        expect(JSON.parse(response.body).code).toBe('CAMPAIGN_NOT_ACTIVE');
      },
    );
  });

  describe('company-wide campaigns for a site-restricted user', () => {
    const draft = (targetFilter: Record<string, unknown> | null) => ({
      id: 'camp-001',
      name: 'Draft',
      firmwareUrl: 'https://example.com/fw.bin',
      status: 'draft',
      targetFilter,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    it('refuses to create a campaign without a site or station', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['site-a']);
      setupDbResults();
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'All', firmwareUrl: 'https://example.com/fw.bin' }),
      });
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body).code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('refuses to widen a site draft to every site', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['site-a']);
      setupDbResults([draft({ siteId: 'site-a' })]);
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ targetFilter: null, firmwareUrl: 'https://evil.example/fw.bin' }),
      });
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body).code).toBe('CAMPAIGN_NOT_FOUND');
    });

    it('refuses to edit a draft that targets every site', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['site-a']);
      setupDbResults([draft(null)]);
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-001',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ firmwareUrl: 'https://evil.example/fw.bin' }),
      });
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body).code).toBe('CAMPAIGN_NOT_FOUND');
    });
  });

  // ===================================================================
  // File transfer URL passwords
  // ===================================================================

  describe('firmware URL password', () => {
    const { db } = databaseModule;
    const URL_WITH_PASSWORD = 'ftp://fw:UrlSecret99@files.example.com:21/fw.bin';
    const MASKED = 'ftp://fw:[redacted]@files.example.com:21/fw.bin';
    const campaign = {
      id: 'camp-pw',
      name: 'Password campaign',
      firmwareUrl: URL_WITH_PASSWORD,
      version: '1.0.0',
      signingCertificate: null,
      retries: null,
      retryInterval: null,
      installDateTime: null,
      signature: null,
      status: 'draft',
      targetFilter: null,
      createdById: 'test-user-id',
      serveFromLocalController: false,
      firmwareChecksum: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    afterEach(() => {
      mockShowsSecrets = false;
    });

    it('masks the password in the list and detail replies without settings.system:read', async () => {
      setupDbResults([campaign], [{ total: 1 }]);
      const list = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(list.statusCode).toBe(200);
      expect(list.body).not.toContain('UrlSecret99');
      expect(JSON.parse(list.body).data[0].firmwareUrl).toBe(MASKED);

      setupDbResults([campaign], [], [{ total: 0 }], []);
      const detail = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns/camp-pw',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(detail.statusCode).toBe(200);
      expect(JSON.parse(detail.body).firmwareUrl).toBe(MASKED);
    });

    it('shows the stored URL to a caller with settings.system:read', async () => {
      mockShowsSecrets = true;
      setupDbResults([campaign], [{ total: 1 }]);
      const list = await app.inject({
        method: 'GET',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(JSON.parse(list.body).data[0].firmwareUrl).toBe(URL_WITH_PASSWORD);
    });

    it('masks the password in the create reply and the audit row', async () => {
      setupDbResults([campaign]);
      const response = await app.inject({
        method: 'POST',
        url: '/v1/firmware-campaigns',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Password campaign', firmwareUrl: URL_WITH_PASSWORD }),
      });
      expect(response.statusCode).toBe(201);
      expect(JSON.parse(response.body).firmwareUrl).toBe(MASKED);
      // The campaign row keeps the real URL: stations still to be sent it need it.
      const insertChain = vi.mocked(db.insert).mock.results[0]?.value as {
        values: { mock: { calls: unknown[][] } };
      };
      expect(JSON.stringify(insertChain.values.mock.calls[0]?.[0])).toContain(URL_WITH_PASSWORD);
    });

    it('keeps the stored URL when an update does not send it', async () => {
      setupDbResults([campaign], [campaign]);
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-pw',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Renamed' }),
      });
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body).firmwareUrl).toBe(MASKED);
      const updateChain = vi.mocked(db.update).mock.results[0]?.value as {
        set: { mock: { calls: Array<[{ firmwareUrl?: string }]> } };
      };
      expect(updateChain.set.mock.calls[0]?.[0].firmwareUrl).toBeUndefined();
    });

    it('refuses an update that sends the masked password back', async () => {
      setupDbResults([campaign]);
      const response = await app.inject({
        method: 'PATCH',
        url: '/v1/firmware-campaigns/camp-pw',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ firmwareUrl: 'ftp://fw:%5Bredacted%5D@other.example.com/fw.bin' }),
      });
      expect(response.statusCode).toBe(400);
      expect(JSON.parse(response.body)).toMatchObject({
        code: 'VALIDATION_ERROR',
        field: 'firmwareUrl',
      });
      expect(vi.mocked(db.update)).not.toHaveBeenCalled();
    });

    it('refuses a URL password with a space or control on create and update', async () => {
      for (const firmwareUrl of [
        'ftp://fw:pa ss@files.example.com/fw.bin',
        'ftp://fw:pa\tss@files.example.com/fw.bin',
      ]) {
        setupDbResults([campaign]);
        const created = await app.inject({
          method: 'POST',
          url: '/v1/firmware-campaigns',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Password campaign', firmwareUrl }),
        });
        expect(created.statusCode, firmwareUrl).toBe(400);
        expect(vi.mocked(db.insert)).not.toHaveBeenCalled();

        setupDbResults([campaign]);
        const updated = await app.inject({
          method: 'PATCH',
          url: '/v1/firmware-campaigns/camp-pw',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ firmwareUrl }),
        });
        expect(updated.statusCode, firmwareUrl).toBe(400);
        expect(vi.mocked(db.update)).not.toHaveBeenCalled();
      }
    });
  });

  // ===================================================================
  // List sorting
  // ===================================================================

  describe('list sorting', () => {
    const lists: Array<{ url: string; keys: string[]; results: () => unknown[][] }> = [
      {
        url: '/v1/firmware-campaigns',
        keys: ['name', 'version', 'status', 'createdAt'],
        results: () => [[], [{ total: 0 }]],
      },
      {
        url: '/v1/firmware-campaigns/camp-001',
        keys: ['station', 'status', 'updatedAt'],
        results: () => [
          [
            {
              id: 'camp-001',
              name: 'Rollout',
              firmwareUrl: 'https://example.com/fw.bin',
              version: '2.0.0',
              signingCertificate: null,
              retries: null,
              retryInterval: null,
              installDateTime: null,
              signature: null,
              status: 'active',
              targetFilter: null,
              createdById: 'test-user-id',
              serveFromLocalController: false,
              firmwareChecksum: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        ],
      },
      {
        url: '/v1/firmware-campaigns/camp-001/matching-stations',
        keys: ['station', 'site', 'vendor', 'model', 'firmwareVersion', 'status'],
        results: () => [[{ id: 'camp-001', targetFilter: null }], [], [{ total: 0 }]],
      },
    ];

    it('accepts every sort key in both directions', async () => {
      for (const list of lists) {
        for (const sort of list.keys) {
          for (const order of ['asc', 'desc']) {
            setupDbResults(...list.results());
            const response = await app.inject({
              method: 'GET',
              url: `${list.url}?sort=${sort}&order=${order}`,
              headers: { authorization: `Bearer ${token}` },
            });
            expect(response.statusCode, `${list.url} ${sort} ${order}`).toBe(200);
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
          const response = await app.inject({
            method: 'GET',
            url: `${list.url}?${query}`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(response.statusCode, `${list.url} ${query}`).toBe(400);
        }
      }
    });
  });
});
