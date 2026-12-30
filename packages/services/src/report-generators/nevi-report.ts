// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import ExcelJS from 'exceljs';
import { sql, eq, and, gte, lt, type SQL } from 'drizzle-orm';
import {
  db,
  chargingStations,
  sites,
  evses,
  connectors,
  chargingSessions,
  paymentRecords,
  neviStationData,
  isOperatorStation,
  operatorStationSql,
} from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { portOutageCtes } from '../port-outages.js';
import { portWindowFigures, uptimeWindows, type UptimeWindow } from './nevi-uptime.js';
import { stationSiteInScope, type ReportSiteScope } from '../report-scope.js';

/**
 * `AND ...` conditions on the station alias `cs`: an operator station (never a
 * conformance test station) in the report's site scope.
 */
function csInScope(scope: ReportSiteScope): SQL {
  const operator = sql.raw(`AND ${operatorStationSql('cs')}`);
  const inScope = stationSiteInScope(sql.raw('cs.site_id'), scope);
  return inScope != null ? sql`${operator} AND ${inScope}` : operator;
}

// ── Types ──────────────────────────────────────────────────────────────────────

/**
 * The quarter in UTC, the end not included. The file goes to EV-ChART, whose guidance gives
 * every bound and time in UTC, so the company time zone has no part in it.
 */
interface QuarterDates {
  start: Date;
  end: Date;
  windows: [UptimeWindow, UptimeWindow, UptimeWindow];
}

interface StationLocationRow {
  stationId: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  latitude: string | null;
  longitude: string | null;
  connectorType: string | null;
  maxPowerKw: number | null;
}

interface SessionRow {
  stationOcppId: string;
  evseOcppId: number | null;
  sessionStart: Date | null;
  sessionEnd: Date | null;
  energyWh: string | null;
  sessionId: string;
  status: string;
  stoppedReason: string | null;
  paymentSource: string | null;
  peakPowerW: string | null;
}

/** One port with its whole span of outages; times in milliseconds since 1970. */
interface UptimeRow {
  station_id: string;
  evse_id: number;
  now_ms: string;
  in_service_since: string | null;
  recorded_from: string | null;
  retired_at: string | null;
  outages: Array<[number, number]>;
  /** An excluded downtime without an end has null. */
  excluded: Array<[number, number | null]>;
}

interface OutageRow {
  station_id: string;
  evse_id: number;
  start_time: string;
  end_time: string | null;
  duration_minutes: string | null;
  new_status: string;
}

interface MaintenanceCostRow {
  stationOcppId: string;
  maintenanceCostAnnual: string | null;
  maintenanceCostYear: number | null;
}

interface OperatorIdentityRow {
  stationOcppId: string;
  operatorName: string | null;
  operatorAddress: string | null;
  operatorPhone: string | null;
  operatorEmail: string | null;
}

interface OperatorProgramsRow {
  stationOcppId: string;
  programParticipation: unknown;
}

interface DerInfoRow {
  stationOcppId: string;
  derType: string | null;
  derCapacityKw: string | null;
  derCapacityKwh: string | null;
}

interface CapitalCostsRow {
  stationOcppId: string;
  installationCost: string | null;
  gridConnectionCost: string | null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function getQuarterDates(quarter: number, year: number): QuarterDates {
  if (![1, 2, 3, 4].includes(quarter)) throw new Error(`Invalid quarter: ${String(quarter)}`);
  const windows = uptimeWindows(quarter, year);
  return { start: new Date(windows[0].monthStart), end: new Date(windows[2].end), windows };
}

function styleHeaderRow(sheet: ExcelJS.Worksheet): void {
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.alignment = { horizontal: 'center' };
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFD9E1F2' },
    };
    cell.border = {
      bottom: { style: 'thin' },
    };
  });
}

