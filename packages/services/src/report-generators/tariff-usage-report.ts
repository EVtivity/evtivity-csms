// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, and, gte, lt, type SQL } from 'drizzle-orm';
import { db, chargingSessions, getSystemTimezone, inOperatorStation } from '@evtivity/database';
import { buildCsv } from './csv-builder.js';
import { buildXlsx } from './xlsx-builder.js';
import { PdfReportBuilder } from './pdf-builder.js';
import { loadPdfBranding } from '../pdf-branding.js';
import type { UiLanguage } from '@evtivity/lib/languages';
import { csvRows, moneyCell, pdfRows } from './report-cells.js';
import { reportLocale } from './report-locale.js';
import { reportDayBounds, reportFileName } from './report-dates.js';
import {
  readStationFilters,
  sessionFilterConditions,
  type StationReportFilters,
} from './station-filters.js';
import { columnVisible } from '../report-registry.js';
import type {
  ReportColumnAccess,
  ReportColumnKind,
  ReportGeneratorResult,
} from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

interface Filters extends StationReportFilters {
  /** The company time zone the report days start and end in. */
  timeZone: string;
}

/** One pricing group, tariff and currency: what the sessions took on that tariff. */
export interface TariffUsageRow {
  pricingGroupName: string | null;
  tariffName: string | null;
  currency: string;
  sessions: number;
  energyKwh: number;
  chargingHours: number;
  /** Charged on ended sessions, tax included, before refunds. */
  chargedCents: number;
}

interface RawRow {
  group_name: string | null;
  tariff_name: string | null;
  currency: string;
  sessions: number;
  wh: number;
  secs: number;
  charged: string | number;
}

function sessionConditions(filters: Filters): SQL[] {
  const { from, until } = reportDayBounds(filters.dateFrom, filters.dateTo, filters.timeZone);
  // Sessions of conformance test stations are never reported.
  const conditions: SQL[] = [
    inOperatorStation(chargingSessions.stationId),
    ...sessionFilterConditions(filters),
  ];
  if (from != null) conditions.push(gte(chargingSessions.startedAt, from));
  if (until != null) conditions.push(lt(chargingSessions.startedAt, until));
  return conditions;
}

/**
 * Each tariff's part of the sessions that started in the period. A session that
 * switched tariffs counts in every tariff it used, with that segment's energy,
 * time and amount (the stored cost per segment); an unsplit session and the
 * reservation fee count in its first tariff.
 */
export async function queryTariffUsage(filters: Filters): Promise<TariffUsageRow[]> {
  const rows = (await db.execute(sql`
    WITH s AS (
      SELECT ${chargingSessions.id} AS id, ${chargingSessions.tariffId} AS tariff_id,
        ${chargingSessions.currency} AS currency, ${chargingSessions.startedAt} AS started_at,
        ${chargingSessions.endedAt} AS ended_at,
        ${chargingSessions.energyDeliveredWh} AS energy_wh,
        ${chargingSessions.finalCostCents} AS final_cents,
        ${chargingSessions.costBreakdown} AS breakdown
      FROM ${chargingSessions}
      WHERE ${and(...sessionConditions(filters))}
    ),
    seg AS (
      SELECT g.session_id, g.tariff_id, g.started_at, g.ended_at,
        g.energy_wh_start::numeric AS wh_start, g.energy_wh_end::numeric AS wh_end,
        row_number() OVER (PARTITION BY g.session_id ORDER BY g.started_at, g.id)::int AS rn,
        count(*) OVER (PARTITION BY g.session_id)::int AS n
      FROM session_tariff_segments g
      JOIN s ON s.id = g.session_id
    ),
    parts AS (
      SELECT s.id AS session_id, seg.tariff_id, seg.rn, s.currency,
        greatest(0, coalesce(seg.wh_end,
          CASE WHEN seg.rn = seg.n THEN s.energy_wh::numeric END, seg.wh_start) - seg.wh_start)
          AS wh,
        greatest(0, extract(epoch FROM coalesce(seg.ended_at, s.ended_at, now()) - seg.started_at))
          AS secs
      FROM s JOIN seg ON seg.session_id = s.id
      UNION ALL
      SELECT s.id, s.tariff_id, 1, s.currency, coalesce(s.energy_wh::numeric, 0),
        greatest(0, extract(epoch FROM coalesce(s.ended_at, now()) - s.started_at))
      FROM s
      WHERE NOT EXISTS (SELECT 1 FROM seg WHERE seg.session_id = s.id)
    ),
    split AS (
      SELECT s.id FROM s
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          -- A cost not priced from a tariff stores "components": null.
          coalesce(nullif(s.breakdown -> 'components', 'null'::jsonb), '[]'::jsonb)) c
        WHERE c ->> 'segment' IS NOT NULL)
    ),
    money AS (
      SELECT s.id AS session_id, coalesce((c ->> 'segment')::int, 1) AS rn,
        sum((l ->> 'netCents')::bigint + (l ->> 'taxCents')::bigint) AS cents
      FROM s
      JOIN split ON split.id = s.id
      CROSS JOIN LATERAL jsonb_array_elements(s.breakdown -> 'components') c
      CROSS JOIN LATERAL jsonb_array_elements(c -> 'taxLines') l
      WHERE s.final_cents IS NOT NULL
      GROUP BY 1, 2
      UNION ALL
      SELECT s.id, 1, s.final_cents::bigint FROM s
      WHERE s.final_cents IS NOT NULL AND NOT EXISTS (SELECT 1 FROM split WHERE split.id = s.id)
    )
    SELECT pg.name AS group_name, t.name AS tariff_name, p.currency,
      count(DISTINCT p.session_id)::int AS sessions,
      coalesce(sum(p.wh), 0)::float8 AS wh,
      coalesce(sum(p.secs), 0)::float8 AS secs,
      coalesce(sum(m.cents), 0)::bigint AS charged
    FROM parts p
    LEFT JOIN money m ON m.session_id = p.session_id AND m.rn = p.rn
    LEFT JOIN tariffs t ON t.id = p.tariff_id
    LEFT JOIN pricing_groups pg ON pg.id = t.pricing_group_id
    GROUP BY pg.name, t.name, p.tariff_id, p.currency
    ORDER BY pg.name NULLS LAST, t.name NULLS LAST, p.currency
  `)) as unknown as RawRow[];
  return rows.map((r) => ({
    pricingGroupName: r.group_name,
    tariffName: r.tariff_name,
    currency: r.currency,
    sessions: r.sessions,
    energyKwh: Math.round((r.wh / 1000) * 100) / 100,
    chargingHours: Math.round((r.secs / 3600) * 100) / 100,
    chargedCents: Number(r.charged),
  }));
}

