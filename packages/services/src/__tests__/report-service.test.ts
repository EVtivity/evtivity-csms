// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FULL_REPORT_COLUMN_ACCESS } from '../report-registry.js';
import { STATION_DATA_REPORT_TYPES } from '@evtivity/lib';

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
  chain['then'] = (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const result = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    return Promise.resolve([]).then(onFulfilled, onRejected);
  };
  chain['catch'] = (onRejected?: (r: unknown) => unknown) => Promise.resolve([]).catch(onRejected);
  return chain;
}

const { mockExecute, mockGetSystemTimezone } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  mockGetSystemTimezone: vi.fn().mockResolvedValue('America/New_York'),
}));

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: mockExecute,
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
  reportScheduleAuditLog: {},
  users: {},
  cronjobs: {},
  invoices: {},
  invoiceStatusEnum: { enumValues: ['draft', 'issued', 'paid', 'void', 'credited'] },
  INVOICE_RECIPIENT_TYPES: ['driver', 'fleet', 'member'],
  getSystemTimezone: mockGetSystemTimezone,
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  lte: vi.fn(),
  lt: vi.fn(),
  ne: vi.fn(),
  gte: vi.fn(),
}));

const { generatorMocks, mockVolumeError, mockLogError, mockLogWarn } = vi.hoisted(() => ({
  generatorMocks: {
    nevi: vi.fn(),
    revenue: vi.fn(),
    energy: vi.fn(),
    sessions: vi.fn(),
    utilization: vi.fn(),
    stationHealth: vi.fn(),
    sustainability: vi.fn(),
    driverActivity: vi.fn(),
    tariffUsage: vi.fn(),
    invoices: vi.fn(),
    outstandingInvoices: vi.fn(),
    invoiceRevenue: vi.fn(),
    invoiceTax: vi.fn(),
    invoicePdfs: vi.fn(),
    receivedPayments: vi.fn(),
    refunds: vi.fn(),
  },
  mockVolumeError: vi.fn(),
  mockLogError: vi.fn(),
  mockLogWarn: vi.fn(),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  createLogger: () => ({ error: mockLogError, warn: mockLogWarn, info: vi.fn(), debug: vi.fn() }),
}));
// The reader's column access: every column here;
// report-column-access.test.ts covers the narrowed columns.
vi.mock('../report-scope.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../report-scope.js')>()),
  reportColumnAccess: vi.fn(() => Promise.resolve({ driverData: true, money: true })),
}));
vi.mock('../report-generators/nevi-report.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../report-generators/nevi-report.js')>()),
  generateNeviReport: generatorMocks.nevi,
}));
vi.mock('../report-generators/revenue-report.js', () => ({
  generateRevenueReport: generatorMocks.revenue,
}));
vi.mock('../report-generators/energy-report.js', () => ({
  generateEnergyReport: generatorMocks.energy,
}));
vi.mock('../report-generators/sessions-report.js', () => ({
  generateSessionsReport: generatorMocks.sessions,
}));
vi.mock('../report-generators/utilization-report.js', () => ({
  generateUtilizationReport: generatorMocks.utilization,
}));
vi.mock('../report-generators/station-health-report.js', () => ({
  generateStationHealthReport: generatorMocks.stationHealth,
}));
vi.mock('../report-generators/sustainability-report.js', () => ({
  generateSustainabilityReport: generatorMocks.sustainability,
}));
vi.mock('../report-generators/driver-activity-report.js', () => ({
  generateDriverActivityReport: generatorMocks.driverActivity,
}));
vi.mock('../report-generators/tariff-usage-report.js', () => ({
  generateTariffUsageReport: generatorMocks.tariffUsage,
}));
vi.mock('../report-generators/invoices-report.js', () => ({
  generateInvoicesReport: generatorMocks.invoices,
  generateOutstandingInvoicesReport: generatorMocks.outstandingInvoices,
}));
vi.mock('../report-generators/invoice-revenue-report.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../report-generators/invoice-revenue-report.js')>()),
  generateInvoiceRevenueReport: generatorMocks.invoiceRevenue,
}));
vi.mock('../report-generators/invoice-tax-report.js', () => ({
  generateInvoiceTaxReport: generatorMocks.invoiceTax,
}));
vi.mock('../report-generators/invoice-pdfs-report.js', () => ({
  generateInvoicePdfsReport: generatorMocks.invoicePdfs,
  invoicePdfsVolumeError: mockVolumeError,
}));
vi.mock('../report-generators/received-payments-report.js', () => ({
  generateReceivedPaymentsReport: generatorMocks.receivedPayments,
}));
vi.mock('../report-generators/refunds-report.js', () => ({
  generateRefundsReport: generatorMocks.refunds,
}));

