// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';

/**
 * True for a station of a Local Controller's power sharing zone: a member of
 * a controller that has a delegated panel, whose limits the controller alone
 * sets (plan I4, D15), or that controller itself, whose station limit is the
 * zone budget only load management sends (CSMS review H1, safety spec 10.6
 * I14). The CSMS sends either no other limit-setting message.
 */
export async function isControllerZoneMemberIdentity(stationIdentity: string): Promise<boolean> {
  const rows = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM charging_stations cs
    JOIN panels p ON p.local_controller_id = COALESCE(cs.local_controller_id, cs.id)
    WHERE cs.station_id = ${stationIdentity}
      AND (cs.local_controller_id IS NOT NULL OR cs.kind = 'local_controller')
  `);
  return ([...rows][0]?.n ?? 0) > 0;
}

/** The refusal of a limit-setting message to a member of a controller zone. */
export function controllerZoneMessage(): string {
  return 'A local controller shares the power of this station, or this is that controller: only load management sets its limits, so the CSMS sends it no other charging profile, profile clear or priority charging request';
}
