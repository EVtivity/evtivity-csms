// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { db, reportSchedules, reports } from '@evtivity/database';
import {
  reportCoversAllSites,
  reportRequiredPermissions,
  reportSchedulable,
} from './report.service.js';
import {
  reportColumnAccess,
  scheduleRunScope,
  scheduleSkipReason,
  type ReportSiteScope,
  type ScheduleSkipReason,
} from './report-scope.js';

/**
 * Who may get what from a report schedule. A run at its due time, Run Now and the worker
 * before it sends an email all ask here, so no way of running a schedule decides on its own.
 */

type Schedule = Pick<
  typeof reportSchedules.$inferSelect,
  'createdById' | 'reportType' | 'filters' | 'siteScope'
>;

/** Why a schedule does not run for its recipients. */
export type ScheduleRunRefusal =
  | ScheduleSkipReason
  | 'on_demand_only'
  /** A finance report holds company-wide money: its creator must still reach every site. */
  | 'creator_lost_all_sites';

export type ScheduleRunDecision =
  | { allowed: false; reason: ScheduleRunRefusal }
  | {
      allowed: true;
      ownerId: string;
      /** The sites of the schedule that its creator still reaches. */
      siteScope: string[] | null;
      /** The columns its creator may see now. */
      columns: { driverData: boolean; money: boolean };
    };

/** What the recipients of a schedule may get, by the rights its creator holds now. */
export async function decideScheduleRun(schedule: Schedule): Promise<ScheduleRunDecision> {
  const { createdById, reportType } = schedule;
  if (!reportSchedulable(reportType)) return { allowed: false, reason: 'on_demand_only' };
  const filters = (schedule.filters ?? {}) as Record<string, unknown>;
  const reason = await scheduleSkipReason(
    createdById,
    reportRequiredPermissions(reportType, filters),
    reportType,
  );
  if (reason != null || createdById == null) {
    return { allowed: false, reason: reason ?? 'no_creator' };
  }
  const siteScope = await scheduleRunScope(schedule.siteScope, createdById);
  if (reportCoversAllSites(reportType) && siteScope != null) {
    return { allowed: false, reason: 'creator_lost_all_sites' };
  }
  return {
    allowed: true,
    ownerId: createdById,
    siteScope,
    columns: await reportColumnAccess(createdById),
  };
}

/** The email that was allowed when a report was queued; it travels with the report. */
export interface ScheduleEmail {
  scheduleId: number;
  recipients: string[];
}

function withinScope(inner: ReportSiteScope, outer: ReportSiteScope): boolean {
  if (outer == null) return true;
  return inner != null && inner.every((site) => outer.includes(site));
}

/**
 * Who gets the finished report: the recipients allowed when it was queued that the schedule
 * still names, and nobody once the schedule is gone or its creator may no longer see what the
 * report holds.
 */
export async function recipientsStillAllowed(
  email: ScheduleEmail,
  reportId: string,
): Promise<string[]> {
  const [schedule] = await db
    .select()
    .from(reportSchedules)
    .where(eq(reportSchedules.id, email.scheduleId));
  const [report] = await db
    .select({
      reportType: reports.reportType,
      filters: reports.filters,
      siteScope: reports.siteScope,
      includesDriverData: reports.includesDriverData,
      includesMoney: reports.includesMoney,
    })
    .from(reports)
    .where(eq(reports.id, reportId));
  if (schedule == null || report == null) return [];
  // The report that was generated is judged, not what the schedule was changed to since.
  const decision = await decideScheduleRun({
    createdById: schedule.createdById,
    reportType: report.reportType,
    filters: report.filters,
    siteScope: schedule.siteScope,
  });
  if (
    !decision.allowed ||
    !withinScope(report.siteScope, decision.siteScope) ||
    (report.includesDriverData && !decision.columns.driverData) ||
    (report.includesMoney && !decision.columns.money)
  ) {
    return [];
  }
  const current = new Set(
    ((schedule.recipientEmails ?? []) as string[]).map((address) => address.toLowerCase()),
  );
  return email.recipients.filter((address) => current.has(address.toLowerCase()));
}