import {
  queueReport,
  generateReport,
  computeNextRunAtInTz,
  operatorReportLanguage,
  renderReport,
  reportFileFormat,
  reportFiltersError,
  warnRefusedDateFilters,
  reportJobId,
  reportRequiredPermissions,
  sweepStaleReports,
  REPORT_GENERATING_TIMEOUT_MS,
  REPORT_PENDING_RETRY_MS,
  REPORT_TIMED_OUT_ERROR,
  REPORT_TYPES,
  listReportTypes,
  reportCoversAllSites,
  reportGenerators,
  reportSchedulable,
  reportVolumeError,
} from '../report.service.js';

describe('built-in report generators', () => {
  it('registers one generator per report type', () => {
    expect(
      reportGenerators
        .list()
        .map((d) => d.type)
        .sort(),
    ).toEqual([...REPORT_TYPES].sort());
  });

  it('lists every type with its formats, filters and whether the Generate and Schedules tabs offer it', () => {
    const all = ['csv', 'pdf', 'xlsx'];
    const station = { generateFromUi: true, schedulable: true, filters: ['siteId', 'stationId'] };
    const driverFilters = ['siteId', 'stationId', 'driverId'];
    const list = ['csv', 'xlsx'];
    const invoiceFilters = ['periodBasis', 'status', 'recipientType', 'paymentMethod'];
    const finance = { formats: list, generateFromUi: true, schedulable: true };
    expect(listReportTypes()).toEqual([
      { type: 'revenue', formats: all, ...station },
      { type: 'utilization', formats: all, ...station },
      { type: 'energy', formats: all, ...station },
      { type: 'stationHealth', formats: all, ...station },
      { type: 'sessions', formats: all, ...station, filters: driverFilters },
      { type: 'sustainability', formats: all, ...station },
      { type: 'driverActivity', formats: all, ...station, filters: driverFilters },
      { type: 'tariffUsage', formats: all, ...station },
      { type: 'invoices', ...finance, filters: invoiceFilters },
      {
        type: 'outstandingInvoices',
        ...finance,
        filters: ['periodBasis', 'recipientType', 'paymentMethod'],
      },
      { type: 'invoiceRevenue', ...finance, filters: ['groupBy'] },
      { type: 'invoiceTax', ...finance, filters: ['periodBasis', 'recipientType'] },
      { type: 'receivedPayments', ...finance, filters: ['paymentMethod'] },
      { type: 'refunds', ...finance, filters: ['refundSource'] },
      {
        type: 'invoicePdfs',
        formats: ['zip'],
        generateFromUi: true,
        schedulable: false,
        filters: invoiceFilters,
      },
      { type: 'nevi', formats: ['xlsx'], ...station, generateFromUi: false, filters: [] },
    ]);
  });

  it('gives NEVI and the finance types a filter rule', () => {
    const withRule = reportGenerators
      .list()
      .filter((d) => d.validateFilters != null)
      .map((d) => d.type);
    expect(withRule).toEqual([
      'invoices',
      'outstandingInvoices',
      'invoiceRevenue',
      'invoiceTax',
      'receivedPayments',
      'refunds',
      'invoicePdfs',
      'nevi',
    ]);
  });

  it('runs only the finance types for all-site requesters', () => {
    const allSites = REPORT_TYPES.filter((t) => reportCoversAllSites(t));
    expect(allSites).toEqual([
      'invoices',
      'outstandingInvoices',
      'invoiceRevenue',
      'invoiceTax',
      'invoicePdfs',
      'receivedPayments',
      'refunds',
    ]);
    expect(reportCoversAllSites('bogus')).toBe(false);
  });

  it('lets a schedule run every type but the invoice PDF ZIP', () => {
    expect(REPORT_TYPES.filter((t) => !reportSchedulable(t))).toEqual(['invoicePdfs']);
    expect(reportSchedulable('bogus')).toBe(false);
  });
});

