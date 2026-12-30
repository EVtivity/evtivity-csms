// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The NEVI EV-ChART workbook (`nevi-report.ts`): filter validation, the nine
// tabs and the values each tab derives from its rows (one row per station on
// the location tab, kWh and peak kW, error codes only for failed sessions,
// uptime with excluded downtime capped at the outage, outage durations,
// program lists) and the operator-local quarter bounds sent to SQL.

import ExcelJS from 'exceljs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbCall, FakeDb } from './helpers/fake-db.js';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { opArgs, sqlString } from './helpers/fake-db.js';

/** The named worksheet of a loaded workbook; exceljs answers undefined for a missing one. */
function worksheet(book: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const sheet = book.getWorksheet(name);
  if (sheet == null) throw new Error(`worksheet ${name} missing`);
  return sheet;
}

const h = vi.hoisted(() => ({ fake: undefined as unknown as FakeDb }));

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const { sql } = await import('drizzle-orm');
  h.fake = createFakeDb();
  return fakeDatabaseModule(h.fake, {
    getSystemTimezone: () => Promise.resolve('America/New_York'),
    isOperatorStation: () => sql`is_operator`,
    operatorStationSql: (alias: string) => `${alias}.is_operator`,
  });
});

const { generateNeviReport, neviFiltersError, NEVI_FILTERS_ERROR } =
  await import('../report-generators/nevi-report.js');

/** A select whose field list has `key`. */
function selects(key: string): (c: DbCall) => boolean {
  return (c) => {
    if (c.kind !== 'select') return false;
    const fields = opArgs(c, 'select')?.[0] as Record<string, unknown> | undefined;
    return fields != null && key in fields;
  };
}

async function sheetRows(data: Buffer, name: string): Promise<unknown[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  const sheet = worksheet(wb, name);
  const out: unknown[][] = [];
  sheet.eachRow((row) => {
    out.push((row.values as unknown[]).slice(1));
  });
  return out;
}

beforeEach(() => {
  h.fake.reset();
});

describe('neviFiltersError', () => {
  it('accepts quarters 1 to 4 and years 2000 to 9999 only', () => {
    expect(neviFiltersError({ quarter: 2, year: 2026 })).toBeNull();
    expect(neviFiltersError({ quarter: '4', year: '2000' })).toBeNull();
    for (const bad of [
      { quarter: 0, year: 2026 },
      { quarter: 5, year: 2026 },
      { quarter: 1.5, year: 2026 },
      { quarter: 1, year: 1999 },
      { quarter: 1, year: 10000 },
      { year: 2026 },
      {},
    ]) {
      expect(neviFiltersError(bad)).toBe(NEVI_FILTERS_ERROR);
    }
  });

  it('refuses to generate with bad filters and reads nothing', async () => {
    await expect(
      generateNeviReport({ quarter: 7, year: 2026 }, 'xlsx', 'en', null),
    ).rejects.toThrow(NEVI_FILTERS_ERROR);
    expect(h.fake.calls).toHaveLength(0);
  });
});

