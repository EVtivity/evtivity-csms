// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const mockWriteAudit = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve()));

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

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      return fn(tx);
    }),
  },
  reports: {},
  reportSchedules: {},
  chargingStations: {},
  drivers: {},
  reportScheduleAuditLog: { _name: 'reportScheduleAuditLog' },
  writeAudit: mockWriteAudit,
  reportStatusEnum: {
    enumValues: ['pending', 'generating', 'completed', 'failed'] as const,
  },
  reportFrequencyEnum: {
    enumValues: ['daily', 'weekly', 'monthly'] as const,
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  notInArray: vi.fn(),
}));

const mockVolumeError = vi.hoisted(() =>
  vi.fn((_type: string, _filters: Record<string, unknown>) => Promise.resolve<string | null>(null)),
);
vi.mock('@evtivity/services/report.service', () => ({
  reportCoversAllSites: vi.fn((type: string) => type === 'invoices' || type === 'invoicePdfs'),
  reportSchedulable: vi.fn((type: string) => type !== 'invoicePdfs'),
  reportVolumeError: mockVolumeError,
  queueReport: vi.fn(() => Promise.resolve('report-123')),
  computeNextRunAtInTz: vi.fn(() => Promise.resolve(new Date('2026-01-02T06:00:00Z'))),
  REPORT_GENERATE_CHANNEL: 'report_generate',
  reportFiltersError: vi.fn((reportType: string, filters: Record<string, unknown>) =>
    reportType === 'nevi' && (filters['quarter'] == null || filters['year'] == null)
      ? 'Filters must include a valid quarter (1-4) and year'
      : null,
  ),
  reportRequiredPermissions: vi.fn((type: string, filters: Record<string, unknown> = {}) =>
    type === 'revenue'
      ? ['payments:read']
      : type === 'driverActivity' || filters['driverId'] != null
        ? ['drivers:read']
        : [],
  ),
  listReportTypes: vi.fn(() => [
    { type: 'nevi', formats: ['xlsx'], generateFromUi: false, schedulable: true, filters: [] },
    {
      type: 'revenue',
      formats: ['csv', 'pdf', 'xlsx'],
      generateFromUi: true,
      schedulable: true,
      filters: ['siteId', 'stationId'],
    },
    {
      type: 'invoices',
      formats: ['csv', 'xlsx'],
      generateFromUi: true,
      schedulable: true,
      filters: ['periodBasis', 'status', 'recipientType', 'paymentMethod'],
    },
  ]),
  REPORT_TYPES: [
    'nevi',
    'revenue',
    'energy',
    'sessions',
    'utilization',
    'stationHealth',
    'sustainability',
    'driverActivity',
    'invoices',
    'invoicePdfs',
  ],
}));

const mockReportFiltersForPeriod = vi.hoisted(() =>
  vi.fn((period: string, filters: Record<string, unknown>, _anchor: Date) =>
    Promise.resolve(
      period === 'custom' ? filters : { ...filters, dateFrom: '2026-10-01', dateTo: '2026-10-31' },
    ),
  ),
);
vi.mock('@evtivity/services/report-period', async () => {
  const actual = await vi.importActual<typeof import('@evtivity/services/report-period')>(
    '@evtivity/services/report-period',
  );
  return {
    reportPeriodError: actual.reportPeriodError,
    reportFiltersForPeriod: mockReportFiltersForPeriod,
  };
});

const mockPublish = vi.hoisted(() => vi.fn());
// The permissions beyond reports:* the caller holds (every one by default).
const mockHasPermission = vi.hoisted(() =>
  vi.fn((_request: unknown, _permission: string) => Promise.resolve(true)),
);
// Whether the caller's role ceiling reaches the report type (every type by default).
const mockMayUseReportType = vi.hoisted(() =>
  vi.fn((_request: unknown, _reportType: string) => Promise.resolve(true)),
);
vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: mockPublish }),
}));

// Echoes the permission a route requires in a header, so a test can check it.
vi.mock('../middleware/rbac.js', () => ({
  authorize:
    (permission: string) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: {
        header: (name: string, value: string) => void;
        status: (n: number) => { send: (body: unknown) => Promise<void> };
      },
    ) => {
      reply.header('x-required-permission', permission);
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
  requestHasPermission: mockHasPermission,
  requestMayUseReportType: mockMayUseReportType,
  requestReachesStationData: () => Promise.resolve(true),
}));

// The generate/schedule routes call getUserSiteIds() to validate that
// filters.siteId is in the operator's allowed sites. Stub it to null
// (full access) so tests that don't pass filters.siteId proceed normally.
vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
}));

import { registerAuth } from '../plugins/auth.js';
import { reportRoutes } from '../routes/reports.js';
import { queueReport, computeNextRunAtInTz } from '@evtivity/services/report.service';
import { db } from '@evtivity/database';
import { getUserSiteIds } from '../lib/site-access.js';

