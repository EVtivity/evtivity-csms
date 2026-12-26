// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, chargingStations } from '@evtivity/database';
import {
  buildDerivedStatusSubquery,
  buildStatusReasonSubquery,
} from '../station-derived-status.js';

describe('buildDerivedStatusSubquery', () => {
  it('table-qualifies the correlated column in a no-join select', () => {
    // Regression: in a select without joins, drizzle renders outer columns
    // unqualified. An unqualified "id" inside the subquery is ambiguous
    // (s2.id, e2.id, and c2.id all exist) and Postgres rejects the query at
    // runtime, which 500ed the maintenance station-preview endpoint.
    const query = db
      .select({
        id: chargingStations.id,
        status: buildDerivedStatusSubquery(chargingStations.id),
      })
      .from(chargingStations)
      .where(eq(chargingStations.siteId, 'sit_test'));

    const { sql } = query.toSQL();
    expect(sql).toContain('s2.id = "charging_stations"."id"');
    expect(sql).not.toMatch(/s2\.id = "id"/);
  });

  it('puts station-level states before the plug summary', () => {
    const { sql } = db
      .select({ status: buildDerivedStatusSubquery(chargingStations.id) })
      .from(chargingStations)
      .toSQL();

    const stationBlock = sql.indexOf('s2.disabled_reason');
    const firstPlugCheck = sql.indexOf("'charging'");
    expect(stationBlock).toBeGreaterThanOrEqual(0);
    expect(stationBlock).toBeLessThan(firstPlugCheck);
    // The plug summary keeps its order after the station block.
    const plugSql = sql.slice(firstPlugCheck);
    const order = [
      'charging',
      'ev_connected',
      'reserved',
      'faulted',
      'unknown',
      'available',
      'unavailable',
    ];
    const positions = order.map((st) => plugSql.indexOf(`'${st}'`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('builds the reason from the shared rule, correlated on the station', () => {
    const { sql } = db
      .select({ reason: buildStatusReasonSubquery(chargingStations.id) })
      .from(chargingStations)
      .toSQL();

    expect(sql).toContain('s3.id = "charging_stations"."id"');
    expect(sql).toContain("'operator_disabled'");
    expect(sql).toContain("'firmware_failed'");
  });

  it('shows charging only for a charging connector or an active session, else EV connected', () => {
    const { sql } = db
      .select({ status: buildDerivedStatusSubquery(chargingStations.id) })
      .from(chargingStations)
      .toSQL();
    const chargingClause = sql.slice(0, sql.indexOf("THEN 'charging'"));
    expect(chargingClause).toContain("IN ('charging', 'discharging')");
    // The session counts only at a connector with a vehicle on it.
    const session = chargingClause.slice(chargingClause.indexOf('EXISTS'));
    expect(session).toContain("cs2.status = 'active'");
    expect(session).toMatch(/c5\.status::text IN \('occupied', 'charging', [^)]*\)/);
    expect(session).not.toContain("'faulted'");
    const connectedClause = sql.slice(
      sql.indexOf("THEN 'charging'"),
      sql.indexOf("THEN 'ev_connected'"),
    );
    for (const status of ['occupied', 'preparing', 'ev_connected', 'finishing', 'idle']) {
      expect(connectedClause).toContain(`'${status}'`);
    }
  });

  it('drops connector_faulted while another plug is in use or reserved, like the status', () => {
    const { sql } = db
      .select({ reason: buildStatusReasonSubquery(chargingStations.id) })
      .from(chargingStations)
      .toSQL();
    expect(sql).toMatch(/WHEN r3\.reason = 'connector_faulted' AND EXISTS/);
    const existsClause = sql.slice(sql.indexOf('EXISTS'), sql.indexOf('THEN NULL'));
    expect(existsClause).toContain("'charging'");
    expect(existsClause).toContain("'reserved'");
  });

  it('gives a station-level install or outage before a faulted connector, like the status', () => {
    const { sql } = db
      .select({ reason: buildStatusReasonSubquery(chargingStations.id) })
      .from(chargingStations)
      .toSQL();
    const installing = sql.indexOf("THEN 'firmware_installing'");
    const unavailable = sql.indexOf("THEN 'station_unavailable'");
    const inUse = sql.indexOf("WHEN r3.reason = 'connector_faulted' AND EXISTS");
    expect(installing).toBeGreaterThan(-1);
    expect(unavailable).toBeGreaterThan(-1);
    expect(installing).toBeLessThan(inUse);
    expect(unavailable).toBeLessThan(inUse);
    expect(sql).toContain('s3.firmware_state, s3.reported_status');
  });
});
