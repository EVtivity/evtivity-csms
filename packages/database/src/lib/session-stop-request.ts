// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The stop the CSMS decided for a session with nobody waiting for the answer:
// a payment that failed, a credit or usage limit, a refused token, a stale
// session (finding F13). `charging_sessions.stop_requested_at` holds when it
// was last asked for. The only writer of that column.
//
// One request is not enough: it can get lost, time out or be refused, and the
// car then charges on unpaid. While the station still reports the transaction,
// the stop is asked for again, at most once per SESSION_STOP_REPEAT_SECONDS
// over every OCPP process. A stop the station refused is asked for again within
// seconds first (`refused-stop-retry.ts` in the OCPP server passes a shorter
// `afterSeconds`). A stop with its own record of the reply (a driver
// or operator waiting for it, load management) does not use this.

import type postgres from 'postgres';

export const SESSION_STOP_REPEAT_SECONDS = 60;

/** Records that the CSMS now asks the station to stop the session. Call it before the publish. */
export async function recordSessionStopRequested(
  sql: postgres.Sql,
  sessionId: string,
): Promise<void> {
  await sql`
    UPDATE charging_sessions SET stop_requested_at = now() WHERE id = ${sessionId}
  `;
}

export interface SessionStopRepeat {
  sessionId: string;
  transactionId: string;
}

/**
 * Claims the next request of a stop the station has not followed: the station
 * reported the session again (the caller's cue), its transaction has no Ended
 * event, and the last request is old enough. Null when no stop is due, so of
 * two processes one sends it.
 */
export async function claimSessionStopRepeat(
  sql: postgres.Sql,
  sessionId: string,
  afterSeconds: number = SESSION_STOP_REPEAT_SECONDS,
): Promise<SessionStopRepeat | null> {
  const [row] = await sql`
    UPDATE charging_sessions cs
    SET stop_requested_at = now()
    WHERE cs.id = ${sessionId}
      AND cs.stop_requested_at < now() - make_interval(secs => ${afterSeconds})
      AND cs.status IN ('active', 'faulted')
      AND cs.transaction_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM transaction_events te
        WHERE te.session_id = cs.id AND te.event_type = 'ended'
      )
    RETURNING cs.id, cs.transaction_id
  `;
  if (row == null) return null;
  return { sessionId: row.id as string, transactionId: row.transaction_id as string };
}
