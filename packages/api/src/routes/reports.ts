// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { z } from 'zod';
import { and, eq, desc, count, notInArray, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  client,
  db,
  reports,
  reportSchedules,
  reportStatusEnum,
  reportFrequencyEnum,
  chargingStations,
  drivers,
  reportScheduleAuditLog,
  writeAudit,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';

const SCHEDULE_AUDIT = { table: reportScheduleAuditLog, idColumn: 'report_schedule_id' } as const;

function sameAuditValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return JSON.stringify(a) === JSON.stringify(b);
}

// The worker generates the report; the API only announces it.
async function announceReport(reportId: string, email?: object): Promise<void> {
  await getPubSub().publish(
    REPORT_GENERATE_CHANNEL,
    JSON.stringify({ reportId, ...(email != null ? { email } : {}) }),
  );
}

// A report whose filters cannot produce it is refused now, not failed later in the job.
function assertReportFilters(reportType: string, filters: Record<string, unknown>): void {
  const error = reportFiltersError(reportType, filters);
  if (error != null) throw new ValidationError(error);
}

// A report too large for one file (the invoice PDF ZIP over 2000 invoices) is refused now.
async function assertReportVolume(
  reportType: string,
  filters: Record<string, unknown>,
): Promise<void> {
  const error = await reportVolumeError(reportType, filters);
  if (error != null) throw new ValidationError(error);
}

// The invoice PDF ZIP runs on demand only: a schedule would email up to 2000 PDFs.
function assertSchedulable(reportType: string): void {
  if (!reportSchedulable(reportType)) {
    throw new ValidationError('This report type runs on demand only, not on a schedule');
  }
}

// A relative period sets the dates itself, so it refuses fixed dates and NEVI.
function assertReportPeriod(
  reportType: string,
  period: ReportPeriod,
  filters: Record<string, unknown>,
): void {
  const error = reportPeriodError(reportType, period, filters);
  if (error != null) throw new ValidationError(error);
}

function withoutDates(filters: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(filters).filter(([key]) => key !== 'dateFrom' && key !== 'dateTo'),
  );
}

interface NotFoundBody {
  error: string;
  code: 'SITE_NOT_FOUND' | 'STATION_NOT_FOUND' | 'DRIVER_NOT_FOUND';
}

/**
 * The 404 for a site or station filter outside `scope` (null: all sites), or
 * null when the filters fit. A restricted scope never covers an unsited
 * station, and a station filter must name an existing station. A driver filter must name
 * an existing driver, at any site as in the driver list: the report itself holds only
 * the driver's sessions in `scope`.
 */
async function filterScopeError(
  filters: Record<string, unknown>,
  scope: ReportSiteScope,
): Promise<NotFoundBody | null> {
  const siteId = typeof filters['siteId'] === 'string' ? filters['siteId'] : null;
  if (siteId != null && !siteInScope(scope, siteId)) {
    return { error: 'Site not found', code: 'SITE_NOT_FOUND' };
  }
  const stationId = typeof filters['stationId'] === 'string' ? filters['stationId'] : null;
  if (stationId != null) {
    const [station] = await db
      .select({ siteId: chargingStations.siteId })
      .from(chargingStations)
      .where(eq(chargingStations.id, stationId));
    if (station == null || !siteInScope(scope, station.siteId)) {
      return { error: 'Station not found', code: 'STATION_NOT_FOUND' };
    }
  }
  const driverId = filters['driverId'];
  if (driverId != null) {
    const [driver] =
      typeof driverId === 'string'
        ? await db.select({ id: drivers.id }).from(drivers).where(eq(drivers.id, driverId))
        : [];
    if (driver == null) return { error: 'Driver not found', code: 'DRIVER_NOT_FOUND' };
  }
  return null;
}
import { zodSchema } from '../lib/zod-schema.js';
import {
  arrayResponse,
  successResponse,
  paginatedResponse,
  itemResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { paginationQuery } from '../lib/pagination.js';
import { reportListSort } from '../lib/sorts/report-list-sort.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  queueReport,
  computeNextRunAtInTz,
  listReportTypes,
  reportFiltersError,
  reportSchedulable,
  reportVolumeError,
  REPORT_GENERATE_CHANNEL,
  REPORT_TYPES,
} from '@evtivity/services/report.service';
import { REPORT_FORMATS, REPORT_UI_FILTERS } from '@evtivity/services/report-registry';
import {
  reportAuditScope,
  scheduleAuditScope,
  withReportAccess,
  writeReportDownloadedAudit,
  writeReportGeneratedAudit,
} from '@evtivity/services/report-audit';
import {
  intersectSiteScopes,
  siteScopeVisibleTo,
  type ReportSiteScope,
} from '@evtivity/services/report-scope';
import { decideScheduleRun } from '@evtivity/services/report-schedule-run';
import { SCHEDULE_DAY_OF_MONTH_MAX } from '@evtivity/lib/report-period';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { REPORT_PERIODS, type ReportPeriod } from '@evtivity/lib/report-period';
import { reportFiltersForPeriod, reportPeriodError } from '@evtivity/services/report-period';
import { ValidationError, getNotificationSettings } from '@evtivity/lib';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { authorize } from '../middleware/rbac.js';
import {
  permittedReportTypes,
  requestMayProduceReport,
  requestReportColumns,
} from '../lib/report-access.js';
import { siteInScope } from '../lib/site-scope.js';

