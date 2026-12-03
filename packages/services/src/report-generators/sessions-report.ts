// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, and, eq, count, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  db,
  chargingSessions,
  chargingStations,
  sites,
  drivers,
  paymentRecords,
  evses,
  stationUnits,
  connectors,
  getSystemTimezone,
  inOperatorStation,
} from '@evtivity/database';
import { sessionCurrencySql } from '../company-currency.js';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { PdfReportBuilder } from './pdf-builder.js';
import { loadPdfBranding } from '../pdf-branding.js';
import { splitGrossByTaxRate, vatPercentFromFraction } from '@evtivity/lib';
import { storedCostBreakdown } from '@evtivity/lib';
import type { UiLanguage } from '@evtivity/lib/languages';
import { csvRows, moneyCell, pdfRows } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDay, reportFileName } from './report-dates.js';
import { columnVisible } from '../report-registry.js';
import type {
  ReportColumnAccess,
  ReportColumnKind,
  ReportGeneratorResult,
} from '../report-registry.js';
import { stationSiteInScope, type ReportSiteScope } from '../report-scope.js';

interface Filters {
  dateFrom?: string | undefined;
  dateTo?: string | undefined;
  siteId?: string | undefined;
  stationId?: string | undefined;
  status?: string | undefined;
  /** The report's site scope (report-scope.ts). */
  scope: ReportSiteScope;
}

function parseFilters(raw: Record<string, unknown>, scope: ReportSiteScope): Filters {
  return {
    // Drop malformed dates so the generator doesn't bind Invalid Date into SQL
    // (which silently returns zero rows on Postgres). A 400 from the route is
    // the right surface for explicit input errors; scheduled re-runs that
    // somehow inherit a bad string just degrade to no-filter instead of empty.
    dateFrom: reportDay(raw['dateFrom']),
    dateTo: reportDay(raw['dateTo']),
    siteId: typeof raw['siteId'] === 'string' ? raw['siteId'] : undefined,
    stationId: typeof raw['stationId'] === 'string' ? raw['stationId'] : undefined,
    status: typeof raw['status'] === 'string' ? raw['status'] : undefined,
    scope,
  };
}

/** Conditions on the joined station: the site filter and the report's site scope. */
function stationConditions(filters: Filters): SQL[] {
  const conditions: SQL[] = [];
  if (filters.siteId != null) conditions.push(eq(chargingSessions.siteId, filters.siteId));
  const inScope = stationSiteInScope(chargingSessions.siteId, filters.scope);
  if (inScope != null) conditions.push(inScope);
  return conditions;
}

function buildConditions(filters: Filters, tz: string): SQL[] {
  // Sessions of conformance test stations are never reported.
  const conditions: SQL[] = [inOperatorStation(chargingSessions.stationId)];
  // Compare startedAt projected into the system timezone so YYYY-MM-DD
  // filters mean "the operator's local day" instead of UTC midnight.
  if (filters.dateFrom != null) {
    conditions.push(
      sql`(${chargingSessions.startedAt} AT TIME ZONE ${tz})::date >= ${filters.dateFrom}::date`,
    );
  }
  if (filters.dateTo != null) {
    conditions.push(
      sql`(${chargingSessions.startedAt} AT TIME ZONE ${tz})::date <= ${filters.dateTo}::date`,
    );
  }
  if (filters.stationId != null) {
    conditions.push(eq(chargingSessions.stationId, filters.stationId));
  }
  if (filters.status != null) {
    conditions.push(sql`${chargingSessions.status} = ${filters.status}`);
  }
  return conditions;
}

const sessionEvse = alias(evses, 'session_evse');
const sessionUnit = alias(stationUnits, 'session_unit');
const sessionConnector = alias(connectors, 'session_connector');

interface SessionRow {
  sessionId: string;
  transactionId: string;
  stationName: string;
  /** The unit the session's EVSE belongs to now, '' without one. */
  unitName: string;
  /** OCPP EVSE and connector numbers, null when unknown. */
  evseId: number | null;
  connectorId: number | null;
  connectorType: string;
  siteName: string;
  /** The pricing groups of the session's tariffs, '' without a tariff. */
  pricingGroupName: string;
  /** The session's tariffs in the order it used them, '' without a tariff. */
  tariffName: string;
  driverName: string;
  driverEmail: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMinutes: number;
  energyKwh: number;
  /** Final cost, or the running cost while the session is active; tax included. */
  costCents: number;
  /** True when costCents is the final cost. */
  costIsFinal: boolean;
  /** Net amount and tax in costCents, split at the session's tariff tax rate. */
  netCents: number;
  taxCents: number;
  /** Tax rate as a percentage (19), 0 without one. */
  taxRatePercent: number;
  refundedCents: number;
  currency: string;
  stoppedReason: string;
  paymentSource: string;
}

