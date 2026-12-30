// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { calendarDateIn } from '../lib/date-range.js';
import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const VALID_STATION_ID = 'sta_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

// Real self-signed test PEM (from packages/css/test-certs/ca.pem) so the
// X509Certificate validator in InstallCertificate accepts it.
const PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n';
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

const { mockSetStationDisabled, mockSendAvailability, mockRecordSessionEndRequest } = vi.hoisted(
  () => ({
    mockSetStationDisabled: vi.fn().mockResolvedValue({ availabilityChanged: true }),
    mockRecordSessionEndRequest: vi.fn().mockResolvedValue(true),
    mockSendAvailability: vi.fn().mockResolvedValue({
      command: 'ChangeAvailability',
      commandStatus: 'accepted',
      error: null,
    }),
  }),
);

// The AI insights scope reads the database; these tests cover the routes only.
// The Monitoring Rules refresh notice reads the station's site: kept out of the
// mocked query sequence (variable-monitoring-announce.test.ts covers it).
const { announceMonitoringRulesChange } = vi.hoisted(() => ({
  announceMonitoringRulesChange: vi.fn(() => Promise.resolve()),
}));
vi.mock('@evtivity/services/variable-monitoring', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/variable-monitoring')>()),
  announceMonitoringRulesChange,
}));

vi.mock('../services/ai-insight-scope.service.js', () => ({
  initialSiteAiInsightsSelected: vi.fn().mockResolvedValue(true),
  isOutsideAiInsightScope: () => false,
  siteAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
  stationAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
}));
vi.mock('@evtivity/services/availability-command', () => ({
  sendAvailabilityCommand: mockSendAvailability,
}));

const mockClearFreeVendCache = vi.hoisted(() => vi.fn());
const mockClearAutochargeCache = vi.hoisted(() => vi.fn());
const mockRecordRemoved = vi.hoisted(() => vi.fn(() => Promise.resolve()));

const { mockPublish, mockSubscribe } = vi.hoisted(() => {
  const pub = vi.fn().mockResolvedValue(undefined);
  const sub = vi.fn().mockImplementation(async (_channel: string, _cb: (raw: string) => void) => {
    return { unsubscribe: vi.fn() };
  });
  return { mockPublish: pub, mockSubscribe: sub };
});

vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({ publish: mockPublish, subscribe: mockSubscribe })),
  setPubSub: vi.fn(),
}));

// Jobs the routes add to the worker queues (station screen repushes).
const mockAddJob = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@evtivity/lib/job-queues', () => ({
  jobQueue: () => ({ add: mockAddJob, addBulk: vi.fn() }),
}));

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
    'for',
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
    'having',
    'selectDistinct',
    'selectDistinctOn',
    'as',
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

const mockMarkStationMoved = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const mockHandOffSim = vi.hoisted(() => vi.fn(() => Promise.resolve(null)));
const mockMarkSitePlanStale = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

const mockStationUnitsFeatureOn = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

// No maintenance window covers a station here (integration 287 has one).
vi.mock('@evtivity/services/maintenance-finish', () => ({
  loadCoveredStations: vi.fn(() => Promise.resolve(new Set())),
}));
vi.mock('@evtivity/services/station-security-state', () => ({
  offeredPasswordOf: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@evtivity/services/certificate-install', () => ({
  certificateSignIn: vi.fn(() => Promise.resolve('no')),
  mayStillSwitch: vi.fn(() => Promise.resolve(false)),
  openCertificateInstall: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('@evtivity/database', async () => {
  const rawTimestamp = await import('@evtivity/database/src/lib/raw-timestamp.js');
  const dbMock: Record<string, unknown> = {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    selectDistinct: vi.fn(() => makeChain()),
    selectDistinctOn: vi.fn(() => makeChain()),
    execute: vi.fn(() =>
      Promise.resolve([
        {
          uptime_percent: '99.5',
          port_count: '2',
          disconnect_count: '1',
          avg_downtime_minutes: '5',
          max_downtime_minutes: '10',
        },
      ]),
    ),
    $client: {},
  };
  // POST /v1/stations and PATCH /v1/stations/:id wrap their work in a
  // db.transaction. Reuse the same mocked db inside the callback so the
  // chained query helpers above continue to drive the test.
  dbMock['transaction'] = vi.fn((cb: (tx: unknown) => Promise<unknown>) => cb(dbMock));
  const suppression = await import('@evtivity/database/src/lib/ai-insight-suppression.js');
  return {
    SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
    vehicles: {},
    ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
    ...rawTimestamp,
    ...suppression,
    db: dbMock,
    effectiveDataPlanSql: 'effective_data_plan',
    dataPlanSourceSql: 'data_plan_source',
    readStationDataPlans: vi.fn(() => Promise.resolve(new Map())),
    markStationMoved: mockMarkStationMoved,
    handOffStationSimAttachments: mockHandOffSim,
    stationUnitsFeatureOnInTx: mockStationUnitsFeatureOn,
    markSitePlanStale: mockMarkSitePlanStale,
    client: {},
    setStationDisabled: mockSetStationDisabled,
    SESSION_END_REQUEST_CHANNEL: 'session_end_requests',
    recordSessionEndRequest: mockRecordSessionEndRequest,
    isRoamingEnabled: vi.fn(() => Promise.resolve(true)),
    isLocalControllerEnabled: vi.fn(() => Promise.resolve(false)),
    recordRemovedOcpiEvses: mockRecordRemoved,
    stationStatusReasonSql: () => 'NULL',
    getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
    // buildDerivedStatusSubquery and buildUnderMaintenanceSubquery read
    // .table and .name off the correlated columns.
    chargingStations: {
      id: { name: 'id', table: {} },
      siteId: { name: 'site_id', table: {} },
    },
    evses: {},
    connectors: {},
    stationUnits: { id: 'id', name: 'name' },
    chargingSessions: {},
    drivers: {},
    meterValues: {},
    sites: {},
    maintenanceEvents: {},
    vendors: { id: 'id', name: 'name' },
    clearFreeVendCache: mockClearFreeVendCache,
    clearAutochargeCache: mockClearAutochargeCache,
    configTemplatePushStations: {},
    configTemplatePushes: {},
    stationConfigurations: {},
    firmwareUpdates: {},
    firmwareCampaigns: {},
    chargingProfiles: {},
    chargingProfileTemplates: {},
    evChargingSchedules: {},
    ocppMessageLogs: {},
    connectionLogs: {},
    stationCertificates: {},
    variableMonitoringRules: {},
    pricingGroupStations: {},
    pricingGroups: {},
    guestSessions: {},
    configTemplates: {},
    cssStations: { id: 'id', stationId: 'stationId' },
    cssEvses: {
      cssStationId: 'cssStationId',
      evseId: 'evseId',
      connectorId: 'connectorId',
      connectorType: 'connectorType',
      maxPowerW: 'maxPowerW',
    },
    writeAudit: vi.fn().mockResolvedValue(undefined),
    siteAuditLog: {},
    stationAuditLog: {},
    sessionAuditLog: {},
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
  };
});

vi.mock('drizzle-orm', () => {
  const sqlFn = () => ({ as: vi.fn(), mapWith: vi.fn() });
  return {
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    sql: Object.assign(vi.fn(sqlFn), {
      raw: vi.fn(sqlFn),
      join: vi.fn(() => ''),
      identifier: vi.fn(sqlFn),
    }),
    getTableName: vi.fn(() => 'charging_stations'),
    gte: vi.fn(),
    lt: vi.fn(),
    lte: vi.fn(),
    desc: vi.fn(),
    asc: vi.fn(),
    count: vi.fn(),
    inArray: vi.fn(),
    isNotNull: vi.fn(),
  };
});

const { changeStationPasswordMock, changeSecurityProfileMock, rotateStationPasswordMock } =
  vi.hoisted(() => ({
    changeStationPasswordMock: vi.fn(),
    changeSecurityProfileMock: vi.fn(),
    rotateStationPasswordMock: vi.fn(),
  }));

vi.mock('../services/station-ai-insights.service.js', () => ({
  suppressStationAiInsights: vi.fn(),
  resumeStationAiInsights: vi.fn(),
}));

vi.mock('../services/station-security.service.js', () => ({
  changeStationPassword: changeStationPasswordMock,
  changeSecurityProfile: changeSecurityProfileMock,
  rotateStationPassword: rotateStationPasswordMock,
}));

const { confirmRealStationMock } = vi.hoisted(() => ({ confirmRealStationMock: vi.fn() }));

const { mockMarkStationLists } = vi.hoisted(() => ({ mockMarkStationLists: vi.fn() }));
vi.mock('../services/token.service.js', () => ({
  markStationLocalAuthListsChanged: mockMarkStationLists,
}));

vi.mock('../services/station-simulator.service.js', () => ({
  confirmRealStation: confirmRealStationMock,
}));

vi.mock('argon2', () => ({
  hash: vi.fn().mockResolvedValue('hashed_password'),
}));

const { mockQueryRevenue } = vi.hoisted(() => ({ mockQueryRevenue: vi.fn() }));

// Revenue comes from the shared definition (session-revenue.ts); its SQL is
// covered by the integration tests.
vi.mock('@evtivity/services/session-revenue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/services/session-revenue')>();
  return {
    ...actual,
    queryRevenue: (input: unknown) => mockQueryRevenue(input),
    queryRevenueTotal: async (input: unknown) =>
      ((await mockQueryRevenue(input)) as Map<string | null, unknown>).get(null) ??
      actual.EMPTY_REVENUE,
  };
});

const { mockListStationMessageLog } = vi.hoisted(() => ({ mockListStationMessageLog: vi.fn() }));

vi.mock('../lib/charging-profile-id.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/charging-profile-id.js')>()),
  loadManagedStationIds: (ids: string[]) => Promise.resolve(new Set(ids)),
}));

// The message log SQL (logs plus the offline command queue) is covered by
// the integration tests.
vi.mock('../lib/station-message-log.js', () => ({
  listStationMessageLog: mockListStationMessageLog,
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  invalidateSiteAccessCache: vi.fn(),
  checkStationSiteAccess: vi.fn().mockResolvedValue(true),
  userCanAccessSite: vi.fn().mockResolvedValue(true),
}));

vi.mock('@evtivity/services/ocpp-command', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/ocpp-command')>()),
  sendOcppCommandAndWait: vi.fn().mockResolvedValue({
    commandId: 'mock-cmd',
    response: { status: 'Accepted' },
  }),
}));

