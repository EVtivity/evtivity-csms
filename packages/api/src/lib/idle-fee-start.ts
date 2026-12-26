// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, getIdlingGracePeriodMinutes } from '@evtivity/database';

/**
 * When the idle fee of a session that stopped drawing power starts (or started). The grace
 * period is the first idle minutes of the whole session, so earlier idle periods count. Null
 * while the car charges, after the session, and without an idle fee at the price of now.
 */
export async function idleFeeStartsAt(sessionId: string): Promise<Date | null> {
  const graceMinutes = await getIdlingGracePeriodMinutes();
  const [row] = await client<{ startsAtMs: number }[]>`
    SELECT (EXTRACT(EPOCH FROM cs.idle_started_at)
            + GREATEST(0, ${graceMinutes} - cs.idle_minutes) * 60)::float8 * 1000
           AS "startsAtMs"
    FROM charging_sessions cs
    LEFT JOIN LATERAL (
      SELECT price_snapshot, idle_fee_price_per_minute
      FROM session_tariff_segments
      WHERE session_id = cs.id AND ended_at IS NULL
      ORDER BY started_at DESC
      LIMIT 1
    ) seg ON true
    WHERE cs.id = ${sessionId}
      AND cs.status = 'active'
      AND cs.idle_started_at IS NOT NULL
      AND NOT cs.free_vend
      AND CASE WHEN seg.price_snapshot THEN seg.idle_fee_price_per_minute
               ELSE cs.tariff_idle_fee_price_per_minute END > 0
  `;
  return row != null ? new Date(row.startsAtMs) : null;
}