const reportTypeItem = z
  .object({
    type: z.string().describe('Report type identifier'),
    formats: z
      .array(z.enum(REPORT_FORMATS))
      .describe('File formats the report is written in; another requested format gets the first'),
    generateFromUi: z
      .boolean()
      .describe('Whether the dashboard Generate and Schedules tabs offer this type'),
    schedulable: z
      .boolean()
      .describe('Whether a schedule may run this type (the invoice PDF ZIP runs on demand only)'),
    filters: z
      .array(z.enum(REPORT_UI_FILTERS))
      .describe(
        'Filters the type takes on top of the report period: siteId and stationId for station reports; driverId for the reports that list drivers (sessions, driverActivity), only with drivers:read; periodBasis (issued or billing), status, recipientType, paymentMethod, groupBy (month or period) and refundSource for the finance reports',
      ),
  })
  .loose();

const reportItem = z
  .object({
    id: z.string().describe('Identifier'),
    name: z.string().describe('Display name for the report'),
    reportType: z.enum(REPORT_TYPES).describe('Report type'),
    status: z.enum(reportStatusEnum.enumValues).describe('Generation lifecycle status'),
    format: z.enum(REPORT_FORMATS).describe('Output file format'),
    fileName: z.string().nullable().describe('Generated file name when ready'),
    fileSize: z.number().nullable().describe('Generated file size in bytes'),
    error: z.string().nullable().describe('Error message when generation failed'),
    siteScope: z
      .array(z.string())
      .nullable()
      .describe(
        'Site IDs the report covers (null: all sites). Site-restricted users see only reports whose scope is within their sites',
      ),
    createdAt: z.coerce.date().describe('Timestamp when the report was queued'),
    completedAt: z.coerce.date().nullable().describe('Timestamp when generation finished'),
  })
  .loose();

const reportDetail = reportItem
  .extend({
    filters: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Filter criteria the report was generated with'),
    generatedById: z.string().nullable().describe('User ID that requested the report'),
  })
  .loose();

const reportQueuedResponse = z
  .object({
    id: z.string().describe('Identifier of the queued report'),
    status: z.string().describe('Initial status (typically "pending")'),
    emailed: z
      .boolean()
      .optional()
      .describe('Run Now: the recipients of the schedule get the report by email'),
    notEmailed: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Run Now: why nobody is emailed (no_recipients, no_mail_server, or the reason the schedule does not run: no_creator, creator_missing, creator_inactive, creator_lacks_reports_read, creator_lacks_report_permission, creator_role_excludes_report, creator_lost_all_sites, creator_lost_sites, on_demand_only), null when they are',
      ),
  })
  .loose();

const reportPeriodField = z
  .enum(REPORT_PERIODS)
  .describe(
    'Period each run covers, resolved at run time in the company time zone (system.timezone) with weeks starting on company.weekStart. custom uses filters.dateFrom and filters.dateTo; every other period refuses them. NEVI reports take only custom',
  );

const scheduleItem = z
  .object({
    id: z.string().describe('Identifier'),
    name: z.string().describe('Display name'),
    reportType: z.enum(REPORT_TYPES).describe('Report type to generate'),
    format: z.enum(REPORT_FORMATS).describe('Output file format'),
    frequency: z.enum(reportFrequencyEnum.enumValues).describe('How often the report runs'),
    dayOfWeek: z
      .number()
      .nullable()
      .describe('Day of week for weekly schedules (0=Sunday, 6=Saturday)'),
    dayOfMonth: z
      .number()
      .nullable()
      .describe(
        'Day of month for monthly schedules (1-28). An older schedule can hold 29 to 31 and runs on the last day of a shorter month',
      ),
    filters: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Filter criteria applied each run; without drivers:read the driverId is left out'),
    filteredByDriver: z
      .boolean()
      .describe('The reports cover one driver only, also when filters leaves the driverId out'),
    reportPeriod: reportPeriodField,
    recipientEmails: z
      .array(z.string())
      .describe('Email addresses that receive the generated report'),
    isEnabled: z.boolean().describe('Whether the schedule is active'),
    siteScope: z
      .array(z.string())
      .nullable()
      .describe(
        "Site IDs the scheduled reports cover (null: all sites), set from the creator's site access and never changed by an update. Site-restricted users see only schedules whose scope is within their sites",
      ),
    nextRunAt: z.coerce.date().nullable().describe('Timestamp of the next scheduled run'),
    createdAt: z.coerce.date().describe('Timestamp when created'),
    updatedAt: z.coerce.date().describe('Timestamp when last modified'),
  })
  .loose();

