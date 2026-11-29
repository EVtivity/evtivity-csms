// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** How long a charging station stays held before the operators are told. */
export const LOAD_HELD_ALERT_MINUTES = 30;

export interface HeldStationAlert {
  id: string;
  stationId: string;
  siteId: string;
  heldSince: Date | string;
}

/**
 * Records which managed stations of a site load management holds until their
 * sessions end (`charging_stations.load_held_since`, the first cycle that held
 * it): a station held again keeps its time, one no longer held loses it and
 * its alert mark, so the next hold is a new period.
 */
export async function recordHeldStations(
  sql: postgres.Sql,
  managedIds: readonly string[],
  heldIds: readonly string[],
  now: Date,
): Promise<void> {
  if (managedIds.length === 0) return;
  const released = managedIds.filter((id) => !heldIds.includes(id));
  if (heldIds.length > 0) {
    await sql`
      UPDATE charging_stations SET load_held_since = ${now}
      WHERE id = ANY(${[...heldIds]}) AND load_held_since IS NULL
    `;
  }
  if (released.length > 0) {
    await sql`
      UPDATE charging_stations SET load_held_since = NULL, load_held_alerted_at = NULL
      WHERE id = ANY(${released})
        AND (load_held_since IS NOT NULL OR load_held_alerted_at IS NOT NULL)
    `;
  }
}

/**
 * Claims the stations of a site held since `heldBefore` or earlier whose
 * operators were not told yet: once per held period, also with two workers.
 */
export async function claimHeldStationAlerts(
  sql: postgres.Sql,
  siteId: string,
  heldBefore: Date,
  now: Date,
): Promise<HeldStationAlert[]> {
  const rows = await sql<
    { id: string; station_id: string; site_id: string; load_held_since: Date | string }[]
  >`
    UPDATE charging_stations SET load_held_alerted_at = ${now}
    WHERE site_id = ${siteId}
      AND load_held_since IS NOT NULL
      AND load_held_since <= ${heldBefore}
      AND load_held_alerted_at IS NULL
    RETURNING id, station_id, site_id, load_held_since
  `;
  return rows.map((r) => ({
    id: r.id,
    stationId: r.station_id,
    siteId: r.site_id,
    heldSince: r.load_held_since,
  }));
}

/** A node the charging stations no limit bounds put over its limit (I1 unavoidable breach). */
export interface UnboundBreachRecord {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  stationDbIds: string[];
}

/** The site's recorded unavoidable breach. */
export interface UnboundBreach {
  since: string;
  nodes: UnboundBreachRecord[];
}

export function parseUnboundBreach(value: unknown): UnboundBreach | null {
  if (value == null || typeof value !== 'object') return null;
  const v = value as { since?: unknown; nodes?: unknown };
  if (typeof v.since !== 'string' || !Array.isArray(v.nodes)) return null;
  const nodes = v.nodes.filter(
    (n): n is UnboundBreachRecord =>
      n != null &&
      typeof n === 'object' &&
      typeof (n as UnboundBreachRecord).nodeId === 'string' &&
      typeof (n as UnboundBreachRecord).nodeName === 'string' &&
      typeof (n as UnboundBreachRecord).nodeType === 'string' &&
      Array.isArray((n as UnboundBreachRecord).stationDbIds),
  );
  return { since: v.since, nodes };
}

/**
 * Records the site's unavoidable breach on its load management row (null when
 * none), keeping `since` while a breach lasts. Returns the stations that joined
 * the breach with this write, to alert once; a second worker writing the same
 * breach changes nothing and gets none.
 */
export async function recordUnboundBreach(
  sql: postgres.Sql,
  siteId: string,
  nodes: readonly UnboundBreachRecord[],
  now: Date,
): Promise<string[]> {
  const sorted = [...nodes]
    .map((n) => ({ ...n, stationDbIds: [...n.stationDbIds].sort() }))
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  return sql.begin(async (tx) => {
    const [row] = await tx<{ unbound_breach: unknown }[]>`
      SELECT unbound_breach FROM site_load_management WHERE site_id = ${siteId} FOR UPDATE
    `;
    if (row == null) return [];
    const previous = parseUnboundBreach(row.unbound_breach);
    if (JSON.stringify(previous?.nodes ?? []) === JSON.stringify(sorted)) return [];
    const next: UnboundBreach | null =
      sorted.length === 0 ? null : { since: previous?.since ?? now.toISOString(), nodes: sorted };
    await tx`
      UPDATE site_load_management SET unbound_breach = ${next == null ? null : tx.json(next)}
      WHERE site_id = ${siteId}
    `;
    const before = new Set((previous?.nodes ?? []).flatMap((n) => n.stationDbIds));
    return [...new Set(sorted.flatMap((n) => n.stationDbIds))].filter((id) => !before.has(id));
  });
}
