// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The charging kind (AC or DC) a price is resolved for, from the connectors
// of an EVSE (tariff charging types): an EVSE
// with only AC connectors is AC, only DC is DC; a mixed EVSE (Type 2 and
// CCS2 on one EVSE) takes the kind of the connector the station names, and
// is unknown until then (only Both tariffs apply, D-E).

import type postgres from 'postgres';
import { evseChargingKind, isDcConnector } from '@evtivity/lib';
import type { ChargingKind } from '@evtivity/lib';

interface ConnectorRow {
  id: string;
  connector_type: string | null;
  max_power_kw: string | null;
}

function kindOfRows(rows: readonly ConnectorRow[]): ChargingKind | 'mixed' | null {
  return evseChargingKind(
    rows.map((r) => ({ connectorType: r.connector_type, maxPowerKw: r.max_power_kw })),
  );
}

/**
 * The kind of an EVSE (internal id) from its in-service connectors, or of one
 * of its connectors (internal connector id) when given: `ac`, `dc`, `mixed`
 * (only without a connector), or null (no connector with a type).
 */
export async function loadEvseChargingKind(
  sql: postgres.Sql,
  evseUuid: string,
  connectorUuid?: string | null,
): Promise<ChargingKind | 'mixed' | null> {
  const rows = await sql<ConnectorRow[]>`
    SELECT id, connector_type, max_power_kw::text AS max_power_kw
    FROM connectors
    WHERE evse_id = ${evseUuid} AND retired_at IS NULL
  `;
  if (connectorUuid != null) {
    const connector = rows.find((r) => r.id === connectorUuid);
    if (connector?.connector_type != null && connector.connector_type !== '') {
      return isDcConnector({
        connectorType: connector.connector_type,
        maxPowerKw: connector.max_power_kw,
      })
        ? 'dc'
        : 'ac';
    }
  }
  return kindOfRows(rows);
}

/** The kind a price for the EVSE is resolved for: a mixed or unknown EVSE resolves the Both tariffs. */
export function resolvableKind(kind: ChargingKind | 'mixed' | null): ChargingKind | null {
  return kind === 'ac' || kind === 'dc' ? kind : null;
}

/**
 * The kinds of a station's in-service EVSEs, one entry per EVSE (internal
 * EVSE id to its kind): the station-level price views show AC and DC side by
 * side when they differ.
 */