/** Sessions that started in the period (a session on two tariffs counts once). */
async function countSessions(filters: Filters): Promise<number> {
  const [row] = (await db.execute(sql`
    SELECT count(*)::int AS n FROM ${chargingSessions}
    WHERE ${and(...sessionConditions(filters))}
  `)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

export async function generateTariffUsageReport(
  rawFilters: Record<string, unknown>,
  format: string,
  language: UiLanguage,
  siteIds: ReportSiteScope,
  access: ReportColumnAccess,
): Promise<ReportGeneratorResult> {
  const timeZone = await getSystemTimezone();
  const filters: Filters = { ...readStationFilters(rawFilters, siteIds), timeZone };
  const rl = reportLocale(language, format);
  const { common, columns } = rl.labels;
  const l = rl.labels.tariffUsage;
  const [usage, totalSessions] = await Promise.all([
    queryTariffUsage(filters),
    countSessions(filters),
  ]);
  const groupName = (r: TariffUsageRow): string => r.pricingGroupName ?? l.noPricingGroup;
  const tariffName = (r: TariffUsageRow): string => r.tariffName ?? l.noTariff;

  // The amounts show only with payments:read.
  const tableColumns = (
    [
      [l.columns.pricingGroup, groupName],
      [l.columns.tariff, tariffName],
      [columns.sessions, (r) => r.sessions],
      [columns.energyKwh, (r) => r.energyKwh],
      [l.columns.chargingTimeH, (r) => r.chargingHours],
      [
        `${l.columns.charged} (${common.inclTax})`,
        (r) => moneyCell(r.chargedCents, r.currency),
        'money',
      ],
      [l.columns.currency, (r) => r.currency, 'money'],
    ] satisfies Array<[string, (r: TariffUsageRow) => unknown, ReportColumnKind?]>
  ).filter(([, , kind]) => columnVisible(kind, access));
  const headers = tableColumns.map(([header]) => header);
  const rows = usage.map((r) => tableColumns.map(([, cell]) => cell(r)));

  if (format === 'csv') {
    return {
      data: Buffer.from(buildCsv(headers, csvRows(rows)), 'utf-8'),
      fileName: reportFileName('tariff-usage', filters.dateFrom, filters.dateTo, 'csv'),
    };
  } else if (format === 'xlsx') {
    return {
      data: await buildXlsx([{ name: l.sheets.tariffUsage, headers, rows }]),
      fileName: reportFileName('tariff-usage', filters.dateFrom, filters.dateTo, 'xlsx'),
    };
  }

  const totalKwh = usage.reduce((s, r) => s + r.energyKwh, 0);
  const pdf = new PdfReportBuilder(rl.language, await loadPdfBranding());
  pdf.addTitle(l.title);
  pdf.addSubtitle(rl.period(filters.dateFrom, filters.dateTo, common.allTime));
  pdf.addSummaryRow(rl.summary(l.summary.tariffs), rl.number(usage.length));
  pdf.addSummaryRow(rl.summary(l.summary.totalSessions), rl.number(totalSessions));
  pdf.addSummaryRow(
    rl.summary(l.summary.totalEnergy),
    rl.fill(common.kwh, { value: rl.number(totalKwh, 2) }),
  );
  const pdfColumns = (
    [
      [l.columns.pricingGroup, groupName],
      [l.columns.tariff, tariffName],
      [columns.sessions, (r) => r.sessions],
      [columns.kwh, (r) => rl.number(r.energyKwh, 1)],
      [l.columns.chargingTime, (r) => rl.number(r.chargingHours, 1)],
      [
        `${l.columns.charged} (${common.inclTax})`,
        (r) => moneyCell(r.chargedCents, r.currency),
        'money',
      ],
    ] satisfies Array<[string, (r: TariffUsageRow) => unknown, ReportColumnKind?]>
  ).filter(([, , kind]) => columnVisible(kind, access));
  pdf.addTable(
    pdfColumns.map(([header]) => header),
    pdfRows(
      usage.slice(0, 200).map((r) => pdfColumns.map(([, cell]) => cell(r))),
      rl,
    ),
  );
  return {
    data: await pdf.build(),
    fileName: reportFileName('tariff-usage', filters.dateFrom, filters.dateTo, 'pdf'),
  };
}