const generateBody = z.object({
  name: z.string().min(1).max(255),
  reportType: z.enum(REPORT_TYPES).describe('Report type identifier'),
  format: z.enum(REPORT_FORMATS).describe('Output file format'),
  filters: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Key-value filter criteria for the report'),
  reportPeriod: reportPeriodField.optional(),
});

const reportListQuery = paginationQuery.extend({
  reportType: z.enum(REPORT_TYPES).optional().describe('Filter by report type'),
  ...reportListSort.query,
});

const createScheduleBody = z.object({
  name: z.string().min(1).max(255),
  reportType: z.enum(REPORT_TYPES).describe('Report type identifier'),
  format: z.enum(REPORT_FORMATS).describe('Output file format'),
  frequency: z.enum(reportFrequencyEnum.enumValues).describe('How often the report runs'),
  dayOfWeek: z
    .number()
    .int()
    .min(0)
    .max(6)
    .optional()
    .describe('Day of week for weekly schedules (0=Sunday, 6=Saturday)'),
  dayOfMonth: z
    .number()
    .int()
    .min(1)
    .max(SCHEDULE_DAY_OF_MONTH_MAX)
    .optional()
    .describe('Day of month for monthly schedules (1-28), a day every month has'),
  filters: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Key-value filter criteria for the report'),
  reportPeriod: reportPeriodField.optional(),
  recipientEmails: z
    .array(z.email().max(EMAIL_ADDRESS_MAX))
    .max(50)
    .optional()
    .describe('Email addresses to receive the generated report'),
});

const updateScheduleBody = createScheduleBody.partial().extend({
  isEnabled: z.boolean().optional().describe('Whether the schedule is active'),
});

/**
 * A schedule as the caller may read it: without drivers:read the driver of its filter is left
 * out, and only `filteredByDriver` says that there is one.
 */
async function scheduleView<T extends { filters: unknown }>(
  request: FastifyRequest,
  rows: readonly T[],
): Promise<(T & { filteredByDriver: boolean })[]> {
  const { driverData } = await requestReportColumns(request);
  return rows.map((row) => {
    const filters = row.filters as Record<string, unknown> | null | undefined;
    const filteredByDriver = filters?.['driverId'] != null;
    if (driverData || !filteredByDriver) return { ...row, filteredByDriver };
    const shown = Object.entries(filters).filter(([key]) => key !== 'driverId');
    return { ...row, filters: Object.fromEntries(shown), filteredByDriver };
  });
}

/**
 * The schedules the caller may see, list, change, delete or run: only of the report types it
 * may produce. A hidden one answers like a missing one.
 */
async function scheduleTypeVisibleTo(request: FastifyRequest): Promise<SQL | undefined> {
  const permitted = await permittedReportTypes(request);
  const hidden = listReportTypes()
    .map((t) => t.type)
    .filter((type) => !permitted.has(type));
  return hidden.length > 0 ? notInArray(reportSchedules.reportType, hidden) : undefined;
}

/**
 * Refuses a report the caller may not produce: 403 INSUFFICIENT_PERMISSIONS
 * without the report type's own permissions (revenue: payments:read, driver
 * activity: drivers:read) or, with a driver filter, without drivers:read, under a role ceiling without the type's data (the Finance
 * Manager and a station data report) or, for a finance report, without access to every site, 404
 * SITE_NOT_FOUND for a user with no site (its report would have an empty
 * scope, which would show to nobody but all-site users). Returns true
 * when it answered.
 */
async function refuseReport(
  request: FastifyRequest,
  reply: FastifyReply,
  reportType: string,
  filters: Record<string, unknown>,
  siteIds: readonly string[] | null,
): Promise<boolean> {
  if (!(await requestMayProduceReport(request, reportType, filters))) {
    await reply
      .status(403)
      .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
    return true;
  }
  if (siteIds != null && siteIds.length === 0) {
    await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
    return true;
  }
  return false;
}

/**
 * Condition that hides stored reports the caller may not read: a type it may
 * not generate (a revenue or driver activity report holds money or personal
 * data its own permission guards), or a file that holds driver or money
 * columns the caller may not see (another user generated it with wider
 * permissions). Undefined when the caller may read every report.
 */
