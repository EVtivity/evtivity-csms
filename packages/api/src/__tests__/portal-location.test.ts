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

const { mockEvseAvailableSql, mockEvseOpenToDriversSql, mockSqlRaw } = vi.hoisted(() => ({
  mockEvseAvailableSql: vi.fn((e: string, s: string) => `EVSE_AVAILABLE(${e},${s})`),
  mockEvseOpenToDriversSql: vi.fn((e: string, s: string) => `EVSE_OPEN(${e},${s})`),
  mockSqlRaw: vi.fn((text: string) => ({ raw: text })),
}));

// Stations of these tests have no units: the unit loader reads nothing.
vi.mock('../lib/portal-units.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/portal-units.js')>()),
  loadStationDriverUnits: vi.fn(() => Promise.resolve(new Map())),
  extraUnitChargerCount: vi.fn(() => Promise.resolve(0)),
}));

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  ACCOUNT_INVOICE_RECIPIENTS: ['fleet', 'member'],
  evseAvailableSql: mockEvseAvailableSql,
  evseOpenToDriversSql: mockEvseOpenToDriversSql,
  STARTABLE_CONNECTOR_STATUSES: ['available', 'occupied', 'preparing', 'ev_connected', 'finishing'],
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  client: { end: vi.fn() },
  chargingStations: {},
  evses: {},
  stationUnits: {},
  connectors: {},
  sites: {},
  chargingSessions: {},
  driverPaymentMethods: {},
  reservations: {},
  stationImages: {},
  settings: {},
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: mockSqlRaw }),
  desc: vi.fn(),
  asc: vi.fn(),
  count: vi.fn(),
  gte: vi.fn(),
  gt: vi.fn(),
  lt: vi.fn(),
  lte: vi.fn(),
  inArray: vi.fn(),
  notInArray: vi.fn(),
  isNull: vi.fn(),
}));

// -- S3 mock --

const mockGetObjectStorage = vi.fn();
const mockGenerateDownloadUrl = vi.fn();

vi.mock('../services/storage.service.js', () => ({
  getObjectStorage: (...args: unknown[]) => mockGetObjectStorage(...args),
  buildStationImageS3Key: vi.fn(),
}));

// -- Other mocks --

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(),
}));

vi.mock('@evtivity/services/ocpp-command', () => ({
  sendOcppCommandAndWait: vi.fn(),
}));

vi.mock('../lib/station-status-check.js', () => ({
  sendStatusCheckError: vi.fn(),
  triggerAndWaitForStatus: vi.fn(),
}));

vi.mock('../lib/rate-limiters.js', () => ({
  isStationCheckRateLimited: vi.fn(() => false),
}));

vi.mock('@evtivity/payments', () => ({
  authorizeSessionHold: vi.fn(),
}));

vi.mock('../lib/payments.js', () => ({
  activePaymentProvider: vi.fn().mockResolvedValue(null),
  paymentContext: vi.fn(() => ({})),
}));

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    ...actual,
    dispatchDriverNotification: vi.fn(),
    decryptString: vi.fn((value: string) => value),
    createLogger: vi.fn(() => ({
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    })),
    renderMaintenanceMessage: vi.fn().mockResolvedValue(''),
  };
});

vi.mock('@evtivity/services/maintenance.service', () => ({
  getActiveMaintenanceForStation: vi.fn().mockResolvedValue(null),
}));

vi.mock('@evtivity/services/template-dirs', () => ({
  ALL_TEMPLATES_DIRS: [],
}));

import { registerAuth } from '../plugins/auth.js';
import { portalChargerRoutes } from '../routes/portal/charger.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(async (instance) => {
    instance.decorate('createRateLimit', () => () => Promise.resolve({ isAllowed: true, key: '' }));
    portalChargerRoutes(instance);
  });
  await app.ready();
  return app;
}