interface FailedSessionSummary {
  reason: string;
  count: number;
}

const SESSION_LIMIT = 10000;

interface SessionLogResult {
  rows: SessionRow[];
  truncated: boolean;
}

async function querySessionLog(filters: Filters, tz: string): Promise<SessionLogResult> {
  const conditions = [...buildConditions(filters, tz), ...stationConditions(filters)];

  // Pull the most-recent paymentRecord per session in a correlated subquery so
  // the main join is 1:1. A direct leftJoin duplicates sessions whenever the
  // session has both a pre-auth and a capture (the normal Stripe flow), or any
  // refund.
  const rows = await db
    .select({
      sessionId: chargingSessions.id,
      transactionId: chargingSessions.transactionId,
      stationName: sql<string>`coalesce(${chargingStations.stationId}, ${chargingStations.id}::text)`,
      siteName: sql<string>`coalesce(${sites.name}, '')`,
      unitName: sessionUnit.name,
      evseId: sessionEvse.evseId,
      connectorId: sessionConnector.connectorId,
      connectorType: sessionConnector.connectorType,
      driverFirstName: sql<string>`coalesce(${drivers.firstName}, '')`,
      driverLastName: sql<string>`coalesce(${drivers.lastName}, '')`,
      driverEmail: sql<string>`coalesce(${drivers.email}, '')`,
      // A session that switched tariffs names each one, in the order it used them.
      tariffName: sql<string>`coalesce((
        SELECT string_agg(t.name, ', ' ORDER BY x.first_start)
        FROM (
          SELECT g.tariff_id, min(g.started_at) AS first_start
          FROM session_tariff_segments g
          WHERE g.session_id = ${chargingSessions.id}
          GROUP BY g.tariff_id
        ) x
        JOIN tariffs t ON t.id = x.tariff_id
      ), (SELECT t.name FROM tariffs t WHERE t.id = ${chargingSessions.tariffId}), '')`,
      pricingGroupName: sql<string>`coalesce((
        SELECT string_agg(DISTINCT pg.name, ', ' ORDER BY pg.name)
        FROM tariffs t
        JOIN pricing_groups pg ON pg.id = t.pricing_group_id
        WHERE t.id = ${chargingSessions.tariffId}
          OR t.id IN (
            SELECT g.tariff_id FROM session_tariff_segments g
            WHERE g.session_id = ${chargingSessions.id})
      ), '')`,
      status: chargingSessions.status,
      startedAt: sql<string>`${chargingSessions.startedAt} AT TIME ZONE ${tz}`,
      endedAt: sql<string>`${chargingSessions.endedAt} AT TIME ZONE ${tz}`,
      durationMinutes: sql<number>`coalesce(extract(epoch from (${chargingSessions.endedAt} - ${chargingSessions.startedAt})) / 60, 0)`,
      energyKwh: sql<number>`coalesce(${chargingSessions.energyDeliveredWh}::numeric / 1000, 0)`,
      costCents:
        sql<number>`coalesce(${chargingSessions.finalCostCents}, ${chargingSessions.currentCostCents}, 0)`.mapWith(
          Number,
        ),
      costIsFinal: sql<boolean>`${chargingSessions.finalCostCents} IS NOT NULL`,
      tariffTaxRate: chargingSessions.tariffTaxRate,
      costBreakdown: chargingSessions.costBreakdown,
      refundedCents: sql<number>`coalesce((
        SELECT pr.refunded_amount_cents
        FROM ${paymentRecords} pr
        WHERE pr.session_id = ${chargingSessions.id}
        ORDER BY pr.created_at DESC
        LIMIT 1
      ), 0)`.mapWith(Number),
      currency: sessionCurrencySql(),
      stoppedReason: sql<string>`coalesce(${chargingSessions.stoppedReason}, '')`,
      paymentSource: sql<string>`coalesce((
        SELECT pr.payment_source
        FROM ${paymentRecords} pr
        WHERE pr.session_id = ${chargingSessions.id}
        ORDER BY pr.created_at DESC
        LIMIT 1
      ), '')`,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(sites, eq(chargingSessions.siteId, sites.id))
    .leftJoin(drivers, eq(chargingSessions.driverId, drivers.id))
    .leftJoin(sessionEvse, eq(sessionEvse.id, chargingSessions.evseId))
    .leftJoin(sessionUnit, eq(sessionUnit.id, sessionEvse.unitId))
    .leftJoin(sessionConnector, eq(sessionConnector.id, chargingSessions.connectorId))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(sql`${chargingSessions.startedAt} desc`)
    // LIMIT+1 lets us flag truncation without a second count(*) on what may be
    // a multi-million-row sessions table.
    .limit(SESSION_LIMIT + 1);

  const truncated = rows.length > SESSION_LIMIT;
  const trimmed = truncated ? rows.slice(0, SESSION_LIMIT) : rows;

  const mapped = trimmed.map((r) => {
    // The net amount and tax stored with the cost by the cost assembly (exact
    // per tax rate). A cost without a stored split (written outside the
    // assembly) is split at the session's tariff rate.
    const taxRate = Number(r.tariffTaxRate ?? 0);
    const split =
      storedCostBreakdown({ costCents: r.costCents, costBreakdown: r.costBreakdown }) ??
      splitGrossByTaxRate(r.costCents, taxRate);
    return {
      sessionId: r.sessionId,
      transactionId: r.transactionId,
      stationName: r.stationName,
      unitName: r.unitName ?? '',
      evseId: r.evseId,
      connectorId: r.connectorId,
      connectorType: r.connectorType ?? '',
      siteName: r.siteName,
      pricingGroupName: r.pricingGroupName,
      tariffName: r.tariffName,
      driverName: [r.driverFirstName, r.driverLastName].filter(Boolean).join(' '),
      driverEmail: r.driverEmail,
      status: r.status,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      durationMinutes: Math.round(r.durationMinutes * 10) / 10,
      energyKwh: Math.round(r.energyKwh * 100) / 100,
      costCents: r.costCents,
      costIsFinal: r.costIsFinal,
      netCents: split.netCents,
      taxCents: split.taxCents,
      taxRatePercent: vatPercentFromFraction(taxRate),
      refundedCents: r.refundedCents,
      currency: r.currency,
      stoppedReason: r.stoppedReason,
      paymentSource: r.paymentSource,
    };
  });

  return { rows: mapped, truncated };
}

async function queryFailedSessions(
  filters: Filters,
  tz: string,
  unknown: string,
): Promise<FailedSessionSummary[]> {
  const conditions = buildConditions(filters, tz);
  conditions.push(sql`${chargingSessions.status} in ('faulted', 'invalid')`);

  // The failed-session breakdown has to honour the same site filter and site
  // scope the main session log applies; otherwise picking siteA filters the
  // rows but leaves the summary cross-site.
  const atStations = stationConditions(filters);
  if (atStations.length > 0) {
    const rows = await db
      .select({
        reason: sql<string>`coalesce(${chargingSessions.stoppedReason}, ${unknown})`,
        count: count(),
      })
      .from(chargingSessions)
      .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
      .where(and(...conditions, ...atStations))
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`);
    return rows;
  }

  const rows = await db
    .select({
      reason: sql<string>`coalesce(${chargingSessions.stoppedReason}, ${unknown})`,
      count: count(),
    })
    .from(chargingSessions)
    .where(and(...conditions))
    .groupBy(sql`1`)
    .orderBy(sql`2 desc`);

  return rows;
}

export async function generateSessionsReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  const filters = parseFilters(rawFilters, siteIds);
  const rl = reportLocale(language, format);
  const { common, columns } = rl.labels;
  const l = rl.labels.sessions;
  const tz = await getSystemTimezone();

  const [logResult, failedSummary] = await Promise.all([
    querySessionLog(filters, tz),
    queryFailedSessions(filters, tz, common.unknown),
  ]);
  const sessions = logResult.rows;
  const truncationNote = logResult.truncated
    ? rl.fill(l.truncated, { limit: rl.number(SESSION_LIMIT) })
    : null;
  const costInclTax = `${l.columns.cost} (${common.inclTax})`;

  // Money columns are numbers in each session's currency (Currency column).
  // Driver and money columns show only to a reader who may see them.
  type Session = (typeof sessions)[number];
  const sessionColumns = (
    [
      [l.columns.transactionId, (s) => s.transactionId],
      [columns.station, (s) => s.stationName],
      [l.columns.unit, (s) => s.unitName],
      [l.columns.evse, (s) => s.evseId ?? ''],
      [l.columns.connector, (s) => s.connectorId ?? ''],
      [l.columns.connectorType, (s) => s.connectorType],
      [columns.site, (s) => s.siteName],
      [l.columns.pricingGroup, (s) => s.pricingGroupName],
      [l.columns.tariff, (s) => s.tariffName],
      [columns.driver, (s) => s.driverName, 'driver'],
      [columns.email, (s) => s.driverEmail, 'driver'],
      [columns.status, (s) => s.status],
      [columns.started, (s) => s.startedAt],
      [columns.ended, (s) => s.endedAt],
      [columns.durationMin, (s) => s.durationMinutes],
      [columns.energyKwh, (s) => s.energyKwh],
      [costInclTax, (s) => moneyCell(s.costCents, s.currency), 'money'],
      [l.columns.costFinal, (s) => (s.costIsFinal ? common.yes : common.no), 'money'],
      [l.columns.net, (s) => moneyCell(s.netCents, s.currency), 'money'],
      [l.columns.tax, (s) => moneyCell(s.taxCents, s.currency), 'money'],
      [l.columns.taxRatePercent, (s) => s.taxRatePercent, 'money'],
      [l.columns.refunded, (s) => moneyCell(s.refundedCents, s.currency), 'money'],
      [l.columns.currency, (s) => s.currency, 'money'],
      [l.columns.stoppedReason, (s) => s.stoppedReason],
      [l.columns.paymentSource, (s) => s.paymentSource, 'money'],
    ] satisfies Array<[string, (s: Session) => unknown, ReportColumnKind?]>
  ).filter(([, , kind]) => columnVisible(kind, access));
  const sessionHeaders = sessionColumns.map(([header]) => header);
  const sessionRows: unknown[][] = sessions.map((s) => sessionColumns.map(([, cell]) => cell(s)));
  const failedHeaders = [l.columns.reason, columns.count];
  const failedRows: unknown[][] = failedSummary.map((f) => [f.reason, f.count]);

  if (format === 'csv') {
    const headers = sessionHeaders;
    const rows: unknown[][] = csvRows(sessionRows);

    if (failedSummary.length > 0) {
      rows.push([]);
      rows.push([l.failedAnalysis]);
      rows.push(failedHeaders);
      rows.push(...failedRows);
    }
    if (truncationNote != null) {
      rows.push([]);
      rows.push([truncationNote]);
    }

    const csv = buildCsv(headers, rows);
    return {
      data: Buffer.from(csv, 'utf-8'),
      fileName: reportFileName('sessions-report', filters.dateFrom, filters.dateTo, 'csv'),
    };
  } else if (format === 'xlsx') {
    const tables: Array<{ name: string; headers: string[]; rows: unknown[][] }> = [
      {
        name: l.sheets.sessions,
        headers: sessionHeaders,
        rows: sessionRows,
      },
    ];

    if (failedSummary.length > 0) {
      tables.push({
        name: l.sheets.failedSessions,
        headers: failedHeaders,
        rows: failedRows,
      });
    }
    if (truncationNote != null) {
      tables.push({
        name: l.sheets.note,
        headers: [l.columns.resultTruncated],
        rows: [[truncationNote]],
      });
    }

    const data = await buildXlsx(tables);
    return {
      data,
      fileName: reportFileName('sessions-report', filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }

  // PDF
  const pdf = new PdfReportBuilder(rl.language, await loadPdfBranding());
  pdf.addTitle(l.title);
  pdf.addSubtitle(rl.period(filters.dateFrom, filters.dateTo, common.allTime));
  pdf.addSummaryRow(rl.summary(l.summary.totalSessions), rl.number(sessions.length));
  if (truncationNote != null) {
    pdf.addSubtitle(truncationNote);
  }

  const pdfColumns = (
    [
      [l.columns.transactionIdShort, (s) => s.transactionId.slice(0, 8)],
      [columns.station, (s) => s.stationName],
      [columns.site, (s) => s.siteName],
      [columns.driver, (s) => s.driverName, 'driver'],
      [columns.status, (s) => s.status],
      [columns.duration, (s) => rl.fill(common.minutes, { value: rl.number(s.durationMinutes) })],
      [columns.kwh, (s) => rl.number(s.energyKwh, 1)],
      [costInclTax, (s) => moneyCell(s.costCents, s.currency), 'money'],
    ] satisfies Array<[string, (s: Session) => unknown, ReportColumnKind?]>
  ).filter(([, , kind]) => columnVisible(kind, access));
  pdf.addTable(
    pdfColumns.map(([header]) => header),
    pdfRows(
      sessions.slice(0, 500).map((s) => pdfColumns.map(([, cell]) => cell(s))),
      rl,
    ),
  );

  if (failedSummary.length > 0) {
    pdf.addTable([l.columns.failedReason, columns.count], pdfRows(failedRows, rl));
  }

  const data = await pdf.build();
  return {
    data,
    fileName: reportFileName('sessions-report', filters.dateFrom, filters.dateTo, 'pdf'),
  };
}
