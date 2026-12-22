// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The filters of the station reports: one reader and one SQL form, so every query of
// every station report narrows to the same site, station and driver.

import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { chargingSessions } from '@evtivity/database';
import { stationSiteInScope, type ReportSiteScope } from '../report-scope.js';
import { reportDay } from './report-dates.js';

export interface StationReportFilters {
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  siteId?: string | undefined;
  stationId?: string | undefined;
  /** Only the reports that list drivers take it (`DRIVER_REPORT_UI_FILTERS`). */
  driverId?: string | undefined;
  /** The report's site scope (report-scope.ts), always applied on top of the filters. */
  scope: ReportSiteScope;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The filters of a stored report. A malformed date reads as unset: bound into SQL it
 * would silently match nothing. The routes refuse one with 400.
 */
export function readStationFilters(
  raw: Record<string, unknown>,
  scope: ReportSiteScope,
): StationReportFilters {
  return {
    dateFrom: reportDay(raw['dateFrom']),
    dateTo: reportDay(raw['dateTo']),
    siteId: text(raw['siteId']),
    stationId: text(raw['stationId']),
    driverId: text(raw['driverId']),
    scope,
  };
}

/** The columns of a query the filters apply to; a filter without its column is left out. */
export interface StationFilterColumns {
  siteId: AnyColumn | SQL;
  stationId?: AnyColumn | SQL;
  driverId?: AnyColumn | SQL;
}

/** The site, station and driver filters and the report's site scope, over `columns`. */
export function stationFilterConditions(
  filters: StationReportFilters,
  columns: StationFilterColumns,
): SQL[] {
  const conditions: SQL[] = [];
  for (const key of ['siteId', 'stationId', 'driverId'] as const) {
    const column = columns[key];
    const value = filters[key];
    if (column != null && value != null) conditions.push(sql`${column} = ${value}`);
  }
  const inScope = stationSiteInScope(columns.siteId, filters.scope);
  if (inScope != null) conditions.push(inScope);
  return conditions;
}

/** The filters over the sessions, by the site each session happened at. */
export function sessionFilterConditions(filters: StationReportFilters): SQL[] {
  return stationFilterConditions(filters, chargingSessions);
}
