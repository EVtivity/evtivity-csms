// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ProjectionDeps } from '../projection-support/context.js';
import { repeatSessionStop } from './payment-stop.js';

/** When a stop the station refused is asked for again, after the first, second and third refusal. */
export const REFUSED_STOP_RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const;
/** A session without a refusal for this long is forgotten. */
const FORGET_AFTER_MS = 10 * 60_000;

/**
 * A station refuses a stop that reaches it before it knows its own
 * transaction (UnknownTransaction right after the start), and the car charges
 * on. Each refusal of a stop the CSMS decided itself is followed by the next
 * request after REFUSED_STOP_RETRY_DELAYS_MS, three per session. After that,
 * and when this process ends in between, the stop repeats once a minute with
 * the station's reports (`repeatSessionStop`). A stop somebody waits for (a
 * driver, an operator, load management) has no stop request and is left alone.
 */
export function createRefusedStopRetry(
  deps: Pick<ProjectionDeps, 'sql' | 'pubsub' | 'logger'>,
): (ocppStationId: string, transactionId: string) => Promise<void> {
  const refusals = new Map<string, { count: number; at: number }>();
  return async (ocppStationId, transactionId) => {
    const [session] = await deps.sql<Array<{ id: string }>>`
      SELECT cs.id FROM charging_sessions cs
      JOIN charging_stations st ON st.id = cs.station_id
      WHERE st.station_id = ${ocppStationId} AND cs.transaction_id = ${transactionId}
        AND cs.stop_requested_at IS NOT NULL AND cs.status IN ('active', 'faulted')
      LIMIT 1
    `;
    if (session == null) return;
    const now = Date.now();
    for (const [id, seen] of refusals) {
      if (now - seen.at > FORGET_AFTER_MS) refusals.delete(id);
    }
    const count = refusals.get(session.id)?.count ?? 0;
    refusals.set(session.id, { count: count + 1, at: now });
    const delayMs = REFUSED_STOP_RETRY_DELAYS_MS[count];
    if (delayMs == null) return;
    setTimeout(() => {
      // Fail-open inside. The claim skips an ended transaction and a stop sent just now.
      void repeatSessionStop(deps, ocppStationId, session.id, 1);
    }, delayMs).unref();
  };
}