describe('generateNeviReport', () => {
  it('writes the nine EV-ChART tabs with their values', async () => {
    h.fake.queue(selects('connectorType'), [
      {
        stationId: 'CS-1',
        address: '1 Main St',
        city: 'Albany',
        state: 'NY',
        postalCode: '12207',
        latitude: '42.65',
        longitude: '-73.75',
        connectorType: 'CCS1',
        maxPowerKw: 150,
      },
      {
        stationId: 'CS-1',
        address: '1 Main St',
        city: 'Albany',
        state: 'NY',
        postalCode: '12207',
        latitude: '42.65',
        longitude: '-73.75',
        connectorType: 'CHAdeMO',
        maxPowerKw: 50,
      },
      {
        stationId: 'CS-2',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        latitude: null,
        longitude: null,
        connectorType: null,
        maxPowerKw: null,
      },
    ]);
    h.fake.queue(selects('peakPowerW'), [
      {
        stationOcppId: 'CS-1',
        evseOcppId: 1,
        sessionStart: new Date('2026-04-02T10:00:00Z'),
        sessionEnd: new Date('2026-04-02T11:00:00Z'),
        energyWh: '12345',
        sessionId: 'ses_1',
        status: 'completed',
        stoppedReason: 'EVDisconnected',
        paymentSource: 'card',
        peakPowerW: '50500',
      },
      {
        stationOcppId: 'CS-1',
        evseOcppId: null,
        sessionStart: null,
        sessionEnd: null,
        energyWh: null,
        sessionId: 'ses_2',
        status: 'faulted',
        stoppedReason: null,
        paymentSource: null,
        peakPowerW: null,
      },
      {
        stationOcppId: 'CS-2',
        evseOcppId: 2,
        sessionStart: new Date('2026-05-01T00:00:00Z'),
        sessionEnd: null,
        energyWh: '1000',
        sessionId: 'ses_3',
        status: 'invalid',
        stoppedReason: 'PowerLoss',
        paymentSource: 'guest',
        peakPowerW: '7000',
      },
    ]);
    const minute = 60_000;
    const april = Date.parse('2026-04-10T00:00:00Z');
    const port = {
      evse_id: 1,
      // In the second month of the quarter: June has not begun.
      now_ms: String(Date.parse('2026-05-20T00:00:00Z')),
      in_service_since: String(Date.parse('2024-01-01T00:00:00Z')),
      recorded_from: String(Date.parse('2024-01-01T00:00:00Z')),
      retired_at: null,
      outages: [],
      excluded: [],
    };
    h.fake.queue('execute:now_ms', [
      {
        ...port,
        station_id: 'CS-1',
        outages: [[april, april + 120 * minute]],
        // Longer than the outage, and without an end.
        excluded: [[april - 500 * minute, null]],
      },
      { ...port, station_id: 'CS-2', outages: [[april, april + 5256 * minute]] },
      { ...port, station_id: 'CS-3', in_service_since: null, recorded_from: null },
      { ...port, station_id: 'CS-4', recorded_from: port.now_ms },
    ]);
    h.fake.queue('execute:duration_minutes', [
      {
        station_id: 'CS-1',
        evse_id: 1,
        start_time: '2026-04-03T00:00:00Z',
        end_time: '2026-04-03T01:00:00Z',
        duration_minutes: '60.456',
        new_status: 'faulted',
      },
      {
        station_id: 'CS-2',
        evse_id: 1,
        start_time: '2026-06-30T23:00:00Z',
        end_time: null,
        duration_minutes: null,
        new_status: 'unavailable',
      },
    ]);
    h.fake.queue(selects('maintenanceCostAnnual'), [
      { stationOcppId: 'CS-1', maintenanceCostAnnual: '1500.50', maintenanceCostYear: 2026 },
      { stationOcppId: 'CS-2', maintenanceCostAnnual: null, maintenanceCostYear: null },
    ]);
    h.fake.queue(selects('operatorName'), [
      {
        stationOcppId: 'CS-1',
        operatorName: 'Op',
        operatorAddress: 'Addr',
        operatorPhone: '555',
        operatorEmail: 'op@example.com',
      },
      {
        stationOcppId: 'CS-2',
        operatorName: null,
        operatorAddress: null,
        operatorPhone: null,
        operatorEmail: null,
      },
    ]);
    h.fake.queue(selects('programParticipation'), [
      { stationOcppId: 'CS-1', programParticipation: ['NEVI', 'CFI'] },
      { stationOcppId: 'CS-2', programParticipation: 'not a list' },
    ]);
    h.fake.queue(selects('derType'), [
      { stationOcppId: 'CS-1', derType: 'solar', derCapacityKw: '25', derCapacityKwh: '100' },
      { stationOcppId: 'CS-2', derType: null, derCapacityKw: null, derCapacityKwh: null },
    ]);
    h.fake.queue(selects('installationCost'), [
      { stationOcppId: 'CS-1', installationCost: '90000', gridConnectionCost: '12000' },
      { stationOcppId: 'CS-2', installationCost: null, gridConnectionCost: null },
    ]);

    const { data, fileName } = await generateNeviReport(
      { quarter: '2', year: '2026' },
      'csv',
      'de',
      ['sit_1'],
    );
    expect(fileName).toBe('NEVI_EV-ChART_Q2_2026.xlsx');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data as unknown as ArrayBuffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      'Station Location',
      'Sessions',
      'Uptime',
      'Outage',
      'Maintenance Cost',
      'Station Operator Identity',
      'Station Operator Programs',
      'DER Info',
      'Capital-Installation Costs',
    ]);

    const location = await sheetRows(data, 'Station Location');
    expect(location[0]![0]).toBe('Station Name');
    expect(location.slice(1)).toEqual([
      ['CS-1', '1 Main St', 'Albany', 'NY', '12207', '42.65', '-73.75', 'CCS1, CHAdeMO', 150],
      ['CS-2', '', '', '', '', '', '', '', 0],
    ]);

    const sessions = await sheetRows(data, 'Sessions');
    expect(sessions.slice(1)).toEqual([
      ['CS-1', 1, '2026-04-02T10:00:00.000Z', '2026-04-02T11:00:00.000Z', 12.345, 50.5, 'card', ''],
      ['CS-1', '', '', '', '', '', '', ''],
      ['CS-2', 2, '2026-05-01T00:00:00.000Z', '', 1, 7, 'guest', 'PowerLoss'],
    ]);

    const uptime = await sheetRows(data, 'Uptime');
    expect(uptime.slice(1)).toEqual([
      // The excluded minutes never exceed the outage.
      ['CS-1', 1, '2026-04', 100, 120, 120],
      ['CS-2', 1, '2026-04', 99, 5256, 0],
      // A port that was never put into service has no uptime, never 100.
      ['CS-3', 1, '2026-04', 'Not in Service'],
      // The status log begins later: no figure, never 100.
      ['CS-4', 1, '2026-04', 'Not Recorded'],
      // May has not ended: the totals of its twelve months so far, no uptime.
      ['CS-1', 1, '2026-05', '', 120, 120],
      ['CS-2', 1, '2026-05', '', 5256, 0],
      ['CS-3', 1, '2026-05', 'Not in Service'],
      ['CS-4', 1, '2026-05', 'Not Recorded'],
      // A month that has not begun stays empty.
      ...[1, 2, 3, 4].map((n) => [`CS-${String(n)}`, 1, '2026-06', '']),
    ]);

    const outage = await sheetRows(data, 'Outage');
    expect(outage.slice(1)).toEqual([
      ['CS-1', 1, '2026-04-03T00:00:00Z', '2026-04-03T01:00:00Z', 60.46, 'faulted'],
      ['CS-2', 1, '2026-06-30T23:00:00Z', '', '', 'unavailable'],
    ]);

    expect((await sheetRows(data, 'Maintenance Cost')).slice(1)).toEqual([
      ['CS-1', 1500.5, 2026],
      ['CS-2', '', ''],
    ]);
    expect((await sheetRows(data, 'Station Operator Identity')).slice(1)).toEqual([
      ['CS-1', 'Op', 'Addr', '555', 'op@example.com'],
      ['CS-2', '', '', '', ''],
    ]);
    expect((await sheetRows(data, 'Station Operator Programs')).slice(1)).toEqual([
      ['CS-1', 'NEVI, CFI'],
      ['CS-2', ''],
    ]);
    expect((await sheetRows(data, 'DER Info')).slice(1)).toEqual([
      ['CS-1', 'solar', 25, 100],
      ['CS-2', '', '', ''],
    ]);
    expect((await sheetRows(data, 'Capital-Installation Costs')).slice(1)).toEqual([
      ['CS-1', 90000, 12000],
      ['CS-2', '', ''],
    ]);
  });

  /** The times a query got as parameters. */
  const sqlDates = (op: Parameters<typeof opArgs>[0]): Set<unknown> =>
    new Set(
      new PgDialect()
        .sqlToQuery(opArgs(op, 'execute')?.[0] as SQL)
        .params.filter((value) => typeof value === 'string' && value.endsWith('Z')),
    );

  it('reads the outages of the three windows in one query, in UTC', async () => {
    await generateNeviReport({ quarter: 1, year: 2024 }, 'xlsx', 'en', null);
    const uptime = h.fake.find('execute', 'now_ms');
    expect(uptime).toHaveLength(1);
    // From twelve months before the end of January. The company time zone (New York) has no part.
    expect(await sqlString(opArgs(uptime[0], 'execute')?.[0])).not.toContain('AT TIME ZONE');
    expect(sqlDates(uptime[0])).toEqual(
      new Set(['2023-02-01T00:00:00.000Z', '2024-04-01T00:00:00.000Z']),
    );
    const outage = h.fake.find('execute', 'duration_minutes');
    expect(outage).toHaveLength(1);
    // The scope condition is the operator station check alone for an all-site scope.
    const text = await sqlString(opArgs(outage[0], 'execute')?.[0]);
    expect(text).toContain('AND cs.is_operator');
    expect(text).not.toContain('ANY(');
    expect(sqlDates(outage[0])).toEqual(
      new Set(['2024-01-01T00:00:00.000Z', '2024-04-01T00:00:00.000Z']),
    );
    expect(h.fake.find('select')).toHaveLength(7);
  });

  it('reads the faults of the whole station for each of its EVSEs', async () => {
    await generateNeviReport({ quarter: 1, year: 2024 }, 'xlsx', 'en', null);
    const [uptime] = h.fake.find('execute', 'now_ms');
    const text = await sqlString(opArgs(uptime, 'execute')?.[0]);
    // EVSE 0 is the station; its outages join every port by the station alone.
    expect(text).toContain(
      'WHERE psl.evse_id = 0 AND psl.station_id IN (SELECT station_id FROM ports)',
    );
  });

  it('lists an outage that began before the quarter with its own start and length', async () => {
    h.fake.queue('execute:duration_minutes', [
      {
        station_id: 'CS-1',
        evse_id: 1,
        start_time: '2023-12-31T12:00:00Z',
        end_time: '2024-01-01T12:00:00Z',
        duration_minutes: '1440',
        new_status: 'faulted',
      },
    ]);
    const { data } = await generateNeviReport({ quarter: 1, year: 2024 }, 'xlsx', 'en', null);
    expect((await sheetRows(data, 'Outage'))[1]).toEqual([
      'CS-1',
      1,
      '2023-12-31T12:00:00Z',
      '2024-01-01T12:00:00Z',
      1440,
      'faulted',
    ]);
    const [outage] = h.fake.find('execute', 'duration_minutes');
    const text = await sqlString(opArgs(outage, 'execute')?.[0]);
    expect(text).toMatch(/WHERE o\.started_at < [\s\S]* AND o\.ended_at > /);
  });

  it('gives a quarter 4 workbook its file name', async () => {
    const { fileName, data } = await generateNeviReport(
      { quarter: 4, year: 2025 },
      'xlsx',
      'en',
      [],
    );
    expect(fileName).toBe('NEVI_EV-ChART_Q4_2025.xlsx');
    // Header rows only.
    expect(await sheetRows(data, 'Sessions')).toHaveLength(1);
    // An empty scope matches nothing.
    const outage = h.fake.find('execute', 'duration_minutes');
    expect(await sqlString(opArgs(outage[0], 'execute')?.[0])).toContain('false');
  });
});
