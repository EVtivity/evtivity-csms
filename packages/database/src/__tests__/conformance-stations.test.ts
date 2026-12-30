// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

vi.mock('../config.js', () => ({ db: {}, client: vi.fn() }));

import { chargingSessions, chargingStations } from '../schema/index.js';
import {
  CONFORMANCE_CS_STATION_ID_PREFIX,
  CONFORMANCE_STATION_ID_PREFIX,
  countedStationIdSql,
  countedStationSql,
  inCountedStation,
  inOperatorStation,
  isCountedStation,
  isOperatorStation,
  operatorStationIdSql,
  operatorStationSql,
} from '../lib/conformance-stations.js';

const dialect = new PgDialect();

describe('stations that count', () => {
  const counted =
    "((s.is_conformance = false AND s.kind = 'station') AND s.onboarding_status = 'accepted')";

  it('are the accepted operator stations, the same in every form', () => {
    expect(countedStationSql('s')).toBe(counted);
    const one = `EXISTS (SELECT 1 FROM charging_stations count_st WHERE count_st.id = COLUMN AND ${counted.replaceAll('s.is', 'count_st.is').replace('s.kind', 'count_st.kind').replace('s.onb', 'count_st.onb')})`;
    expect(countedStationIdSql('x.station_id')).toBe(one.replace('COLUMN', 'x.station_id'));
    expect(dialect.sqlToQuery(inCountedStation(chargingSessions.stationId)).sql).toBe(
      one.replace('COLUMN', '"charging_sessions"."station_id"'),
    );
    const row = dialect.sqlToQuery(isCountedStation());
    expect(row.sql).toContain('"charging_stations"."onboarding_status" =');
    expect(row.params).toEqual([false, 'station', 'accepted']);
  });

  // The Dashboard, its past days, the site metrics and the reports must agree.
  it.each([
    ['api/src/routes/dashboard.ts', 10],
    ['api/src/routes/sites.ts', 7],
    ['api/src/services/metrics-collector.service.ts', 2],
    ['worker/src/handlers/dashboard-snapshot.ts', 1],
    ['services/src/report-generators/station-health-report.ts', 1],
    ['services/src/report-generators/utilization-report.ts', 5],
  ])('decide the station figures of %s', (file, uses) => {
    const source = readFileSync(resolve(import.meta.dirname, '../../..', file), 'utf8');
    // Never a second spelling of the condition.
    expect(source).not.toMatch(/onboarding_?[sS]tatus,? ?=? ?'accepted'/);
    expect(
      source.match(/\b(?:isCountedStation|inCountedStation|countedStation(?:Id)?Sql)\(/g)?.length,
    ).toBe(uses);
  });
});

describe('conformance station predicates', () => {
  it('keeps operator stations of a station alias', () => {
    expect(operatorStationSql('cs')).toBe("(cs.is_conformance = false AND cs.kind = 'station')");
  });

  it('leaves out rows of conformance stations by station id, null-safe', () => {
    const text = operatorStationIdSql('s.station_id');
    expect(text).toBe(
      "NOT EXISTS (SELECT 1 FROM charging_stations conf_st WHERE conf_st.id = s.station_id AND (conf_st.is_conformance OR conf_st.kind <> 'station'))",
    );
  });

  it('builds the Drizzle condition on the station table', () => {
    const query = dialect.sqlToQuery(isOperatorStation());
    expect(query.sql).toBe(
      '("charging_stations"."is_conformance" = $1 and "charging_stations"."kind" = $2)',
    );
    // Local Controllers are not operator stations (plan 8.1).
    expect(query.params).toEqual([false, 'station']);
  });

  it('builds the Drizzle condition on a column holding a station id', () => {
    const query = dialect.sqlToQuery(inOperatorStation(chargingSessions.stationId));
    expect(query.sql).toBe(
      `NOT EXISTS (SELECT 1 FROM charging_stations conf_st WHERE conf_st.id = "charging_sessions"."station_id" AND (conf_st.is_conformance OR conf_st.kind <> 'station'))`,
    );
  });

  it('accepts another station table reference', () => {
    const query = dialect.sqlToQuery(isOperatorStation(chargingStations));
    expect(query.sql).toContain('is_conformance');
  });

  it('names the runner id prefixes, CS inside the conformance prefix', () => {
    expect(CONFORMANCE_CS_STATION_ID_PREFIX.startsWith(CONFORMANCE_STATION_ID_PREFIX)).toBe(true);
  });
});
