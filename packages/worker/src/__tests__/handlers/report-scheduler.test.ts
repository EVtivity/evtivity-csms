// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import type { Logger } from 'pino';

// Drizzle chain mock: each method returns the chain; awaiting it pops the next
// preset result off a queue. `setupDbResults(...arrays)` feeds the SELECT /
// UPDATE chains in call order. The handler issues, in order:
//   1. SELECT dueSchedules            (drives runOneSchedule fan-out)
//   then per schedule:
//   2. UPDATE reportSchedules (nextRunAt/lastRunAt)  -> no awaited result needed
//   3. SELECT report (inside waitForReport)
//   4. SELECT users (recipient languages), when there are recipients and SMTP
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}
function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  const methods = ['select', 'from', 'where', 'innerJoin', 'leftJoin', 'set', 'returning', 'limit'];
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
  return chain;
}

// Tagged-template `client` mock. Each invocation pops the next queued result so
// the company-name SELECT and the notifications INSERT can be asserted/driven
// independently. `client.json` is a passthrough used inside the INSERT.
const clientCalls: unknown[][] = [];
let clientResults: unknown[][] = [];
let clientCallIndex = 0;
function setupClientResults(...results: unknown[][]) {
  clientResults = results;
  clientCallIndex = 0;
}
const mockClient = Object.assign(
  vi.fn((...args: unknown[]) => {
    clientCalls.push(args);
    const r = clientResults[clientCallIndex] ?? [];
    clientCallIndex++;
    return Promise.resolve(r);
  }),
  { json: vi.fn((v: unknown) => v) },
);

const { announceCsmsEvent } = vi.hoisted(() => ({ announceCsmsEvent: vi.fn() }));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));

vi.mock('@evtivity/database', () => ({
  getSystemTimezone: vi.fn(() => Promise.resolve('America/New_York')),
  client: mockClient,
  db: {
    select: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
  },
  reportSchedules: {
    id: 'reportSchedules.id',
    isEnabled: 'reportSchedules.isEnabled',
    nextRunAt: 'reportSchedules.nextRunAt',
  },
  reports: {
    id: 'reports.id',
    status: 'reports.status',
    fileData: 'reports.fileData',
    fileName: 'reports.fileName',
  },
  users: { email: 'users.email', language: 'users.language' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  inArray: vi.fn((col: unknown, values: unknown) => ({ col, values })),
  lte: vi.fn(),
  sql: vi.fn(() => 'now()'),
}));

const mockQueueReport = vi.fn().mockResolvedValue('report-id-123');
const mockComputeNextRunAt = vi.fn().mockResolvedValue(new Date('2026-01-02T06:00:00Z'));
const mockOperatorReportLanguage = vi.fn().mockResolvedValue('en');
const mockRenderReport = vi.fn();
const mockSweepStaleReports = vi.fn().mockResolvedValue({ pending: [], timedOut: 0 });
vi.mock('@evtivity/services/report.service', () => ({
  queueReport: (...args: unknown[]) => mockQueueReport(...args),
  sweepStaleReports: () => mockSweepStaleReports(),
  computeNextRunAtInTz: (...args: unknown[]) => mockComputeNextRunAt(...args),
  operatorReportLanguage: (...args: unknown[]) => mockOperatorReportLanguage(...args),
  renderReport: (...args: unknown[]) => mockRenderReport(...args),
  reportRequiredPermissions: (type: string, filters: Record<string, unknown>) => [
    ...(type === 'revenue' ? ['payments:read'] : []),
    ...(filters['driverId'] != null ? ['drivers:read'] : []),
  ],
  reportCoversAllSites: (type: string) => type === 'invoices',
  reportSchedulable: (type: string) => type !== 'invoicePdfs',
}));

const OWNER_ACCESS = vi.hoisted(() => ({ driverData: false, money: true }));
const mockScheduleRunScope = vi.fn().mockResolvedValue(['site_1']);
const mockScheduleSkipReason = vi.fn().mockResolvedValue(null);
vi.mock('@evtivity/services/report-scope', () => ({
  scheduleRunScope: (...args: unknown[]) => mockScheduleRunScope(...args),
  scheduleSkipReason: (...args: unknown[]) => mockScheduleSkipReason(...args),
  // The schedule owner's column access.
  reportColumnAccess: () => Promise.resolve(OWNER_ACCESS),
}));

// The second question before an email has its own tests in the services and integration suites.
const mockRecipientsStillAllowed = vi.fn();
vi.mock('@evtivity/services/report-schedule-run', async (original) => ({
  ...(await original<typeof import('@evtivity/services/report-schedule-run')>()),
  recipientsStillAllowed: (...args: unknown[]) => mockRecipientsStillAllowed(...args),
}));

const mockWriteReportGeneratedAudit = vi.fn().mockResolvedValue(undefined);
vi.mock('@evtivity/services/report-audit', () => ({
  writeReportGeneratedAudit: (...args: unknown[]) => mockWriteReportGeneratedAudit(...args),
}));

const mockReportFiltersForPeriod = vi.fn();
const mockReportPeriodText = vi.fn();
vi.mock('@evtivity/services/report-period', () => ({
  reportFiltersForPeriod: (...args: unknown[]) => mockReportFiltersForPeriod(...args),
  reportPeriodText: (...args: unknown[]) => mockReportPeriodText(...args),
}));

const mockEnqueueReport = vi.fn().mockResolvedValue(undefined);
vi.mock('../../report-worker.js', () => ({
  enqueueReport: (...args: unknown[]) => mockEnqueueReport(...args),
}));

const mockGetNotificationSettings = vi.fn();
const mockSendEmail = vi.fn();
const mockRenderTemplate = vi.fn();
const mockWrapEmailHtml = vi.fn();
vi.mock('@evtivity/lib', () => ({
  getNotificationSettings: (...args: unknown[]) => mockGetNotificationSettings(...args),
  sendEmail: (...args: unknown[]) => mockSendEmail(...args),
  renderTemplate: (...args: unknown[]) => mockRenderTemplate(...args),
  wrapEmailHtml: (...args: unknown[]) => mockWrapEmailHtml(...args),
}));

type MockLog = Logger & {
  info: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
  warn: ReturnType<typeof vi.fn>;
  debug: ReturnType<typeof vi.fn>;
};

function makeLog(): MockLog {
  return { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as MockLog;
}

function makeSchedule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sch_1',
    name: 'Daily Sessions',
    reportType: 'sessions',
    format: 'csv',
    filters: { siteId: 'site_1' },
    createdById: 'usr_1',
    siteScope: ['site_1', 'site_2'],
    frequency: 'daily',
    dayOfWeek: null,
    dayOfMonth: null,
    recipientEmails: ['ops@evtivity.com'],
    reportPeriod: 'custom',
    nextRunAt: new Date('2026-01-01T06:00:00Z'),
    ...overrides,
  };
}