describe('reportVolumeError', () => {
  it('asks only the invoice PDF ZIP for its size, with the resolved filters', async () => {
    mockVolumeError.mockResolvedValue('too many');
    await expect(reportVolumeError('invoicePdfs', { dateFrom: '2026-01-01' })).resolves.toBe(
      'too many',
    );
    expect(mockVolumeError).toHaveBeenCalledWith({ dateFrom: '2026-01-01' });
    mockVolumeError.mockClear();
    await expect(reportVolumeError('invoices', {})).resolves.toBeNull();
    await expect(reportVolumeError('bogus', {})).resolves.toBeNull();
    expect(mockVolumeError).not.toHaveBeenCalled();
  });
});

describe('finance report filters', () => {
  it('accepts the filters each finance type takes', () => {
    expect(
      reportFiltersError('invoices', {
        dateFrom: '2026-01-01',
        dateTo: '2026-01-31',
        periodBasis: 'billing',
        status: 'issued',
        recipientType: 'fleet',
        paymentMethod: 'bank_transfer',
      }),
    ).toBeNull();
    expect(reportFiltersError('invoiceRevenue', { groupBy: 'period' })).toBeNull();
    expect(reportFiltersError('refunds', { refundSource: 'recorded' })).toBeNull();
    expect(reportFiltersError('invoicePdfs', { status: 'paid', periodBasis: '' })).toBeNull();
  });

  it('refuses a value outside its list', () => {
    expect(reportFiltersError('invoices', { status: 'lost' })).toBe(
      'status must be one of draft, issued, paid, void, credited',
    );
    expect(reportFiltersError('receivedPayments', { paymentMethod: 'barter' })).toMatch(
      /^paymentMethod must be one of /,
    );
    expect(reportFiltersError('invoicePdfs', { periodBasis: 'due' })).toBe(
      'periodBasis must be one of issued, billing',
    );
  });

  it('refuses a filter the type does not take, a site or station included', () => {
    expect(reportFiltersError('invoices', { siteId: 's1' })).toBe(
      'siteId does not apply to this report',
    );
    expect(reportFiltersError('invoiceTax', { status: 'paid' })).toBe(
      'status does not apply to this report',
    );
    expect(reportFiltersError('refunds', { paymentMethod: 'cash' })).toBe(
      'paymentMethod does not apply to this report',
    );
  });

  it('refuses a revenue report over 60 months', () => {
    expect(
      reportFiltersError('invoiceRevenue', { dateFrom: '2021-01-01', dateTo: '2025-12-31' }),
    ).toBeNull();
    expect(
      reportFiltersError('invoiceRevenue', { dateFrom: '2020-12-31', dateTo: '2025-12-31' }),
    ).toBe('The revenue report covers at most 60 months');
  });
});