export async function loadStationEvseKinds(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<Map<string, ChargingKind | 'mixed' | null>> {
  return (await loadStationsEvseKinds(sql, [stationUuid])).get(stationUuid) ?? new Map();
}

/**
 * `loadStationEvseKinds` of many stations in one query, by station. A station without an
 * in-service EVSE is not in the map.
 */
export async function loadStationsEvseKinds(
  sql: postgres.Sql,
  stationUuids: readonly string[],
): Promise<Map<string, Map<string, ChargingKind | 'mixed' | null>>> {
  if (stationUuids.length === 0) return new Map();
  // LEFT JOIN: an EVSE without connectors comes back once with a null id.
  const rows = await sql<
    Array<Omit<ConnectorRow, 'id'> & { id: string | null; station_id: string; evse_id: string }>
  >`
    SELECT e.station_id, e.id AS evse_id, c.id, c.connector_type,
           c.max_power_kw::text AS max_power_kw
    FROM evses e
    LEFT JOIN connectors c ON c.evse_id = e.id AND c.retired_at IS NULL
    WHERE e.station_id = ANY(${[...stationUuids]}::text[]) AND e.retired_at IS NULL
  `;
  const byEvse = new Map<string, { stationId: string; connectors: ConnectorRow[] }>();
  for (const r of rows) {
    const evse = byEvse.get(r.evse_id) ?? { stationId: r.station_id, connectors: [] };
    if (r.id != null) evse.connectors.push({ ...r, id: r.id });
    byEvse.set(r.evse_id, evse);
  }
  const out = new Map<string, Map<string, ChargingKind | 'mixed' | null>>();
  for (const [evseUuid, evse] of byEvse) {
    const kinds = out.get(evse.stationId) ?? new Map<string, ChargingKind | 'mixed' | null>();
    kinds.set(evseUuid, kindOfRows(evse.connectors));
    out.set(evse.stationId, kinds);
  }
  return out;
}

/**
 * The kind of a session from its EVSE and connector (the connector the
 * station named, or the EVSE's only connector), stored once on the session
 * (`charging_kind`, only while null). Returns the stored kind, or null when
 * it is not known (no EVSE, a mixed EVSE without a named connector).
 */
export async function stampSessionChargingKind(
  sql: postgres.Sql,
  sessionId: string,
): Promise<ChargingKind | null> {
  const [session] = await sql<
    Array<{ evse_id: string | null; connector_id: string | null; charging_kind: string | null }>
  >`
    SELECT evse_id, connector_id, charging_kind FROM charging_sessions WHERE id = ${sessionId}
  `;
  if (session == null) return null;
  if (session.charging_kind === 'ac' || session.charging_kind === 'dc') {
    return session.charging_kind;
  }
  if (session.evse_id == null) return null;
  const kind = resolvableKind(
    await loadEvseChargingKind(sql, session.evse_id, session.connector_id),
  );
  if (kind == null) return null;
  const [row] = await sql<Array<{ charging_kind: string }>>`
    UPDATE charging_sessions SET charging_kind = ${kind}
    WHERE id = ${sessionId} AND charging_kind IS NULL
    RETURNING charging_kind
  `;
  if (row != null) return kind;
  const [stored] = await sql<Array<{ charging_kind: string | null }>>`
    SELECT charging_kind FROM charging_sessions WHERE id = ${sessionId}
  `;
  return stored?.charging_kind === 'ac' || stored?.charging_kind === 'dc'
    ? stored.charging_kind
    : null;
}

/** The kinds a start on an EVSE of `kind` may be priced at (startChargingKinds for one EVSE). */
export function evseStartKinds(kind: ChargingKind | 'mixed' | null): Array<ChargingKind | null> {
  if (kind === 'ac' || kind === 'dc') return [kind];
  return kind === 'mixed' ? [null, 'ac', 'dc'] : [null];
}

/**
 * The charging kinds a start on the EVSE may be priced at, for the free or
 * paid decision before the session exists: AC or DC for an AC-only or
 * DC-only EVSE; the Both tariffs plus AC and DC for a mixed EVSE (it is
 * re-priced once its connector is named, D-E); without an EVSE every kind of
 * the station's EVSEs and the Both tariffs.
 */
export async function startChargingKinds(
  sql: postgres.Sql,
  q: { stationUuid: string; evseUuid?: string | null },
): Promise<Array<ChargingKind | null>> {
  if (q.evseUuid != null) {
    return evseStartKinds(await loadEvseChargingKind(sql, q.evseUuid));
  }
  const kinds = new Set<ChargingKind | null>([null]);
  for (const kind of (await loadStationEvseKinds(sql, q.stationUuid)).values()) {
    if (kind === 'ac' || kind === 'dc') kinds.add(kind);
    if (kind === 'mixed') {
      kinds.add('ac');
      kinds.add('dc');
    }
  }
  return [...kinds];
}

/**
 * The kind a station-level price is shown for: the kind of every EVSE with a
 * typed connector, or null (the Both tariffs) when it has AC and DC EVSEs, a
 * mixed EVSE, or no EVSE with a typed connector. An EVSE without a typed
 * connector does not count against the others.
 */
export async function stationDisplayKind(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<ChargingKind | null> {
  const kinds = [...(await loadStationEvseKinds(sql, stationUuid)).values()].filter(
    (k) => k != null,
  );
  if (kinds.length === 0 || kinds.some((k) => k !== kinds[0])) return null;
  return resolvableKind(kinds[0] ?? null);
}
