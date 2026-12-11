// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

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

/**
 * Stores the site's limit health snapshot (`SiteLimitHealth`) the cycle
 * derives after its send, for the Dashboard and the metrics: `derive` reads
 * the records the send left. One write, only while load management is on;
 * the caller logs a failure and goes on.
 */
export async function recordSiteLimitHealth(
  sql: postgres.Sql,
  siteId: string,
  derive: (appliedAllocations: unknown) => unknown,
): Promise<void> {
  const [row] = await sql<{ applied_allocations: unknown }[]>`
    SELECT applied_allocations FROM site_load_management
    WHERE site_id = ${siteId} AND is_enabled = true
  `;
  if (row == null) return;
  const health = derive(row.applied_allocations) as postgres.JSONValue;
  await sql`
    UPDATE site_load_management SET limit_health = ${sql.json(health)}
    WHERE site_id = ${siteId} AND is_enabled = true
  `;
}