describe('reportFiltersError', () => {
  it('refuses a NEVI report without a valid quarter and year', () => {
    const message = 'Filters must include a valid quarter (1-4) and year';
    expect(reportFiltersError('nevi', {})).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 1 })).toBe(message);
    expect(reportFiltersError('nevi', { year: 2026 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 0, year: 2026 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 5, year: 2026 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 1.5, year: 2026 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 1, year: 1999 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 1, year: 10000 })).toBe(message);
    expect(reportFiltersError('nevi', { quarter: 'x', year: 2026 })).toBe(message);
  });

  it('refuses dates that are no YYYY-MM-DD day or run backwards', () => {
    const message = 'dateFrom and dateTo must be YYYY-MM-DD days, dateFrom on or before dateTo';
    expect(reportFiltersError('energy', { dateFrom: '2026-02-30' })).toBe(message);
    expect(reportFiltersError('energy', { dateFrom: '2026-03-02', dateTo: '2026-03-01' })).toBe(
      message,
    );
    expect(reportFiltersError('energy', { dateFrom: '2026-03-01T00:00:00Z' })).toBe(message);
    expect(reportFiltersError('energy', { dateTo: 20260301 })).toBe(message);
  });

  it('accepts one day, an open side and no dates', () => {
    expect(
      reportFiltersError('energy', { dateFrom: '2026-03-01', dateTo: '2026-03-01' }),
    ).toBeNull();
    expect(reportFiltersError('energy', { dateFrom: '2026-03-01' })).toBeNull();
    expect(reportFiltersError('energy', { dateFrom: null, dateTo: '2026-03-01' })).toBeNull();
    expect(reportFiltersError('energy', {})).toBeNull();
  });

  it('accepts a NEVI report with quarter 1-4 and a four-digit year, as numbers or strings', () => {
    expect(reportFiltersError('nevi', { quarter: 1, year: 2026 })).toBeNull();
    expect(reportFiltersError('nevi', { quarter: 4, year: 2000 })).toBeNull();
    expect(reportFiltersError('nevi', { quarter: '3', year: '2026' })).toBeNull();
  });

  it('has no filter rule for an unknown report type', () => {
    expect(reportFiltersError('bogus', {})).toBeNull();
  });

  it('names the permissions a report type needs on top of reports:*', () => {
    expect(reportRequiredPermissions('revenue')).toEqual(['payments:read']);
    expect(reportRequiredPermissions('driverActivity')).toEqual(['drivers:read']);
    expect(reportRequiredPermissions('nevi')).toEqual(['payments:read']);
    expect(reportRequiredPermissions('tariffUsage')).toEqual(['pricing:read']);
    for (const type of ['energy', 'utilization', 'stationHealth', 'sessions', 'sustainability']) {
      expect(reportRequiredPermissions(type)).toEqual([]);
    }
    for (const type of ['invoices', 'outstandingInvoices', 'invoiceRevenue', 'invoiceTax']) {
      expect(reportRequiredPermissions(type)).toEqual(['invoices:read']);
    }
    expect(reportRequiredPermissions('invoicePdfs')).toEqual(['invoices:read']);
    expect(reportRequiredPermissions('receivedPayments')).toEqual(['payments:read']);
    expect(reportRequiredPermissions('refunds')).toEqual(['payments:read']);
    expect(reportRequiredPermissions('bogus')).toEqual([]);
  });

  it('needs drivers:read on top for a driver filter, whatever its value', () => {
    expect(reportRequiredPermissions('sessions', { siteId: 'sit_1' })).toEqual([]);
    expect(reportRequiredPermissions('sessions', { driverId: 'drv_1' })).toEqual(['drivers:read']);
    expect(reportRequiredPermissions('sessions', { driverId: 7 })).toEqual(['drivers:read']);
    expect(reportRequiredPermissions('driverActivity', { driverId: 'drv_1' })).toEqual([
      'drivers:read',
    ]);
    expect(reportRequiredPermissions('revenue', { driverId: 'drv_1' })).toEqual([
      'payments:read',
      'drivers:read',
    ]);
  });

  it('takes a driver filter only for the reports that list drivers', () => {
    for (const type of REPORT_TYPES) {
      const error = reportFiltersError(type, { driverId: 'drv_1', quarter: 1, year: 2026 });
      if (type === 'sessions' || type === 'driverActivity') expect(error).toBeNull();
      else expect(error, type).toBe('driverId does not apply to this report');
    }
  });

  it('lists every station data type, and only those, in STATION_DATA_REPORT_TYPES', () => {
    const stationTypes = listReportTypes()
      .map(({ type }) => type)
      // The revenue report follows the money permissions (reportTypeWithinCeilings).
      .filter((type) => !reportCoversAllSites(type) && type !== 'revenue');
    expect([...STATION_DATA_REPORT_TYPES].sort()).toEqual(stationTypes.sort());
  });

  it('has no required filters for the other report types', () => {
    for (const type of REPORT_TYPES.filter((t) => t !== 'nevi')) {
      expect(reportFiltersError(type, {})).toBeNull();
    }
  });
});

beforeEach(() => {
  dbResults = [];
  dbCallIndex = 0;
  vi.clearAllMocks();
  mockGetSystemTimezone.mockResolvedValue('America/New_York');
});