vi.mock('../lib/station-status-check.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/station-status-check.js')>()),
  triggerAndWaitForStatus: vi.fn().mockResolvedValue({ status: 'available' }),
}));

/** Permissions the caller lacks. */
const { missing } = vi.hoisted(() => ({ missing: new Set<string>() }));

vi.mock('../middleware/rbac.js', () => {
  const mocked = {
    authorize:
      (...required: string[]) =>
      async (
        request: { jwtVerify: () => Promise<void> },
        reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
      ) => {
        try {
          await request.jwtVerify();
        } catch {
          await reply.status(401).send({ error: 'Unauthorized' });
          return;
        }
        if (required.some((permission) => missing.has(permission))) {
          await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
        }
      },
    // The caller holds every further permission (security-profile-permission.test.ts covers the refusal).
    requestHasPermission: vi.fn().mockResolvedValue(true),
  };
  // A station action behind a read permission: the same guard in these route tests.
  return { ...mocked, authorizeStationWrite: mocked.authorize };
});

import { registerAuth } from '../plugins/auth.js';
import { stationRoutes } from '../routes/stations.js';
import { resumeStationAiInsights } from '../services/station-ai-insights.service.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(stationRoutes);
  await app.ready();
  return app;
}

describe('Station routes - handler logic', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    dbResults = [];
    dbCallIndex = 0;
    vi.clearAllMocks();
  });

  // --- GET /v1/stations ---

  describe('station detail list sorts', () => {
    const lists: [string, string[]][] = [
      ['variables', ['component', 'variable', 'value', 'attributeType', 'source']],
      ['firmware-history', ['status', 'firmwareUrl', 'version', 'initiatedAt', 'lastStatusAt']],
      ['charging-profiles', ['source', 'evseId', 'chargingLimitSource', 'template', 'createdAt']],
      ['ev-charging-schedules', ['evseId', 'timeBase', 'withinLimits', 'receivedAt']],
      [
        'monitoring-rules',
        [
          'component',
          'variable',
          'type',
          'value',
          'severity',
          'monitoringId',
          'status',
          'createdAt',
        ],
      ],
    ];

    it('accepts every sort key in both directions', async () => {
      for (const [path, keys] of lists) {
        for (const sort of keys) {
          for (const order of ['asc', 'desc']) {
            setupDbResults([{ id: VALID_STATION_ID }], [], [{ total: 0 }]);
            const response = await app.inject({
              method: 'GET',
              url: `/stations/${VALID_STATION_ID}/${path}?sort=${sort}&order=${order}`,
              headers: { authorization: 'Bearer ' + token },
            });
            expect(response.statusCode, `${path} ${sort} ${order}`).toBe(200);
          }
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const [path, keys] of lists) {
        for (const query of ['sort=id', 'sort=stationId', `sort=${keys[0] ?? ''}&order=up`]) {
          const response = await app.inject({
            method: 'GET',
            url: `/stations/${VALID_STATION_ID}/${path}?${query}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${path} ${query}`).toBe(400);
        }
      }
    });
  });

  describe('GET /v1/stations', () => {
    it('returns paginated station list with data and total', async () => {
      const stationRow = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: 'Model X',
        serialNumber: null,
        firmwareVersion: null,
        iccid: null,
        imsi: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        lastHeartbeat: null,
        isOnline: true,
        offlineViaLocalController: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        ocppProtocol: null,
        hasPassword: false,
        metadata: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'available',
        connectorCount: 2,
        connectorTypes: ['CCS2'],
        unitCount: 0,
        units: null,
        unassignedConnectorTypes: null,
        siteName: null,
        siteFreeVendEnabled: false,
        underMaintenance: false,
        aiInsightsSuppressed: false,
      };
      // First call: data query, second call: count subquery
      setupDbResults([stationRow], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0].stationId).toBe('STATION-001');
    });

    it('returns empty data when no stations exist', async () => {
      setupDbResults([], [{ count: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/stations',
      });
      expect(response.statusCode).toBe(401);
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'stationId',
        'site',
        'vendor',
        'model',
        'securityProfile',
        'ocppProtocol',
        'status',
        'connectors',
        'online',
        'lastHeartbeat',
        'createdAt',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/stations?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=charging_stations.id', 'sort=model&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/stations?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });
  });

  // --- GET /v1/stations/:id ---

  describe('GET /v1/stations/:id', () => {
    it('returns a station when found', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        vendorName: null,
        model: 'Model X',
        serialNumber: null,
        modelReported: false,
        serialNumberReported: false,
        firmwareVersion: null,
        iccid: null,
        imsi: null,
        availability: 'available',
        reportedStatus: null,
        disabledReason: null,
        firmwareState: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        lastHeartbeat: null,
        isOnline: false,
        offlineViaLocalController: false,
        isSimulator: false,
        simulatorConflictAt: null,
        kind: 'station',
        localControllerId: null,
        localControllerStationId: null,
        localControllerReportedAt: null,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        ocppProtocol: null,
        hasPassword: false,
        dataPlan: null,
        effectiveDataPlan: 'wifi_or_wired',
        portalListed: true,
        usesUnits: false,
        dataPlanSource: 'default',
        metadata: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        status: 'available',
        siteHoursOfOperation: null,
        siteName: null,
        siteTimezone: null,
        siteFreeVendEnabled: false,
        underMaintenance: false,
        deletable: false,
        unitCount: 0,
        aiInsightsSuppressed: true,
        aiInsightsSuppressedByMaintenance: false,
        aiInsightsSuppressedSources: ['station'],
        aiInsightsSuppressedAt: '2024-01-02T00:00:00.000Z',
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: 'usr_1',
        aiInsightsSuppressedByName: 'Ada Lovelace',
        aiInsightsSuppressedReason: 'Site works',
      };
      setupDbResults([station]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().stationId).toBe('STATION-001');
      expect(response.json().certificateSignIn).toBe('no');
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  // --- POST /v1/stations ---

  describe('POST /v1/stations', () => {
    it('creates a station and returns 201', async () => {
      const created = {
        id: VALID_STATION_ID,
        stationId: 'NEW-STATION',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'pending',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // First select: duplicate-check (no existing row), then insert returns the created row.
      setupDbResults([], [created]);

      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-STATION' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().stationId).toBe('NEW-STATION');
      expect(response.json().hasPassword).toBe(false);
    });

    // L1
    it('refuses security profile 3 for a new station, which has no certificate', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-STATION', securityProfile: 3 },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('STATION_CERTIFICATE_MISSING');
    });

    const UNITS_BASE = {
      id: VALID_STATION_ID,
      siteId: null,
      vendorId: null,
      model: null,
      serialNumber: null,
      firmwareVersion: null,
      availability: 'available',
      reportedStatus: null,
      statusReason: null,
      onboardingStatus: 'pending',
      isOnline: false,
      isSimulator: false,
      loadPriority: 0,
      securityProfile: 0,
      pendingSecurityProfile: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    it('refuses usesUnits true with 409 STATION_UNITS_FEATURE_OFF while Enable Station Units is off', async () => {
      mockStationUnitsFeatureOn.mockResolvedValueOnce(false);
      setupDbResults([], [{ ...UNITS_BASE, stationId: 'NEW-UNITS', usesUnits: true }]);
      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-UNITS', usesUnits: true },
      });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().code).toBe('STATION_UNITS_FEATURE_OFF');
    });

    it('creates a station that uses units while Enable Station Units is on', async () => {
      mockStationUnitsFeatureOn.mockResolvedValueOnce(true);
      setupDbResults([], [{ ...UNITS_BASE, stationId: 'NEW-UNITS', usesUnits: true }]);
      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-UNITS', usesUnits: true },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json().usesUnits).toBe(true);
    });

    it('creates a station without units without reading the setting', async () => {
      mockStationUnitsFeatureOn.mockClear();
      setupDbResults([], [{ ...UNITS_BASE, stationId: 'NEW-PLAIN', usesUnits: false }]);
      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-PLAIN' },
      });
      expect(response.statusCode).toBe(201);
      expect(mockStationUnitsFeatureOn).not.toHaveBeenCalled();
    });

    it('creates an OCPP 2.0.1 station', async () => {
      const created = {
        id: VALID_STATION_ID,
        stationId: 'NEW-201',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'pending',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        ocppProtocol: 'ocpp2.0.1',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults([], [created]);

      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-201', ocppProtocol: 'ocpp2.0.1' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().ocppProtocol).toBe('ocpp2.0.1');
    });

    it('refuses an unknown OCPP protocol', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'NEW-20', ocppProtocol: 'ocpp2.0' },
      });

      expect(response.statusCode).toBe(400);
    });

    it('creates a station with password and sets hasPassword true', async () => {
      const created = {
        id: VALID_STATION_ID,
        stationId: 'SECURE-STATION',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'pending',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 1,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // First select: duplicate-check (no existing row), then insert returns the created row.
      setupDbResults([], [created]);

      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'SECURE-STATION', password: 'mypassword123456' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().hasPassword).toBe(true);
    });

    it('rejects a password longer than 20 characters for an OCPP 1.6 station', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: { stationId: 'SECURE-16', ocppProtocol: 'ocpp1.6', password: 'a'.repeat(21) },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
    });

    it('rejects a password shorter than 16 characters or with characters OCPP does not allow', async () => {
      for (const password of ['short-pass-123', 'has spaces in it 12']) {
        const response = await app.inject({
          method: 'POST',
          url: '/stations',
          headers: { authorization: 'Bearer ' + token },
          payload: { stationId: 'SECURE-X', password },
        });
        expect(response.statusCode).toBe(400);
      }
    });

    it('returns 400 for missing stationId', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/stations',
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });
  });

  // --- PATCH /v1/stations/:id ---

  describe('PATCH /v1/stations/:id', () => {
    it("re-renders the station's screens when it moves to another site", async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null as string | null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        isOnline: true,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const moved = { ...station, siteId: 'sit_000000000002' };

      mockAddJob.mockClear();
      // 1: the target site exists, 2: before SELECT, 3: the site under the
      // row lock, 4: UPDATE returning
      mockHandOffSim.mockClear();
      setupDbResults(
        [{ id: 'sit_000000000002' }],
        [station],
        [{ siteId: station.siteId }],
        [moved],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteId: 'sit_000000000002' },
      });
      expect(response.statusCode).toBe(200);
      // The SIM history so far stays with the old site.
      expect(mockHandOffSim).toHaveBeenCalledWith(
        VALID_STATION_ID,
        station.siteId,
        expect.anything(),
        expect.anything(),
      );
      // The new site's depot plan replans with the station (the old site was none).
      expect(mockMarkSitePlanStale).toHaveBeenCalledWith(
        'sit_000000000002',
        'station_moved',
        expect.anything(),
        { departureAwareOnly: true },
      );
      const repush = mockAddJob.mock.calls.find((c) => c[0] === 'station-message-repush');
      expect(repush?.[1]).toEqual({ stationId: VALID_STATION_ID });
      // Fleet cards scoped to chosen sites are listed per site.
      expect(mockMarkStationLists).toHaveBeenCalledWith([VALID_STATION_ID]);
      // Its history at the old site stays there.
      expect(mockMarkStationMoved).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID);

      mockAddJob.mockClear();
      mockMarkStationLists.mockClear();
      setupDbResults([{ id: 'sit_000000000002' }], [moved], [moved]);
      await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteId: 'sit_000000000002' },
      });
      expect(mockAddJob.mock.calls.some((c) => c[0] === 'station-message-repush')).toBe(false);
      expect(mockMarkStationLists).not.toHaveBeenCalled();
    });

    it('refuses another model once a boot reported one, with 409 STATION_REPORTED_FIELD_LOCKED', async () => {
      setupDbResults([
        {
          model: 'Booted',
          serialNumber: null,
          modelReportedAt: '2026-11-01T00:00:00.000Z',
          serialNumberReportedAt: null,
        },
      ]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { model: 'Other' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'STATION_REPORTED_FIELD_LOCKED',
        field: 'model',
      });
    });

    it('refuses the change when a boot reported the serial number after the first check (locked row)', async () => {
      const unreported = {
        model: null,
        serialNumber: null,
        modelReportedAt: null,
        serialNumberReportedAt: null,
      };
      // 1: the first check (nothing reported), 2: before SELECT, 3: the locked
      // row, which a boot changed in between.
      setupDbResults(
        [unreported],
        [{ id: VALID_STATION_ID }],
        [
          {
            ...unreported,
            serialNumber: 'SN-1',
            serialNumberReportedAt: '2026-11-01T00:00:00.000Z',
          },
        ],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { serialNumber: 'SN-OTHER' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'STATION_REPORTED_FIELD_LOCKED',
        field: 'serialNumber',
      });
    });

    it('updates and returns the station', async () => {
      const updated = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: 'Updated Model',
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: the reported fields (never booted), 2: before SELECT, 3: the reported
      // fields again on the locked row, 4: UPDATE returning
      setupDbResults(
        [{ model: null, serialNumber: null, modelReportedAt: null, serialNumberReportedAt: null }],
        [updated],
        [{ model: null, serialNumber: null, modelReportedAt: null, serialNumberReportedAt: null }],
        [updated],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { model: 'Updated Model' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().model).toBe('Updated Model');
    });

    it('takes a station out of the portal listings', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        portalListed: true,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: before SELECT, 2: UPDATE returning, 3: the stored row for the audit
      setupDbResults(
        [station],
        [{ ...station, portalListed: false }],
        [{ ...station, portalListed: false }],
      );
      const { db, chargingStations, writeAudit } = await import('@evtivity/database');
      const updateMock = vi.mocked(db.update);
      updateMock.mockClear();
      vi.mocked(writeAudit).mockClear();

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { portalListed: false },
      });

      expect(response.statusCode).toBe(200);
      const stationUpdate = updateMock.mock.calls.findIndex((c) => c[0] === chargingStations);
      expect(stationUpdate).toBeGreaterThanOrEqual(0);
      const chain = updateMock.mock.results[stationUpdate]?.value as {
        set: ReturnType<typeof vi.fn>;
        returning: ReturnType<typeof vi.fn>;
      };
      expect(chain.set).toHaveBeenCalledWith(expect.objectContaining({ portalListed: false }));
      // The updated row (the response and the audit after-snapshot) carries it.
      expect(chain.returning).toHaveBeenCalledWith(
        expect.objectContaining({ portalListed: chargingStations.portalListed }),
      );
      expect(response.json().portalListed).toBe(false);
      // The audit shows the change: before and after both carry the setting.
      const audit = vi.mocked(writeAudit).mock.calls[0]?.[1] as {
        before: { portalListed?: boolean };
        after: { portalListed?: boolean };
      };
      expect(audit.before.portalListed).toBe(true);
      expect(audit.after.portalListed).toBe(false);
    });

    it('takes an emptied model and serial number (null)', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        model: 'Old',
        serialNumber: 'SN-1',
        modelReportedAt: null,
        serialNumberReportedAt: null,
        siteId: null,
        vendorId: null,
        firmwareVersion: null,
        availability: 'available',
        onboardingStatus: 'accepted',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: the identity, 2: before SELECT, 3: the identity under the row lock
      setupDbResults([station], [station], [station], [{ ...station, model: null }], [station]);
      const { db, chargingStations } = await import('@evtivity/database');
      const updateMock = vi.mocked(db.update);
      updateMock.mockClear();
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { model: null, serialNumber: null },
      });
      expect(response.statusCode).toBe(200);
      const index = updateMock.mock.calls.findIndex((c) => c[0] === chargingStations);
      const chain = updateMock.mock.results[index]?.value as { set: ReturnType<typeof vi.fn> };
      expect(chain.set).toHaveBeenCalledWith(
        expect.objectContaining({ model: null, serialNumber: null }),
      );
    });

    it('refuses a portal listing that is not a boolean', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { portalListed: 'no' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('moves the station EVSEs to the new OCPI location', async () => {
      const base = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'available',
        reportedStatus: null,
        statusReason: null,
        onboardingStatus: 'accepted',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: the target site exists, 2: before SELECT, 3: the site under the
      // row lock, 4: UPDATE returning, 5: the stored row for the audit, 6: the station's EVSEs
      setupDbResults(
        [{ id: 'sit_000000000002' }],
        [{ ...base, siteId: 'sit_000000000001' }],
        [{ siteId: 'sit_000000000001' }],
        [{ ...base, siteId: 'sit_000000000002' }],
        [{ ...base, siteId: 'sit_000000000002' }],
        [{ id: 'evs_000000000001' }],
      );
      mockPublish.mockClear();
      mockRecordRemoved.mockClear();

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteId: 'sit_000000000002' },
      });

      expect(response.statusCode).toBe(200);
      expect(mockRecordRemoved).toHaveBeenCalledWith('sit_000000000001', ['evs_000000000001']);
      // The next start follows Free Vend and Autocharge of the new site, in every process.
      expect(mockClearFreeVendCache).toHaveBeenCalled();
      expect(mockClearAutochargeCache).toHaveBeenCalled();
      expect(
        mockPublish.mock.calls
          .filter((c) => c[0] === 'cache_invalidate')
          .map((c) => c[1] as string),
      ).toEqual(expect.arrayContaining(['{"kind":"free_vend"}', '{"kind":"autocharge"}']));
      const pushes = mockPublish.mock.calls
        .filter((c) => c[0] === 'ocpi_push')
        .map((c) => c[1] as string);
      expect(pushes).toEqual([
        JSON.stringify({ type: 'location', siteId: 'sit_000000000001' }),
        JSON.stringify({ type: 'location', siteId: 'sit_000000000002' }),
      ]);
    });

    it('returns 404 when station not found', async () => {
      // 1: before SELECT (empty), 2: UPDATE returning (empty)
      setupDbResults([], []);

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { model: 'X' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 400 when upgrading security profile without password and station has none', async () => {
      const { AppError } = await import('@evtivity/lib');
      changeSecurityProfileMock.mockRejectedValueOnce(
        new AppError('Password required', 400, 'PASSWORD_REQUIRED'),
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { securityProfile: 1 },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('PASSWORD_REQUIRED');
    });

    const stationRow = {
      id: VALID_STATION_ID,
      stationId: 'STATION-001',
      siteId: 'sit_000000000001',
      vendorId: null,
      model: null,
      serialNumber: null,
      firmwareVersion: null,
      availability: 'unavailable',
      reportedStatus: null,
      statusReason: null,
      onboardingStatus: 'accepted',
      isOnline: true,
      isSimulator: false,
      loadPriority: 0,
      securityProfile: 0,
      pendingSecurityProfile: null,
      hasPassword: false,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    const enabledInputs = { disabledReason: null, firmwareState: null };
    const operatorDisabled = { disabledReason: 'operator', firmwareState: null };

    async function auditActions(): Promise<string[]> {
      const { writeAudit } = await import('@evtivity/database');
      return vi.mocked(writeAudit).mock.calls.map((c) => (c[1] as { action: string }).action);
    }

    it('disables the station through the status entry point and tells the station', async () => {
      mockSetStationDisabled.mockClear();
      mockSendAvailability.mockClear();
      mockPublish.mockClear();
      const { writeAudit } = await import('@evtivity/database');
      vi.mocked(writeAudit).mockClear();
      // 1: before SELECT, 2: stored inputs after the disable, 3: UPDATE returning, 4: the stored
      // row for the audit
      setupDbResults(
        [{ ...stationRow, ...enabledInputs }],
        [operatorDisabled],
        [{ ...stationRow, ...operatorDisabled }],
        [{ ...stationRow, ...operatorDisabled }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { availability: 'unavailable' },
      });

      expect(response.statusCode).toBe(200);
      expect(mockSetStationDisabled).toHaveBeenCalledWith({}, VALID_STATION_ID, 'operator');
      expect(mockSendAvailability).toHaveBeenCalledWith(
        'STATION-001',
        'Inoperative',
        expect.anything(),
      );
      const published = mockPublish.mock.calls.map((c) => c[1] as string);
      expect(published.some((p) => p.includes('station.status'))).toBe(true);
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpi_push',
        JSON.stringify({ type: 'location', siteId: 'sit_000000000001' }),
      );
      expect(await auditActions()).toEqual(['availability_changed']);
      const auditArgs = vi.mocked(writeAudit).mock.calls[0]?.[1] as {
        after: Record<string, unknown>;
      };
      expect(auditArgs.after.disabledReason).toBe('operator');
    });

    it('audits availability_changed when the disable changes but availability does not', async () => {
      // A station that reports itself unavailable stays unavailable when the
      // operator disables it, but the operator's choice still changed.
      mockSetStationDisabled.mockClear();
      mockSetStationDisabled.mockResolvedValueOnce({ availabilityChanged: false });
      mockPublish.mockClear();
      const { writeAudit } = await import('@evtivity/database');
      vi.mocked(writeAudit).mockClear();
      setupDbResults(
        [{ ...stationRow, ...enabledInputs, reportedStatus: 'unavailable' }],
        [operatorDisabled],
        [{ ...stationRow, ...operatorDisabled }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { availability: 'unavailable' },
      });

      expect(response.statusCode).toBe(200);
      expect(await auditActions()).toEqual(['availability_changed']);
      const channels = mockPublish.mock.calls.map((c) => c[0] as string);
      expect(channels).toContain('csms_events');
      expect(channels).toContain('ocpi_push');
    });

    it('audits a plain update and publishes nothing when the disable is unchanged', async () => {
      mockSetStationDisabled.mockClear();
      mockSetStationDisabled.mockResolvedValueOnce({ availabilityChanged: false });
      mockPublish.mockClear();
      const { writeAudit } = await import('@evtivity/database');
      vi.mocked(writeAudit).mockClear();
      setupDbResults(
        [{ ...stationRow, ...operatorDisabled }],
        [operatorDisabled],
        [{ ...stationRow, ...operatorDisabled }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { availability: 'unavailable' },
      });

      expect(response.statusCode).toBe(200);
      expect(await auditActions()).toEqual(['updated']);
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('enables the station and sends Operative', async () => {
      mockSetStationDisabled.mockClear();
      mockSendAvailability.mockClear();
      setupDbResults(
        [{ ...stationRow, ...operatorDisabled }],
        [enabledInputs],
        [{ ...stationRow, ...enabledInputs, availability: 'available' }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { availability: 'available' },
      });

      expect(response.statusCode).toBe(200);
      expect(mockSetStationDisabled).toHaveBeenCalledWith({}, VALID_STATION_ID, null);
      expect(mockSendAvailability).toHaveBeenCalledWith(
        'STATION-001',
        'Operative',
        expect.anything(),
      );
    });

    it('rejects faulted, which is computed rather than set', async () => {
      mockSetStationDisabled.mockClear();
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { availability: 'faulted' },
      });

      expect(response.statusCode).toBe(400);
      expect(mockSetStationDisabled).not.toHaveBeenCalled();
    });
  });

  // --- DELETE /v1/stations/:id ---

  describe('DELETE /v1/stations/:id', () => {
    it('blocks station by setting onboardingStatus to blocked', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'unavailable',
        onboardingStatus: 'blocked',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        hasPassword: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: before SELECT, 2: active session check, 3: UPDATE returning
      setupDbResults([station], [], [station]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().onboardingStatus).toBe('blocked');
    });

    it('does not return the password hash', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'unavailable',
        onboardingStatus: 'blocked',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 1,
        pendingSecurityProfile: null,
        basicAuthPasswordHash: '$argon2id$v=19$m=65536,t=3,p=4$salt$hash',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults([station], [], [station]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).not.toHaveProperty('basicAuthPasswordHash');
      expect(body.hasPassword).toBe(true);
    });

    it('asks the OCPI server to push the site location (EVSEs REMOVED)', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: 'sit_000000000001',
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'unavailable',
        onboardingStatus: 'blocked',
        isOnline: false,
        isSimulator: false,
        loadPriority: 0,
        securityProfile: 0,
        pendingSecurityProfile: null,
        basicAuthPasswordHash: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults([station], [], [station]);
      mockPublish.mockClear();

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpi_push',
        JSON.stringify({ type: 'location', siteId: 'sit_000000000001' }),
      );
    });

    it('disables the paired simulator, which the CSMS would refuse forever', async () => {
      const station = {
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        siteId: null,
        vendorId: null,
        model: null,
        serialNumber: null,
        firmwareVersion: null,
        availability: 'unavailable',
        onboardingStatus: 'blocked',
        isOnline: false,
        isSimulator: true,
        loadPriority: 0,
        securityProfile: 1,
        pendingSecurityProfile: null,
        basicAuthPasswordHash: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: before SELECT, 2: UPDATE returning, 3: css_stations UPDATE
      setupDbResults([station], [], [station], []);
      const { db, cssStations } = await import('@evtivity/database');
      const updateMock = vi.mocked(db.update);
      updateMock.mockClear();

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(db.transaction).toHaveBeenCalled();
      const cssUpdate = updateMock.mock.calls.findIndex((c) => c[0] === cssStations);
      expect(cssUpdate).toBeGreaterThanOrEqual(0);
      const chain = updateMock.mock.results[cssUpdate]?.value as { set: ReturnType<typeof vi.fn> };
      expect(chain.set).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  // --- GET /v1/stations/:id/connectors ---

  describe('GET /v1/stations/:id/connectors', () => {
    it('returns grouped EVSE/connector data', async () => {
      const rows = [
        {
          evseDbId: 'evs_000000000001',
          evseId: 1,
          evseAutoCreated: false,
          evseRetiredAt: null,
          unitId: null,
          unitName: null,
          connectorId: 1,
          connectorType: 'CCS2',
          maxPowerKw: '150',
          maxCurrentAmps: null,
          connectorStatus: 'available',
          connectorAutoCreated: false,
          connectorRetiredAt: null,
          isIdling: false,
        },
        {
          evseDbId: 'evs_000000000001',
          evseId: 1,
          evseAutoCreated: false,
          evseRetiredAt: null,
          unitId: null,
          unitName: null,
          connectorId: 2,
          connectorType: 'CHAdeMO',
          maxPowerKw: '50',
          maxCurrentAmps: null,
          connectorStatus: 'available',
          connectorAutoCreated: false,
          connectorRetiredAt: null,
          isIdling: false,
        },
      ];
      setupDbResults(rows);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/connectors`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(1);
      expect(body[0].evseId).toBe(1);
      // The record id a payment terminal pairs with (features/payment-terminals.md).
      expect(body[0].id).toBe('evs_000000000001');
      expect(body[0].connectors).toHaveLength(2);
      // A station without units: the EVSE names no unit.
      expect(body[0].unitId).toBeNull();
      expect(body[0].unitName).toBeNull();
    });

    it('returns empty array when no EVSEs exist', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/connectors`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([]);
    });
  });

  // --- POST /v1/stations/:id/evses ---

  describe('POST /v1/stations/:id/evses', () => {
    it('creates EVSE with connectors and returns 201', async () => {
      // 1: station exists, 2: no duplicate evse, 3: insert evse, 4: insert connectors
      const evse = { id: 'evs_000000000001', evseId: 1, status: 'unavailable' };
      const connectorRow = {
        connectorId: 1,
        connectorType: 'CCS2',
        maxPowerKw: '150',
        maxCurrentAmps: null,
        status: 'unavailable',
      };
      setupDbResults(
        [{ id: VALID_STATION_ID }], // station exists
        [], // no duplicate
        [evse], // inserted evse
        [connectorRow], // inserted connectors
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          evseId: 1,
          connectors: [{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 }],
        },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().evseId).toBe(1);
    });

    it('returns 404 when station does not exist', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          evseId: 1,
          connectors: [{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 }],
        },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 409 for duplicate evseId', async () => {
      setupDbResults(
        [{ id: VALID_STATION_ID }], // station exists
        [{ id: 'existing-evse' }], // duplicate found
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          evseId: 1,
          connectors: [{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 }],
        },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('DUPLICATE_EVSE_ID');
    });

    it.each([
      [[{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 50 }]],
      [
        [
          { connectorId: 2, connectorType: 'CCS2', maxPowerKw: 50 },
          { connectorId: 3, connectorType: 'CCS2', maxPowerKw: 50 },
        ],
      ],
    ])('rejects a 1.6 EVSE whose connector does not match its number (%o)', async (conns) => {
      setupDbResults([{ id: VALID_STATION_ID, ocppProtocol: 'ocpp1.6' }]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: { evseId: 2, connectors: conns },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('CONNECTOR_ID_MISMATCH');
    });

    it('accepts a 1.6 EVSE with connector N on EVSE N', async () => {
      const evse = { id: 'evs_000000000002', evseId: 2, status: 'unavailable' };
      setupDbResults(
        [{ id: VALID_STATION_ID, ocppProtocol: 'ocpp1.6' }],
        [],
        [evse],
        [
          {
            connectorId: 2,
            connectorType: 'CCS2',
            maxPowerKw: '50',
            maxCurrentAmps: null,
            status: 'unavailable',
          },
        ],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          evseId: 2,
          connectors: [{ connectorId: 2, connectorType: 'CCS2', maxPowerKw: 50 }],
        },
      });

      expect(response.statusCode).toBe(201);
    });
  });

  // --- DELETE /v1/stations/:id/evses/:evseId ---

  describe('DELETE /v1/stations/:id/evses/:evseId', () => {
    it('deletes EVSE when not occupied', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [], // no occupied connectors
        [], // delete result (not used)
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe('deleted');
    });

    it('records the deleted EVSE as removed from its site and pushes the location', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [], // no occupied connectors
        [{ siteId: 'sit_000000000001' }], // station site
        [], // delete result (not used)
      );
      mockPublish.mockClear();
      mockRecordRemoved.mockClear();

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(mockRecordRemoved).toHaveBeenCalledWith(
        'sit_000000000001',
        ['evs_000000000001'],
        expect.anything(),
      );
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpi_push',
        JSON.stringify({ type: 'location', siteId: 'sit_000000000001' }),
      );
    });

    it('returns 404 when EVSE not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns 409 when connector is occupied', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [{ id: 'con_000000000001' }], // occupied connector found
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('CONNECTOR_OCCUPIED');
    });
  });

  describe('POST /v1/stations/:id/evses/:evseId/refresh-status', () => {
    it('triggers StatusNotification and returns the latest status', async () => {
      setupDbResults(
        [{ stationId: 'CS-001', isOnline: true, ocppProtocol: 'ocpp2.1' }], // SELECT station
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/refresh-status`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('available');
    });

    it('returns offline error when station is not connected', async () => {
      setupDbResults(
        [{ stationId: 'CS-001', isOnline: false, ocppProtocol: 'ocpp2.1' }], // SELECT station
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/refresh-status`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'Station is offline', code: 'STATION_OFFLINE' });
    });
  });

  // The payloads are OCPP 2.1 shaped. Without a version the OCPP server
  // translates them for 1.6 stations (evseId -> connectorId, unwrapped criteria).
  describe('charging profile commands to an OCPP 1.6 station', () => {
    it('sends GetCompositeSchedule without a version', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({ commandId: 'm', response: { status: 'Rejected' } });
      setupDbResults([{ stationId: 'CS-016', ocppProtocol: 'ocpp1.6', isOnline: true }]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/charging-profiles/composite`,
        headers: { authorization: 'Bearer ' + token },
        payload: { evseId: 1, duration: 3600 },
      });

      expect(response.statusCode).toBe(200);
      expect(sendMock.mock.calls[0]?.[1]).toBe('GetCompositeSchedule');
      expect(sendMock.mock.calls[0]).toHaveLength(3);
    });

    it('sends ClearChargingProfile without a version', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({ commandId: 'm', response: { status: 'Unknown' } });
      setupDbResults([{ stationId: 'CS-016', ocppProtocol: 'ocpp1.6', isOnline: true }]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/charging-profiles/clear`,
        headers: { authorization: 'Bearer ' + token },
        payload: { chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 0, evseId: 1 },
      });

      expect(response.statusCode).toBe(200);
      expect(sendMock.mock.calls[0]?.[1]).toBe('ClearChargingProfile');
      expect(sendMock.mock.calls[0]).toHaveLength(3);
    });
  });

  describe('POST /v1/stations/:id/evses/:evseId/stop-active-session', () => {
    it('dispatches RequestStopTransaction and returns ghostRecovered=false on Accepted', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({ commandId: 'm', response: { status: 'Accepted' } });
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-abc' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.sessionId).toBe('ses_000000000001');
      expect(body.transactionId).toBe('tx-abc');
      expect(body.ghostRecovered).toBe(false);
      // No version: the OCPP server translates the 2.1 command for 1.6 stations.
      expect(sendMock).toHaveBeenCalledWith('CS-001', 'RequestStopTransaction', {
        transactionId: 'tx-abc',
      });
      expect(sendMock.mock.calls[0]).toHaveLength(3);
    });

    it('returns ghostRecovered=true and force-cleans the DB on Rejected+TxNotFound', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        response: { status: 'Rejected', statusInfo: { reasonCode: 'TxNotFound' } },
      });
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-ghost' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.ghostRecovered).toBe(true);
      expect(body.sessionId).toBe('ses_000000000001');
      expect(body.transactionId).toBe('tx-ghost');
      // Recorded durably first, then the OCPP server ends it the normal
      // way (completed, cost, settlement, receipt).
      expect(mockRecordSessionEndRequest).toHaveBeenCalledWith(
        {},
        'ses_000000000001',
        'GhostRecovered',
      );
      expect(mockPublish).toHaveBeenCalledWith(
        'session_end_requests',
        JSON.stringify({ sessionId: 'ses_000000000001', reason: 'GhostRecovered' }),
      );
    });

    it('publishes nothing when the ghost session ended meanwhile', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        response: { status: 'Rejected', statusInfo: { reasonCode: 'TxNotFound' } },
      });
      mockRecordSessionEndRequest.mockResolvedValueOnce(false);
      mockPublish.mockClear();
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-ghost' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(mockPublish).not.toHaveBeenCalledWith('session_end_requests', expect.anything());
    });

    it('still answers when the end request publish fails (the OCPP sweep ends it)', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        response: { status: 'Rejected', statusInfo: { reasonCode: 'TxNotFound' } },
      });
      mockPublish.mockRejectedValueOnce(new Error('redis down'));
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-ghost' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().ghostRecovered).toBe(true);
    });

    it('returns 504 when station does not respond', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        error: 'No response within 35s',
      });
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-abc' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe('STATION_TIMEOUT');
    });

    it.each([{ status: 'Rejected' }, {}])(
      'answers 409 SESSION_STOP_REJECTED when the station refuses the stop (%j)',
      async (answer) => {
        const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
        vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
          commandId: 'm',
          response: answer,
        });
        mockPublish.mockClear();
        setupDbResults(
          [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
          [{ id: 'evs_000000000001' }],
          [{ id: 'ses_000000000001', transactionId: 'tx-abc' }],
        );

        const response = await app.inject({
          method: 'POST',
          url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
          headers: { authorization: 'Bearer ' + token },
          payload: {},
        });

        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe('SESSION_STOP_REJECTED');
        expect(mockPublish).not.toHaveBeenCalledWith('session_end_requests', expect.anything());
      },
    );

    it('returns 409 SESSION_STOP_QUEUED when the stop is queued for an offline station, audited as queued', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      vi.mocked(sendOcppCommandAndWait).mockResolvedValueOnce({
        commandId: 'm',
        error: 'Station offline, command queued',
        queued: true,
      });
      const { writeAudit } = await import('@evtivity/database');
      vi.mocked(writeAudit).mockClear();
      mockPublish.mockClear();
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [{ id: 'ses_000000000001', transactionId: 'tx-abc' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SESSION_STOP_QUEUED');
      // The station and session audits keep the queued outcome.
      const audits = vi.mocked(writeAudit).mock.calls.map(
        (c) =>
          c[1] as unknown as {
            action: string;
            after?: { outcome: string } | null;
            facts?: { outcome: string };
          },
      );
      expect(audits.map((a) => [a.action, (a.after ?? a.facts)?.outcome])).toEqual([
        ['command_dispatched', 'queued'],
        ['stopped_by_csms', 'queued'],
      ]);
      // No session end: the station still holds the transaction.
      expect(mockPublish).not.toHaveBeenCalledWith('session_end_requests', expect.anything());
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('returns 404 when EVSE not found', async () => {
      setupDbResults([{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }], []);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/9/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns 404 when no active session on the EVSE', async () => {
      setupDbResults(
        [{ stationId: 'CS-001', ocppProtocol: 'ocpp2.1' }],
        [{ id: 'evs_000000000001' }],
        [],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/stop-active-session`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('NO_ACTIVE_SESSION');
    });
  });

  // --- GET /v1/stations/:id/meter-values ---

  describe('GET /v1/stations/:id/meter-values', () => {
    it('returns grouped meter values', async () => {
      const rows = [
        { measurand: 'Power.Active.Import', unit: 'kW', timestamp: new Date(), value: '11.5' },
        { measurand: 'Power.Active.Import', unit: 'kW', timestamp: new Date(), value: '12.0' },
      ];
      setupDbResults(rows);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/meter-values`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(1);
      expect(body[0].measurand).toBe('Power.Active.Import');
      expect(body[0].values).toHaveLength(2);
    });
  });

  // --- GET /v1/stations/:id/sessions ---

  describe('GET /v1/stations/:id/sessions', () => {
    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'station',
        'driver',
        'status',
        'startedAt',
        'duration',
        'energy',
        'cost',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/stations/${VALID_STATION_ID}/sessions?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of [
        'sort=vehicle',
        'sort=id',
        'sort=charging_sessions.id',
        'sort=energy&order=up',
      ]) {
        const response = await app.inject({
          method: 'GET',
          url: `/stations/${VALID_STATION_ID}/sessions?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns paginated sessions', async () => {
      const sessionRow = {
        id: 'sess-1',
        stationId: VALID_STATION_ID,
        stationName: 'STATION-001',
        siteName: 'Main Site',
        evseId: null,
        unitName: null,
        connectorId: null,
        connectorType: null,
        idleStartedAt: null,
        co2AvoidedKg: '0.74',
        driverId: null,
        driverName: null,
        transactionId: null,
        status: 'completed',
        startedAt: '2024-01-01T00:00:00.000Z',
        endedAt: null,
        energyDeliveredWh: '5000',
        currentCostCents: null,
        finalCostCents: null,
        currency: null,
        vehicleId: 'veh_000000000001',
        vehicleName: '2024 VW ID.3',
        vehicleIdValue: 'WVWZZZ1JZXW000001',
        vehicleIdType: 'VIN',
        vehicleIdSource: 'autocharge',
        autocharge: true,
      };
      // Promise.all: data query and count query
      setupDbResults([sessionRow], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/sessions`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({
        vehicleName: '2024 VW ID.3',
        vehicleCapture: { value: 'WVWZZZ1JZXW000001', type: 'VIN', source: 'autocharge' },
      });
    });
  });

  // --- GET /v1/stations/:id/energy-history ---

  describe('GET /v1/stations/:id/energy-history', () => {
    it('returns daily energy data', async () => {
      // First call: site timezone lookup, second: energy rows
      setupDbResults(
        [{ siteTimezone: 'America/New_York' }],
        [{ date: calendarDateIn(new Date(), 'America/New_York'), energyWh: 5000 }],
      );

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/energy-history`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(8);
      // A day without charging is 0, not left out: the chart drew a line across it.
      expect(body.map((d: { energyWh: number }) => d.energyWh)).toEqual([
        0, 0, 0, 0, 0, 0, 0, 5000,
      ]);
      expect(body[0]).toHaveProperty('date');
      expect(body[0]).toHaveProperty('energyWh');
    });
  });

  // --- GET /v1/stations/:id/revenue-history ---

  describe('GET /v1/stations/:id/revenue-history', () => {
    it('returns daily revenue data zero-filled across the range', async () => {
      setupDbResults([{ siteTimezone: 'UTC' }]);
      const { aggregateRevenueRows } = await import('@evtivity/services/session-revenue');
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          { key: '2025-01-02', taxRate: '0', grossCents: 500, source: 'session', count: 3 },
        ]),
      );

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/revenue-history?from=2025-01-01&to=2025-01-03`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body: { date: string; revenueCents: number; sessionCount: number }[] = response.json();
      // Every requested day is present; days without rows are zero-filled.
      const dates = body.map((r) => r.date);
      expect(dates).toContain('2025-01-01');
      expect(dates).toContain('2025-01-02');
      expect(dates).toContain('2025-01-03');
      expect(body.find((r) => r.date === '2025-01-02')).toEqual({
        date: '2025-01-02',
        revenueCents: 1500,
        sessionCount: 3,
      });
      expect(body.find((r) => r.date === '2025-01-01')).toEqual({
        date: '2025-01-01',
        revenueCents: 0,
        sessionCount: 0,
      });
    });
  });

  // --- GET /v1/stations/:id/ocpp-logs ---

  describe('GET /v1/stations/:id/ocpp-logs', () => {
    it('returns the messages and the queued commands with their processing status', async () => {
      const row = {
        stationId: VALID_STATION_ID,
        errorCode: null,
        errorDescription: null,
        payload: {},
      };
      mockListStationMessageLog.mockResolvedValueOnce({
        data: [
          {
            ...row,
            id: 4,
            action: 'ClearCache',
            direction: 'outbound',
            messageType: 2,
            messageId: 'cmd-1',
            createdAt: new Date('2024-01-01T00:01:00.000Z'),
            processingStatus: 'queued',
          },
          {
            ...row,
            id: 1,
            action: 'Heartbeat',
            direction: 'inbound',
            messageType: 2,
            messageId: 'msg-1',
            createdAt: new Date('2024-01-01T00:00:00.000Z'),
            processingStatus: 'processed',
          },
        ],
        total: 2,
        actions: ['ClearCache', 'Heartbeat'],
      });

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/ocpp-logs?page=2&limit=10&action=ClearCache`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(mockListStationMessageLog).toHaveBeenCalledWith(
        VALID_STATION_ID,
        expect.objectContaining({ page: 2, limit: 10, action: 'ClearCache' }),
      );
      const body = response.json<{
        data: { processingStatus: string; messageId: string }[];
        total: number;
        actions: string[];
      }>();
      expect(body.total).toBe(2);
      expect(body.actions).toEqual(['ClearCache', 'Heartbeat']);
      expect(body.data.map((d) => [d.messageId, d.processingStatus])).toEqual([
        ['cmd-1', 'queued'],
        ['msg-1', 'processed'],
      ]);
    });
  });

  // --- POST /v1/stations/:id/credentials ---

  describe('POST /v1/stations/:id/credentials', () => {
    it('hands the password to the station security service', async () => {
      changeStationPasswordMock.mockResolvedValueOnce({
        appliedTo: 'station',
        restartNeeded: false,
      });

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/credentials`,
        headers: { authorization: 'Bearer ' + token },
        payload: { password: 'newpassword12345' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ appliedTo: 'station', restartNeeded: false });
      expect(changeStationPasswordMock).toHaveBeenCalledWith(
        VALID_STATION_ID,
        'newpassword12345',
        expect.objectContaining({ actor: expect.any(Object) as unknown }),
      );
    });

    it('returns the service error when the station rejects the password', async () => {
      const { AppError } = await import('@evtivity/lib');
      changeStationPasswordMock.mockRejectedValueOnce(
        new AppError('rejected', 502, 'STATION_SECURITY_CHANGE_REJECTED'),
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/credentials`,
        headers: { authorization: 'Bearer ' + token },
        payload: { password: 'newpassword12345' },
      });

      expect(response.statusCode).toBe(502);
      expect(response.json().code).toBe('STATION_SECURITY_CHANGE_REJECTED');
    });

    it('rejects a password that breaks the OCPP rules before calling the service', async () => {
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/credentials`,
        headers: { authorization: 'Bearer ' + token },
        payload: { password: 'newpassword123' },
      });

      expect(response.statusCode).toBe(400);
      expect(changeStationPasswordMock).not.toHaveBeenCalled();
    });
  });

  // --- GET /v1/stations/:id/security-logs ---

  describe('GET /v1/stations/:id/security-logs', () => {
    it('returns unified paginated security logs from both sources', async () => {
      // The handler issues a UNION ALL via db.execute (data) and a wrapping
      // COUNT (via db.execute) so the global execute mock must be overridden
      // for both calls in order. Row shape matches the SQL `SELECT ... AS`
      // aliases the handler emits.
      const { db } = (await import('@evtivity/database')) as unknown as {
        db: { execute: ReturnType<typeof vi.fn> };
      };
      db.execute
        .mockResolvedValueOnce([
          {
            id: 'connection:1',
            source: 'connection',
            event: 'auth_failed',
            severity: null,
            remote_address: '1.2.3.4',
            metadata: { reason: 'Invalid password' },
            // The shared client returns raw timestamps as postgres text.
            created_at: '2026-10-10 10:49:38.215861+00',
          },
          {
            id: 'security:5',
            source: 'security',
            event: 'TamperDetectionActivated',
            severity: 'critical',
            remote_address: null,
            metadata: { techInfo: 'lid sensor tripped' },
            created_at: new Date(),
          },
        ])
        .mockResolvedValueOnce([{ count: 2 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/security-logs`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.total).toBe(2);
      expect(body.data).toHaveLength(2);
      expect(body.data[0].source).toBe('connection');
      expect(body.data[0].severity).toBeNull();
      expect(body.data[1].source).toBe('security');
      expect(body.data[1].severity).toBe('critical');
      expect(body.data[0].createdAt).toBe('2026-10-10T10:49:38.215Z');
    });

    it('accepts a severity filter', async () => {
      const { db } = (await import('@evtivity/database')) as unknown as {
        db: { execute: ReturnType<typeof vi.fn> };
      };
      db.execute
        .mockResolvedValueOnce([
          {
            id: 'security:5',
            source: 'security',
            event: 'TamperDetectionActivated',
            severity: 'critical',
            remote_address: null,
            metadata: null,
            created_at: new Date(),
          },
        ])
        .mockResolvedValueOnce([{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/security-logs?severity=critical`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().data[0].severity).toBe('critical');
    });

    it('leaves out the security event rows without securityEvents:read', async () => {
      const { requestHasPermission } = await import('../middleware/rbac.js');
      const { sql } = await import('drizzle-orm');
      const { db } = (await import('@evtivity/database')) as unknown as {
        db: { execute: ReturnType<typeof vi.fn> };
      };
      vi.mocked(requestHasPermission).mockImplementation((_req, permission) =>
        Promise.resolve(permission !== 'securityEvents:read'),
      );
      try {
        // Only security rows asked for: nothing to read.
        const executeCalls = db.execute.mock.calls.length;
        const onlySecurity = await app.inject({
          method: 'GET',
          url: `/stations/${VALID_STATION_ID}/security-logs?source=security`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(onlySecurity.statusCode).toBe(200);
        expect(onlySecurity.json()).toEqual({ data: [], total: 0 });
        expect(db.execute.mock.calls.length).toBe(executeCalls);

        // The whole feed reads the connection log only.
        vi.mocked(sql).mockClear();
        db.execute.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0 }]);
        const feed = await app.inject({
          method: 'GET',
          url: `/stations/${VALID_STATION_ID}/security-logs`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(feed.statusCode).toBe(200);
        const texts = vi
          .mocked(sql)
          .mock.calls.map((c) => (Array.isArray(c[0]) ? (c[0] as string[]).join('?') : ''));
        expect(texts.some((t) => t.includes('FROM connection_logs'))).toBe(true);
        expect(texts.some((t) => t.includes('FROM security_events'))).toBe(false);
      } finally {
        vi.mocked(requestHasPermission).mockResolvedValue(true);
      }
    });

    it('rejects an unknown severity', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/security-logs?severity=urgent`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  // --- GET /v1/stations/:id/metrics ---

  describe('GET /v1/stations/:id/metrics', () => {
    it('returns station metrics', async () => {
      // The metrics endpoint calls: db.execute (uptime), db.select (sessionStats),
      // db.select (utilizationStats), db.select (financialStats), db.execute (disconnects)
      const sessionStats = {
        totalSessions: 10,
        completedSessions: 8,
        faultedSessions: 1,
        totalEnergyWh: 50000,
        avgDurationMinutes: 30,
      };
      const utilizationStats = { sessionHours: 5, portCount: 2 };
      // Revenue: 8 sessions of 1190 at 19% and one of 480 at 0%.
      const { aggregateRevenueRows } = await import('@evtivity/services/session-revenue');
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          {
            key: null,
            taxRate: '0.19',
            grossCents: 1190,
            source: 'session',
            electricityCostCents: 3000,
            count: 8,
          },
          { key: null, taxRate: '0', grossCents: 480, source: 'session', count: 1 },
        ]),
      );

      setupDbResults([sessionStats], [utilizationStats]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/metrics`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('uptimePercent');
      expect(body).toHaveProperty('totalSessions');
      expect(body).toHaveProperty('utilizationPercent');
      expect(body).toHaveProperty('totalRevenueCents', 8 * 1190 + 480);
      expect(body).toHaveProperty('totalTransactions', 9);
      expect(body).toHaveProperty('totalNetRevenueCents', 8 * 1000 + 480);
      expect(body).toHaveProperty('totalTaxCents', 8 * 190);
      // Profit is revenue excluding tax minus electricity cost.
      expect(body).toHaveProperty('totalProfitCents', 8480 - 3000);
      expect(body).toHaveProperty('periodMonths');
      expect(body).toHaveProperty('costMissingSessionCount', 0);
      expect(body).toHaveProperty('currency', 'EUR');
    });

    it('leaves sessions without an electricity cost out of profit and reports them', async () => {
      const { aggregateRevenueRows } = await import('@evtivity/services/session-revenue');
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          {
            key: null,
            taxRate: '0',
            grossCents: 1000,
            source: 'session',
            costMissing: false,
            electricityCostCents: 900,
            count: 3,
          },
          {
            key: null,
            taxRate: '0.25',
            grossCents: 1250,
            source: 'session',
            costMissing: true,
            count: 2,
          },
          { key: null, taxRate: '0', grossCents: 200, source: 'fee', costMissing: false, count: 1 },
        ]),
      );
      setupDbResults(
        [
          {
            totalSessions: 5,
            completedSessions: 5,
            faultedSessions: 0,
            totalEnergyWh: 1,
            avgDurationMinutes: 1,
          },
        ],
        [{ sessionHours: 1, portCount: 1 }],
      );

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/metrics`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      // Revenue keeps every session; profit only the sessions with a cost and the fee.
      expect(body).toHaveProperty('totalRevenueCents', 3000 + 2500 + 200);
      expect(body).toHaveProperty('totalNetRevenueCents', 3000 + 2000 + 200);
      expect(body).toHaveProperty('totalProfitCents', 3000 + 200 - 900);
      expect(body).toHaveProperty('costMissingSessionCount', 2);
      expect(body).toHaveProperty('costMissingRevenueCents', 2500);
    });
  });

  // --- DELETE /v1/stations/:id/evses/:evseId/connectors/:connectorId ---

  describe('DELETE /v1/stations/:id/evses/:evseId/connectors/:connectorId', () => {
    it('deletes connector when not occupied', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [{ id: 'con_000000000001', status: 'available' }], // connector found, not occupied
        [], // delete
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe('deleted');
    });

    it('returns 409 when connector is occupied', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }],
        [{ id: 'con_000000000001', status: 'occupied' }],
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('CONNECTOR_OCCUPIED');
    });

    it('returns 404 when connector not found', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [], // connector not found
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('CONNECTOR_NOT_FOUND');
    });
  });

  // --- POST /v1/stations/:id/evses/:evseId/connectors ---

  describe('POST /v1/stations/:id/evses/:evseId/connectors', () => {
    it('adds a connector to an EVSE and returns 201', async () => {
      const connector = {
        connectorId: 2,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: null,
        status: 'unavailable',
      };
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [], // no duplicate connector
        [connector], // inserted connector
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectorId: 2, connectorType: 'Type2', maxPowerKw: 22 },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().connectorId).toBe(2);
      expect(response.json().connectorType).toBe('Type2');
    });

    it('rejects a second connector on a 1.6 EVSE', async () => {
      setupDbResults([{ id: 'evs_000000000001', ocppProtocol: 'ocpp1.6' }]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectorId: 2, connectorType: 'Type2', maxPowerKw: 22 },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('CONNECTOR_ID_MISMATCH');
    });

    it('returns 409 for duplicate connectorId', async () => {
      setupDbResults([{ id: 'evs_000000000001' }], [{ id: 'existing' }]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('DUPLICATE_CONNECTOR_ID');
    });
  });

  // --- PATCH /v1/stations/:id/evses/:evseId ---

  describe('PATCH /v1/stations/:id/evses/:evseId', () => {
    it('updates connector properties on an EVSE', async () => {
      const evse = { id: 'evs_000000000001', evseId: 1, status: 'available' };
      const updatedConnectors = [
        {
          connectorId: 1,
          connectorType: 'CCS2',
          maxPowerKw: '200',
          maxCurrentAmps: null,
          status: 'available',
        },
      ];
      // 1: find evse, 2: pre-validate connector ids exist, 3: tx.update (1 per connector),
      // 4: select updated connectors. The mock chain consumes one entry per awaited call.
      setupDbResults(
        [evse],
        [{ connectorId: 1 }], // pre-validation: all body connectorIds exist
        [{ unitId: null }], // the locked EVSE: in no unit
        [{ connectorId: 1 }], // its connectors under the lock
        [], // tx.update inside transaction (no .returning(); chain still consumes one slot)
        [], // paired simulator lookup: none
        updatedConnectors, // final select result
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectors: [{ connectorId: 1, maxPowerKw: 200 }] },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().evseId).toBe(1);
      expect(response.json().connectors).toHaveLength(1);
    });

    it('returns 404 when EVSE not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}/evses/1`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectors: [{ connectorId: 1, maxPowerKw: 200 }] },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });
  });

  // --- PATCH /v1/stations/:id security fields ---

  describe('PATCH /v1/stations/:id (security profile and password)', () => {
    const station = {
      id: VALID_STATION_ID,
      stationId: 'STATION-001',
      siteId: null,
      vendorId: null,
      model: null,
      serialNumber: null,
      firmwareVersion: null,
      availability: 'available',
      reportedStatus: null,
      statusReason: null,
      onboardingStatus: 'accepted',
      isOnline: true,
      isSimulator: false,
      loadPriority: 0,
      securityProfile: 1,
      pendingSecurityProfile: 2,
      ocppProtocol: 'ocpp2.1',
      hasPassword: true,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    it('hands a security profile change to the station security service', async () => {
      changeSecurityProfileMock.mockResolvedValueOnce({ status: 'pending' });
      setupDbResults([station], [station]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { securityProfile: 2, ocppInterface: 'Wireless0' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().pendingSecurityProfile).toBe(2);
      expect(changeSecurityProfileMock).toHaveBeenCalledWith(
        VALID_STATION_ID,
        2,
        undefined,
        expect.any(Object),
        { ocppInterface: 'Wireless0' },
      );
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('refuses a network interface OCPP 2.0.1 does not define', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { securityProfile: 2, ocppInterface: 'Any' },
      });

      expect(response.statusCode).toBe(400);
      expect(changeSecurityProfileMock).not.toHaveBeenCalled();
    });

    it('hands a password-only change to the password flow', async () => {
      changeStationPasswordMock.mockResolvedValueOnce({
        appliedTo: 'station',
        restartNeeded: false,
      });
      setupDbResults([station], [station]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { password: 'abcdefghijklmnop' },
      });

      expect(response.statusCode).toBe(200);
      expect(changeStationPasswordMock).toHaveBeenCalledWith(
        VALID_STATION_ID,
        'abcdefghijklmnop',
        expect.any(Object),
      );
      expect(changeSecurityProfileMock).not.toHaveBeenCalled();
    });

    it('does not touch security for other field updates', async () => {
      setupDbResults([station], [station]);

      await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { model: 'New Model' },
      });

      expect(changeSecurityProfileMock).not.toHaveBeenCalled();
      expect(changeStationPasswordMock).not.toHaveBeenCalled();
    });

    it('stops the update when the service refuses a downgrade', async () => {
      const { AppError } = await import('@evtivity/lib');
      changeSecurityProfileMock.mockRejectedValueOnce(
        new AppError('no downgrade', 400, 'SECURITY_PROFILE_DOWNGRADE'),
      );
      setupDbResults([station], [station]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/stations/${VALID_STATION_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { securityProfile: 0, model: 'X' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('SECURITY_PROFILE_DOWNGRADE');
    });
  });

  // --- POST /v1/stations/:id/rotate-credentials ---

  describe('POST /v1/stations/:id/rotate-credentials', () => {
    it('hands the rotation to the station security service', async () => {
      rotateStationPasswordMock.mockResolvedValueOnce({ restartNeeded: true });

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/rotate-credentials`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ success: true, restartNeeded: true });
      expect(rotateStationPasswordMock).toHaveBeenCalledWith(VALID_STATION_ID, expect.any(Object));
    });

    it('returns 409 when the service reports the station offline', async () => {
      const { AppError } = await import('@evtivity/lib');
      rotateStationPasswordMock.mockRejectedValueOnce(
        new AppError('Station is offline', 409, 'STATION_OFFLINE'),
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/rotate-credentials`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('STATION_OFFLINE');
    });
  });

  // --- POST /v1/stations/:id/confirm-real-station ---

  describe('POST /v1/stations/:id/confirm-real-station', () => {
    it('hands the confirmation to the station simulator service', async () => {
      confirmRealStationMock.mockResolvedValueOnce({ changed: true });

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/confirm-real-station`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ changed: true });
      expect(confirmRealStationMock).toHaveBeenCalledWith(VALID_STATION_ID, expect.any(Object));
    });

    it('returns 404 when the service does not find the station', async () => {
      const { AppError } = await import('@evtivity/lib');
      confirmRealStationMock.mockRejectedValueOnce(
        new AppError('Station not found', 404, 'STATION_NOT_FOUND'),
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/confirm-real-station`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  // --- POST /v1/stations/:id/evses (500 on EVSE insert failure) ---

  describe('POST /v1/stations/:id/evses (EVSE insert failure)', () => {
    it('returns 500 when EVSE insert returns empty', async () => {
      setupDbResults(
        [{ id: VALID_STATION_ID }], // station exists
        [], // no duplicate evse
        [], // EVSE insert returns empty (null evse)
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          evseId: 1,
          connectors: [{ connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 }],
        },
      });

      expect(response.statusCode).toBe(500);
      expect(response.json().code).toBe('INTERNAL_ERROR');
    });
  });

  // --- POST /v1/stations/:id/evses/:evseId/connectors (EVSE not found + connector insert failure) ---

  describe('POST /v1/stations/:id/evses/:evseId/connectors (edge cases)', () => {
    it('returns 404 when EVSE not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });

    it('returns 500 when connector insert returns empty', async () => {
      setupDbResults(
        [{ id: 'evs_000000000001' }], // evse found
        [], // no duplicate connector
        [], // connector insert returns empty
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/evses/1/connectors`,
        headers: { authorization: 'Bearer ' + token },
        payload: { connectorId: 1, connectorType: 'CCS2', maxPowerKw: 150 },
      });

      expect(response.statusCode).toBe(500);
      expect(response.json().code).toBe('INTERNAL_ERROR');
    });
  });

  // --- DELETE /v1/stations/:id/evses/:evseId/connectors/:connectorId (EVSE not found) ---

  describe('DELETE /v1/stations/:id/evses/:evseId/connectors/:connectorId (EVSE not found)', () => {
    it('returns 404 when EVSE not found for connector delete', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/evses/999/connectors/1`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('EVSE_NOT_FOUND');
    });
  });

  // --- GET /v1/stations/:id/certificates ---

  describe('GET /v1/stations/:id/certificates', () => {
    it.each(['stations:read', 'certificates:read'])(
      'refuses a caller without %s',
      async (right) => {
        missing.add(right);
        try {
          const response = await app.inject({
            method: 'GET',
            url: `/stations/${VALID_STATION_ID}/certificates`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode).toBe(403);
        } finally {
          missing.clear();
        }
      },
    );

    it('returns paginated certificate list', async () => {
      const certRow = {
        id: 'cert-1',
        stationId: VALID_STATION_ID,
        certificateType: 'V2GRootCertificate',
        status: 'active',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // Promise.all: data rows, count rows
      setupDbResults([certRow], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/certificates`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0].certificateType).toBe('V2GRootCertificate');
    });

    it('returns empty list when no certificates', async () => {
      setupDbResults([], [{ count: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/certificates`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('supports status filter query param', async () => {
      setupDbResults([], [{ count: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/stations/${VALID_STATION_ID}/certificates?status=expired`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  // --- POST /v1/stations/:id/certificates/install ---

  describe('POST /v1/stations/:id/certificates/install', () => {
    it('publishes InstallCertificate command and returns success', async () => {
      // db.execute returns station row
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { station_id: 'STATION-001' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/install`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          certificateType: 'V2GRootCertificate',
          certificate: TEST_PEM_CERTIFICATE,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().success).toBe(true);
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpp_commands',
        expect.stringContaining('InstallCertificate'),
      );
    });

    it('returns 404 when station not found', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/install`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          certificateType: 'V2GRootCertificate',
          certificate: TEST_PEM_CERTIFICATE,
        },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  it('sends only the certificate of a pasted text', async () => {
    const { db } = await import('@evtivity/database');
    (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{ station_id: 'CS-001' }]);
    mockPublish.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/certificates/install`,
      headers: { authorization: 'Bearer ' + token },
      payload: {
        certificateType: 'V2GRootCertificate',
        certificate: `Certificate of the test site\n${TEST_PEM_CERTIFICATE.trim()}\n`,
      },
    });
    expect(response.statusCode).toBe(200);
    const [, message] = mockPublish.mock.calls[0] as [string, string];
    expect((JSON.parse(message) as { payload: unknown }).payload).toEqual({
      certificateType: 'V2GRootCertificate',
      certificate: `${TEST_PEM_CERTIFICATE.trim()}\n`,
    });
  });

  it.each([
    ['a private key beside the certificate', TEST_PEM_CERTIFICATE + PRIVATE_KEY],
    ['a private key alone', PRIVATE_KEY],
  ])('refuses %s in Install Certificate, sends and audits nothing', async (_what, certificate) => {
    const { db } = await import('@evtivity/database');
    const execute = db.execute as ReturnType<typeof vi.fn>;
    const insert = db.insert as ReturnType<typeof vi.fn>;
    execute.mockClear();
    insert.mockClear();
    mockPublish.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: `/stations/${VALID_STATION_ID}/certificates/install`,
      headers: { authorization: 'Bearer ' + token },
      payload: { certificateType: 'V2GRootCertificate', certificate },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe('CERTIFICATE_ONLY');
    expect(response.body).not.toContain('MIIB');
    expect(mockPublish).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  // --- Variable monitoring rules: OCPP command messages ---

  describe('Variable monitoring rule commands', () => {
    const ruleRow = {
      id: 7,
      stationId: VALID_STATION_ID,
      monitoringId: 42,
      component: 'EVSE',
      variable: 'Power',
      type: 'UpperThreshold',
      value: '11000',
      severity: 3,
      status: 'pending',
      errorInfo: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    it('sends SetVariableMonitoring as an OCPP 2.1 command and waits for the reply', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({
        commandId: 'c',
        response: { setMonitoringResult: [{ id: 42, status: 'Accepted' }] },
      });
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'STATION-001',
            isOnline: true,
            ocppProtocol: 'ocpp2.1',
          },
        ],
        [ruleRow],
        [{ ...ruleRow, status: 'active' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/monitoring-rules`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          component: 'EVSE',
          variable: 'Power',
          type: 'UpperThreshold',
          value: 11000,
          severity: 3,
        },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().status).toBe('active');
      // The Monitoring Rules table refreshes once, after the station answered:
      // no database read before the command is sent.
      expect(announceMonitoringRulesChange).toHaveBeenCalledTimes(1);
      expect(announceMonitoringRulesChange.mock.invocationCallOrder[0]).toBeGreaterThan(
        sendMock.mock.invocationCallOrder[0] ?? Infinity,
      );
      expect(sendMock).toHaveBeenCalledWith(
        'STATION-001',
        'SetVariableMonitoring',
        {
          setMonitoringData: [
            {
              component: { name: 'EVSE' },
              variable: { name: 'Power' },
              type: 'UpperThreshold',
              value: 11000,
              severity: 3,
            },
          ],
        },
        '2.1',
      );
    });

    it('sends SetVariableMonitoring to an OCPP 2.0.1 station too (device model is 2.x)', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({
        commandId: 'c',
        response: { setMonitoringResult: [{ id: 42, status: 'Accepted' }] },
      });
      setupDbResults(
        [
          {
            id: VALID_STATION_ID,
            stationId: 'STATION-001',
            isOnline: true,
            ocppProtocol: 'ocpp2.0.1',
          },
        ],
        [ruleRow],
        [{ ...ruleRow, status: 'active' }],
      );

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/monitoring-rules`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          component: 'EVSE',
          variable: 'Power',
          type: 'UpperThreshold',
          value: 11000,
          severity: 3,
        },
      });

      expect(response.statusCode).toBe(201);
      expect(sendMock).toHaveBeenCalledWith(
        'STATION-001',
        'SetVariableMonitoring',
        expect.any(Object),
        '2.1',
      );
    });

    it('sends ClearVariableMonitoring for an active rule', async () => {
      const { sendOcppCommandAndWait } = await import('@evtivity/services/ocpp-command');
      const sendMock = vi.mocked(sendOcppCommandAndWait);
      sendMock.mockResolvedValueOnce({
        commandId: 'c',
        response: { clearMonitoringResult: [{ id: 42, status: 'Accepted' }] },
      });
      setupDbResults(
        [{ ...ruleRow, status: 'active' }],
        [{ stationId: 'STATION-001', isOnline: true }],
        [],
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/stations/${VALID_STATION_ID}/monitoring-rules/7`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(204);
      expect(sendMock).toHaveBeenCalledWith(
        'STATION-001',
        'ClearVariableMonitoring',
        { id: [42] },
        '2.1',
      );
    });
  });

  // --- POST /v1/stations/:id/certificates/delete ---

  describe('POST /v1/stations/:id/certificates/delete', () => {
    it('publishes DeleteCertificate command and returns success', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([{ station_id: 'STATION-001' }])
        .mockResolvedValueOnce([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/delete`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          certificateHashData: {
            hashAlgorithm: 'SHA256',
            issuerNameHash: 'abc123',
            issuerKeyHash: 'def456',
            serialNumber: '789',
          },
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().success).toBe(true);
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpp_commands',
        expect.stringContaining('DeleteCertificate'),
      );
    });

    it('names the type of the stored certificate so a 1.6 station gets the right message', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([{ station_id: 'STATION-001' }])
        .mockResolvedValueOnce([{ certificate_type: 'MORootCertificate' }]);
      mockPublish.mockClear();
      await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/delete`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          certificateHashData: {
            hashAlgorithm: 'SHA256',
            issuerNameHash: 'abc123',
            issuerKeyHash: 'def456',
            serialNumber: '789',
          },
        },
      });
      const call = mockPublish.mock.calls.find((c) => c[0] === 'ocpp_commands');
      const message = JSON.parse(String(call?.[1])) as { payload: Record<string, unknown> };
      expect(message.payload['certificateType']).toBe('MORootCertificate');
    });

    it('returns 404 when station not found', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/delete`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          certificateHashData: {
            hashAlgorithm: 'SHA256',
            issuerNameHash: 'abc123',
            issuerKeyHash: 'def456',
            serialNumber: '789',
          },
        },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  // --- POST /v1/stations/:id/certificates/query ---

  describe('POST /v1/stations/:id/certificates/query', () => {
    it('publishes GetInstalledCertificateIds command and returns success', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { station_id: 'STATION-001' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/query`,
        headers: { authorization: 'Bearer ' + token },
        payload: { certificateType: ['V2GRootCertificate'] },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().success).toBe(true);
      expect(mockPublish).toHaveBeenCalledWith(
        'ocpp_commands',
        expect.stringContaining('GetInstalledCertificateIds'),
      );
    });

    it('returns 404 when station not found', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/query`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });

    it('accepts empty body for querying all certificate types', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { station_id: 'STATION-001' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/query`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().success).toBe(true);
    });

    it('asks a 1.6 station about each supported certificate type in its own request', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { station_id: 'STATION-016', ocpp_protocol: 'ocpp1.6' },
      ]);
      mockPublish.mockClear();

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/query`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
      const sent = mockPublish.mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => (JSON.parse(c[1] as string) as { payload: unknown }).payload);
      expect(sent).toEqual([
        { certificateType: ['CSMSRootCertificate'] },
        { certificateType: ['ManufacturerRootCertificate'] },
      ]);
    });

    it('skips certificate types a 1.6 station does not have', async () => {
      const { db } = await import('@evtivity/database');
      (db.execute as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        { station_id: 'STATION-016', ocpp_protocol: 'ocpp1.6' },
      ]);
      mockPublish.mockClear();

      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/certificates/query`,
        headers: { authorization: 'Bearer ' + token },
        payload: { certificateType: ['V2GRootCertificate', 'ManufacturerRootCertificate'] },
      });

      expect(response.statusCode).toBe(200);
      const sent = mockPublish.mock.calls
        .filter((c) => c[0] === 'ocpp_commands')
        .map((c) => (JSON.parse(c[1] as string) as { payload: unknown }).payload);
      expect(sent).toEqual([{ certificateType: ['ManufacturerRootCertificate'] }]);
    });
  });

  // The onboarding service: 1: compare-and-set UPDATE returning the moved
  // station, and when it moved none, 2: does the station exist.
  describe('POST /stations/:id/approve', () => {
    const moved = { stationId: 'STATION-001', isSimulator: false, siteId: null };

    it('approves a pending station', async () => {
      setupDbResults([moved]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/approve`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
    });

    it('returns 409 when station is not pending', async () => {
      setupDbResults([], [{ id: VALID_STATION_ID }]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/approve`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('NOT_PENDING');
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([], []);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/approve`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('STATION_NOT_FOUND');
    });
  });

  describe('POST /stations/:id/reject', () => {
    it('blocks a pending station', async () => {
      setupDbResults([{ stationId: 'STATION-001', isSimulator: false, siteId: null }]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/reject`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
    });

    it('returns 409 when station is not pending', async () => {
      setupDbResults([], [{ id: VALID_STATION_ID }]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/reject`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('NOT_PENDING');
    });
  });

  describe('POST /stations/:id/unblock', () => {
    it('unblocks a blocked station back to pending', async () => {
      setupDbResults([{ stationId: 'STATION-001', isSimulator: false, siteId: null }]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/unblock`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
    });

    it('returns 409 when station is not blocked', async () => {
      setupDbResults([], [{ id: VALID_STATION_ID }]);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/unblock`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('NOT_BLOCKED');
    });

    it('returns 404 when station not found', async () => {
      setupDbResults([], []);
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/unblock`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(404);
    });
  });

  describe('POST /v1/stations/:id/ai-insights/resume', () => {
    it('answers 409 STATION_SITE_SUPPRESSED while the site of the station is suppressed', async () => {
      vi.mocked(resumeStationAiInsights).mockResolvedValueOnce('site_suppressed');
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/ai-insights/resume`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(409);
      expect(response.json<{ code: string }>().code).toBe('STATION_SITE_SUPPRESSED');
    });

    it('resumes a station whose site is in scope', async () => {
      vi.mocked(resumeStationAiInsights).mockResolvedValueOnce({
        suppressedAt: null,
        suppressedUntil: null,
        suppressedBy: null,
        suppressedByName: null,
        reason: null,
      });
      const response = await app.inject({
        method: 'POST',
        url: `/stations/${VALID_STATION_ID}/ai-insights/resume`,
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<Record<string, unknown>>().aiInsightsSuppressedAt).toBeNull();
    });
  });
});