const SMTP = { host: 'smtp.test', port: 587 };

// Imported once, not in the first test: loading the module graph can exceed the 5 s test timeout under load.
let reportSchedulerModule: typeof import('../../handlers/report-scheduler.js');
let drizzleOrmModule: typeof import('drizzle-orm');
beforeAll(async () => {
  reportSchedulerModule = await import('../../handlers/report-scheduler.js');
  drizzleOrmModule = await import('drizzle-orm');
}, 30_000);

describe('reportSchedulerHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDbResults();
    setupClientResults();
    clientCalls.length = 0;
    clientCallIndex = 0;
    mockQueueReport.mockResolvedValue('report-id-123');
    mockSweepStaleReports.mockResolvedValue({ pending: [], timedOut: 0 });
    mockEnqueueReport.mockResolvedValue(undefined);
    mockComputeNextRunAt.mockResolvedValue(new Date('2026-01-02T06:00:00Z'));
    mockOperatorReportLanguage.mockResolvedValue('en');
    mockScheduleRunScope.mockResolvedValue(['site_1']);
    mockScheduleSkipReason.mockResolvedValue(null);
    mockRecipientsStillAllowed.mockImplementation((email: { recipients: string[] }) =>
      Promise.resolve(email.recipients),
    );
    mockClient.json.mockImplementation((v: unknown) => v);
    mockReportFiltersForPeriod.mockImplementation((_p: string, filters: unknown) =>
      Promise.resolve(filters),
    );
    mockReportPeriodText.mockImplementation(
      (language: string, period: string, filters: Record<string, string | undefined>) =>
        `${language}|${period}|${filters['dateFrom'] ?? ''}`,
    );
  });

  it('resolves the period at the due time and stores the resolved filters', async () => {
    const due = new Date('2026-12-01T11:00:00Z');
    setupDbResults([
      makeSchedule({ reportPeriod: 'previousMonth', nextRunAt: due, recipientEmails: [] }),
    ]);
    const resolved = { siteId: 'site_1', dateFrom: '2026-11-01', dateTo: '2026-11-30' };
    mockReportFiltersForPeriod.mockResolvedValue(resolved);
    await reportSchedulerModule.reportSchedulerHandler(makeLog());
    expect(mockReportFiltersForPeriod).toHaveBeenCalledWith(
      'previousMonth',
      { siteId: 'site_1' },
      due,
      { scheduled: true },
    );
    expect(mockQueueReport).toHaveBeenCalledWith(
      expect.objectContaining({ filters: resolved }),
      expect.anything(),
    );
    expect(mockWriteReportGeneratedAudit).toHaveBeenCalledWith(
      expect.objectContaining({ filters: resolved }),
      expect.anything(),
      expect.anything(),
    );
  });

  it('checks the owner for the permission a stored driver filter needs', async () => {
    mockScheduleSkipReason.mockResolvedValue('creator_lacks_report_permission');
    setupDbResults([makeSchedule({ filters: { driverId: 'drv_1' } })]);
    await reportSchedulerModule.reportSchedulerHandler(makeLog());
    expect(mockScheduleSkipReason).toHaveBeenCalledWith('usr_1', ['drivers:read'], 'sessions');
    expect(mockQueueReport).not.toHaveBeenCalled();
  });

  it('uses the same anchor when a run is retried after midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-02T05:10:00Z'));
      const due = new Date('2026-12-01T11:00:00Z');
      setupDbResults([
        makeSchedule({
          reportPeriod: 'previousDay',
          nextRunAt: due,
          filters: null,
          recipientEmails: [],
        }),
      ]);
      await reportSchedulerModule.reportSchedulerHandler(makeLog());
      expect(mockReportFiltersForPeriod).toHaveBeenCalledWith('previousDay', {}, due, {
        scheduled: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders other-language attachments with the resolved filters and names the period per language', async () => {
    const resolved = { siteId: 'site_1', dateFrom: '2026-11-01', dateTo: '2026-11-30' };
    mockReportFiltersForPeriod.mockResolvedValue(resolved);
    setupDbResults(
      [
        makeSchedule({
          reportPeriod: 'previousMonth',
          recipientEmails: ['de@example.com', 'x@ext.com'],
        }),
      ],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('stored'),
          fileName: 'stored.csv',
          generatedById: 'usr_1',
          filters: resolved,
          siteScope: ['site_1'],
          includesDriverData: OWNER_ACCESS.driverData,
          includesMoney: OWNER_ACCESS.money,
        },
      ],
      [{ email: 'de@example.com', language: 'de' }],
    );
    setupClientResults([{ value: 'Acme' }], [], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b' });
    mockSendEmail.mockResolvedValue(true);
    mockRenderReport.mockResolvedValue({ data: Buffer.from('de'), fileName: 'de.csv' });
    await reportSchedulerModule.reportSchedulerHandler(makeLog());
    expect(mockRenderReport).toHaveBeenCalledWith(
      'sessions',
      resolved,
      'csv',
      'de',
      ['site_1'],
      OWNER_ACCESS,
    );
    const vars = mockRenderTemplate.mock.calls.map((c) => [
      c[2],
      (c[3] as Record<string, unknown>)['reportPeriod'],
    ]);
    expect(vars).toEqual([
      ['de', 'de|previousMonth|2026-11-01'],
      ['en', 'en|previousMonth|2026-11-01'],
    ]);
  });

  it('attaches the report in each recipient language, reusing the stored file', async () => {
    const schedule = makeSchedule({
      format: 'pdf',
      recipientEmails: ['de1@example.com', 'zh@example.com', 'x@ext.com', 'de2@example.com'],
    });
    setupDbResults(
      [schedule],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'pdf',
          fileData: Buffer.from('stored-de'),
          fileName: 'stored.pdf',
          generatedById: 'usr_1',
          filters: { siteId: 'site_1' },
          siteScope: ['site_1'],
          includesDriverData: OWNER_ACCESS.driverData,
          includesMoney: OWNER_ACCESS.money,
        },
      ],
      [
        { email: 'de1@example.com', language: 'de' },
        { email: 'zh@example.com', language: 'zh' },
        { email: 'de2@example.com', language: 'de' },
      ],
    );
    setupClientResults([{ value: 'Acme' }], [], [], [], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b' });
    mockSendEmail.mockResolvedValue(true);
    // The schedule creator reads German, so the stored report is the German file.
    mockOperatorReportLanguage.mockResolvedValue('de');
    mockRenderReport.mockImplementation(
      (_type: string, _filters: unknown, _format: string, language: string) =>
        Promise.resolve({ data: Buffer.from(`file-${language}`), fileName: `${language}.pdf` }),
    );

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockOperatorReportLanguage).toHaveBeenCalledWith('usr_1');
    // One file per missing language, with the schedule's type, filters and format.
    // Each in-memory file covers the same sites as the stored report.
    expect(mockRenderReport.mock.calls).toEqual([
      // Other-language files show the columns the owner may see.
      ['sessions', { siteId: 'site_1' }, 'pdf', 'zh', ['site_1'], OWNER_ACCESS],
      ['sessions', { siteId: 'site_1' }, 'pdf', 'en', ['site_1'], OWNER_ACCESS],
    ]);
    const attached = mockSendEmail.mock.calls.map((c) => {
      const files = c[5] as Array<{ filename: string; contentType: string }>;
      return [c[1], files.map((f) => f.filename), files[0]?.contentType];
    });
    expect(attached).toEqual([
      ['de1@example.com', ['stored.pdf'], 'application/pdf'],
      ['zh@example.com', ['zh.pdf'], 'application/pdf'],
      ['x@ext.com', ['en.pdf'], 'application/pdf'],
      ['de2@example.com', ['stored.pdf'], 'application/pdf'],
    ]);
  });

  it('sends without an attachment when a language fails to render', async () => {
    const schedule = makeSchedule({ recipientEmails: ['zh@example.com', 'ops@evtivity.com'] });
    setupDbResults(
      [schedule],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('stored'),
          fileName: 'stored.csv',
        },
      ],
      [{ email: 'zh@example.com', language: 'zh' }],
    );
    setupClientResults([{ value: 'Acme' }], [], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b' });
    mockSendEmail.mockResolvedValue(true);
    mockRenderReport.mockRejectedValue(new Error('generator failed'));
    const log = makeLog();

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(log);

    expect(mockSendEmail.mock.calls.map((c) => [c[1], c[5]])).toEqual([
      ['zh@example.com', undefined],
      ['ops@evtivity.com', [expect.objectContaining({ filename: 'stored.csv' })]],
    ]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: 'sch_1', language: 'zh' }),
      'Scheduled report attachment failed in this language, sending without it',
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('renders the email once per recipient language and falls back to en', async () => {
    const schedule = makeSchedule({
      recipientEmails: ['Zh.Op@Example.com', 'de.op@example.com', 'zh2@example.com', 'x@ext.com'],
    });
    setupDbResults(
      [schedule],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('a'),
          fileName: 'r.csv',
        },
      ],
      [
        { email: 'zh.op@example.com', language: 'zh' },
        { email: 'DE.OP@example.com', language: 'de' },
        { email: 'zh2@example.com', language: 'zh' },
      ],
    );
    setupClientResults([{ value: 'Acme' }], [], [], [], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockImplementation((_c: string, _e: string, language: string) =>
      Promise.resolve({ subject: `subject-${language}`, body: `body-${language}` }),
    );
    mockSendEmail.mockResolvedValue(true);

    const { inArray } = drizzleOrmModule;
    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    // The lookup is case-insensitive: lowercased, deduplicated addresses.
    expect(vi.mocked(inArray).mock.calls.at(-1)?.[1]).toEqual([
      'zh.op@example.com',
      'de.op@example.com',
      'zh2@example.com',
      'x@ext.com',
    ]);
    // One render per language, in the language of each recipient.
    expect(mockRenderTemplate.mock.calls.map((c) => c[2])).toEqual(['zh', 'de', 'en']);
    expect(mockSendEmail.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['Zh.Op@Example.com', 'subject-zh'],
      ['de.op@example.com', 'subject-de'],
      ['zh2@example.com', 'subject-zh'],
      ['x@ext.com', 'subject-en'],
    ]);
    const inserts = clientCalls.filter((c) => String(c[0]).includes('INSERT INTO notifications'));
    expect(inserts.map((c) => c[2])).toEqual([
      'subject-zh',
      'subject-de',
      'subject-zh',
      'subject-en',
    ]);
    // Each stored email refreshes the Email Log tab, channel only.
    expect(announceCsmsEvent.mock.calls.slice(-4)).toEqual(
      Array.from({ length: 4 }, () => [
        'notification.logged:email',
        { eventType: 'notification.logged', channel: 'email' },
      ]),
    );
    // A date and time as people read it, in the company time zone, never 2026-12-25T03:07:35.469Z.
    for (const call of mockRenderTemplate.mock.calls) {
      const vars = call[3] as { generatedAt: string };
      expect(vars.generatedAt).toMatch(/\d{1,2}:\d{2}/);
      expect(vars.generatedAt).not.toMatch(/\dT\d|Z$/);
    }
  });

  it('does nothing when no schedules are due', async () => {
    setupDbResults([]);
    const { reportSchedulerHandler } = reportSchedulerModule;
    const log = makeLog();
    await expect(reportSchedulerHandler(log)).resolves.toBeUndefined();
    expect(mockQueueReport).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('queues stale pending reports again and logs the sweep', async () => {
    setupDbResults([]);
    mockSweepStaleReports.mockResolvedValue({ pending: ['rpt_a', 'rpt_b'], timedOut: 1 });
    const log = makeLog();

    await reportSchedulerModule.reportSchedulerHandler(log);

    expect(mockEnqueueReport).toHaveBeenCalledWith('rpt_a');
    expect(mockEnqueueReport).toHaveBeenCalledWith('rpt_b');
    expect(log.info).toHaveBeenCalledWith({ requeued: 2, timedOut: 1 }, 'Stale reports swept');
  });

  it('stays quiet when the sweep finds nothing', async () => {
    setupDbResults([]);
    const log = makeLog();

    await reportSchedulerModule.reportSchedulerHandler(log);

    expect(mockSweepStaleReports).toHaveBeenCalledTimes(1);
    expect(mockEnqueueReport).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('logs a sweep failure and still runs the due schedules', async () => {
    setupDbResults([makeSchedule({ recipientEmails: [] })]);
    mockSweepStaleReports.mockRejectedValue(new Error('db down'));
    const log = makeLog();

    await reportSchedulerModule.reportSchedulerHandler(log);

    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Report sweep failed',
    );
    expect(mockQueueReport).toHaveBeenCalledTimes(1);
  });

  it('can be imported and the function is exported', async () => {
    const mod = reportSchedulerModule;
    expect(typeof mod.reportSchedulerHandler).toBe('function');
  });

  it('queues report, advances next run, generates CSV, and emails wrapped HTML', async () => {
    const schedule = makeSchedule({ format: 'csv' });
    const nextRun = new Date('2026-01-02T06:00:00Z');
    mockComputeNextRunAt.mockResolvedValue(nextRun);
    setupDbResults(
      [schedule], // dueSchedules
      [], // UPDATE reportSchedules (nextRunAt/lastRunAt)
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('a,b,c'),
          fileName: 'sessions.csv',
        },
      ], // waitForReport
    );
    setupClientResults(
      [{ value: 'Acme Charging' }], // company.name SELECT
      [], // notifications INSERT
    );
    mockGetNotificationSettings.mockResolvedValue({
      smtp: SMTP,
      emailWrapperTemplate: '<wrap>{{{content}}}</wrap>',
    });
    mockRenderTemplate.mockResolvedValue({
      subject: 'Your scheduled report',
      body: 'plain body',
      html: '<p>report</p>',
    });
    mockWrapEmailHtml.mockReturnValue('<wrap><p>report</p></wrap>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    const log = makeLog();
    await reportSchedulerHandler(log);

    // queueReport receives the schedule's identity and filters verbatim, the
    // schedule scope narrowed to the creator's current sites, and queues the
    // generation on the worker's report queue.
    expect(mockScheduleRunScope).toHaveBeenCalledWith(['site_1', 'site_2'], 'usr_1');
    expect(mockQueueReport).toHaveBeenCalledWith(
      {
        name: 'Daily Sessions',
        reportType: 'sessions',
        format: 'csv',
        filters: { siteId: 'site_1' },
        userId: 'usr_1',
        siteScope: ['site_1'],
        columns: OWNER_ACCESS,
      },
      expect.any(Function),
    );
    const dispatch = mockQueueReport.mock.calls[0]?.[1] as (id: string) => Promise<void>;
    await dispatch('report-id-123');
    expect(mockEnqueueReport).toHaveBeenCalledWith('report-id-123');
    // Schedule advancement computed from the schedule cadence.
    expect(mockComputeNextRunAt).toHaveBeenCalledWith('daily', null, null, {
      // The next run comes after the one just done, also when this clock is ahead.
      dueAt: new Date('2026-01-01T06:00:00Z'),
    });
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: 'sch_1', reportId: 'report-id-123' }),
      'Scheduled report queued',
    );
    // Wrapped HTML built from the rendered template html.
    expect(mockWrapEmailHtml).toHaveBeenCalledWith(
      '<p>report</p>',
      'Acme Charging',
      '<wrap>{{{content}}}</wrap>',
      expect.objectContaining({ companyName: 'Acme Charging', reportName: 'Daily Sessions' }),
    );
    // Email dispatched with CSV attachment and wrapped HTML.
    expect(mockSendEmail).toHaveBeenCalledWith(
      SMTP,
      'ops@evtivity.com',
      'Your scheduled report',
      'plain body',
      '<wrap><p>report</p></wrap>',
      [
        {
          filename: 'sessions.csv',
          content: expect.any(Buffer),
          contentType: 'text/csv',
        },
      ],
    );
    // Notification row persisted as 'sent'.
    const insertCall = clientCalls.find((c) => String(c[0]).includes('INSERT INTO notifications'));
    expect(insertCall).toBeDefined();
    expect(insertCall).toContain('sent');
    expect(log.error).not.toHaveBeenCalled();
  });

  it('uses default company name when the company.name setting is absent', async () => {
    setupDbResults(
      [makeSchedule()],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('x'),
          fileName: 'r.csv',
        },
      ],
    );
    setupClientResults([], []); // empty company.name rows
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<wrapped>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockWrapEmailHtml).toHaveBeenCalledWith(
      '<p>h</p>',
      'EVtivity CSMS',
      null,
      expect.objectContaining({ companyName: 'EVtivity CSMS' }),
    );
  });

  it('selects the xlsx content type for xlsx-format reports', async () => {
    setupDbResults(
      [makeSchedule({ format: 'xlsx' })],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'xlsx',
          fileData: Buffer.from('xl'),
          fileName: 'r.xlsx',
        },
      ],
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockSendEmail).toHaveBeenCalledWith(SMTP, 'ops@evtivity.com', 's', 'b', '<w>', [
      expect.objectContaining({
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    ]);
  });

  it('falls back to octet-stream content type for an unknown format', async () => {
    setupDbResults(
      [makeSchedule({ format: 'json' })],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'json',
          fileData: Buffer.from('{}'),
          fileName: 'r.json',
        },
      ],
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockSendEmail).toHaveBeenCalledWith(SMTP, 'ops@evtivity.com', 's', 'b', '<w>', [
      expect.objectContaining({ contentType: 'application/octet-stream' }),
    ]);
  });

  it('records a failed notification status when sendEmail returns false', async () => {
    setupDbResults(
      [makeSchedule()],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('x'),
          fileName: 'r.csv',
        },
      ],
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(false);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    const insertCall = clientCalls.find((c) => String(c[0]).includes('INSERT INTO notifications'));
    expect(insertCall).toBeDefined();
    expect(insertCall).toContain('failed');
  });

  it('records the generated report with actor system', async () => {
    setupDbResults([makeSchedule({ recipientEmails: [] })]);
    const log = makeLog();

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(log);

    expect(mockWriteReportGeneratedAudit).toHaveBeenCalledTimes(1);
    expect(mockWriteReportGeneratedAudit).toHaveBeenCalledWith(
      {
        reportId: 'report-id-123',
        name: 'Daily Sessions',
        reportType: 'sessions',
        format: 'csv',
        filters: { siteId: 'site_1' },
        siteScope: ['site_1'],
        columns: expect.any(Object) as object,
        scheduleId: 'sch_1',
      },
      { actor: 'system', actorLabel: 'report-scheduler' },
      log,
    );
  });

  it('writes no generated row when the run is skipped', async () => {
    mockScheduleSkipReason.mockResolvedValue('creator_inactive');
    setupDbResults([makeSchedule()], []);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockWriteReportGeneratedAudit).not.toHaveBeenCalled();
  });

  it('never runs an on-demand type from a schedule row (review EX-I3)', async () => {
    setupDbResults([makeSchedule({ reportType: 'invoicePdfs' })], []);
    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());
    expect(mockQueueReport).not.toHaveBeenCalled();
  });

  it('treats null filters as an empty object', async () => {
    setupDbResults([makeSchedule({ filters: null, recipientEmails: [] })]);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP });

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockQueueReport).toHaveBeenCalledWith(
      expect.objectContaining({ filters: {} }),
      expect.any(Function),
    );
  });

  it.each([
    'no_creator',
    'creator_missing',
    'creator_inactive',
    'creator_lacks_reports_read',
    'creator_lacks_report_permission',
    'creator_role_excludes_report',
  ])('skips the run with a warning and moves to the next run (%s)', async (reason) => {
    mockScheduleSkipReason.mockResolvedValue(reason);
    setupDbResults([makeSchedule()], []);
    const log = makeLog();

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(log);

    // The report type's own permissions and the type go with the check (sessions: none).
    expect(mockScheduleSkipReason).toHaveBeenCalledWith('usr_1', [], 'sessions');
    expect(mockQueueReport).not.toHaveBeenCalled();
    expect(mockScheduleRunScope).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockComputeNextRunAt).toHaveBeenCalledWith('daily', null, null, {
      // The next run comes after the one just done, also when this clock is ahead.
      dueAt: new Date('2026-01-01T06:00:00Z'),
    });
    expect(log.warn).toHaveBeenCalledWith(
      { scheduleId: 'sch_1', createdById: 'usr_1', reason },
      'Scheduled report skipped, its creator cannot read this report',
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('skips a finance report whose creator no longer reaches every site', async () => {
    mockScheduleRunScope.mockResolvedValueOnce(['site_1']);
    setupDbResults([makeSchedule({ reportType: 'invoices', siteScope: null })], []);
    const log = makeLog();

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(log);

    expect(mockQueueReport).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockComputeNextRunAt).toHaveBeenCalledWith('daily', null, null, {
      // The next run comes after the one just done, also when this clock is ahead.
      dueAt: new Date('2026-01-01T06:00:00Z'),
    });
    expect(log.warn).toHaveBeenCalledWith(
      { scheduleId: 'sch_1', createdById: 'usr_1', reason: 'creator_lost_all_sites' },
      'Scheduled report skipped, its creator cannot read this report',
    );
  });

  it('runs a finance report for a creator with every site', async () => {
    mockScheduleRunScope.mockResolvedValueOnce(null);
    setupDbResults([makeSchedule({ reportType: 'invoices', siteScope: null })], []);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockQueueReport).toHaveBeenCalledWith(
      expect.objectContaining({ reportType: 'invoices', siteScope: null }),
      expect.any(Function),
    );
  });

  it('returns before emailing when the schedule has no recipients', async () => {
    setupDbResults([makeSchedule({ recipientEmails: [] })]);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockGetNotificationSettings).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('returns before emailing when recipientEmails is null', async () => {
    setupDbResults([makeSchedule({ recipientEmails: null })]);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockGetNotificationSettings).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('skips email when SMTP is not configured', async () => {
    setupDbResults(
      [makeSchedule()],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('x'),
          fileName: 'r.csv',
        },
      ],
    );
    mockGetNotificationSettings.mockResolvedValue({ smtp: null });

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockRenderTemplate).not.toHaveBeenCalled();
  });

  it('emails without an attachment when the report never completes', async () => {
    setupDbResults(
      [makeSchedule()],
      [],
      [{ status: 'failed', fileData: null, fileName: null }], // waitForReport -> null
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    const log = makeLog();
    await reportSchedulerHandler(log);

    // No attachment passed (undefined as the 6th arg).
    expect(mockSendEmail).toHaveBeenCalledWith(
      SMTP,
      'ops@evtivity.com',
      's',
      'b',
      '<w>',
      undefined,
    );
    expect(log.warn).toHaveBeenCalledWith(
      { reportId: 'report-id-123' },
      'Scheduled report generation failed, skipping email attachment',
    );
  });

  it('sends plain body (no wrapped html) when the rendered template has no html', async () => {
    setupDbResults(
      [makeSchedule()],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: Buffer.from('x'),
          fileName: 'r.csv',
        },
      ],
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'plain only', html: null });
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockWrapEmailHtml).not.toHaveBeenCalled();
    expect(mockSendEmail).toHaveBeenCalledWith(
      SMTP,
      'ops@evtivity.com',
      's',
      'plain only',
      undefined,
      [expect.objectContaining({ filename: 'r.csv' })],
    );
    // The stored body falls back to rendered.body when wrappedHtml is undefined.
    const insertCall = clientCalls.find((c) => String(c[0]).includes('INSERT INTO notifications'));
    expect(insertCall).toBeDefined();
  });

  it('isolates a failing schedule and logs the error without aborting the tick', async () => {
    setupDbResults([makeSchedule()]);
    mockQueueReport.mockRejectedValue(new Error('queue exploded'));

    const { reportSchedulerHandler } = reportSchedulerModule;
    const log = makeLog();
    await expect(reportSchedulerHandler(log)).resolves.toBeUndefined();

    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: 'sch_1', error: expect.any(Error) }),
      'Failed to run scheduled report',
    );
  });

  it('continues processing other schedules when one fails (Promise.allSettled)', async () => {
    // Two due schedules; the first throws, the second succeeds end-to-end.
    setupDbResults(
      [makeSchedule({ id: 'sch_bad' }), makeSchedule({ id: 'sch_ok', recipientEmails: [] })],
      // sch_bad has no recipients path because queueReport throws first;
      // sch_ok queues then returns early (no recipients).
    );
    mockQueueReport.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('report-ok');

    const { reportSchedulerHandler } = reportSchedulerModule;
    const log = makeLog();
    await reportSchedulerHandler(log);

    expect(mockQueueReport).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledTimes(1);
    // The surviving schedule still advanced its next run.
    expect(mockComputeNextRunAt).toHaveBeenCalled();
  });

  it('emails without an attachment when the report row is missing entirely', async () => {
    setupDbResults(
      [makeSchedule()],
      [], // UPDATE reportSchedules
      [], // waitForReport SELECT returns no row -> null
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockSendEmail).toHaveBeenCalledWith(
      SMTP,
      'ops@evtivity.com',
      's',
      'b',
      '<w>',
      undefined,
    );
  });

  it('polls until the report completes, sleeping between pending statuses', async () => {
    vi.useFakeTimers();
    try {
      setupDbResults(
        [makeSchedule()],
        [], // UPDATE reportSchedules
        [{ status: 'processing', fileData: null, fileName: null }], // poll 1: not done -> sleep
        [
          {
            status: 'completed',
            reportType: 'sessions',
            format: 'csv',
            fileData: Buffer.from('x'),
            fileName: 'r.csv',
          },
        ], // poll 2: done
      );
      setupClientResults([{ value: 'Acme' }], []);
      mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
      mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
      mockWrapEmailHtml.mockReturnValue('<w>');
      mockSendEmail.mockResolvedValue(true);

      const { reportSchedulerHandler } = reportSchedulerModule;
      const promise = reportSchedulerHandler(makeLog());
      // Advance past the 5s poll interval so the second poll runs.
      await vi.advanceTimersByTimeAsync(5000);
      await promise;

      // The CSV from the second (completed) poll was attached.
      expect(mockSendEmail).toHaveBeenCalledWith(SMTP, 'ops@evtivity.com', 's', 'b', '<w>', [
        expect.objectContaining({ filename: 'r.csv', contentType: 'text/csv' }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up after the poll timeout and emails without an attachment', async () => {
    vi.useFakeTimers();
    try {
      // dueSchedules + UPDATE, then 60 pending polls. The chain mock returns
      // [] for any call past the queued results, and an empty SELECT means a
      // missing report -> early null. To keep the loop running we hand every
      // poll a non-terminal 'processing' row by re-arming the mock.
      const pendingRow = { status: 'processing', fileData: null, fileName: null };
      const pollResults = Array.from({ length: 60 }, () => [pendingRow]);
      // Then the recipient language lookup (no user account: en).
      setupDbResults([makeSchedule()], [], ...pollResults, []);
      setupClientResults([{ value: 'Acme' }], []);
      mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
      mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
      mockWrapEmailHtml.mockReturnValue('<w>');
      mockSendEmail.mockResolvedValue(true);

      const { reportSchedulerHandler } = reportSchedulerModule;
      const log = makeLog();
      const promise = reportSchedulerHandler(log);
      // 60 polls * 5s interval drains the loop to the timeout branch.
      await vi.advanceTimersByTimeAsync(60 * 5000);
      await promise;

      expect(log.warn).toHaveBeenCalledWith(
        { reportId: 'report-id-123' },
        'Scheduled report did not complete within timeout',
      );
      expect(mockSendEmail).toHaveBeenCalledWith(
        SMTP,
        'ops@evtivity.com',
        's',
        'b',
        '<w>',
        undefined,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a completed report with no file data as no attachment', async () => {
    setupDbResults(
      [makeSchedule()],
      [],
      [
        {
          status: 'completed',
          reportType: 'sessions',
          format: 'csv',
          fileData: null,
          fileName: null,
        },
      ], // completed but empty -> null
    );
    setupClientResults([{ value: 'Acme' }], []);
    mockGetNotificationSettings.mockResolvedValue({ smtp: SMTP, emailWrapperTemplate: null });
    mockRenderTemplate.mockResolvedValue({ subject: 's', body: 'b', html: '<p>h</p>' });
    mockWrapEmailHtml.mockReturnValue('<w>');
    mockSendEmail.mockResolvedValue(true);

    const { reportSchedulerHandler } = reportSchedulerModule;
    await reportSchedulerHandler(makeLog());

    expect(mockSendEmail).toHaveBeenCalledWith(
      SMTP,
      'ops@evtivity.com',
      's',
      'b',
      '<w>',
      undefined,
    );
  });
});
