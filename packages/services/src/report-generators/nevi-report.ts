// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import ExcelJS from 'exceljs';
import { sql, eq, and, type SQL } from 'drizzle-orm';
import {
  db,
  chargingStations,
  sites,
  evses,
  connectors,
  chargingSessions,
  paymentRecords,
  neviStationData,
  getSystemTimezone,
  isOperatorStation,
  operatorStationSql,
} from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { portOutageCtes } from '../port-outages.js';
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

// Quarter boundaries are expressed as YYYY-MM-DD strings (operator-local
// calendar dates) and as ISO instants at UTC midnight for those calendar dates.
// The SQL queries compare against the strings using `AT TIME ZONE ${tz}`, which
// projects each session/log timestamp into the operator's local day before
// comparing to the bound. The Date instants are kept only so existing call
// sites that pass dates to JS code (date-pickers etc.) still work; the SQL
// layer never trusts the Date directly because Date.UTC misclassifies sessions
// near the quarter edge for operators outside UTC.
interface QuarterDates {
  startDate: string;
  endDate: string;
  months: Array<{ month: number; year: number; startDate: string; endDate: string }>;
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

interface UptimeRow {
  station_id: string;
  evse_id: number;
  month_number: number;
  outage_minutes: string;
  excluded_minutes: string;
  /** Minutes of the month so far in which the port was in service; null: not yet in service. */
  minutes_in_service: string | null;
  month_started: boolean;
  /** Whether the status log knows the port for all of the month it counts. */
  recorded: boolean;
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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getQuarterDates(quarter: number, year: number): QuarterDates {
  const quarterMonths: Record<number, [number, number, number]> = {
    1: [0, 1, 2],
    2: [3, 4, 5],
    3: [6, 7, 8],
    4: [9, 10, 11],
  };

  const months = quarterMonths[quarter];
  if (months === undefined) {
    throw new Error(`Invalid quarter: ${String(quarter)}`);
  }

  const startMonth = months[0];
  const endMonth = months[2];
  // Last calendar day of the quarter is the 0th day of the *next* month, in
  // any timezone — this is a pure calendar identity (e.g. Q1 → Mar 31).
  const lastDay = new Date(Date.UTC(year, endMonth + 1, 0)).getUTCDate();

  const startDate = `${String(year)}-${pad2(startMonth + 1)}-01`;
  const endDate = `${String(year)}-${pad2(endMonth + 1)}-${pad2(lastDay)}`;

  const monthDetails = months.map((m) => {
    const mLastDay = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    const mStartDate = `${String(year)}-${pad2(m + 1)}-01`;
    const mEndDate = `${String(year)}-${pad2(m + 1)}-${pad2(mLastDay)}`;
    return { month: m + 1, year, startDate: mStartDate, endDate: mEndDate };
  });

  return { startDate, endDate, months: monthDetails };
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
  tz: string,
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
        sql`(${chargingSessions.startedAt} AT TIME ZONE ${tz})::date BETWEEN ${dates.startDate}::date AND ${dates.endDate}::date`,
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

/** Uptime of a month before a port was put into service (EV-ChART columns are English). */
export const NOT_IN_SERVICE = 'Not in Service';

/**
 * The uptime of a port in a month that begins before the status log knows the port: its
 * outages are not known, so it has no figure.
 */
export const NOT_RECORDED = 'Not Recorded';

// ── Tab 3: Uptime ──────────────────────────────────────────────────────────────

async function buildUptimeTab(
  sheet: ExcelJS.Worksheet,
  dates: QuarterDates,
  tz: string,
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

  for (const monthInfo of dates.months) {
    // Each month boundary is the operator-local midnight of the first/last
    // calendar day, projected back into a UTC timestamptz via AT TIME ZONE.
    // Using Date.UTC bounds skewed the window by the operator's offset and
    // misclassified outages near month boundaries.
    const monthLabel = `${String(monthInfo.year)}-${pad2(monthInfo.month)}`;

    const monthStart = sql`(${monthInfo.startDate}::date::timestamp AT TIME ZONE ${tz})`;
    // A month that is still running counts until now.
    const monthEnd = sql`LEAST((${monthInfo.endDate}::date + INTERVAL '1 day')::timestamp AT TIME ZONE ${tz}, now())`;

    const rows = await db.execute(sql`
      WITH bounds AS (
        SELECT ${monthStart} AS month_start, ${monthEnd} AS month_end
      ),
      ports AS (
        SELECT e.station_id, e.evse_id
        FROM evses e
        INNER JOIN charging_stations cs ON cs.id = e.station_id
        WHERE true ${csInScope(scope)}
      ),
      ${portOutageCtes({ from: monthStart, to: monthEnd })},
      excluded_segments AS (
        SELECT
          ned.station_id,
          ned.evse_id,
          GREATEST(ned.started_at, bounds.month_start) AS seg_start,
          LEAST(COALESCE(ned.ended_at, bounds.month_end), bounds.month_end) AS seg_end
        FROM nevi_excluded_downtime ned, bounds
        WHERE ned.started_at < bounds.month_end
          AND COALESCE(ned.ended_at, bounds.month_end) > bounds.month_start
      ),
      excluded_per_port AS (
        SELECT
          station_id,
          evse_id,
          SUM(EXTRACT(EPOCH FROM (seg_end - seg_start)) / 60) AS excluded_minutes
        FROM excluded_segments
        GROUP BY station_id, evse_id
      ),
      -- A port is in service from the day of its first status or session (stored, the
      -- status log is pruned). 23 CFR 680.116(b) counts the minutes of a port in operation
      -- and says nothing of the time before: a port not built yet had no uptime.
      all_ports AS (
        SELECT station_id, evse_id,
          date_trunc('day', in_service_since AT TIME ZONE ${tz}) AT TIME ZONE ${tz} AS in_service_from,
          date_trunc('day', recorded_from AT TIME ZONE ${tz}) AT TIME ZONE ${tz} AS recorded_from
        FROM port_since
      )
      SELECT
        cs.station_id AS station_id,
        ap.evse_id AS evse_id,
        ${monthInfo.month} AS month_number,
        COALESCE(pu.down_minutes, 0) AS outage_minutes,
        COALESCE(epp.excluded_minutes, 0) AS excluded_minutes,
        CASE WHEN ap.in_service_from < bounds.month_end THEN
          EXTRACT(EPOCH FROM (bounds.month_end - GREATEST(bounds.month_start, ap.in_service_from))) / 60
        END AS minutes_in_service,
        bounds.month_start < now() AS month_started,
        COALESCE(ap.recorded_from <= GREATEST(bounds.month_start, ap.in_service_from), false)
          AS recorded
      FROM all_ports ap
      CROSS JOIN bounds
      INNER JOIN charging_stations cs ON cs.id = ap.station_id
      LEFT JOIN port_uptime pu
        ON pu.station_id = ap.station_id AND pu.evse_id = ap.evse_id
      LEFT JOIN excluded_per_port epp
        ON epp.station_id = ap.station_id AND epp.evse_id = ap.evse_id
    `);

    for (const row of rows as unknown as UptimeRow[]) {
      const totalMinutes = Number(row.minutes_in_service ?? 0);
      if (!(totalMinutes > 0)) {
        sheet.addRow({
          stationId: row.station_id,
          evseId: row.evse_id,
          month: monthLabel,
          // A month of the quarter that has not begun says nothing about the port.
          uptimePercent: row.month_started ? NOT_IN_SERVICE : '',
        });
        continue;
      }
      if (!row.recorded) {
        sheet.addRow({
          stationId: row.station_id,
          evseId: row.evse_id,
          month: monthLabel,
          uptimePercent: NOT_RECORDED,
        });
        continue;
      }
      const outageMinutes = Number(row.outage_minutes);
      const excludedMinutes = Math.min(Number(row.excluded_minutes), outageMinutes);
      const adjustedOutage = outageMinutes - excludedMinutes;
      const uptimePercent =
        Math.round(((totalMinutes - adjustedOutage) / totalMinutes) * 10000) / 100;

      sheet.addRow({
        stationId: row.station_id,
        evseId: row.evse_id,
        month: monthLabel,
        uptimePercent,
        outageMinutes: Math.round(outageMinutes * 100) / 100,
        excludedMinutes: Math.round(excludedMinutes * 100) / 100,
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
  tz: string,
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

  // Quarter bounds derived from the operator-local calendar dates, same
  // pattern as buildUptimeTab. Every outage of the quarter with its own start and
  // end, also one that began before the quarter or ended after it.
  const periodStart = sql`(${dates.startDate}::date::timestamp AT TIME ZONE ${tz})`;
  const periodEnd = sql`LEAST((${dates.endDate}::date + INTERVAL '1 day')::timestamp AT TIME ZONE ${tz}, now())`;
  const rows = await db.execute(sql`
    WITH ports AS (
      SELECT e.station_id, e.evse_id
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
    WHERE o.started_at < ${periodEnd} AND o.ended_at > ${periodStart}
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
  // The quarter spans the operator's local calendar quarter, not UTC's. NEVI
  // reporting under CFR Part 680 uses the operator's local time zone for
  // session/outage attribution.
  const tz = await getSystemTimezone();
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
    buildSessionsTab(sessionsSheet, dates, tz, siteIds),
    buildUptimeTab(uptimeSheet, dates, tz, siteIds),
    buildOutageTab(outageSheet, dates, tz, siteIds),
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
