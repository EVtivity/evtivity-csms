// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const rows: Array<Record<string, unknown>> = [];
const tables: unknown[] = [];
let insertError: Error | null = null;

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  return {
    ...actual,
    db: {
      insert: vi.fn((table: unknown) => {
        tables.push(table);
        return {
          values: vi.fn((v: Record<string, unknown>) => {
            if (insertError != null) return Promise.reject(insertError);
            rows.push(v);
            return Promise.resolve();
          }),
        };
      }),
    },
  };
});

const { reportScheduleAuditLog } = await import('@evtivity/database');
const {
  reportAuditScope,
  scheduleAuditScope,
  withReportAccess,
  writeReportGeneratedAudit,
  writeReportDownloadedAudit,
} = await import('../report-audit.js');

describe('report audit', () => {
  beforeEach(() => {
    rows.length = 0;
    tables.length = 0;
    insertError = null;
  });

  it('records a generated report with its filters and scope, never its contents', async () => {
    await writeReportGeneratedAudit(
      {
        reportId: 'rpt_1',
        name: 'Q1 Revenue',
        reportType: 'revenue',
        format: 'csv',
        filters: { dateFrom: '2026-01-01', dateTo: '2026-03-31', siteId: 'sit_1' },
        siteScope: ['sit_1'],
        columns: { driverData: false, money: true },
        scheduleId: 4,
      },
      { actor: 'system', actorLabel: 'report-scheduler' },
    );
    expect(tables).toEqual([reportScheduleAuditLog]);
    expect(rows[0]).toMatchObject({
      reportScheduleId: '4',
      reportScheduleIdSnapshot: 'report:rpt_1',
      action: 'report_generated',
      actor: 'system',
      actorLabel: 'report-scheduler',
      before: null,
      after: {
        reportId: 'rpt_1',
        name: 'Q1 Revenue',
        reportType: 'revenue',
        format: 'csv',
        filters: { dateFrom: '2026-01-01', dateTo: '2026-03-31', siteId: 'sit_1' },
        siteScope: ['sit_1'],
        scheduleId: 4,
        auditSiteIds: ['sit_1'],
        auditReport: { type: 'revenue', driverData: false, money: true },
      },
      notes: 'rpt_1',
    });
    expect(JSON.stringify(rows[0])).not.toContain('fileData');
  });

  it('files an on-demand report under no schedule', async () => {
    await writeReportGeneratedAudit(
      {
        reportId: 'rpt_2',
        name: 'Energy',
        reportType: 'energy',
        format: 'xlsx',
        filters: {},
        siteScope: null,
        columns: { driverData: false, money: false },
        scheduleId: null,
      },
      { actor: 'operator', actorUserId: 'usr_1' },
    );
    expect(rows[0]).toMatchObject({ reportScheduleId: null, actorUserId: 'usr_1' });
  });

  it('writes nothing for a report that was not queued', async () => {
    await writeReportGeneratedAudit(
      {
        reportId: '',
        name: 'Energy',
        reportType: 'energy',
        format: 'csv',
        filters: {},
        siteScope: null,
        columns: { driverData: false, money: false },
        scheduleId: null,
      },
      { actor: 'operator', actorUserId: 'usr_1' },
    );
    expect(rows).toHaveLength(0);
  });

  it('records a download', async () => {
    await writeReportDownloadedAudit(
      {
        reportId: 'rpt_3',
        name: 'Sessions',
        reportType: 'sessions',
        format: 'csv',
        fileName: 'sessions.csv',
      },
      {
        siteScope: ['sit_a'],
        reportType: 'sessions',
        columns: { driverData: true, money: false },
      },
      { actor: 'api_key', actorUserId: 'usr_1', actorApiKeyId: 'key_1' },
    );
    expect(rows[0]).toMatchObject({
      reportScheduleId: null,
      reportScheduleIdSnapshot: 'report:rpt_3',
      action: 'report_downloaded',
      actor: 'api_key',
      actorApiKeyId: 'key_1',
      after: {
        reportId: 'rpt_3',
        fileName: 'sessions.csv',
        auditSiteIds: ['sit_a'],
        auditReport: { type: 'sessions', driverData: true, money: false },
      },
    });
  });

  it('says for each report and schedule which data its row is about', () => {
    const report = {
      siteScope: null,
      reportType: 'sessions',
      filters: {},
      includesDriverData: false,
      includesMoney: true,
    };
    expect(reportAuditScope(report).columns).toEqual({ driverData: false, money: true });
    // The driver of the filter stands in the row, also when the file names nobody.
    expect(reportAuditScope({ ...report, filters: { driverId: 'drv_1' } }).columns).toEqual({
      driverData: true,
      money: true,
    });
    const schedule = { siteScope: ['sit_a'], reportType: 'sessions', filters: null };
    expect(withReportAccess({ name: 'A' }, scheduleAuditScope(schedule))).toEqual({
      name: 'A',
      auditSiteIds: ['sit_a'],
      auditReport: { type: 'sessions', driverData: false, money: false },
    });
    expect(
      scheduleAuditScope({ ...schedule, filters: { driverId: 'drv_1' } }).columns.driverData,
    ).toBe(true);
    expect(withReportAccess({}, scheduleAuditScope({ ...schedule, siteScope: null }))).toEqual({
      auditReport: { type: 'sessions', driverData: false, money: false },
    });
  });

  it('fails open: an insert error is logged and never thrown', async () => {
    insertError = new Error('db down');
    const logger = { warn: vi.fn() };
    await expect(
      writeReportGeneratedAudit(
        {
          reportId: 'rpt_4',
          name: 'Energy',
          reportType: 'energy',
          format: 'csv',
          filters: {},
          siteScope: null,
          columns: { driverData: false, money: false },
          scheduleId: null,
        },
        { actor: 'operator', actorUserId: 'usr_1' },
        logger,
      ),
    ).resolves.toBeUndefined();
    await expect(
      writeReportDownloadedAudit(
        { reportId: 'rpt_4', name: 'E', reportType: 'energy', format: 'csv', fileName: 'e.csv' },
        { siteScope: null, reportType: 'energy', columns: { driverData: false, money: false } },
        { actor: 'operator', actorUserId: 'usr_1' },
        logger,
      ),
    ).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