// ExcelJS's published Column interface omits eachCell, but the runtime
// objects in sheet.columns do expose it. Local shape that captures the
// actual runtime contract so this autosize loop type-checks.
type ColumnWithEachCell = Partial<ExcelJS.Column> & {
  width?: number;
  eachCell: (
    opt: { includeEmpty: boolean },
    cb: (cell: ExcelJS.Cell, rowNumber: number) => void,
  ) => void;
};

function autoSizeColumns(sheet: ExcelJS.Worksheet): void {
  (sheet.columns as ColumnWithEachCell[]).forEach((column) => {
    let maxLength = 10;
    column.eachCell({ includeEmpty: false }, (cell) => {
      const val = cell.value;
      const cellLength = (
        val != null ? (typeof val === 'object' ? JSON.stringify(val) : String(val)) : ''
      ).length;
      if (cellLength > maxLength) {
        maxLength = cellLength;
      }
    });
    column.width = Math.min(maxLength + 2, 50);
  });
}

// ── Tab 1: Station Location ────────────────────────────────────────────────────

async function buildStationLocationTab(
  sheet: ExcelJS.Worksheet,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station Name', key: 'stationName' },
    { header: 'Address', key: 'address' },
    { header: 'City', key: 'city' },
    { header: 'State', key: 'state' },
    { header: 'ZIP', key: 'zip' },
    { header: 'Latitude', key: 'latitude' },
    { header: 'Longitude', key: 'longitude' },
    { header: 'Connector Types', key: 'connectorTypes' },
    { header: 'Max Power kW', key: 'maxPowerKw' },
  ];

  const rows = await db
    .select({
      stationId: chargingStations.stationId,
      address: sites.address,
      city: sites.city,
      state: sites.state,
      postalCode: sites.postalCode,
      latitude: sites.latitude,
      longitude: sites.longitude,
      connectorType: connectors.connectorType,
      maxPowerKw: connectors.maxPowerKw,
    })
    .from(chargingStations)
    .innerJoin(sites, eq(chargingStations.siteId, sites.id))
    .innerJoin(evses, eq(evses.stationId, chargingStations.id))
    .innerJoin(connectors, eq(connectors.evseId, evses.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  const stationMap = new Map<
    string,
    {
      address: string | null;
      city: string | null;
      state: string | null;
      postalCode: string | null;
      latitude: string | null;
      longitude: string | null;
      connectorTypes: Set<string>;
      maxPowerKw: number;
    }
  >();

  for (const row of rows as StationLocationRow[]) {
    let entry = stationMap.get(row.stationId);
    if (entry === undefined) {
      entry = {
        address: row.address,
        city: row.city,
        state: row.state,
        postalCode: row.postalCode,
        latitude: row.latitude,
        longitude: row.longitude,
        connectorTypes: new Set<string>(),
        maxPowerKw: 0,
      };
      stationMap.set(row.stationId, entry);
    }
    if (row.connectorType) {
      entry.connectorTypes.add(row.connectorType);
    }
    if (row.maxPowerKw !== null && row.maxPowerKw > entry.maxPowerKw) {
      entry.maxPowerKw = row.maxPowerKw;
    }
  }

  for (const [stationName, data] of stationMap) {
    sheet.addRow({
      stationName,
      address: data.address ?? '',
      city: data.city ?? '',
      state: data.state ?? '',
      zip: data.postalCode ?? '',
      latitude: data.latitude ?? '',
      longitude: data.longitude ?? '',
      connectorTypes: [...data.connectorTypes].join(', '),
      maxPowerKw: data.maxPowerKw,
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 2: Sessions ────────────────────────────────────────────────────────────

async function buildSessionsTab(
  sheet: ExcelJS.Worksheet,
  dates: QuarterDates,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'EVSE ID', key: 'evseId' },
    { header: 'Session Start', key: 'sessionStart' },
    { header: 'Session End', key: 'sessionEnd' },
    { header: 'Energy kWh', key: 'energyKwh' },
    { header: 'Peak kW', key: 'peakKw' },
    { header: 'Payment Method', key: 'paymentMethod' },
    { header: 'Error Code', key: 'errorCode' },
  ];

  // Pull paymentSource via correlated subquery so the main join is 1:1.
  // A direct leftJoin duplicates session rows whenever there is a pre-auth
  // plus capture (the normal Stripe flow) or any refund — over-counting
  // sessions to NEVI auditors.
  const sessionRows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      evseOcppId: evses.evseId,
      sessionStart: chargingSessions.startedAt,
      sessionEnd: chargingSessions.endedAt,
      energyWh: chargingSessions.energyDeliveredWh,
      sessionId: chargingSessions.id,
      status: chargingSessions.status,
      stoppedReason: chargingSessions.stoppedReason,
      // The session's stored peak (W), which outlives the meter_values retention.
      peakPowerW: chargingSessions.peakPowerW,
      paymentSource: sql<
        string | null
      >`(SELECT pr.payment_source FROM ${paymentRecords} pr WHERE pr.session_id = ${chargingSessions.id} ORDER BY pr.created_at DESC LIMIT 1)`,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingSessions.stationId, chargingStations.id))
    .leftJoin(evses, eq(chargingSessions.evseId, evses.id))
    .where(
      and(
        gte(chargingSessions.startedAt, dates.start),
        lt(chargingSessions.startedAt, dates.end),
        isOperatorStation(),
        stationSiteInScope(chargingStations.siteId, scope),
      ),
    );

  for (const row of sessionRows as SessionRow[]) {
    const energyKwh =
      row.energyWh !== null ? Math.round((Number(row.energyWh) / 1000) * 1000) / 1000 : '';
    const peakKw = row.peakPowerW !== null ? Number(row.peakPowerW) / 1000 : undefined;
    const isFaultedOrInvalid = row.status === 'faulted' || row.status === 'invalid';

    sheet.addRow({
      stationId: row.stationOcppId,
      evseId: row.evseOcppId ?? '',
      sessionStart: row.sessionStart ? row.sessionStart.toISOString() : '',
      sessionEnd: row.sessionEnd ? row.sessionEnd.toISOString() : '',
      energyKwh,
      peakKw: peakKw !== undefined ? Math.round(peakKw * 1000) / 1000 : '',
      paymentMethod: row.paymentSource ?? '',
      errorCode: isFaultedOrInvalid ? (row.stoppedReason ?? '') : '',
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 3: Uptime ──────────────────────────────────────────────────────────────

async function buildUptimeTab(
  sheet: ExcelJS.Worksheet,
  dates: QuarterDates,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'EVSE ID', key: 'evseId' },
    { header: 'Month', key: 'month' },
    { header: 'Uptime %', key: 'uptimePercent' },
    { header: 'Outage Minutes', key: 'outageMinutes' },
    { header: 'Excluded Minutes', key: 'excludedMinutes' },
  ];

  // One query for the span of the three windows; portWindowFigures cuts them out of it.
  const from = sql`${new Date(dates.windows[0].start).toISOString()}::timestamptz`;
  const to = sql`LEAST(${dates.end.toISOString()}::timestamptz, now())`;
  const ms = (time: SQL) => sql`ROUND(EXTRACT(EPOCH FROM ${time}) * 1000)`;
  const rows = (await db.execute(sql`
    WITH ports AS (
      SELECT e.id, e.station_id, e.evse_id
      FROM evses e
      INNER JOIN charging_stations cs ON cs.id = e.station_id
      WHERE true ${csInScope(scope)}
    ),
    ${portOutageCtes({ from, to })}
    SELECT
      cs.station_id AS station_id,
      ps.evse_id AS evse_id,
      ${ms(sql`now()`)} AS now_ms,
      ${ms(sql`ps.in_service_since`)} AS in_service_since,
      ${ms(sql`ps.recorded_from`)} AS recorded_from,
      ${ms(sql`ps.retired_at`)} AS retired_at,
      COALESCE(o.times, '[]'::json) AS outages,
      COALESCE(x.times, '[]'::json) AS excluded
    FROM port_since ps
    INNER JOIN charging_stations cs ON cs.id = ps.station_id
    LEFT JOIN (
      SELECT station_id, evse_id,
        json_agg(json_build_array(${ms(sql`started_at`)}, ${ms(sql`ended_at`)})) AS times
      FROM port_outages
      GROUP BY station_id, evse_id
    ) o ON o.station_id = ps.station_id AND o.evse_id = ps.evse_id
    LEFT JOIN (
      SELECT station_id, evse_id,
        json_agg(json_build_array(${ms(sql`started_at`)}, ${ms(sql`ended_at`)})) AS times
      FROM nevi_excluded_downtime
      WHERE started_at < ${to} AND (ended_at IS NULL OR ended_at > ${from})
      GROUP BY station_id, evse_id
    ) x ON x.station_id = ps.station_id AND x.evse_id = ps.evse_id
    ORDER BY cs.station_id, ps.evse_id
  `)) as unknown as UptimeRow[];

  const time = (value: string | null): number | null => (value == null ? null : Number(value));
  const twoDecimals = (value: number): number => Math.round(value * 100) / 100;
  for (const window of dates.windows) {
    for (const row of rows) {
      const figures = portWindowFigures(
        {
          inServiceSince: time(row.in_service_since),
          recordedFrom: time(row.recorded_from),
          retiredAt: time(row.retired_at),
          outages: row.outages,
          excluded: row.excluded.map(([start, end]) => [start, end ?? Infinity]),
        },
        window,
        Number(row.now_ms),
      );
      sheet.addRow({
        stationId: row.station_id,
        evseId: row.evse_id,
        month: window.month,
        ...(figures == null || typeof figures === 'string'
          ? { uptimePercent: figures ?? '' }
          : {
              uptimePercent: figures.uptimePercent ?? '',
              outageMinutes: twoDecimals(figures.outageMinutes),
              excludedMinutes: twoDecimals(figures.excludedMinutes),
            }),
      });
    }
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 4: Outage ──────────────────────────────────────────────────────────────

async function buildOutageTab(
  sheet: ExcelJS.Worksheet,
  dates: QuarterDates,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'EVSE ID', key: 'evseId' },
    { header: 'Start Time', key: 'startTime' },
    { header: 'End Time', key: 'endTime' },
    { header: 'Duration Minutes', key: 'durationMinutes' },
    { header: 'Status', key: 'status' },
  ];

  // Every outage of the quarter with its own start and end, also one that began before the
  // quarter or ended after it.
  const rows = await db.execute(sql`
    WITH ports AS (
      SELECT e.id, e.station_id, e.evse_id
      FROM evses e
      INNER JOIN charging_stations cs ON cs.id = e.station_id
      WHERE true ${csInScope(scope)}
    ),
    ${portOutageCtes({ from: sql`'-infinity'::timestamptz`, to: sql`now()` })}
    SELECT
      cs.station_id AS station_id,
      o.evse_id,
      o.started_at AS start_time,
      CASE WHEN o.ended_at < now() THEN o.ended_at END AS end_time,
      CASE WHEN o.ended_at < now()
        THEN EXTRACT(EPOCH FROM (o.ended_at - o.started_at)) / 60 END AS duration_minutes,
      o.status AS new_status
    FROM port_outages o
    INNER JOIN charging_stations cs ON cs.id = o.station_id
    WHERE o.started_at < LEAST(${dates.end.toISOString()}::timestamptz, now())
      AND o.ended_at > ${dates.start.toISOString()}::timestamptz
    ORDER BY cs.station_id, o.evse_id, o.started_at
  `);

  for (const row of rows as unknown as OutageRow[]) {
    sheet.addRow({
      stationId: row.station_id,
      evseId: row.evse_id,
      startTime: row.start_time,
      endTime: row.end_time ?? '',
      durationMinutes:
        row.duration_minutes !== null ? Math.round(Number(row.duration_minutes) * 100) / 100 : '',
      status: row.new_status,
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 5: Maintenance Cost ────────────────────────────────────────────────────

async function buildMaintenanceCostTab(
  sheet: ExcelJS.Worksheet,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'Annual Maintenance Cost', key: 'annualMaintenanceCost' },
    { header: 'Cost Year', key: 'costYear' },
  ];

  const rows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      maintenanceCostAnnual: neviStationData.maintenanceCostAnnual,
      maintenanceCostYear: neviStationData.maintenanceCostYear,
    })
    .from(neviStationData)
    .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  for (const row of rows as MaintenanceCostRow[]) {
    sheet.addRow({
      stationId: row.stationOcppId,
      annualMaintenanceCost:
        row.maintenanceCostAnnual !== null ? Number(row.maintenanceCostAnnual) : '',
      costYear: row.maintenanceCostYear ?? '',
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 6: Station Operator Identity ───────────────────────────────────────────

async function buildOperatorIdentityTab(
  sheet: ExcelJS.Worksheet,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'Operator Name', key: 'operatorName' },
    { header: 'Operator Address', key: 'operatorAddress' },
    { header: 'Operator Phone', key: 'operatorPhone' },
    { header: 'Operator Email', key: 'operatorEmail' },
  ];

  const rows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      operatorName: neviStationData.operatorName,
      operatorAddress: neviStationData.operatorAddress,
      operatorPhone: neviStationData.operatorPhone,
      operatorEmail: neviStationData.operatorEmail,
    })
    .from(neviStationData)
    .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  for (const row of rows as OperatorIdentityRow[]) {
    sheet.addRow({
      stationId: row.stationOcppId,
      operatorName: row.operatorName ?? '',
      operatorAddress: row.operatorAddress ?? '',
      operatorPhone: row.operatorPhone ?? '',
      operatorEmail: row.operatorEmail ?? '',
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 7: Station Operator Programs ───────────────────────────────────────────

async function buildOperatorProgramsTab(
  sheet: ExcelJS.Worksheet,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'Programs', key: 'programs' },
  ];

  const rows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      programParticipation: neviStationData.programParticipation,
    })
    .from(neviStationData)
    .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  for (const row of rows as OperatorProgramsRow[]) {
    let programs = '';
    if (Array.isArray(row.programParticipation)) {
      programs = (row.programParticipation as string[]).join(', ');
    }
    sheet.addRow({
      stationId: row.stationOcppId,
      programs,
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 8: DER Info ────────────────────────────────────────────────────────────

async function buildDerInfoTab(sheet: ExcelJS.Worksheet, scope: ReportSiteScope): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'DER Type', key: 'derType' },
    { header: 'Capacity kW', key: 'capacityKw' },
    { header: 'Capacity kWh', key: 'capacityKwh' },
  ];

  const rows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      derType: neviStationData.derType,
      derCapacityKw: neviStationData.derCapacityKw,
      derCapacityKwh: neviStationData.derCapacityKwh,
    })
    .from(neviStationData)
    .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  for (const row of rows as DerInfoRow[]) {
    sheet.addRow({
      stationId: row.stationOcppId,
      derType: row.derType ?? '',
      capacityKw: row.derCapacityKw !== null ? Number(row.derCapacityKw) : '',
      capacityKwh: row.derCapacityKwh !== null ? Number(row.derCapacityKwh) : '',
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Tab 9: Capital/Installation Costs ──────────────────────────────────────────

async function buildCapitalCostsTab(
  sheet: ExcelJS.Worksheet,
  scope: ReportSiteScope,
): Promise<void> {
  sheet.columns = [
    { header: 'Station ID', key: 'stationId' },
    { header: 'Installation Cost', key: 'installationCost' },
    { header: 'Grid Connection Cost', key: 'gridConnectionCost' },
  ];

  const rows = await db
    .select({
      stationOcppId: chargingStations.stationId,
      installationCost: neviStationData.installationCost,
      gridConnectionCost: neviStationData.gridConnectionCost,
    })
    .from(neviStationData)
    .innerJoin(chargingStations, eq(neviStationData.stationId, chargingStations.id))
    .where(and(isOperatorStation(), stationSiteInScope(chargingStations.siteId, scope)));

  for (const row of rows as CapitalCostsRow[]) {
    sheet.addRow({
      stationId: row.stationOcppId,
      installationCost: row.installationCost !== null ? Number(row.installationCost) : '',
      gridConnectionCost: row.gridConnectionCost !== null ? Number(row.gridConnectionCost) : '',
    });
  }

  styleHeaderRow(sheet);
  autoSizeColumns(sheet);
}

// ── Main export ────────────────────────────────────────────────────────────────

export const NEVI_FILTERS_ERROR = 'Filters must include a valid quarter (1-4) and year';

function neviFiltersValid(filters: Record<string, unknown>): boolean {
  const quarter = Number(filters['quarter']);
  const year = Number(filters['year']);
  return (
    Number.isInteger(quarter) &&
    quarter >= 1 &&
    quarter <= 4 &&
    Number.isInteger(year) &&
    year >= 2000 &&
    year <= 9999
  );
}

export function neviFiltersError(filters: Record<string, unknown>): string | null {
  return neviFiltersValid(filters) ? null : NEVI_FILTERS_ERROR;
}

export async function generateNeviReport(
  filters: Record<string, unknown>,
  _format: string,
  _language: UiLanguage,
  siteIds: ReportSiteScope,
): Promise<{ data: Buffer; fileName: string }> {
  // NEVI reports are always XLSX (EV-ChART format) with fixed English field
  // names; format and language are part of the generator interface.
  if (!neviFiltersValid(filters)) {
    throw new Error(NEVI_FILTERS_ERROR);
  }
  const quarter = Number(filters['quarter']);
  const year = Number(filters['year']);

  const dates = getQuarterDates(quarter, year);
  const workbook = new ExcelJS.Workbook();

  const stationLocationSheet = workbook.addWorksheet('Station Location');
  const sessionsSheet = workbook.addWorksheet('Sessions');
  const uptimeSheet = workbook.addWorksheet('Uptime');
  const outageSheet = workbook.addWorksheet('Outage');
  const maintenanceCostSheet = workbook.addWorksheet('Maintenance Cost');
  const operatorIdentitySheet = workbook.addWorksheet('Station Operator Identity');
  const operatorProgramsSheet = workbook.addWorksheet('Station Operator Programs');
  const derInfoSheet = workbook.addWorksheet('DER Info');
  const capitalCostsSheet = workbook.addWorksheet('Capital-Installation Costs');

  await Promise.all([
    buildStationLocationTab(stationLocationSheet, siteIds),
    buildSessionsTab(sessionsSheet, dates, siteIds),
    buildUptimeTab(uptimeSheet, dates, siteIds),
    buildOutageTab(outageSheet, dates, siteIds),
    buildMaintenanceCostTab(maintenanceCostSheet, siteIds),
    buildOperatorIdentityTab(operatorIdentitySheet, siteIds),
    buildOperatorProgramsTab(operatorProgramsSheet, siteIds),
    buildDerInfoTab(derInfoSheet, siteIds),
    buildCapitalCostsTab(capitalCostsSheet, siteIds),
  ]);

  const buffer = await workbook.xlsx.writeBuffer();
  const fileName = `NEVI_EV-ChART_Q${String(quarter)}_${String(year)}.xlsx`;

  return { data: Buffer.from(buffer), fileName };
}
