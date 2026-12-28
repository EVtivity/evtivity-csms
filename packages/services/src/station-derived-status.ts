// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, getTableName, type SQL, type Column } from 'drizzle-orm';
import { stationDisplayReasonSql, stationStatusSql } from '@evtivity/lib/charger-status/sql';

// The station status rules of `@evtivity/lib/charger-status/sql` as drizzle columns. Pass the
// station-id column to correlate against (e.g. `chargingStations.id`).

// Always table-qualify the correlated column. In a no-join outer query drizzle
// renders columns unqualified, and an unqualified "id" inside these subqueries
// is ambiguous (s2.id, e2.id, and c2.id exist), which Postgres rejects at
// runtime.
function qualified(column: Column): string {
  return `"${getTableName(column.table)}"."${column.name}"`;
}

/** The one station status every view shows. */
export function buildDerivedStatusSubquery(stationIdColumn: Column): SQL<string> {
  return sql<string>`${sql.raw(stationStatusSql(qualified(stationIdColumn)))}`;
}

/** The same status rule for the EVSEs of one Station Unit. */
export function buildUnitStatusSubquery(
  stationIdColumn: Column,
  unitIdColumn: Column,
): SQL<string> {
  const unitId = qualified(unitIdColumn);
  const status = stationStatusSql(qualified(stationIdColumn), {
    evseCondition: `AND e2.unit_id = ${unitId}`,
    sessionCondition: `AND cs2.evse_id IN (SELECT e4.id FROM evses e4 WHERE e4.unit_id = ${unitId})`,
  });
  return sql<string>`${sql.raw(status)}`;
}

/** Why the station is not available, null when it is. */
export function buildStatusReasonSubquery(stationIdColumn: Column): SQL<string | null> {
  return sql<string | null>`${sql.raw(stationDisplayReasonSql(qualified(stationIdColumn)))}`;
}
