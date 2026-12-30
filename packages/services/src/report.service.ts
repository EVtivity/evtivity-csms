// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, lt, sql } from 'drizzle-orm';
import {
  db,
  reports,
  reportSchedules,
  reportScheduleAuditLog,
  users,
  getSystemTimezone,
  writeAudit,
} from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { isUiLanguage, type UiLanguage } from '@evtivity/lib/languages';
import {
  DRIVER_REPORT_UI_FILTERS,
  ReportGeneratorRegistry,
  STATION_REPORT_UI_FILTERS,
  TABLE_REPORT_FORMATS,
} from './report-registry.js';
import type {
  ReportColumnAccess,
  ReportFormat,
  ReportGeneratorContext,
  ReportGeneratorResult,
  ReportUiFilter,
} from './report-registry.js';
import type { ReportSiteScope } from './report-scope.js';
import { scheduleAuditScope, withReportAccess, type ReportAuditActor } from './report-audit.js';
import { generateNeviReport, neviFiltersError } from './report-generators/nevi-report.js';
import { reportDay } from './report-generators/report-dates.js';
import { generateRevenueReport } from './report-generators/revenue-report.js';
import { generateEnergyReport } from './report-generators/energy-report.js';
import { generateSessionsReport } from './report-generators/sessions-report.js';
import { generateUtilizationReport } from './report-generators/utilization-report.js';
import { generateStationHealthReport } from './report-generators/station-health-report.js';
import { generateSustainabilityReport } from './report-generators/sustainability-report.js';
import { generateDriverActivityReport } from './report-generators/driver-activity-report.js';
import { generateTariffUsageReport } from './report-generators/tariff-usage-report.js';
import {
  generateInvoicesReport,
  generateOutstandingInvoicesReport,
} from './report-generators/invoices-report.js';
import {
  generateInvoiceRevenueReport,
  revenueFiltersError,
} from './report-generators/invoice-revenue-report.js';
import { generateInvoiceTaxReport } from './report-generators/invoice-tax-report.js';
import {
  generateInvoicePdfsReport,
  invoicePdfsVolumeError,
} from './report-generators/invoice-pdfs-report.js';
import { generateReceivedPaymentsReport } from './report-generators/received-payments-report.js';
import { generateRefundsReport } from './report-generators/refunds-report.js';
import { financeFiltersError } from './report-generators/finance-filters.js';

const log = createLogger('reports');

/** What a schedule has done already, so that it does not run twice. */
export interface PastRun {
  /**
   * The due time of the run just done. The next one comes after it, also while the clock of the
   * worker is ahead of the database.
   */
  dueAt?: Date | null;
  /** When the schedule, unchanged in its frequency, last ran: at most one run a month. */
  lastRunAt?: Date | null;
}

/**
 * The next run of a report schedule: the first day of its frequency whose 6 AM
 * in the company time zone is still to come, today included. A month without
 * the day (29 to 31 of older schedules) takes its last day. Computed by
 * Postgres, so daylight saving and month ends are right whatever the time zone
 * of the API or worker host.
 */
export async function computeNextRunAtInTz(
  frequency: string,
  dayOfWeek: number | null,
  dayOfMonth: number | null,
  past: PastRun = {},
): Promise<Date> {
  const tz = await getSystemTimezone();
  const dow = dayOfWeek ?? 1;
  const dom = dayOfMonth ?? 1;
  const dueAt = past.dueAt?.toISOString() ?? null;
  const lastRunAt = past.lastRunAt?.toISOString() ?? null;
  // 62 days hold a run of every frequency, also when this month is left out.
  const rows = await db.execute(sql`
    SELECT min(run.at) AS next_run_at
    FROM (SELECT GREATEST(now(), ${dueAt}::timestamptz) AS at) after
    CROSS JOIN LATERAL generate_series(
      date_trunc('day', after.at AT TIME ZONE ${tz}),
      date_trunc('day', after.at AT TIME ZONE ${tz}) + interval '62 days',
      interval '1 day'
    ) AS d(day)
    CROSS JOIN LATERAL (SELECT (d.day + interval '6 hours') AT TIME ZONE ${tz} AS at) run
    WHERE run.at > after.at
      AND CASE ${frequency}::text
        -- Postgres dow: 0=Sun..6=Sat, matching JS getDay()
        WHEN 'weekly' THEN extract(dow from d.day) = ${dow}::int
        WHEN 'monthly' THEN
          extract(day from d.day) = LEAST(
            ${dom}::int,
            extract(day from date_trunc('month', d.day) + interval '1 month' - interval '1 day')
          )
          AND (
            ${lastRunAt}::timestamptz IS NULL
            OR date_trunc('month', d.day)
              > date_trunc('month', ${lastRunAt}::timestamptz AT TIME ZONE ${tz})
          )
        ELSE true
      END
      -- A changed time zone or day never repeats the run of a few hours ago.
      AND (
        ${lastRunAt}::timestamptz IS NULL
        OR run.at > ${lastRunAt}::timestamptz + interval '12 hours'
      )
  `);
  // db.execute returns timestamptz columns as strings rather than Date
  // objects (unlike the type-aware db.select path). Drizzle's INSERT path
  // calls .toISOString() on the value, so we have to coerce to Date here.
  const row = (rows as unknown as Array<{ next_run_at: Date | string | null }>)[0];
  if (row?.next_run_at == null) {
    throw new Error('Failed to compute next_run_at');
  }
  return row.next_run_at instanceof Date ? row.next_run_at : new Date(row.next_run_at);
}

