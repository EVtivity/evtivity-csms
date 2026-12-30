// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { db, reportScheduleAuditLog, writeAudit } from '@evtivity/database';
import type { AuditActor } from '@evtivity/database';
import type { ReportColumnAccess } from './report-registry.js';
import type { ReportSiteScope } from './report-scope.js';

// Generated and downloaded reports are filed with the report schedule audit
// (the Reports page History): under the schedule that produced the report, or
// under no schedule for a report generated on demand. The snapshot names the
// report (`report:<id>`) and the report id is in `notes`, as for a deleted
// report. The row never holds the report contents.
const REPORT_AUDIT = { table: reportScheduleAuditLog, idColumn: 'report_schedule_id' } as const;

export interface ReportAuditActor {
  actor: AuditActor;
  actorUserId?: string | null;
  actorApiKeyId?: string | null;
  actorLabel?: string | null;
}

/** What decides who may read the History row of a report or schedule, as in their lists. */
export interface ReportAuditScope {
  siteScope: ReportSiteScope;
  reportType: string;
  /** Whether the row is about driver data, and about money, beyond what its type says. */
  columns: ReportColumnAccess;
}

const namesDriver = (filters: unknown): boolean =>
  (filters as Record<string, unknown> | null)?.['driverId'] != null;

/** The scope of a stored report: the columns its file holds, and the driver its filters name. */
export function reportAuditScope(report: {
  siteScope: ReportSiteScope;
  reportType: string;
  filters: unknown;
  includesDriverData: boolean;
  includesMoney: boolean;
}): ReportAuditScope {
  const { siteScope, reportType, filters, includesDriverData, includesMoney } = report;
  return {
    siteScope,
    reportType,
    columns: { driverData: includesDriverData || namesDriver(filters), money: includesMoney },
  };
}

/** The scope of a schedule: it holds no file, only its type and the driver its filters name. */
export function scheduleAuditScope(schedule: {
  siteScope: ReportSiteScope;
  reportType: string;
  filters: unknown;
}): ReportAuditScope {
  return {
    siteScope: schedule.siteScope,
    reportType: schedule.reportType,
    columns: { driverData: namesDriver(schedule.filters), money: false },
  };
}

/**
 * A `before` or `after` view with what the audit routes decide on: the report type and the data it
 * is about (`auditReport`), and the sites it covers (`auditSiteIds`). A site-restricted person sees
 * the row only when all the sites are theirs. A record for every site has no `auditSiteIds` and
 * shows to people of every site only.
 */
export function withReportAccess<T extends object>(
  view: T,
  { siteScope, reportType, columns }: ReportAuditScope,
): T & { auditReport: { type: string } & ReportColumnAccess; auditSiteIds?: string[] } {
  return {
    ...view,
    auditReport: { type: reportType, driverData: columns.driverData, money: columns.money },
    ...(siteScope == null ? {} : { auditSiteIds: [...siteScope] }),
  };
}

interface AuditLogger {
  warn: (obj: unknown, msg?: string) => void;
}

/** Records a queued report (`report_generated`). Fail-open: an insert error is logged. */
export async function writeReportGeneratedAudit(
  report: {
    reportId: string;
    name: string;
    reportType: string;
    format: string;
    filters: Record<string, unknown>;
    siteScope: ReportSiteScope;
    /** The columns stored with the report. */
    columns: ReportColumnAccess;
    scheduleId: number | null;
  },
  actor: ReportAuditActor,
  logger?: AuditLogger,
): Promise<void> {
  if (report.reportId === '') return;
  await writeAudit(
    REPORT_AUDIT,
    {
      entityId: report.scheduleId == null ? null : String(report.scheduleId),
      entityIdSnapshot: `report:${report.reportId}`,
      action: 'report_generated',
      ...actor,
      after: withReportAccess(
        {
          reportId: report.reportId,
          name: report.name,
          reportType: report.reportType,
          format: report.format,
          filters: report.filters,
          siteScope: report.siteScope == null ? null : [...report.siteScope],
          scheduleId: report.scheduleId,
        },
        reportAuditScope({
          ...report,
          includesDriverData: report.columns.driverData,
          includesMoney: report.columns.money,
        }),
      ),
      notes: report.reportId,
    },
    db,
    logger,
  );
}

/** Records a report file download (`report_downloaded`). Fail-open: an insert error is logged. */
export async function writeReportDownloadedAudit(
  report: { reportId: string; name: string; reportType: string; format: string; fileName: string },
  scope: ReportAuditScope,
  actor: ReportAuditActor,
  logger?: AuditLogger,
): Promise<void> {
  await writeAudit(
    REPORT_AUDIT,
    {
      entityId: null,
      entityIdSnapshot: `report:${report.reportId}`,
      action: 'report_downloaded',
      ...actor,
      after: withReportAccess(report, scope),
      notes: report.reportId,
    },
    db,
    logger,
  );
}