function insertedValues(): Record<string, unknown> {
  const chain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
    values: ReturnType<typeof vi.fn>;
  };
  return chain.values.mock.calls[0]?.[0] as Record<string, unknown>;
}

function updateSet(): Record<string, unknown> {
  const chain = vi.mocked(db.update).mock.results.at(-1)?.value as {
    set: ReturnType<typeof vi.fn>;
  };
  return chain.set.mock.calls[0]?.[0] as Record<string, unknown>;
}

const VALID_REPORT_ID = 'rpt_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  reportRoutes(app);
  await app.ready();
  return app;
}

describe('Report routes', () => {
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
    setupDbResults();
    mockWriteAudit.mockClear();
  });

  it('GET /v1/reports returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/reports' });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/reports returns paginated reports list', async () => {
    setupDbResults(
      [
        {
          id: 'r1',
          name: 'Revenue Q1',
          reportType: 'revenue',
          status: 'completed',
          format: 'csv',
          fileName: null,
          fileSize: null,
          error: null,
          siteScope: null,
          createdAt: '2024-01-01T00:00:00.000Z',
          completedAt: null,
        },
      ],
      [{ count: 1 }],
    );
    const response = await app.inject({
      method: 'GET',
      url: '/reports',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.data).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  it('accepts every sort key in both directions', async () => {
    for (const sort of ['name', 'reportType', 'format', 'status', 'fileSize', 'createdAt']) {
      for (const order of ['asc', 'desc']) {
        setupDbResults([], [{ count: 0 }]);
        const response = await app.inject({
          method: 'GET',
          url: `/reports?sort=${sort}&order=${order}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, `${sort} ${order}`).toBe(200);
      }
    }
  });

  it('refuses a sort key it does not offer and an unknown order', async () => {
    for (const query of ['sort=id', 'sort=reports.name', 'sort=name&order=up']) {
      const response = await app.inject({
        method: 'GET',
        url: `/reports?${query}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode, query).toBe(400);
    }
  });

  it('GET /v1/reports/types returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/reports/types' });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/reports/types lists the report types with formats and generateFromUi', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/reports/types',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-required-permission']).toBe('reports:read');
    expect(JSON.parse(response.body)).toEqual([
      { type: 'nevi', formats: ['xlsx'], generateFromUi: false, schedulable: true, filters: [] },
      {
        type: 'revenue',
        formats: ['csv', 'pdf', 'xlsx'],
        generateFromUi: true,
        schedulable: true,
        filters: ['siteId', 'stationId'],
      },
      {
        type: 'invoices',
        formats: ['csv', 'xlsx'],
        generateFromUi: true,
        schedulable: true,
        filters: ['periodBasis', 'status', 'recipientType', 'paymentMethod'],
      },
    ]);
  });

  it('GET /v1/reports/:id returns 404 when report not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('REPORT_NOT_FOUND');
  });

  it('GET /v1/reports/:id returns report metadata when found', async () => {
    setupDbResults([
      {
        id: VALID_REPORT_ID,
        name: 'Revenue Q1',
        reportType: 'revenue',
        status: 'completed',
        format: 'csv',
        fileName: null,
        fileSize: null,
        error: null,
        siteScope: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        completedAt: null,
        filters: null,
        generatedById: null,
      },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.id).toBe(VALID_REPORT_ID);
    expect(body.name).toBe('Revenue Q1');
  });

  it('GET /v1/reports/:id/download returns 404 when file not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('REPORT_NOT_FOUND');
  });

  it('GET /v1/reports/:id/download returns file data with correct content-type', async () => {
    setupDbResults([
      {
        fileData: Buffer.from('test data'),
        fileName: 'report.csv',
        format: 'csv',
      },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/csv');
    expect(response.headers['content-disposition']).toContain('report.csv');
  });

  it('GET /v1/reports/:id/download serves a ZIP report as application/zip', async () => {
    setupDbResults([{ fileData: Buffer.from('PK'), fileName: 'invoice-pdfs.zip', format: 'zip' }]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['content-disposition']).toContain('invoice-pdfs.zip');
  });

  it('GET /v1/reports/:id/download records one downloaded row per request', async () => {
    setupDbResults([
      {
        fileData: Buffer.from('test data'),
        fileName: 'report.csv',
        format: 'csv',
        name: 'Revenue Q1',
        reportType: 'revenue',
        siteScope: ['sit_1'],
        filters: {},
        includesDriverData: true,
        includesMoney: true,
      },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[0]).toEqual({
      table: { _name: 'reportScheduleAuditLog' },
      idColumn: 'report_schedule_id',
    });
    expect(mockWriteAudit.mock.calls[0]?.[1]).toEqual({
      entityId: null,
      entityIdSnapshot: `report:${VALID_REPORT_ID}`,
      action: 'report_downloaded',
      actor: 'operator',
      actorUserId: VALID_USER_ID,
      actorDriverId: null,
      actorApiKeyId: null,
      actorLabel: null,
      after: {
        reportId: VALID_REPORT_ID,
        name: 'Revenue Q1',
        reportType: 'revenue',
        format: 'csv',
        fileName: 'report.csv',
        auditReport: { type: 'revenue', driverData: true, money: true },
        auditSiteIds: ['sit_1'],
      },
      notes: VALID_REPORT_ID,
    });
  });

  it('GET /v1/reports/:id/download writes no row when the file is missing', async () => {
    setupDbResults([]);
    await app.inject({
      method: 'GET',
      url: `/reports/${VALID_REPORT_ID}/download`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  describe('report type permissions', () => {
    afterEach(() => {
      mockHasPermission.mockImplementation(() => Promise.resolve(true));
      mockMayUseReportType.mockImplementation(() => Promise.resolve(true));
    });

    it('leaves out and refuses a type the caller role ceiling excludes', async () => {
      mockMayUseReportType.mockImplementation((_request, reportType) =>
        Promise.resolve(reportType !== 'energy'),
      );
      const types = await app.inject({
        method: 'GET',
        url: '/reports/types',
        headers: { authorization: `Bearer ${token}` },
      });
      const listed = types.json<Array<{ type: string }>>().map((t) => t.type);
      expect(listed).not.toContain('energy');
      expect(listed).toContain('revenue');
      vi.mocked(queueReport).mockClear();
      const res = await app.inject({
        method: 'POST',
        url: '/reports/generate',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'R', reportType: 'energy', format: 'csv' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      expect(queueReport).not.toHaveBeenCalled();
    });

    it('refuses a revenue report without payments:read and a driver activity report without drivers:read', async () => {
      mockHasPermission.mockImplementation((_request, permission) =>
        Promise.resolve(permission !== 'payments:read' && permission !== 'drivers:read'),
      );
      for (const reportType of ['revenue', 'driverActivity']) {
        const res = await app.inject({
          method: 'POST',
          url: '/reports/generate',
          headers: { authorization: `Bearer ${token}` },
          payload: { name: 'R', reportType, format: 'csv' },
        });
        expect(res.statusCode, reportType).toBe(403);
        expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      }
      const energy = await app.inject({
        method: 'POST',
        url: '/reports/generate',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'R', reportType: 'energy', format: 'csv' },
      });
      expect(energy.statusCode).toBe(200);
    });

    it('refuses a driver filter without drivers:read on generate and schedule create', async () => {
      mockHasPermission.mockImplementation((_request, permission) =>
        Promise.resolve(permission !== 'drivers:read'),
      );
      vi.mocked(queueReport).mockClear();
      const payload = { name: 'R', reportType: 'sessions', format: 'csv', frequency: 'daily' };
      for (const url of ['/reports/generate', '/report-schedules']) {
        const res = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: `Bearer ${token}` },
          payload: { ...payload, filters: { driverId: 'drv_1' } },
        });
        expect(res.statusCode, url).toBe(403);
        expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
      }
      expect(queueReport).not.toHaveBeenCalled();
    });

    it('lists only the report types the caller may produce', async () => {
      mockHasPermission.mockImplementation((_request, permission) =>
        Promise.resolve(permission !== 'payments:read'),
      );
      const res = await app.inject({
        method: 'GET',
        url: '/reports/types',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.json<Array<{ type: string }>>().map((t) => t.type)).toEqual(['nevi', 'invoices']);
    });

    it('leaves the finance types out for a site-restricted caller and refuses them with 403', async () => {
      const { getUserSiteIds } = await import('../lib/site-access.js');
      vi.mocked(getUserSiteIds).mockResolvedValue(['site_1']);
      try {
        const types = await app.inject({
          method: 'GET',
          url: '/reports/types',
          headers: { authorization: `Bearer ${token}` },
        });
        expect(types.json<Array<{ type: string }>>().map((t) => t.type)).toEqual([
          'nevi',
          'revenue',
        ]);
        vi.mocked(queueReport).mockClear();
        const res = await app.inject({
          method: 'POST',
          url: '/reports/generate',
          headers: { authorization: `Bearer ${token}` },
          payload: { name: 'R', reportType: 'invoices', format: 'csv' },
        });
        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ code: 'INSUFFICIENT_PERMISSIONS' });
        expect(queueReport).not.toHaveBeenCalled();
      } finally {
        vi.mocked(getUserSiteIds).mockResolvedValue(null);
      }
    });

    it('refuses an invoice PDF ZIP the filters make too large, with the resolved filters', async () => {
      mockVolumeError.mockResolvedValueOnce('The invoice PDF report holds at most 2000 invoices');
      vi.mocked(queueReport).mockClear();
      const res = await app.inject({
        method: 'POST',
        url: '/reports/generate',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'PDFs',
          reportType: 'invoicePdfs',
          format: 'zip',
          reportPeriod: 'previousMonth',
        },
      });
      expect(res.statusCode).toBe(400);
      // The message reaches the caller through the app error handler (integration 219).
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(mockVolumeError).toHaveBeenCalledWith('invoicePdfs', {
        dateFrom: '2026-10-01',
        dateTo: '2026-10-31',
      });
      expect(queueReport).not.toHaveBeenCalled();
    });

    it('refuses to schedule the invoice PDF ZIP, on create and on a change of type', async () => {
      const create = await app.inject({
        method: 'POST',
        url: '/report-schedules',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'PDFs', reportType: 'invoicePdfs', format: 'zip', frequency: 'monthly' },
      });
      expect(create.statusCode).toBe(400);
      expect(create.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      setupDbResults([{ id: 1, reportType: 'revenue', filters: null, reportPeriod: 'custom' }]);
      const patch = await app.inject({
        method: 'PATCH',
        url: '/report-schedules/1',
        headers: { authorization: `Bearer ${token}` },
        payload: { reportType: 'invoicePdfs' },
      });
      expect(patch.statusCode).toBe(400);
      expect(patch.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('refuses a report for a user with no site (its scope would be empty)', async () => {
      const { getUserSiteIds } = await import('../lib/site-access.js');
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([]);
      const res = await app.inject({
        method: 'POST',
        url: '/reports/generate',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'R', reportType: 'energy', format: 'csv' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'SITE_NOT_FOUND' });
    });
  });

  it('POST /v1/reports/generate returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      payload: { name: 'Test Report', reportType: 'revenue', format: 'csv' },
    });
    expect(response.statusCode).toBe(401);
  });

  it('POST /v1/reports/generate creates report and returns id', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Test Report', reportType: 'revenue', format: 'csv' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.id).toBe('report-123');
    expect(body.status).toBe('pending');
  });

  it('POST /v1/reports/generate records the generated report with its filters', async () => {
    const filters = {
      dateFrom: '2026-01-01',
      dateTo: '2026-03-31',
      siteId: 'sit_1',
      stationId: 'sta_1',
    };
    setupDbResults([{ siteId: 'sit_1' }]);
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Q1 Revenue', reportType: 'revenue', format: 'xlsx', filters },
    });
    expect(response.statusCode).toBe(200);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[0]).toEqual({
      table: { _name: 'reportScheduleAuditLog' },
      idColumn: 'report_schedule_id',
    });
    const row = mockWriteAudit.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(row).toMatchObject({
      entityId: null,
      entityIdSnapshot: 'report:report-123',
      action: 'report_generated',
      actor: 'operator',
      actorUserId: VALID_USER_ID,
      after: {
        reportId: 'report-123',
        name: 'Q1 Revenue',
        reportType: 'revenue',
        format: 'xlsx',
        filters,
        siteScope: null,
        scheduleId: null,
      },
      notes: 'report-123',
    });
    expect(row['before']).toBeUndefined();
  });

  it('POST /v1/reports/generate writes no row when a filter is refused', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'NEVI', reportType: 'nevi', format: 'xlsx' },
    });
    expect(response.statusCode).toBe(400);
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });

  it('POST /v1/reports/generate announces the report to the worker instead of generating it', async () => {
    vi.mocked(queueReport).mockClear();
    mockPublish.mockResolvedValue(undefined);
    await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Test Report', reportType: 'revenue', format: 'csv' },
    });

    const dispatch = vi.mocked(queueReport).mock.calls[0]?.[1];
    expect(dispatch).toBeTypeOf('function');
    await dispatch?.('rpt_9');
    expect(mockPublish).toHaveBeenCalledWith(
      'report_generate',
      JSON.stringify({ reportId: 'rpt_9' }),
    );
  });

  it('POST /v1/reports/generate refuses a NEVI report without quarter and year', async () => {
    vi.mocked(queueReport).mockClear();
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'NEVI', reportType: 'nevi', format: 'xlsx' },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
    expect(queueReport).not.toHaveBeenCalled();
  });

  it('POST /v1/reports/generate resolves a relative period at request time', async () => {
    vi.mocked(queueReport).mockClear();
    mockReportFiltersForPeriod.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Last week',
        reportType: 'energy',
        format: 'csv',
        reportPeriod: 'last7Days',
        filters: { siteId: 'sit_1' },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(mockReportFiltersForPeriod).toHaveBeenCalledWith(
      'last7Days',
      { siteId: 'sit_1' },
      expect.any(Date),
    );
    const resolved = { siteId: 'sit_1', dateFrom: '2026-10-01', dateTo: '2026-10-31' };
    expect(vi.mocked(queueReport).mock.calls[0]?.[0]).toMatchObject({ filters: resolved });
    expect(mockWriteAudit.mock.calls.at(-1)?.[1]).toMatchObject({ after: { filters: resolved } });
  });

  it('POST /v1/reports/generate refuses a period with fixed dates, for NEVI, and an unknown one', async () => {
    for (const payload of [
      {
        reportType: 'energy',
        format: 'csv',
        reportPeriod: 'previousMonth',
        filters: { dateFrom: '2026-01-01' },
      },
      {
        reportType: 'nevi',
        format: 'xlsx',
        reportPeriod: 'previousQuarter',
        filters: { quarter: 1, year: 2026 },
      },
      { reportType: 'energy', format: 'csv', reportPeriod: 'lastFortnight' },
    ]) {
      vi.mocked(queueReport).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/reports/generate',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'R', ...payload },
      });
      expect(response.statusCode).toBe(400);
      expect(queueReport).not.toHaveBeenCalled();
    }
  });

  it('POST /v1/reports/generate queues a NEVI report with quarter and year', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/reports/generate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'NEVI',
        reportType: 'nevi',
        format: 'xlsx',
        filters: { quarter: 2, year: 2026 },
      },
    });
    expect(response.statusCode).toBe(200);
  });

  it('DELETE /v1/reports/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/reports/${VALID_REPORT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('REPORT_NOT_FOUND');
  });

  it('DELETE /v1/reports/:id deletes report when found', async () => {
    setupDbResults([{ id: VALID_REPORT_ID, name: 'Revenue', reportType: 'revenue' }]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/reports/${VALID_REPORT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[0]).toEqual({
      table: { _name: 'reportScheduleAuditLog' },
      idColumn: 'report_schedule_id',
    });
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: null,
      entityIdSnapshot: `report:${VALID_REPORT_ID}`,
      action: 'report_deleted',
      actor: 'operator',
      actorUserId: VALID_USER_ID,
      before: { id: VALID_REPORT_ID, name: 'Revenue' },
      notes: VALID_REPORT_ID,
    });
  });

  it('DELETE /v1/reports/:id writes no audit row when not found', async () => {
    setupDbResults([]);
    await app.inject({
      method: 'DELETE',
      url: `/reports/${VALID_REPORT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(mockWriteAudit).not.toHaveBeenCalled();
  });
});

const scheduleRow = {
  id: 7,
  name: 'Monthly Energy',
  reportType: 'energy',
  format: 'csv',
  frequency: 'monthly',
  dayOfWeek: 2,
  dayOfMonth: 10,
  filters: { siteId: 'sit_1', dateFrom: '2026-01-01', dateTo: '2026-01-31' },
  reportPeriod: 'custom',
  recipientEmails: [],
  isEnabled: true,
  siteScope: null,
  nextRunAt: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
};

describe('Report schedule routes', () => {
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
    setupDbResults();
    mockWriteAudit.mockClear();
  });

  it('GET /v1/report-schedules returns schedule list', async () => {
    setupDbResults([
      {
        id: 's1',
        name: 'Weekly Revenue',
        reportType: 'revenue',
        format: 'csv',
        frequency: 'weekly',
        dayOfWeek: null,
        dayOfMonth: null,
        filters: null,
        reportPeriod: 'custom',
        recipientEmails: [],
        isEnabled: true,
        siteScope: null,
        nextRunAt: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.data).toHaveLength(1);
  });

  it('POST /v1/report-schedules creates schedule', async () => {
    setupDbResults([
      {
        id: 's1',
        name: 'Weekly Revenue',
        reportType: 'revenue',
        format: 'csv',
        frequency: 'weekly',
        dayOfWeek: null,
        dayOfMonth: null,
        filters: null,
        reportPeriod: 'custom',
        recipientEmails: [],
        isEnabled: true,
        siteScope: null,
        nextRunAt: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Weekly Revenue',
        reportType: 'revenue',
        format: 'csv',
        frequency: 'weekly',
      },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.name).toBe('Weekly Revenue');
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: 's1',
      entityIdSnapshot: 's1',
      action: 'created',
      after: { id: 's1', name: 'Weekly Revenue' },
    });
  });

  it('PATCH /v1/report-schedules/:id audits the changed fields only', async () => {
    const existing = {
      id: '7',
      name: 'Weekly Revenue',
      reportType: 'revenue',
      format: 'csv',
      frequency: 'weekly',
      dayOfWeek: null,
      dayOfMonth: null,
      filters: null,
      reportPeriod: 'custom',
      recipientEmails: [],
      isEnabled: true,
      siteScope: null,
      nextRunAt: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    setupDbResults(
      [existing],
      [{ ...existing, name: 'Renamed', updatedAt: '2024-01-02T00:00:00.000Z' }],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/report-schedules/7`,
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Renamed', isEnabled: true },
    });
    expect(response.statusCode).toBe(200);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: '7',
      action: 'updated',
      before: { name: 'Weekly Revenue' },
      after: { name: 'Renamed' },
    });
    const call = mockWriteAudit.mock.calls[0]?.[1] as {
      before: Record<string, unknown>;
    };
    expect(Object.keys(call.before)).toEqual(['name', 'auditReport']);
  });

  it('POST /v1/report-schedules refuses a NEVI schedule without quarter and year', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'NEVI', reportType: 'nevi', format: 'xlsx', frequency: 'monthly' },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
  });

  it('PATCH /v1/report-schedules/:id refuses switching to NEVI without quarter and year', async () => {
    setupDbResults([{ id: 1, reportType: 'revenue', filters: null }]);
    const response = await app.inject({
      method: 'PATCH',
      url: `/report-schedules/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { reportType: 'nevi' },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).code).toBe('VALIDATION_ERROR');
  });

  it('POST /v1/report-schedules stores custom without a period and the period sent', async () => {
    setupDbResults([scheduleRow]);
    await app.inject({
      method: 'POST',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'A', reportType: 'energy', format: 'csv', frequency: 'monthly' },
    });
    expect(insertedValues()).toMatchObject({ reportPeriod: 'custom' });
    setupDbResults([scheduleRow]);
    const response = await app.inject({
      method: 'POST',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'B',
        reportType: 'energy',
        format: 'csv',
        frequency: 'monthly',
        reportPeriod: 'previousMonth',
        filters: { siteId: 'sit_1' },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(insertedValues()).toMatchObject({
      reportPeriod: 'previousMonth',
      filters: { siteId: 'sit_1' },
    });
  });

  it('POST /v1/report-schedules refuses fixed dates with a relative period and an unknown period', async () => {
    for (const extra of [
      { reportPeriod: 'previousMonth', filters: { dateFrom: '2026-01-01' } },
      { reportPeriod: 'lastFortnight' },
    ]) {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/report-schedules',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'A', reportType: 'energy', format: 'csv', frequency: 'monthly', ...extra },
      });
      expect(response.statusCode).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    }
  });

  it('PATCH to a relative period drops the stored dates and keeps the other filters', async () => {
    setupDbResults([scheduleRow], [{ ...scheduleRow, reportPeriod: 'previousMonth' }]);
    const response = await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { reportPeriod: 'previousMonth' },
    });
    expect(response.statusCode).toBe(200);
    expect(updateSet()).toMatchObject({
      reportPeriod: 'previousMonth',
      filters: { siteId: 'sit_1' },
    });
  });

  it('PATCH refuses a relative period on a NEVI schedule', async () => {
    setupDbResults([{ ...scheduleRow, reportType: 'nevi', filters: { quarter: 1, year: 2026 } }]);
    const response = await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { reportPeriod: 'previousQuarter' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('PATCH recomputes the next run when a paused schedule is enabled again, and only then', async () => {
    vi.mocked(computeNextRunAtInTz).mockClear();
    setupDbResults([{ ...scheduleRow, isEnabled: false }], [scheduleRow]);
    await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { isEnabled: true },
    });
    expect(computeNextRunAtInTz).toHaveBeenCalledWith('monthly', 2, 10, {});
    expect(updateSet()['nextRunAt']).toEqual(new Date('2026-01-02T06:00:00Z'));
    vi.mocked(computeNextRunAtInTz).mockClear();
    setupDbResults([scheduleRow], [{ ...scheduleRow, isEnabled: false }]);
    await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { isEnabled: false },
    });
    expect(computeNextRunAtInTz).not.toHaveBeenCalled();
    expect(updateSet()).not.toHaveProperty('nextRunAt');
  });

  it.each([29, 31, 0])('PATCH refuses day %i of the month', async (dayOfMonth) => {
    setupDbResults([scheduleRow], [scheduleRow]);
    const res = await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { dayOfMonth },
    });
    expect(res.statusCode).toBe(400);
  });

  it('PATCH enables an older schedule with day 31 again', async () => {
    vi.mocked(computeNextRunAtInTz).mockClear();
    const older = { ...scheduleRow, dayOfMonth: 31, isEnabled: false };
    setupDbResults([older], [{ ...older, isEnabled: true }]);
    const res = await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { isEnabled: true },
    });
    expect(res.statusCode).toBe(200);
    expect(computeNextRunAtInTz).toHaveBeenCalledWith('monthly', 2, 31, {});
  });

  it('PATCH recomputes the next run with the stored frequency and days', async () => {
    vi.mocked(computeNextRunAtInTz).mockClear();
    // It ran this month already: a later day must not bring a second run of the month.
    const lastRunAt = new Date('2026-01-10T06:00:00Z');
    setupDbResults([{ ...scheduleRow, lastRunAt }], [scheduleRow]);
    await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { dayOfMonth: 15 },
    });
    expect(computeNextRunAtInTz).toHaveBeenLastCalledWith('monthly', 2, 15, { lastRunAt });
    setupDbResults([scheduleRow], [scheduleRow]);
    await app.inject({
      method: 'PATCH',
      url: '/report-schedules/7',
      headers: { authorization: `Bearer ${token}` },
      payload: { frequency: 'weekly' },
    });
    expect(computeNextRunAtInTz).toHaveBeenLastCalledWith('weekly', 2, 10, {});
  });

  it('GET /v1/report-schedules returns the report period', async () => {
    setupDbResults([{ ...scheduleRow, reportPeriod: 'previousWeek' }]);
    const response = await app.inject({
      method: 'GET',
      url: '/report-schedules',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(JSON.parse(response.body).data[0].reportPeriod).toBe('previousWeek');
  });

  it('POST /v1/report-schedules/:id/run-now resolves the period at the request time', async () => {
    mockReportFiltersForPeriod.mockClear();
    vi.mocked(queueReport).mockClear();
    setupDbResults([
      { ...scheduleRow, reportPeriod: 'previousMonth', filters: { siteId: 'sit_1' } },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/report-schedules/7/run-now',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(mockReportFiltersForPeriod).toHaveBeenCalledWith(
      'previousMonth',
      { siteId: 'sit_1' },
      expect.any(Date),
    );
    expect(vi.mocked(queueReport).mock.calls[0]?.[0]).toMatchObject({
      filters: { siteId: 'sit_1', dateFrom: '2026-10-01', dateTo: '2026-10-31' },
    });
    // This schedule has no recipients, so the worker is told no email.
    mockPublish.mockClear();
    await vi.mocked(queueReport).mock.calls[0]?.[1]('rpt_1');
    expect(mockPublish).toHaveBeenCalledWith(
      'report_generate',
      JSON.stringify({ reportId: 'rpt_1' }),
    );
  });

  it('PATCH /v1/report-schedules/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'PATCH',
      url: `/report-schedules/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Updated' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SCHEDULE_NOT_FOUND');
  });

  it('DELETE /v1/report-schedules/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/report-schedules/1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SCHEDULE_NOT_FOUND');
  });

  it('DELETE /v1/report-schedules/:id deletes schedule when found', async () => {
    setupDbResults([{ id: 1, name: 'Weekly Revenue' }]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/report-schedules/1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: null,
      entityIdSnapshot: '1',
      action: 'deleted',
      before: { id: 1, name: 'Weekly Revenue' },
    });
  });

  it('POST /v1/report-schedules/:id/run-now records the generated report under the schedule', async () => {
    setupDbResults([
      {
        id: 7,
        name: 'Weekly Energy',
        reportType: 'energy',
        format: 'csv',
        filters: { dateFrom: '2026-01-01' },
        reportPeriod: 'custom',
        siteScope: null,
      },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: `/report-schedules/7/run-now`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(mockWriteAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteAudit.mock.calls[0]?.[1]).toMatchObject({
      entityId: '7',
      entityIdSnapshot: 'report:report-123',
      action: 'report_generated',
      actor: 'operator',
      after: {
        reportId: 'report-123',
        name: 'Weekly Energy',
        reportType: 'energy',
        filters: { dateFrom: '2026-01-01' },
        scheduleId: 7,
      },
    });
  });

  describe('a schedule for one driver, for a person without drivers:read', () => {
    const FILTERS = { siteId: 'sit_1', driverId: 'drv_secret' };
    const SCHEDULE = {
      id: 7,
      name: 'Weekly',
      reportType: 'sessions',
      format: 'csv',
      frequency: 'weekly',
      dayOfWeek: 1,
      dayOfMonth: null,
      filters: FILTERS,
      reportPeriod: 'previousWeek',
      recipientEmails: [],
      isEnabled: true,
      siteScope: null,
      nextRunAt: '2024-01-08T06:00:00.000Z',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const mayRead = (drivers: boolean): void => {
      mockHasPermission.mockImplementation((_request, permission) =>
        Promise.resolve(drivers || permission !== 'drivers:read'),
      );
    };
    const call = (method: 'GET' | 'PATCH', url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(payload != null ? { payload } : {}),
      });
    afterEach(() => {
      mayRead(true);
    });

    it('is listed with its next run, and says only that there is a driver', async () => {
      mayRead(false);
      const plain = { ...SCHEDULE, id: 8, filters: { siteId: 'sit_1' } };
      setupDbResults([SCHEDULE, plain]);
      const hidden = await call('GET', '/report-schedules');
      expect(hidden.body).not.toContain('drv_secret');
      expect(hidden.json().data).toMatchObject([
        { filters: { siteId: 'sit_1' }, filteredByDriver: true, nextRunAt: SCHEDULE.nextRunAt },
        { filters: { siteId: 'sit_1' }, filteredByDriver: false },
      ]);
      mayRead(true);
      setupDbResults([SCHEDULE]);
      const shown = await call('GET', '/report-schedules');
      expect(shown.json().data).toMatchObject([{ filters: FILTERS, filteredByDriver: true }]);
    });

    it('keeps its driver: every change is refused, also one that sends filters without it', async () => {
      mayRead(false);
      for (const body of [
        { name: 'Mine' },
        { filters: { siteId: 'sit_1' } },
        { filters: {} },
        { reportType: 'energy', filters: {} },
      ]) {
        setupDbResults([SCHEDULE], [SCHEDULE]);
        const res = await call('PATCH', '/report-schedules/7', body);
        expect(res.statusCode, JSON.stringify(body)).toBe(403);
        expect(res.json().code).toBe('INSUFFICIENT_PERMISSIONS');
        expect(res.body).not.toContain('drv_secret');
      }
      // Who may read drivers takes the driver out.
      mayRead(true);
      setupDbResults([SCHEDULE], [{ ...SCHEDULE, filters: {} }]);
      const res = await call('PATCH', '/report-schedules/7', { filters: {} });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ filters: {}, filteredByDriver: false });
    });
  });

  describe('what each History row says about who may read it', () => {
    const SCHEDULE = {
      id: 7,
      name: 'Weekly',
      reportType: 'sessions',
      format: 'csv',
      frequency: 'weekly',
      dayOfWeek: 1,
      dayOfMonth: null,
      filters: { driverId: 'drv_1' },
      reportPeriod: 'custom',
      recipientEmails: [],
      isEnabled: true,
      siteScope: ['sit_1', 'sit_2'],
      nextRunAt: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const OF_SCHEDULE = {
      auditSiteIds: ['sit_1', 'sit_2'],
      auditReport: { type: 'sessions', driverData: true, money: false },
    };
    const send = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const res = await app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
        ...(payload != null ? { payload } : {}),
      });
      expect(res.statusCode, res.body).toBe(200);
      return mockWriteAudit.mock.calls.at(-1)?.[1] as { before?: object; after?: object };
    };

    afterEach(() => {
      vi.mocked(getUserSiteIds).mockResolvedValue(null);
      mockHasPermission.mockImplementation(() => Promise.resolve(true));
    });

    it('stamps a created, changed and deleted schedule', async () => {
      setupDbResults([{ id: 'drv_1' }], [SCHEDULE]);
      const { name, reportType, format, frequency, filters } = SCHEDULE;
      const created = await send('POST', '/report-schedules', {
        name,
        reportType,
        format,
        frequency,
        filters,
      });
      expect(created.after).toMatchObject(OF_SCHEDULE);

      setupDbResults([SCHEDULE], [{ ...SCHEDULE, reportType: 'energy', filters: {} }]);
      const changed = await send('PATCH', '/report-schedules/7', {
        reportType: 'energy',
        filters: {},
      });
      // Each view says what it was then, so a move to another type opens nothing of before.
      expect(changed.before).toMatchObject(OF_SCHEDULE);
      expect(changed.after).toMatchObject({
        auditSiteIds: ['sit_1', 'sit_2'],
        auditReport: { type: 'energy', driverData: false, money: false },
      });

      setupDbResults([SCHEDULE]);
      expect((await send('DELETE', '/report-schedules/7')).before).toMatchObject(OF_SCHEDULE);
    });

    it('stamps a generated, a run now and a deleted report with the columns it holds', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValue(['sit_1']);
      mockHasPermission.mockImplementation((_request, permission) =>
        Promise.resolve(permission !== 'payments:read'),
      );
      const holds = { auditReport: { type: 'sessions', driverData: true, money: false } };
      const generated = await send('POST', '/reports/generate', {
        name: 'Mine',
        reportType: 'sessions',
        format: 'csv',
      });
      expect(generated.after).toMatchObject({ ...holds, auditSiteIds: ['sit_1'] });

      setupDbResults([{ ...SCHEDULE, filters: {} }]);
      const run = await send('POST', '/report-schedules/7/run-now');
      expect(run.after).toMatchObject({ ...holds, auditSiteIds: ['sit_1'] });

      setupDbResults([
        {
          id: VALID_REPORT_ID,
          name: 'Mine',
          reportType: 'sessions',
          siteScope: ['sit_1'],
          filters: {},
          includesDriverData: false,
          includesMoney: true,
        },
      ]);
      const deleted = await send('DELETE', `/reports/${VALID_REPORT_ID}`);
      expect(deleted.before).toEqual({
        id: VALID_REPORT_ID,
        name: 'Mine',
        reportType: 'sessions',
        siteScope: ['sit_1'],
        auditSiteIds: ['sit_1'],
        auditReport: { type: 'sessions', driverData: false, money: true },
      });
    });
  });

  it('POST /v1/report-schedules/:id/run-now returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'POST',
      url: `/report-schedules/1/run-now`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('SCHEDULE_NOT_FOUND');
  });
});