/** Built-in report types. The API validates requests against this list. */
export const REPORT_TYPES = [
  'nevi',
  'revenue',
  'energy',
  'sessions',
  'utilization',
  'stationHealth',
  'sustainability',
  'driverActivity',
  'tariffUsage',
  'invoices',
  'outstandingInvoices',
  'invoiceRevenue',
  'invoiceTax',
  'invoicePdfs',
  'receivedPayments',
  'refunds',
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

// The worker generates every report (`reports` queue); the API only stores and
// announces it. Schedules render ad hoc files with renderReport, so the built-in
// generators are registered here, once per process, rather than at startup.
export const reportGenerators = new ReportGeneratorRegistry();

// Registration order is the order the CSMS lists the types in.
// Revenue needs payments:read, driver activity (names, emails, spend)
// drivers:read and tariff usage (the pricing setup) pricing:read on top of reports:*.
// A role whose ceiling holds no station data (the Finance Manager) gets none of these
// (STATION_DATA_REPORT_TYPES, reportTypeWithinCeilings in @evtivity/lib).
for (const [type, generate, requiredPermissions, uiFilters] of [
  ['revenue', generateRevenueReport, ['payments:read'], STATION_REPORT_UI_FILTERS],
  ['utilization', generateUtilizationReport, [], STATION_REPORT_UI_FILTERS],
  ['energy', generateEnergyReport, [], STATION_REPORT_UI_FILTERS],
  ['stationHealth', generateStationHealthReport, [], STATION_REPORT_UI_FILTERS],
  ['sessions', generateSessionsReport, [], DRIVER_REPORT_UI_FILTERS],
  ['sustainability', generateSustainabilityReport, [], STATION_REPORT_UI_FILTERS],
  ['driverActivity', generateDriverActivityReport, ['drivers:read'], DRIVER_REPORT_UI_FILTERS],
  ['tariffUsage', generateTariffUsageReport, ['pricing:read'], STATION_REPORT_UI_FILTERS],
] as const) {
  reportGenerators.register({
    type,
    generate,
    formats: TABLE_REPORT_FORMATS,
    generateFromUi: true,
    requiredPermissions,
    uiFilters,
  });
}

// The finance exports (GitHub discussion 80): company-wide money, so all-site requesters
// only. Invoice content needs invoices:read, ledger and refund data payments:read.
const FINANCE_LIST_FORMATS = ['csv', 'xlsx'] as const satisfies readonly ReportFormat[];
const INVOICE_LIST_FILTERS = [
  'periodBasis',
  'status',
  'recipientType',
  'paymentMethod',
] as const satisfies readonly ReportUiFilter[];
for (const [type, generate, requiredPermissions, uiFilters] of [
  ['invoices', generateInvoicesReport, ['invoices:read'], INVOICE_LIST_FILTERS],
  [
    'outstandingInvoices',
    generateOutstandingInvoicesReport,
    ['invoices:read'],
    ['periodBasis', 'recipientType', 'paymentMethod'],
  ],
  ['invoiceRevenue', generateInvoiceRevenueReport, ['invoices:read'], ['groupBy']],
  ['invoiceTax', generateInvoiceTaxReport, ['invoices:read'], ['periodBasis', 'recipientType']],
  ['receivedPayments', generateReceivedPaymentsReport, ['payments:read'], ['paymentMethod']],
  ['refunds', generateRefundsReport, ['payments:read'], ['refundSource']],
] as const) {
  const accepted: readonly ReportUiFilter[] = uiFilters;
  reportGenerators.register({
    type,
    generate,
    formats: FINANCE_LIST_FORMATS,
    generateFromUi: true,
    requiredPermissions,
    allSites: true,
    uiFilters: accepted,
    validateFilters: (filters) =>
      financeFiltersError(filters, accepted) ??
      (type === 'invoiceRevenue' ? revenueFiltersError(filters) : null),
  });
}
reportGenerators.register({
  type: 'invoicePdfs',
  generate: generateInvoicePdfsReport,
  formats: ['zip'],
  generateFromUi: true,
  requiredPermissions: ['invoices:read'],
  allSites: true,
  // A ZIP of up to 2000 PDFs is too large for an email attachment: on demand only.
  schedulable: false,
  uiFilters: INVOICE_LIST_FILTERS,
  validateFilters: (filters) => financeFiltersError(filters, INVOICE_LIST_FILTERS),
  volumeError: invoicePdfsVolumeError,
});

/**
 * The permissions a report needs on top of reports:*: its type's own (none for an
 * unknown type), and drivers:read with a driver filter, which picks one driver's sessions
 * out. Every check of a requester or a schedule owner passes the filters of the report.
 */
export function reportRequiredPermissions(
  reportType: string,
  filters: Record<string, unknown> = {},
): readonly string[] {
  const ofType = reportGenerators.get(reportType)?.requiredPermissions ?? [];
  return filters['driverId'] == null ? ofType : [...new Set([...ofType, 'drivers:read'])];
}
reportGenerators.register({
  type: 'nevi',
  generate: generateNeviReport,
  // The EV-ChART template is an XLSX workbook. Its quarter and year come from
  // the NEVI Compliance tab, so the Generate and Schedules tabs do not offer it.
  formats: ['xlsx'],
  generateFromUi: false,
  validateFilters: neviFiltersError,
  // The EV-ChART template is fixed (no column can be left out) and holds the
  // payment method and the station cost tabs: payments:read.
  requiredPermissions: ['payments:read'],
  // The filing covers every station of the requester's sites.
  uiFilters: [],
});

/** Whether a report type holds company-wide money, so only all-site requesters may run it. */
export function reportCoversAllSites(reportType: string): boolean {
  return reportGenerators.get(reportType)?.allSites === true;
}

/** Whether a schedule may run the report type (false for an unknown type). */
export function reportSchedulable(reportType: string): boolean {
  const descriptor = reportGenerators.get(reportType);
  return descriptor != null && descriptor.schedulable !== false;
}

/** Why the report would be too large for one file, or null when it fits. */
export async function reportVolumeError(
  reportType: string,
  filters: Record<string, unknown>,
): Promise<string | null> {
  return (await reportGenerators.get(reportType)?.volumeError?.(filters)) ?? null;
}

export interface ReportTypeInfo {
  type: string;
  formats: readonly ReportFormat[];
  generateFromUi: boolean;
  schedulable: boolean;
  filters: readonly ReportUiFilter[];
}

/** The registered report types, for the CSMS report pages. */
export function listReportTypes(): ReportTypeInfo[] {
  return reportGenerators
    .list()
    .map(({ type, formats, generateFromUi, schedulable, uiFilters }) => ({
      type,
      formats,
      generateFromUi,
      schedulable: schedulable !== false,
      filters: uiFilters ?? STATION_REPORT_UI_FILTERS,
    }));
}

/** Why the filters cannot produce this report type, or null when they can. */
export function reportFiltersError(
  reportType: string,
  filters: Record<string, unknown>,
): string | null {
  const dateFrom = filters['dateFrom'];
  const dateTo = filters['dateTo'];
  const fromDay = dateFrom == null ? null : reportDay(dateFrom);
  const toDay = dateTo == null ? null : reportDay(dateTo);
  if (
    fromDay === undefined ||
    toDay === undefined ||
    (fromDay != null && toDay != null && fromDay > toDay)
  ) {
    return 'dateFrom and dateTo must be YYYY-MM-DD days, dateFrom on or before dateTo';
  }
  const descriptor = reportGenerators.get(reportType);
  // Never run wider than asked for: only the reports that list drivers take a driver.
  if (filters['driverId'] != null && descriptor?.uiFilters?.includes('driverId') !== true) {
    return 'driverId does not apply to this report';
  }
  return descriptor?.validateFilters?.(filters) ?? null;
}

/**
 * Moves every enabled schedule to its next 06:00 in the company time zone after
 * the time zone changed, so a run never resolves its days at a time computed in
 * the old zone. One `updated` audit row per schedule that moved. Call it after
 * the settings cache is cleared. Returns the number of schedules moved.
 */
export async function rescheduleReportSchedules(actor: ReportAuditActor): Promise<number> {
  const schedules = await db
    .select({
      id: reportSchedules.id,
      frequency: reportSchedules.frequency,
      dayOfWeek: reportSchedules.dayOfWeek,
      dayOfMonth: reportSchedules.dayOfMonth,
      nextRunAt: reportSchedules.nextRunAt,
      lastRunAt: reportSchedules.lastRunAt,
      siteScope: reportSchedules.siteScope,
      reportType: reportSchedules.reportType,
      filters: reportSchedules.filters,
    })
    .from(reportSchedules)
    .where(eq(reportSchedules.isEnabled, true));
  let moved = 0;
  for (const schedule of schedules) {
    const nextRunAt = await computeNextRunAtInTz(
      schedule.frequency,
      schedule.dayOfWeek,
      schedule.dayOfMonth,
      { lastRunAt: schedule.lastRunAt },
    );
    if (schedule.nextRunAt?.getTime() === nextRunAt.getTime()) continue;
    const [updated] = await db
      .update(reportSchedules)
      .set({ nextRunAt, updatedAt: sql`now()` })
      .where(and(eq(reportSchedules.id, schedule.id), eq(reportSchedules.isEnabled, true)))
      .returning({ id: reportSchedules.id });
    if (updated == null) continue;
    moved++;
    await writeAudit(
      { table: reportScheduleAuditLog, idColumn: 'report_schedule_id' },
      {
        entityId: String(schedule.id),
        entityIdSnapshot: String(schedule.id),
        action: 'updated',
        ...actor,
        before: withReportAccess({ nextRunAt: schedule.nextRunAt }, scheduleAuditScope(schedule)),
        after: withReportAccess({ nextRunAt }, scheduleAuditScope(schedule)),
        notes: 'Next run moved to the new company time zone',
      },
      db,
      log,
    );
  }
  return moved;
}

/**
 * Logs a date filter the generators leave out because it is no YYYY-MM-DD
 * day, so a report that runs over more days than asked for is traceable.
 */
export function warnRefusedDateFilters(reportId: string, filters: Record<string, unknown>): void {
  for (const field of ['dateFrom', 'dateTo'] as const) {
    const value = filters[field];
    if (value != null && reportDay(value) === undefined) {
      log.warn(
        { reportId, field, value },
        'Report date filter is no YYYY-MM-DD day, the report runs without it',
      );
    }
  }
}

/**
 * The language of an operator's report files: the user's stored UI language,
 * English for an unknown user or an unsupported value.
 */
export async function operatorReportLanguage(userId: string | null): Promise<UiLanguage> {
  if (userId == null || userId === '') return 'en';
  const [user] = await db
    .select({ language: users.language })
    .from(users)
    .where(eq(users.id, userId));
  return isUiLanguage(user?.language) ? user.language : 'en';
}

/**
 * Builds a report file without storing it. The scheduled report email uses it
 * for recipients whose language differs from the stored report's, with the
 * stored report's site scope and the schedule owner's column access. Throws for an unknown report type or a generator
 * error.
 */
export async function renderReport(
  reportType: string,
  filters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
  context: ReportGeneratorContext = {},
): Promise<ReportGeneratorResult> {
  const descriptor = reportGenerators.get(reportType);
  if (descriptor == null) {
    throw new Error(`No generator registered for report type: ${reportType}`);
  }
  return descriptor.generate(filters, format, language, siteIds, access, context);
}

/**
 * Pub/sub channel the API announces a new report on; the worker turns each
 * message into a `reports` job. Payload: `{ reportId }`.
 */
export const REPORT_GENERATE_CHANNEL = 'report_generate';

/** A report still pending this long after it was created is queued again. */
export const REPORT_PENDING_RETRY_MS = 2 * 60_000;

/** A report still generating this long after it was created is marked failed. */
export const REPORT_GENERATING_TIMEOUT_MS = 30 * 60_000;

export const REPORT_TIMED_OUT_ERROR = 'Report generation timed out';

/** BullMQ job id of a report: one job per report, however often it is announced. */
export function reportJobId(reportId: string): string {
  return `report-${reportId}`;
}

/**
 * The format a report's file is written in: the asked format when the generator writes it,
 * else its first format (NEVI is always xlsx), so the row and the download match the file.
 */
export function reportFileFormat(reportType: string, format: string): string {
  const formats: readonly string[] | undefined = reportGenerators.get(reportType)?.formats;
  if (formats == null || formats.includes(format)) return format;
  return formats[0] ?? format;
}

/**
 * Stores a pending report and hands it to `dispatch`, which queues the
 * generation in the worker. A dispatch that fails is logged and the report
 * stays pending; the worker's report sweep queues it again. `siteScope` is
 * stored with the report: the generator covers only those sites (null: all),
 * and only users whose sites contain it see the report.
 */
export async function queueReport(
  params: {
    name: string;
    reportType: string;
    format: string;
    filters: Record<string, unknown>;
    userId: string | null;
    siteScope: ReportSiteScope;
    /** The columns the requester may see; stored with the report. */
    columns: ReportColumnAccess;
  },
  dispatch: (reportId: string) => Promise<void>,
): Promise<string> {
  const [row] = await db
    .insert(reports)
    .values({
      name: params.name,
      reportType: params.reportType,
      format: reportFileFormat(params.reportType, params.format),
      filters: params.filters,
      generatedById: params.userId,
      siteScope: params.siteScope == null ? null : [...params.siteScope],
      includesDriverData: params.columns.driverData,
      includesMoney: params.columns.money,
    })
    .returning({ id: reports.id });

  const reportId = row?.id;
  if (reportId == null) return '';

  try {
    await dispatch(reportId);
  } catch (err: unknown) {
    log.warn({ reportId, err }, 'Failed to queue report generation; the report sweep retries it');
  }

  return reportId;
}

/**
 * Generates a pending report. Only the caller that moves it from pending to
 * generating runs the generator, so a job delivered twice does the work once.
 * The final status is written only while the report is still generating, so a
 * report the sweep timed out stays failed.
 */
export async function generateReport(
  reportId: string,
  context: ReportGeneratorContext = {},
): Promise<void> {
  const [report] = await db
    .update(reports)
    .set({ status: 'generating' })
    .where(and(eq(reports.id, reportId), eq(reports.status, 'pending')))
    .returning({
      reportType: reports.reportType,
      format: reports.format,
      filters: reports.filters,
      generatedById: reports.generatedById,
      siteScope: reports.siteScope,
      includesDriverData: reports.includesDriverData,
      includesMoney: reports.includesMoney,
    });

  if (report == null) {
    log.debug({ reportId }, 'Report is not pending; skipping generation');
    return;
  }

  const stillGenerating = and(eq(reports.id, reportId), eq(reports.status, 'generating'));

  const generator = reportGenerators.get(report.reportType)?.generate;
  if (generator == null) {
    await db
      .update(reports)
      .set({
        status: 'failed',
        error: `No generator registered for report type: ${report.reportType}`,
        completedAt: sql`now()`,
      })
      .where(stillGenerating);
    return;
  }

  try {
    const filters = report.filters != null ? (report.filters as Record<string, unknown>) : {};
    warnRefusedDateFilters(reportId, filters);
    // On-demand reports are in the requesting operator's language; a scheduled
    // report's stored file is in the schedule creator's language.
    const language = await operatorReportLanguage(report.generatedById);
    // The report covers the sites stored with it (null: all sites), with the
    // columns stored with it: those the generating request (an API key's
    // scope included, the schedule owner for a scheduled run) may see.
    const result = await generator(
      filters,
      report.format,
      language,
      report.siteScope,
      { driverData: report.includesDriverData, money: report.includesMoney },
      context,
    );

    await db
      .update(reports)
      .set({
        status: 'completed',
        fileData: result.data,
        fileName: result.fileName,
        fileSize: result.data.length,
        completedAt: sql`now()`,
      })
      .where(stillGenerating);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error';
    log.error({ reportId, error: err }, 'Report generation failed');
    await db
      .update(reports)
      .set({
        status: 'failed',
        error: errorMsg.slice(0, 1000),
        completedAt: sql`now()`,
      })
      .where(stillGenerating);
  }
}

/**
 * Report sweep, run by the worker: returns the ids of reports still pending
 * after `REPORT_PENDING_RETRY_MS` (their queue message was lost) so they are
 * queued again, and marks failed the reports still generating after
 * `REPORT_GENERATING_TIMEOUT_MS` (the worker running them stopped).
 */
export async function sweepStaleReports(): Promise<{ pending: string[]; timedOut: number }> {
  const pendingBefore = new Date(Date.now() - REPORT_PENDING_RETRY_MS);
  const generatingBefore = new Date(Date.now() - REPORT_GENERATING_TIMEOUT_MS);

  const pendingRows = await db
    .select({ id: reports.id })
    .from(reports)
    .where(and(eq(reports.status, 'pending'), lt(reports.createdAt, pendingBefore)));

  const timedOutRows = await db
    .update(reports)
    .set({ status: 'failed', error: REPORT_TIMED_OUT_ERROR, completedAt: sql`now()` })
    .where(and(eq(reports.status, 'generating'), lt(reports.createdAt, generatingBefore)))
    .returning({ id: reports.id });

  return { pending: pendingRows.map((row) => row.id), timedOut: timedOutRows.length };
}