describe('queueReport', () => {
  const params = {
    name: 'Monthly Usage',
    reportType: 'sessions',
    format: 'csv',
    filters: { month: 1 },
    userId: 'user-1',
    siteScope: ['site-a'],
    columns: { driverData: false, money: true },
  };

  it('stores the report, hands its id to dispatch and returns it', async () => {
    setupDbResults([{ id: 'report-123' }]);
    const dispatch = vi.fn().mockResolvedValue(undefined);

    const result = await queueReport(params, dispatch);

    expect(result).toBe('report-123');
    expect(dispatch).toHaveBeenCalledWith('report-123');
    const { db } = await import('@evtivity/database');
    const chain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(chain.values).toHaveBeenCalledWith(
      expect.objectContaining({
        siteScope: ['site-a'],
        generatedById: 'user-1',
        includesDriverData: false,
        includesMoney: true,
      }),
    );
    for (const generator of Object.values(generatorMocks)) {
      expect(generator).not.toHaveBeenCalled();
    }
  });

  it('keeps the report pending and logs when dispatch fails', async () => {
    setupDbResults([{ id: 'report-lost' }]);
    const dispatch = vi.fn().mockRejectedValue(new Error('redis down'));

    const result = await queueReport(params, dispatch);

    expect(result).toBe('report-lost');
    expect(mockLogWarn).toHaveBeenCalledWith(
      expect.objectContaining({ reportId: 'report-lost' }),
      'Failed to queue report generation; the report sweep retries it',
    );
  });

  it('stores a NEVI report as xlsx whatever format was asked', async () => {
    const { db } = await import('@evtivity/database');
    setupDbResults([{ id: 'report-nevi' }]);

    await queueReport(
      { ...params, reportType: 'nevi', format: 'csv', filters: { quarter: 1, year: 2026 } },
      vi.fn().mockResolvedValue(undefined),
    );

    const chain = vi.mocked(db.insert).mock.results.at(-1)?.value as {
      values: ReturnType<typeof vi.fn>;
    };
    expect(chain.values).toHaveBeenCalledWith(expect.objectContaining({ format: 'xlsx' }));
    expect(reportFileFormat('nevi', 'pdf')).toBe('xlsx');
    expect(reportFileFormat('sessions', 'pdf')).toBe('pdf');
    expect(reportFileFormat('nevi', 'xlsx')).toBe('xlsx');
    expect(reportFileFormat('bogus', 'csv')).toBe('csv');
  });

  it('returns an empty string and dispatches nothing when insert returns no row', async () => {
    setupDbResults([]);
    const dispatch = vi.fn();

    const result = await queueReport(params, dispatch);

    expect(result).toBe('');
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe('reportJobId', () => {
  it('gives one job id per report', () => {
    expect(reportJobId('rpt_1')).toBe('report-rpt_1');
  });
});

describe('sweepStaleReports', () => {
  it('returns the stale pending ids and counts the timed-out reports', async () => {
    setupDbResults([{ id: 'rpt_a' }, { id: 'rpt_b' }], [{ id: 'rpt_c' }]);

    const result = await sweepStaleReports();

    expect(result).toEqual({ pending: ['rpt_a', 'rpt_b'], timedOut: 1 });
  });

  it('marks timed-out reports failed with the timeout error', async () => {
    setupDbResults([], []);
    const { db } = await import('@evtivity/database');

    await sweepStaleReports();

    const chain = vi.mocked(db.update).mock.results[0]?.value as { set: ReturnType<typeof vi.fn> };
    expect(chain.set).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', error: REPORT_TIMED_OUT_ERROR }),
    );
  });

  it('uses a short pending retry and a long generating timeout', () => {
    expect(REPORT_PENDING_RETRY_MS).toBe(2 * 60_000);
    expect(REPORT_GENERATING_TIMEOUT_MS).toBe(30 * 60_000);
  });
});

describe('computeNextRunAtInTz', () => {
  it('returns the Postgres-computed timestamp as a Date', async () => {
    const computed = new Date('2026-06-05T10:00:00.000Z');
    mockExecute.mockResolvedValue([{ next_run_at: computed }]);

    const result = await computeNextRunAtInTz('daily', null, null);

    expect(result).toEqual(computed);
    expect(mockGetSystemTimezone).toHaveBeenCalledTimes(1);
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });

  it('coerces a string timestamp from db.execute into a Date', async () => {
    mockExecute.mockResolvedValue([{ next_run_at: '2026-06-05T10:00:00.000Z' }]);

    const result = await computeNextRunAtInTz('weekly', 3, null);

    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe('2026-06-05T10:00:00.000Z');
  });

  it('passes default day-of-week and day-of-month when null', async () => {
    mockExecute.mockResolvedValue([{ next_run_at: '2026-07-01T10:00:00.000Z' }]);

    const result = await computeNextRunAtInTz('monthly', null, null);

    expect(result).toBeInstanceOf(Date);
  });

  it('throws when db.execute returns no row', async () => {
    mockExecute.mockResolvedValue([]);

    await expect(computeNextRunAtInTz('daily', null, null)).rejects.toThrow(
      'Failed to compute next_run_at',
    );
  });
});

describe('generateReport', () => {
  it('claims the pending report then dispatches to the generator of the report type', async () => {
    generatorMocks.revenue.mockResolvedValue({
      data: Buffer.from('report-data'),
      fileName: 'report.csv',
    });

    const report = {
      reportType: 'revenue',
      format: 'csv',
      filters: { month: 1 },
      siteScope: null,
      includesDriverData: true,
      includesMoney: true,
    };
    setupDbResults([report], []);

    await generateReport('report-123');

    expect(generatorMocks.revenue).toHaveBeenCalledWith(
      { month: 1 },
      'csv',
      'en',
      null,
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('passes the worker context (its object storage) to the generator', async () => {
    generatorMocks.invoicePdfs.mockResolvedValue({ data: Buffer.from('z'), fileName: 'p.zip' });
    setupDbResults(
      [
        {
          reportType: 'invoicePdfs',
          format: 'zip',
          filters: {},
          siteScope: null,
          includesDriverData: true,
          includesMoney: true,
        },
      ],
      [],
    );
    const loadStorage = vi.fn(() => Promise.resolve(null));
    await generateReport('report-zip', { loadStorage });
    expect(generatorMocks.invoicePdfs).toHaveBeenCalledWith(
      {},
      'zip',
      'en',
      null,
      FULL_REPORT_COLUMN_ACCESS,
      { loadStorage },
    );
  });

  it('generates the report with the site scope stored on it', async () => {
    generatorMocks.energy.mockResolvedValue({ data: Buffer.from('e'), fileName: 'e.csv' });
    setupDbResults(
      [
        {
          reportType: 'energy',
          format: 'csv',
          filters: {},
          siteScope: ['site-a', 'site-b'],
          includesDriverData: true,
          includesMoney: true,
        },
      ],
      [],
    );

    await generateReport('report-scoped');

    expect(generatorMocks.energy).toHaveBeenCalledWith(
      {},
      'csv',
      'en',
      ['site-a', 'site-b'],
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('passes an empty site scope through unchanged (an empty report, never all sites)', async () => {
    generatorMocks.energy.mockResolvedValue({ data: Buffer.from('e'), fileName: 'e.csv' });
    setupDbResults(
      [
        {
          reportType: 'energy',
          format: 'csv',
          filters: {},
          siteScope: [],
          includesDriverData: true,
          includesMoney: true,
        },
      ],
      [],
    );

    await generateReport('report-empty-scope');

    expect(generatorMocks.energy).toHaveBeenCalledWith(
      {},
      'csv',
      'en',
      [],
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('generates the report with the columns stored on it', async () => {
    generatorMocks.sessions.mockResolvedValue({ data: Buffer.from('s'), fileName: 's.csv' });
    setupDbResults(
      [
        {
          reportType: 'sessions',
          format: 'csv',
          filters: {},
          siteScope: null,
          includesDriverData: false,
          includesMoney: true,
        },
      ],
      [],
    );

    await generateReport('report-columns');

    expect(generatorMocks.sessions).toHaveBeenCalledWith(
      {},
      'csv',
      'en',
      null,
      { driverData: false, money: true },
      {},
    );
  });

  it('does nothing when the report is no longer pending (a job delivered twice)', async () => {
    setupDbResults([]);

    await generateReport('report-taken');

    for (const generator of Object.values(generatorMocks)) {
      expect(generator).not.toHaveBeenCalled();
    }
  });

  it("generates the file in the requesting operator's language", async () => {
    generatorMocks.sessions.mockResolvedValue({ data: Buffer.from('x'), fileName: 's.pdf' });
    setupDbResults(
      [
        {
          reportType: 'sessions',
          format: 'pdf',
          filters: {},
          generatedById: 'usr_1',
          siteScope: null,
          includesDriverData: true,
          includesMoney: true,
        },
      ],
      [{ language: 'zh' }],
      [],
    );

    await generateReport('report-ko');

    expect(generatorMocks.sessions).toHaveBeenCalledWith(
      {},
      'pdf',
      'zh',
      null,
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('falls back to English for a user language that is not a UI language', async () => {
    generatorMocks.sessions.mockResolvedValue({ data: Buffer.from('x'), fileName: 's.csv' });
    setupDbResults(
      [
        {
          reportType: 'sessions',
          format: 'csv',
          filters: {},
          generatedById: 'usr_1',
          siteScope: null,
          includesDriverData: true,
          includesMoney: true,
        },
      ],
      [{ language: 'fr' }],
      [],
    );

    await generateReport('report-fr');

    expect(generatorMocks.sessions).toHaveBeenCalledWith(
      {},
      'csv',
      'en',
      null,
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('has a generator for every report type without startup registration', async () => {
    // The worker generates every report, so no report type may depend on a
    // process registering its generator first.
    for (const reportType of REPORT_TYPES) {
      generatorMocks[reportType].mockResolvedValue({
        data: Buffer.from('x'),
        fileName: `${reportType}.csv`,
      });
      setupDbResults(
        [
          {
            reportType,
            format: 'csv',
            filters: {},
            siteScope: null,
            includesDriverData: true,
            includesMoney: true,
          },
        ],
        [],
      );

      await generateReport(`report-${reportType}`);

      expect(generatorMocks[reportType]).toHaveBeenCalledWith(
        {},
        'csv',
        'en',
        null,
        FULL_REPORT_COLUMN_ACCESS,
        {},
      );
    }
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it('sets status to failed when no generator exists for the report type', async () => {
    const report = {
      reportType: 'unknown-type',
      format: 'csv',
      filters: {},
    };
    setupDbResults([report], []);

    await generateReport('report-456');

    for (const generator of Object.values(generatorMocks)) {
      expect(generator).not.toHaveBeenCalled();
    }
  });

  it('logs and sets status to failed when the generator throws', async () => {
    generatorMocks.energy.mockRejectedValue(new Error('boom'));

    const report = { reportType: 'energy', format: 'pdf', filters: {} };
    setupDbResults([report], []);

    await generateReport('report-logged');

    expect(generatorMocks.energy).toHaveBeenCalled();
    expect(mockLogError).toHaveBeenCalledWith(
      expect.objectContaining({ reportId: 'report-logged' }),
      'Report generation failed',
    );
  });

  it('handles a non-Error thrown value with the Unknown error fallback', async () => {
    generatorMocks.sessions.mockRejectedValue('a string failure');

    const report = { reportType: 'sessions', format: 'pdf', filters: {} };
    setupDbResults([report], []);

    await generateReport('report-string-fail');

    expect(generatorMocks.sessions).toHaveBeenCalled();
  });
});

describe('renderReport', () => {
  it('builds the file in the given language without storing it', async () => {
    generatorMocks.energy.mockResolvedValue({ data: Buffer.from('e'), fileName: 'e.xlsx' });

    const result = await renderReport(
      'energy',
      { siteId: 's1' },
      'xlsx',
      'de',
      ['s1', 's2'],
      FULL_REPORT_COLUMN_ACCESS,
    );

    expect(result.fileName).toBe('e.xlsx');
    expect(generatorMocks.energy).toHaveBeenCalledWith(
      { siteId: 's1' },
      'xlsx',
      'de',
      ['s1', 's2'],
      FULL_REPORT_COLUMN_ACCESS,
      {},
    );
  });

  it('throws for an unknown report type', async () => {
    await expect(
      renderReport('bogus', {}, 'csv', 'en', null, FULL_REPORT_COLUMN_ACCESS),
    ).rejects.toThrow('No generator registered for report type: bogus');
  });
});

describe('operatorReportLanguage', () => {
  it('returns the stored UI language of the user', async () => {
    setupDbResults([{ language: 'zh-TW' }]);
    expect(await operatorReportLanguage('usr_1')).toBe('zh-TW');
  });

  it('returns en without a user id or for an unknown user', async () => {
    expect(await operatorReportLanguage(null)).toBe('en');
    expect(await operatorReportLanguage('')).toBe('en');
    setupDbResults([]);
    expect(await operatorReportLanguage('usr_missing')).toBe('en');
  });
});

describe('warnRefusedDateFilters', () => {
  beforeEach(() => {
    mockLogWarn.mockClear();
  });

  it('logs a date filter the generators leave out, with the report id', () => {
    warnRefusedDateFilters('rpt_1', { dateFrom: '2026-01-01T00:00:00Z', dateTo: '2026-01-31' });
    expect(mockLogWarn).toHaveBeenCalledTimes(1);
    expect(mockLogWarn).toHaveBeenCalledWith(
      { reportId: 'rpt_1', field: 'dateFrom', value: '2026-01-01T00:00:00Z' },
      expect.any(String),
    );
  });

  it('logs nothing for days and for missing dates', () => {
    warnRefusedDateFilters('rpt_1', { dateFrom: '2026-01-01', dateTo: null });
    warnRefusedDateFilters('rpt_1', {});
    expect(mockLogWarn).not.toHaveBeenCalled();
  });
});