async function reportReadable(request: FastifyRequest): Promise<SQL | undefined> {
  const permitted = await permittedReportTypes(request);
  const denied = listReportTypes()
    .map((t) => t.type)
    .filter((type) => !permitted.has(type));
  const columns = await requestReportColumns(request);
  const conditions: SQL[] = [];
  if (denied.length > 0) conditions.push(notInArray(reports.reportType, denied));
  if (!columns.driverData) conditions.push(eq(reports.includesDriverData, false));
  if (!columns.money) conditions.push(eq(reports.includesMoney, false));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

const scheduleParams = z.object({
  id: z.coerce.number().int().min(1).describe('Report schedule ID'),
});

export function reportRoutes(app: FastifyInstance): void {
  // List reports
  app.get(
    '/reports',
    {
      onRequest: [authorize('reports:read')],
      schema: {
        tags: ['Reports'],
        summary: 'List reports',
        description:
          'Site-restricted users see only reports generated within their sites; all-site users see every report. Reports of a type whose required permissions the caller lacks (GET /v1/reports/types leaves it out) are not listed.',
        operationId: 'listReports',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(reportListQuery),
        response: { 200: paginatedResponse(reportItem) },
      },
    },
    async (request) => {
      const query = request.query as z.infer<typeof reportListQuery>;
      const { page, limit, reportType } = query;
      const offset = (page - 1) * limit;
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);

      const conditions = [];
      if (reportType) {
        conditions.push(eq(reports.reportType, reportType));
      }
      const visible = siteScopeVisibleTo(reports.siteScope, userScope);
      if (visible != null) conditions.push(visible);
      const readable = await reportReadable(request);
      if (readable != null) conditions.push(readable);
      const whereClause =
        conditions.length > 0 ? sql`${sql.join(conditions, sql` AND `)}` : undefined;

      const [dataResult, countResult] = await Promise.all([
        db
          .select({
            id: reports.id,
            name: reports.name,
            reportType: reports.reportType,
            status: reports.status,
            format: reports.format,
            fileName: reports.fileName,
            fileSize: reports.fileSize,
            error: reports.error,
            siteScope: reports.siteScope,
            createdAt: reports.createdAt,
            completedAt: reports.completedAt,
          })
          .from(reports)
          .where(whereClause)
          .orderBy(...reportListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ count: count() }).from(reports).where(whereClause),
      ]);

      return {
        data: dataResult,
        total: countResult[0]?.count ?? 0,
      } satisfies PaginatedResponse<(typeof dataResult)[number]>;
    },
  );

  app.get(
    '/reports/types',
    {
      onRequest: [authorize('reports:read')],
      schema: {
        tags: ['Reports'],
        summary: 'List report types',
        operationId: 'listReportTypes',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(reportTypeItem) },
      },
    },
    async (request) => {
      // Only the types the caller may produce (requiredPermissions).
      const permitted = await permittedReportTypes(request);
      return listReportTypes().filter(({ type }) => permitted.has(type));
    },
  );

  // Get single report metadata
  app.get(
    '/reports/:id',
    {
      onRequest: [authorize('reports:read')],
      schema: {
        tags: ['Reports'],
        summary: 'Get a report by ID',
        description:
          "Returns 404 REPORT_NOT_FOUND for a report outside the site-restricted user's sites, or of a type whose required permissions the caller lacks.",
        operationId: 'getReport',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(reportDetail),
          404: errorWith('Report not found', [ERROR_CODES.REPORT_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);

      const [report] = await db
        .select({
          id: reports.id,
          name: reports.name,
          reportType: reports.reportType,
          status: reports.status,
          format: reports.format,
          filters: reports.filters,
          fileName: reports.fileName,
          fileSize: reports.fileSize,
          error: reports.error,
          siteScope: reports.siteScope,
          generatedById: reports.generatedById,
          createdAt: reports.createdAt,
          completedAt: reports.completedAt,
        })
        .from(reports)
        .where(
          and(
            eq(reports.id, id),
            siteScopeVisibleTo(reports.siteScope, userScope),
            await reportReadable(request),
          ),
        );

      if (report == null) {
        await reply.status(404).send({ error: 'Report not found', code: 'REPORT_NOT_FOUND' });
        return;
      }

      return (await hideInvisibleUsers(request, [report], ['generatedById']))[0];
    },
  );

  // Download report file
  app.get(
    '/reports/:id/download',
    {
      onRequest: [authorize('reports:read')],
      schema: {
        tags: ['Reports'],
        summary: 'Download a report file',
        description:
          "Returns 404 REPORT_NOT_FOUND for a report outside the site-restricted user's sites, or of a type whose required permissions the caller lacks.",
        operationId: 'downloadReport',
        security: [{ bearerAuth: [] }],
        response: { 404: errorWith('Report not found', [ERROR_CODES.REPORT_NOT_FOUND]) },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);

      const [report] = await db
        .select({
          fileData: reports.fileData,
          fileName: reports.fileName,
          format: reports.format,
          name: reports.name,
          reportType: reports.reportType,
          siteScope: reports.siteScope,
          filters: reports.filters,
          includesDriverData: reports.includesDriverData,
          includesMoney: reports.includesMoney,
        })
        .from(reports)
        .where(
          and(
            eq(reports.id, id),
            siteScopeVisibleTo(reports.siteScope, userScope),
            await reportReadable(request),
          ),
        );

      if (report?.fileData == null) {
        await reply.status(404).send({ error: 'Report file not found', code: 'REPORT_NOT_FOUND' });
        return;
      }

      const contentTypes: Record<string, string> = {
        csv: 'text/csv',
        pdf: 'application/pdf',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        zip: 'application/zip',
      };

      const contentType = contentTypes[report.format] ?? 'application/octet-stream';
      const fileName = report.fileName ?? 'report';

      await writeReportDownloadedAudit(
        {
          reportId: id,
          name: report.name,
          reportType: report.reportType,
          format: report.format,
          fileName,
        },
        reportAuditScope(report),
        getAuditActor(request),
        request.log,
      );

      await reply
        .header('Content-Type', contentType)
        .header('Content-Disposition', `attachment; filename="${fileName}"`)
        .send(report.fileData);
    },
  );

  // Generate report
  app.post(
    '/reports/generate',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Queue a new report for generation',
        description:
          "The report covers the requesting user's sites (all sites for an all-site user). A site or station filter outside them returns 404. Finance reports (invoices, outstandingInvoices, invoiceRevenue, invoiceTax, invoicePdfs, receivedPayments, refunds) cover company-wide money: they need access to every site (else 403) and refuse site and station filters. Only sessions and driverActivity take a driverId filter: it needs drivers:read (else 403) and an existing driver (else 404); other types answer 400. invoicePdfs answers 400 VALIDATION_ERROR when the filters select more than 2000 invoices.",
        operationId: 'generateReport',
        security: [{ bearerAuth: [] }],
        body: zodSchema(generateBody),
        response: {
          200: itemResponse(reportQueuedResponse),
          400: errorWith('Invalid report filters', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith('The report type needs a permission the caller lacks', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Site, station or driver not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
          ]),
        },
      },
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) => {
            const user = request.user as { userId?: string } | undefined;
            return user?.userId ?? request.ip;
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof generateBody>;
      const user = request.user as { userId: string };

      // The report covers the operator's sites: the generator reads only
      // stations at them, and only users with those sites see the report. A
      // site or station filter outside them is refused as not found.
      const siteIds = await getUserSiteIds(user.userId);
      if (await refuseReport(request, reply, body.reportType, body.filters ?? {}, siteIds)) return;
      const period = body.reportPeriod ?? 'custom';
      assertReportPeriod(body.reportType, period, body.filters ?? {});
      const filters = await reportFiltersForPeriod(period, body.filters ?? {}, new Date());
      assertReportFilters(body.reportType, filters);
      await assertReportVolume(body.reportType, filters);
      const scopeError = await filterScopeError(filters, siteIds);
      if (scopeError != null) {
        await reply.status(404).send(scopeError);
        return;
      }

      const columns = await requestReportColumns(request);
      const reportId = await queueReport(
        {
          name: body.name,
          reportType: body.reportType,
          format: body.format,
          filters,
          userId: user.userId,
          siteScope: siteIds,
          columns,
        },
        announceReport,
      );

      await writeReportGeneratedAudit(
        {
          reportId,
          name: body.name,
          reportType: body.reportType,
          format: body.format,
          filters,
          siteScope: siteIds,
          columns,
          scheduleId: null,
        },
        getAuditActor(request),
        request.log,
      );

      return { id: reportId, status: 'pending' };
    },
  );

  // Delete report
  app.delete(
    '/reports/:id',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Delete a report',
        description:
          "Returns 404 REPORT_NOT_FOUND for a report outside the site-restricted user's sites, or of a type whose required permissions the caller lacks.",
        operationId: 'deleteReport',
        security: [{ bearerAuth: [] }],
        response: {
          200: successResponse,
          404: errorWith('Report not found', [ERROR_CODES.REPORT_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);

      const removed = await db
        .delete(reports)
        .where(
          and(
            eq(reports.id, id),
            siteScopeVisibleTo(reports.siteScope, userScope),
            await reportReadable(request),
          ),
        )
        .returning({
          id: reports.id,
          name: reports.name,
          reportType: reports.reportType,
          format: reports.format,
          status: reports.status,
          createdAt: reports.createdAt,
          siteScope: reports.siteScope,
          filters: reports.filters,
          includesDriverData: reports.includesDriverData,
          includesMoney: reports.includesMoney,
        });

      const [deleted] = removed;
      if (deleted == null) {
        await reply.status(404).send({ error: 'Report not found', code: 'REPORT_NOT_FOUND' });
        return;
      }

      // A report row keeps no link to the schedule that produced it, so the
      // row is filed under the report id (`report:<id>`) with no schedule.
      await writeAudit(
        SCHEDULE_AUDIT,
        {
          entityId: null,
          entityIdSnapshot: `report:${deleted.id}`,
          action: 'report_deleted',
          ...getAuditActor(request),
          before: withReportAccess(
            {
              id: deleted.id,
              name: deleted.name,
              reportType: deleted.reportType,
              format: deleted.format,
              status: deleted.status,
              createdAt: deleted.createdAt,
              siteScope: deleted.siteScope,
            },
            reportAuditScope(deleted),
          ),
          notes: deleted.id,
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // --- Report Schedules ---

  // List schedules
  app.get(
    '/report-schedules',
    {
      onRequest: [authorize('reports:read')],
      schema: {
        tags: ['Reports'],
        summary: 'List report schedules',
        description:
          'Site-restricted users see only schedules within their sites; all-site users see every schedule. Without drivers:read a schedule with a driver filter says filteredByDriver, and its filters leave the driverId out.',
        operationId: 'listReportSchedules',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(z.object({ data: z.array(scheduleItem) }).loose()) },
      },
    },
    async (request) => {
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);
      const rows = await db
        .select()
        .from(reportSchedules)
        .where(
          and(
            siteScopeVisibleTo(reportSchedules.siteScope, userScope),
            await scheduleTypeVisibleTo(request),
          ),
        )
        .orderBy(desc(reportSchedules.createdAt), desc(reportSchedules.id));
      const views = await scheduleView(request, rows);
      return { data: await hideInvisibleUsers(request, views, ['createdById']) };
    },
  );

  // Create schedule
  app.post(
    '/report-schedules',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Create a report schedule',
        description:
          "The schedule's reports cover the creating user's sites (all sites for an all-site user), narrowed at each run to the creator's current sites. A site or station filter outside them returns 404. A driverId filter needs drivers:read (else 403), also of the schedule owner at each run.",
        operationId: 'createReportSchedule',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createScheduleBody),
        response: {
          200: itemResponse(scheduleItem),
          400: errorWith('Invalid report filters', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith('The report type needs a permission the caller lacks', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Site, station or driver not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof createScheduleBody>;
      const user = request.user as { userId: string };

      // Mirror the generate-report site-access guard so a restricted
      // operator can't pre-load a schedule with a cross-site filter that
      // the cron would later run on their behalf. The schedule keeps the
      // creator's sites as its scope.
      const siteIds = await getUserSiteIds(user.userId);
      if (await refuseReport(request, reply, body.reportType, body.filters ?? {}, siteIds)) return;
      assertSchedulable(body.reportType);
      const filters = body.filters ?? {};
      const reportPeriod = body.reportPeriod ?? 'custom';
      assertReportPeriod(body.reportType, reportPeriod, filters);
      assertReportFilters(body.reportType, filters);
      const scopeError = await filterScopeError(filters, siteIds);
      if (scopeError != null) {
        await reply.status(404).send(scopeError);
        return;
      }

      const nextRunAt = await computeNextRunAtInTz(
        body.frequency,
        body.dayOfWeek ?? null,
        body.dayOfMonth ?? null,
      );

      const [row] = await db
        .insert(reportSchedules)
        .values({
          name: body.name,
          reportType: body.reportType,
          format: body.format,
          frequency: body.frequency,
          dayOfWeek: body.dayOfWeek ?? null,
          dayOfMonth: body.dayOfMonth ?? null,
          filters,
          reportPeriod,
          recipientEmails: body.recipientEmails ?? [],
          createdById: user.userId,
          siteScope: siteIds,
          nextRunAt,
        })
        .returning();

      if (row != null) {
        await writeAudit(
          SCHEDULE_AUDIT,
          {
            entityId: String(row.id),
            entityIdSnapshot: String(row.id),
            action: 'created',
            ...getAuditActor(request),
            after: withReportAccess(row, scheduleAuditScope(row)),
          },
          db,
          request.log,
        );
      }

      return row != null ? (await scheduleView(request, [row]))[0] : row;
    },
  );

  // Update schedule
  app.patch(
    '/report-schedules/:id',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Update a report schedule',
        description:
          "Returns 404 SCHEDULE_NOT_FOUND for a schedule outside the site-restricted user's sites or of a report type the user may not produce. The schedule's site scope never changes. A site or station filter outside the schedule's and the user's sites returns 404. A changed day runs next on its next occurrence; a monthly schedule that ran this month runs again next month. The caller becomes the owner, so a kept, new or removed driverId filter needs drivers:read (else 403).",
        operationId: 'updateReportSchedule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(scheduleParams),
        body: zodSchema(updateScheduleBody),
        response: {
          200: itemResponse(scheduleItem),
          400: errorWith('Invalid report filters', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith('The report type needs a permission the caller lacks', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.SCHEDULE_NOT_FOUND,
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const body = request.body as z.infer<typeof updateScheduleBody>;
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);
      const visible = and(
        eq(reportSchedules.id, id),
        siteScopeVisibleTo(reportSchedules.siteScope, userScope),
        await scheduleTypeVisibleTo(request),
      );

      const [existing] = await db.select().from(reportSchedules).where(visible);

      if (existing == null) {
        await reply.status(404).send({ error: 'Schedule not found', code: 'SCHEDULE_NOT_FOUND' });
        return;
      }

      const storedFilters = (existing.filters as Record<string, unknown> | null) ?? {};
      const mergedType = body.reportType ?? existing.reportType;
      const mergedPeriod = body.reportPeriod ?? existing.reportPeriod;
      // A move to a relative period drops the fixed dates the schedule kept.
      const switchedToRelative =
        body.reportPeriod != null && body.reportPeriod !== 'custom' && body.filters == null;
      const mergedFilters =
        body.filters ?? (switchedToRelative ? withoutDates(storedFilters) : storedFilters);
      // The caller must be able to produce the report the schedule keeps, its filters included.
      // A stored driver filter counts also when the new filters lack it: who may not see the
      // driver never saw the filter, and would drop it and widen the report without knowing.
      const { driverId } = storedFilters;
      const guarded = driverId != null ? { driverId, ...mergedFilters } : mergedFilters;
      if (await refuseReport(request, reply, mergedType, guarded, null)) return;
      assertSchedulable(mergedType);
      if (body.reportType != null || body.filters != null || body.reportPeriod != null) {
        assertReportPeriod(mergedType, mergedPeriod, mergedFilters);
        assertReportFilters(mergedType, mergedFilters);
      }

      // Same site-access guard as create — without it a restricted
      // operator could PATCH a schedule's filters to point at a site they
      // can't access. The filters must fit both the schedule's scope and the
      // caller's sites; the scope itself is never changed here.
      if (body.filters != null) {
        const scopeError = await filterScopeError(
          body.filters,
          intersectSiteScopes(existing.siteScope, userScope),
        );
        if (scopeError != null) {
          await reply.status(404).send(scopeError);
          return;
        }
      }

      const updates: Record<string, unknown> = { updatedAt: sql`now()` };
      if (body.name != null) updates['name'] = body.name;
      if (body.reportType != null) updates['reportType'] = body.reportType;
      if (body.format != null) updates['format'] = body.format;
      if (body.frequency != null) updates['frequency'] = body.frequency;
      if (body.dayOfWeek !== undefined) updates['dayOfWeek'] = body.dayOfWeek ?? null;
      if (body.dayOfMonth !== undefined) updates['dayOfMonth'] = body.dayOfMonth ?? null;
      if (body.filters != null || switchedToRelative) updates['filters'] = mergedFilters;
      if (body.reportPeriod != null) updates['reportPeriod'] = body.reportPeriod;
      if (body.recipientEmails != null) updates['recipientEmails'] = body.recipientEmails;
      if (body.isEnabled != null) updates['isEnabled'] = body.isEnabled;
      // The editor becomes the owner: runs use the editor's access and sites, never the
      // earlier creator's wider access through a recipient or type the editor changed.
      updates['createdById'] = user.userId;

      // A changed occurrence, or a schedule enabled again, runs next on its
      // own next occurrence instead of the one it kept.
      const resumed = body.isEnabled === true && !existing.isEnabled;
      if (
        body.frequency != null ||
        body.dayOfWeek !== undefined ||
        body.dayOfMonth !== undefined ||
        resumed
      ) {
        updates['nextRunAt'] = await computeNextRunAtInTz(
          body.frequency ?? existing.frequency,
          body.dayOfWeek !== undefined ? (body.dayOfWeek ?? null) : existing.dayOfWeek,
          body.dayOfMonth !== undefined ? (body.dayOfMonth ?? null) : existing.dayOfMonth,
          // Moved to a later day after this month's run, it does not run a second time.
          (body.frequency ?? existing.frequency) === existing.frequency
            ? { lastRunAt: existing.lastRunAt }
            : {},
        );
      }

      const [updated] = await db.update(reportSchedules).set(updates).where(visible).returning();

      if (updated == null) {
        await reply.status(404).send({ error: 'Schedule not found', code: 'SCHEDULE_NOT_FOUND' });
        return;
      }

      const beforeRow = existing as Record<string, unknown>;
      const afterRow = updated as Record<string, unknown>;
      const changed = Object.keys(updates).filter(
        (key) => key !== 'updatedAt' && !sameAuditValue(beforeRow[key], afterRow[key]),
      );
      if (changed.length > 0) {
        await writeAudit(
          SCHEDULE_AUDIT,
          {
            entityId: String(updated.id),
            entityIdSnapshot: String(updated.id),
            action: 'updated',
            ...getAuditActor(request),
            before: withReportAccess(
              Object.fromEntries(changed.map((key) => [key, beforeRow[key] ?? null])),
              scheduleAuditScope(existing),
            ),
            after: withReportAccess(
              Object.fromEntries(changed.map((key) => [key, afterRow[key] ?? null])),
              scheduleAuditScope(updated),
            ),
          },
          db,
          request.log,
        );
      }
      return (await scheduleView(request, [updated]))[0];
    },
  );

  // Delete schedule
  app.delete(
    '/report-schedules/:id',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Delete a report schedule',
        description:
          "Returns 404 SCHEDULE_NOT_FOUND for a schedule outside the site-restricted user's sites.",
        operationId: 'deleteReportSchedule',
        security: [{ bearerAuth: [] }],
        params: zodSchema(scheduleParams),
        response: {
          200: successResponse,
          404: errorWith('Schedule not found', [ERROR_CODES.SCHEDULE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const user = request.user as { userId: string };
      const userScope = await getUserSiteIds(user.userId);

      const removed = await db
        .delete(reportSchedules)
        .where(
          and(
            eq(reportSchedules.id, id),
            siteScopeVisibleTo(reportSchedules.siteScope, userScope),
            await scheduleTypeVisibleTo(request),
          ),
        )
        .returning();

      const [deleted] = removed;
      if (deleted == null) {
        await reply.status(404).send({ error: 'Schedule not found', code: 'SCHEDULE_NOT_FOUND' });
        return;
      }

      await writeAudit(
        SCHEDULE_AUDIT,
        {
          entityId: null,
          entityIdSnapshot: String(deleted.id),
          action: 'deleted',
          ...getAuditActor(request),
          before: withReportAccess(deleted, scheduleAuditScope(deleted)),
        },
        db,
        request.log,
      );

      return { success: true };
    },
  );

  // Run schedule now
  app.post(
    '/report-schedules/:id/run-now',
    {
      onRequest: [authorize('reports:write')],
      schema: {
        tags: ['Reports'],
        summary: 'Run a report schedule immediately',
        description:
          "Queues a report covering the sites both the schedule and the user cover, and emails it to the recipients of the schedule once it is generated, by the rights its creator holds now. When those do not allow the email, the report is still made for the caller and notEmailed says why nobody got it. Returns 404 SCHEDULE_NOT_FOUND for a schedule outside the site-restricted user's sites.",
        operationId: 'runReportScheduleNow',
        security: [{ bearerAuth: [] }],
        params: zodSchema(scheduleParams),
        response: {
          200: itemResponse(reportQueuedResponse),
          403: errorWith('The report type needs a permission the caller lacks', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Resource not found', [
            ERROR_CODES.SCHEDULE_NOT_FOUND,
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const user = request.user as { userId: string };

      const userScope = await getUserSiteIds(user.userId);

      const [schedule] = await db
        .select()
        .from(reportSchedules)
        .where(
          and(
            eq(reportSchedules.id, id),
            siteScopeVisibleTo(reportSchedules.siteScope, userScope),
            await scheduleTypeVisibleTo(request),
          ),
        );

      if (schedule == null) {
        await reply.status(404).send({ error: 'Schedule not found', code: 'SCHEDULE_NOT_FOUND' });
        return;
      }

      const storedFilters =
        schedule.filters != null ? (schedule.filters as Record<string, unknown>) : {};
      if (await refuseReport(request, reply, schedule.reportType, storedFilters, null)) return;

      const filters = await reportFiltersForPeriod(
        schedule.reportPeriod,
        storedFilters,
        new Date(),
      );

      // Who may get the report by email is decided as for a run at its due time, by the
      // rights the creator of the schedule holds now; the caller's own sites and columns
      // narrow it further. Without that the caller still gets the report here, alone.
      const own = await requestReportColumns(request);
      const recipients = (schedule.recipientEmails ?? []) as string[];
      let runScope = intersectSiteScopes(schedule.siteScope, userScope);
      let columns = own;
      let notEmailed: string | null = recipients.length === 0 ? 'no_recipients' : null;
      if (notEmailed == null) {
        const decision = await decideScheduleRun(schedule);
        const shared = decision.allowed ? intersectSiteScopes(decision.siteScope, userScope) : null;
        if (!decision.allowed) notEmailed = decision.reason;
        else if ((await getNotificationSettings(client)).smtp == null) {
          notEmailed = 'no_mail_server';
        } else if ((await filterScopeError(filters, shared)) != null) {
          notEmailed = 'creator_lost_sites';
        } else {
          runScope = shared;
          columns = {
            driverData: own.driverData && decision.columns.driverData,
            money: own.money && decision.columns.money,
          };
        }
      }
      const scopeError = await filterScopeError(filters, runScope);
      if (scopeError != null) {
        await reply.status(404).send(scopeError);
        return;
      }

      const reportId = await queueReport(
        {
          name: schedule.name,
          reportType: schedule.reportType,
          format: schedule.format,
          filters,
          userId: user.userId,
          siteScope: runScope,
          columns,
        },
        (queuedId) =>
          announceReport(
            queuedId,
            notEmailed == null
              ? {
                  scheduleId: schedule.id,
                  recipients,
                  reportName: schedule.name,
                  reportPeriod: schedule.reportPeriod,
                }
              : undefined,
          ),
      );

      await writeReportGeneratedAudit(
        {
          reportId,
          name: schedule.name,
          reportType: schedule.reportType,
          format: schedule.format,
          filters,
          siteScope: runScope,
          columns,
          scheduleId: schedule.id,
        },
        getAuditActor(request),
        request.log,
      );

      return { id: reportId, status: 'pending', emailed: notEmailed == null, notEmailed };
    },
  );
}