describe('Portal location routes', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    dbResults = [];
    dbCallIndex = 0;
    vi.clearAllMocks();
    mockGetObjectStorage.mockResolvedValue(null);
    mockGenerateDownloadUrl.mockResolvedValue('https://s3.example.com/download');
  });

  // ===================================================================
  // GET /portal/chargers/location/:siteId
  // ===================================================================

  describe('GET /portal/chargers/location/:siteId', () => {
    it('returns site info with correct fields', async () => {
      const site = {
        id: 'site-001',
        name: 'Downtown Charging Hub',
        address: '123 Main St',
        city: 'San Francisco',
        state: 'CA',
        postalCode: '94105',
        latitude: '37.7749',
        longitude: '-122.4194',
        hoursOfOperation: 'Mon-Fri 8am-6pm',
        timezone: 'America/Los_Angeles',
        contactName: 'John Doe',
        contactEmail: 'john@example.com',
        contactPhone: '555-1234',
        contactIsPublic: true,
      };

      const counts = {
        stationCount: 5,
        evseCount: 10,
        availableCount: 7,
      };

      // 1. select site, 2. select counts
      setupDbResults([site], [counts]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.siteId).toBe('site-001');
      expect(body.name).toBe('Downtown Charging Hub');
      expect(body.address).toBe('123 Main St');
      expect(body.stationCount).toBe(5);
      expect(body.evseCount).toBe(10);
      expect(body.availableCount).toBe(7);
      expect(body.hoursOfOperation).toBe('Mon-Fri 8am-6pm');
      // Popular Times marks now by it.
      expect(body.timezone).toBe('America/Los_Angeles');
      expect(body.contactName).toBe('John Doe');
      expect(body.contactEmail).toBe('john@example.com');
      expect(body.contactPhone).toBe('555-1234');
    });

    it('hides contact info when contactIsPublic is false', async () => {
      const site = {
        id: 'site-002',
        name: 'Private Site',
        address: '456 Oak Ave',
        city: 'Oakland',
        state: 'CA',
        postalCode: '94612',
        latitude: '37.8044',
        longitude: '-122.2712',
        hoursOfOperation: null,
        timezone: 'UTC',
        contactName: 'Jane Doe',
        contactEmail: 'jane@example.com',
        contactPhone: '555-5678',
        contactIsPublic: false,
      };

      const counts = { stationCount: 2, evseCount: 4, availableCount: 3 };

      setupDbResults([site], [counts]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-002',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.contactName).toBeNull();
      expect(body.contactEmail).toBeNull();
      expect(body.contactPhone).toBeNull();
    });

    // An operator-disabled station whose connectors still report Available was
    // counted as available and listed as startable. Both must use the shared rule.
    it('counts available EVSEs and flags each charger with the shared driver availability rule', async () => {
      const site = {
        id: 'site-003',
        name: 'Disabled Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        latitude: null,
        longitude: null,
        hoursOfOperation: null,
        timezone: 'UTC',
        contactName: null,
        contactEmail: null,
        contactPhone: null,
        contactIsPublic: false,
      };
      const charger = {
        stationUuid: 'sta_0250',
        stationId: 'CS-0250',
        stationName: 'CS-0250',
        evseId: 1,
        unitId: null,
        unitName: null,
        connectorType: 'CCS2',
        maxPowerKw: '50',
        status: 'available',
        available: false,
      };
      setupDbResults([site], [{ stationCount: 1, evseCount: 3, availableCount: 0 }], [charger]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-003',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.availableCount).toBe(0);
      expect(body.chargers[0].available).toBe(false);
      // A station without units is one charger; the station row id stays internal.
      expect(body.chargers[0].stationUuid).toBeUndefined();
      expect(body.driverChargers).toEqual([
        {
          stationId: 'CS-0250',
          unitId: null,
          unitName: null,
          evseIds: [1],
          evseCount: 1,
          availableCount: 0,
        },
      ]);
      expect(mockEvseAvailableSql).toHaveBeenCalledWith('evses', 'charging_stations');
      expect(mockSqlRaw).toHaveBeenCalledWith('EVSE_AVAILABLE(evses,charging_stations)');
      expect(mockEvseOpenToDriversSql).toHaveBeenCalledWith('evses', 'charging_stations');
      expect(mockSqlRaw).toHaveBeenCalledWith('EVSE_OPEN(evses,charging_stations)');
    });

    it('returns 404 for nonexistent site', async () => {
      // 1. select site (empty)
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/nonexistent',
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('SITE_NOT_FOUND');
    });
  });

  // ===================================================================
  // GET /portal/chargers/location/:siteId/images
  // ===================================================================

  describe('GET /portal/chargers/location/:siteId/images', () => {
    it('returns only driver-visible images', async () => {
      const images = [
        {
          id: 1,
          stationId: 'sta-001',
          fileName: 'front.jpg',
          fileSize: 12345,
          contentType: 'image/jpeg',
          caption: 'Front view',
        },
        {
          id: 2,
          stationId: 'sta-001',
          fileName: 'side.jpg',
          fileSize: 23456,
          contentType: 'image/jpeg',
          caption: null,
        },
      ];

      // 1. select images (filtered by isDriverVisible in query)
      setupDbResults(images);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body).toHaveLength(2);
      expect(body[0].fileName).toBe('front.jpg');
      expect(body[1].fileName).toBe('side.jpg');
    });

    it('returns empty array when no driver-visible images exist', async () => {
      // 1. select images (empty)
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body).toHaveLength(0);
    });
  });

  // ===================================================================
  // GET /portal/chargers/location/:siteId/images/:imageId/download-url
  // ===================================================================

  describe('GET /portal/chargers/location/:siteId/images/:imageId/download-url', () => {
    it('returns 404 for non-driver-visible images', async () => {
      // 1. select image (empty because query filters by isDriverVisible=true)
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images/999/download-url',
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('IMAGE_NOT_FOUND');
    });

    it('returns download URL for driver-visible images', async () => {
      const image = {
        id: 1,
        s3Key: 'stations/sta-001/uuid-photo.jpg',
        s3Bucket: 'my-bucket',
        fileName: 'photo.jpg',
        contentType: 'image/jpeg',
        isDriverVisible: true,
      };

      const s3Config = {
        bucket: 'my-bucket',
        getDownloadUrl: (...args: unknown[]) => mockGenerateDownloadUrl(...args),
      };
      mockGetObjectStorage.mockResolvedValue(s3Config);

      // 1. select image
      setupDbResults([image]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images/1/download-url',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.downloadUrl).toBe('https://s3.example.com/download');
      // A raster image opens inline with its own type (station image downloads).
      expect(mockGenerateDownloadUrl).toHaveBeenCalledWith('my-bucket', image.s3Key, {
        fileName: 'photo.jpg',
        contentType: 'image/jpeg',
        disposition: 'inline',
      });
    });

    it('downloads a stored SVG image as an attachment', async () => {
      const image = {
        id: 2,
        s3Key: 'stations/sta-001/uuid-logo.svg',
        s3Bucket: 'my-bucket',
        fileName: 'logo.svg',
        contentType: 'image/svg+xml',
        isDriverVisible: true,
      };
      const s3Config = {
        bucket: 'my-bucket',
        getDownloadUrl: (...args: unknown[]) => mockGenerateDownloadUrl(...args),
      };
      mockGetObjectStorage.mockResolvedValue(s3Config);
      setupDbResults([image]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images/2/download-url',
      });

      expect(response.statusCode).toBe(200);
      expect(mockGenerateDownloadUrl).toHaveBeenCalledWith('my-bucket', image.s3Key, {
        fileName: 'logo.svg',
        contentType: 'application/octet-stream',
      });
    });

    it('returns 404 when S3 not configured', async () => {
      const image = {
        id: 1,
        s3Key: 'stations/sta-001/uuid-photo.jpg',
        s3Bucket: 'my-bucket',
        isDriverVisible: true,
      };
      mockGetObjectStorage.mockResolvedValue(null);

      // 1. select image
      setupDbResults([image]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/images/1/download-url',
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('STORAGE_NOT_CONFIGURED');
    });
  });

  // ===================================================================
  // GET /portal/chargers/location/:siteId/popular-times
  // ===================================================================

  describe('GET /portal/chargers/location/:siteId/popular-times', () => {
    it('returns expected shape', async () => {
      const site = { id: 'site-001', timezone: 'America/Los_Angeles' };

      const sessionRows = [
        { dow: 1, hour: 9, totalSessions: 12 },
        { dow: 1, hour: 10, totalSessions: 8 },
        { dow: 3, hour: 17, totalSessions: 20 },
      ];

      // 1. select site, 2. select session aggregation
      setupDbResults([site], sessionRows);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/site-001/popular-times?weeks=4',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBe(3);
      expect(body[0]).toHaveProperty('dow');
      expect(body[0]).toHaveProperty('hour');
      expect(body[0]).toHaveProperty('avgSessions');
      // 12 sessions / 4 weeks = 3.0
      expect(body[0].avgSessions).toBe(3);
      // 20 sessions / 4 weeks = 5.0
      expect(body[2].avgSessions).toBe(5);
    });

    it('returns 404 for nonexistent site', async () => {
      // 1. select site (empty)
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/location/nonexistent/popular-times',
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.code).toBe('SITE_NOT_FOUND');
    });
  });

  // ===================================================================
  // GET /portal/chargers/map-config
  // ===================================================================

  describe('GET /portal/chargers/map-config', () => {
    it('returns map configuration', async () => {
      const settingsRows = [
        { key: 'googleMaps.apiKeyEnc', value: 'test-api-key' },
        { key: 'googleMaps.defaultLat', value: '40.7128' },
        { key: 'googleMaps.defaultLng', value: '-74.006' },
        { key: 'googleMaps.defaultZoom', value: '14' },
      ];

      // 1. select settings
      setupDbResults(settingsRows);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/map-config',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.apiKey).toBe('test-api-key');
      expect(body.defaultLat).toBe(40.7128);
      expect(body.defaultLng).toBe(-74.006);
      expect(body.defaultZoom).toBe(14);
    });

    it('returns the seeded default view (US center, zoom 4) when no settings exist', async () => {
      // 1. select settings (empty)
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/map-config',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.apiKey).toBe('');
      expect(body.defaultLat).toBe(39.8283);
      expect(body.defaultLng).toBe(-98.5795);
      expect(body.defaultZoom).toBe(4);
    });

    it('falls back per value when a stored view value is empty or not a number', async () => {
      setupDbResults([
        { key: 'googleMaps.defaultLat', value: '' },
        { key: 'googleMaps.defaultLng', value: 'west' },
        { key: 'googleMaps.defaultZoom', value: '6' },
      ]);

      const response = await app.inject({
        method: 'GET',
        url: '/portal/chargers/map-config',
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.defaultLat).toBe(39.8283);
      expect(body.defaultLng).toBe(-98.5795);
      expect(body.defaultZoom).toBe(6);
    });
  });
});
