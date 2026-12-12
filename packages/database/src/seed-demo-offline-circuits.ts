// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Demo stations whose simulator never runs stay offline, so no limit can ever
// reach them. On a load managed circuit each one counted at its rating with
// no confirmed limit and showed red on the Load Management tab and the
// Dashboard health card ("Offline, Power Kept" and "May Exceed Limit"): the
// 50 security profile 3 stations of the base seed (no client certificate, so
// their simulators are seeded disabled, spread at random over the sites) and
// the site layout demo stations without a simulator. This step takes them off
// the circuit the demo hung them on (owner request 2026-12-11) and keeps one
// on purpose, `DEMO_LIMIT_STATUS_TEST_STATIONS`, so testers still find a red
// station limit status.
//
// Rerun-safe and guarded (P7): a station moves only while its seeded
// simulator (`css_stations.source_type = 'seed'`) is still disabled and it
// still hangs on the exact circuit the demo gave it (the base seed power plan
// circuit, `sitePowerCircuitId`, or the layout plan circuit), so a station an
// operator moved, or whose simulator an operator turned on, keeps its
// circuit, and no other station is read. Each move is audited on the station.
// The circuit stays as a spare.

import type postgres from 'postgres';
import { writeAudit } from './lib/audit.js';
import { stationAuditLog } from './schema/audit.js';
import { LAYOUT_DEMO } from './seed-demo-layout-plan.js';
import { sitePowerCircuitId } from './seed-site-power.js';
import type { DemoFeatureContext } from './seed-demo-features.js';

/**
 * The demo stations kept on their load managed circuit without a simulator,
 * so the limit status has a deliberate test case: CS-3008 at Lakeside Retail
 * Park shows Offline, Power Kept with May Exceed Limit (red).
 */
export const DEMO_LIMIT_STATUS_TEST_STATIONS = ['CS-3008'] as const;

/** The audit note of a move. */
export const DEMO_OFFLINE_CIRCUIT_NOTES =
  'Demo station without a simulator: off its load managed circuit, no limit can reach it';

interface Candidate {
  id: string;
  station_id: string;
  circuit_id: string;
  security_profile: number;
}

/**
 * The circuit the demo hung an offline demo station on, or null when the demo
 * does not take this station off its circuit.
 */
export function demoOfflineCircuitOf(station: {
  id: string;
  stationId: string;
  securityProfile: number;
}): string | null {
  if ((DEMO_LIMIT_STATUS_TEST_STATIONS as readonly string[]).includes(station.stationId)) {
    return null;
  }
  for (const site of LAYOUT_DEMO.sites) {
    for (const s of site.stations) {
      if (s.id === station.id) return s.offline === true ? s.circuitId : null;
    }
  }
  return station.securityProfile === 3 ? sitePowerCircuitId(station.id) : null;
}

/** Takes the offline demo stations off their demo circuit. Returns how many moved. */
export async function seedDemoOfflineStationsOffCircuits(
  sql: postgres.Sql,
  ctx: DemoFeatureContext,
): Promise<number> {
  const candidates = await sql<Candidate[]>`
    SELECT cs.id, cs.station_id, cs.circuit_id, cs.security_profile
    FROM charging_stations cs
    JOIN css_stations css ON css.station_id = cs.station_id
    WHERE cs.circuit_id IS NOT NULL AND cs.is_simulator
      AND css.source_type = 'seed' AND NOT css.enabled
    ORDER BY cs.station_id
  `;
  let moved = 0;
  for (const c of candidates) {
    const circuitId = demoOfflineCircuitOf({
      id: c.id,
      stationId: c.station_id,
      securityProfile: c.security_profile,
    });
    if (circuitId == null || circuitId !== c.circuit_id) continue;
    const rows = await sql`
      UPDATE charging_stations SET circuit_id = NULL, updated_at = now()
      WHERE id = ${c.id} AND circuit_id = ${circuitId}
      RETURNING id
    `;
    if (rows.length === 0) continue;
    moved++;
    await writeAudit(
      { table: stationAuditLog, idColumn: 'station_id' },
      {
        entityId: c.id,
        entityIdSnapshot: c.station_id,
        action: 'updated',
        ...(ctx.actorUserId != null
          ? { actor: 'operator' as const, actorUserId: ctx.actorUserId }
          : { actor: 'system' as const, actorLabel: 'seed' }),
        before: { circuitId },
        after: { circuitId: null },
        notes: DEMO_OFFLINE_CIRCUIT_NOTES,
      },
    );
  }
  return moved;
}
