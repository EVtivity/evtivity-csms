// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  listReportTypes,
  reportCoversAllSites,
  reportRequiredPermissions,
} from '@evtivity/services/report.service';
import type { ReportColumnAccess } from '@evtivity/services/report-registry';
import { requestHasPermission, requestMayUseReportType } from '../middleware/rbac.js';
import { getUserSiteIds } from './site-access.js';

/**
 * Whether the caller may run a report of company-wide money (the finance reports): only
 * with access to every site, as the invoice and ledger routes.
 */
async function hasAllSitesFor(request: FastifyRequest, reportType: string): Promise<boolean> {
  if (!reportCoversAllSites(reportType)) return true;
  const { userId } = request.user as { userId: string };
  return (await getUserSiteIds(userId)) == null;
}

/**
 * Whether the caller may produce, and so read, reports of the type: the type's own
 * permissions (and drivers:read with a driver filter), a role ceiling that reaches the type's data (a Finance Manager gets no
 * station data report but revenue) and, for a finance report, access to every site.
 */
export async function requestMayProduceReport(
  request: FastifyRequest,
  reportType: string,
  filters: Record<string, unknown> = {},
): Promise<boolean> {
  for (const permission of reportRequiredPermissions(reportType, filters)) {
    if (!(await requestHasPermission(request, permission))) return false;
  }
  if (!(await requestMayUseReportType(request, reportType))) return false;
  return hasAllSitesFor(request, reportType);
}

/**
 * The report types the caller may produce (`requestMayProduceReport`), the same
 * check as generating one.
 */
export async function permittedReportTypes(request: FastifyRequest): Promise<Set<string>> {
  const types = listReportTypes();
  const allowed = await Promise.all(
    types.map(async ({ type }) => requestMayProduceReport(request, type)),
  );
  return new Set(types.filter((_type, index) => allowed[index] === true).map((t) => t.type));
}

/**
 * The report columns this request may see: driver identity with drivers:read,
 * money with payments:read, as the request holds them (an API key's scope
 * included). Stored with a report it generates.
 */
export async function requestReportColumns(request: FastifyRequest): Promise<ReportColumnAccess> {
  return {
    driverData: await requestHasPermission(request, 'drivers:read'),
    money: await requestHasPermission(request, 'payments:read'),
  };
}

/** The rows of the History of Reports, and the schedule names, a caller may read. */
export interface ReportHistoryAccess {
  /** On the rows of `report_schedule_audit_log`. */
  rows: SQL;
  /** On the schedules whose current name is looked up. */
  names: SQL;
}

/**
 * What the lists of reports and schedules hide, for their History: a view of a report type the
 * caller may not produce, of driver data without drivers:read, of money without payments:read. It
 * reads the `auditReport` stamp of each view (`withReportAccess`); a view without it is hidden
 * (fail closed). Undefined for a caller who may read every report.
 */
export async function reportHistoryAccess(
  request: FastifyRequest,
): Promise<ReportHistoryAccess | undefined> {
  const permitted = await permittedReportTypes(request);
  const columns = await requestReportColumns(request);
  if (columns.driverData && columns.money && permitted.size === listReportTypes().length) {
    return undefined;
  }
  if (permitted.size === 0) return { rows: sql`false`, names: sql`false` };
  const types = sql.join(
    [...permitted].map((type) => sql`${type}`),
    sql`, `,
  );
  const table = sql.identifier('report_schedule_audit_log');
  const readable = (view: SQL): SQL => {
    const stamp = sql`${view}->'auditReport'`;
    return sql`(${view} IS NULL OR COALESCE(${stamp}->>'type' IN (${types})
      ${columns.driverData ? sql`` : sql`AND ${stamp}->>'driverData' = 'false'`}
      ${columns.money ? sql`` : sql`AND ${stamp}->>'money' = 'false'`}, false))`;
  };
  const before = sql`${table}.before`;
  const after = sql`${table}.after`;
  return {
    rows: sql`(${before} IS NOT NULL OR ${after} IS NOT NULL) AND ${readable(before)} AND ${readable(after)}`,
    names: sql`report_schedules.report_type IN (${types})`,
  };
}
