// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** The security log event of a station that uses a transaction id twice. */
export const REUSED_TRANSACTION_ID_EVENT = 'TransactionIdReused';

export interface ReusedTransaction {
  /** The text of the security log event, which names the transaction and the ended session. */
  note: string;
  /** The security log already names this charge. */
  noted: boolean;
}

/**
 * Whether an event or reading belongs to a new charge under the transaction id of an ended
 * session, which a 2.x station must never do (E01.FR.08): such a charge has no session. The one
 * place that decides, from the database alone, so any server decides the same. The event is no
 * replay (the caller asked) and it
 *
 * - is a start (`starts`),
 * - comes after the time the station itself gave for the end, both on the station's clock. The
 *   end by the CSMS does not count: the station goes on with the same transaction. An event whose
 *   `seqNo` goes on from the end is one of the ended session, however late it is stamped: a new
 *   charge counts from 0 again, or
 * - comes after a charge the security log already names (`at` null: any).
 *
 * Null for everything else, a late reading from before the end too. An id of 1.6 comes from a
 * sequence of the CSMS and never comes twice.
 */
export async function reusedTransaction(
  sql: postgres.Sql,
  event: {
    stationUuid: string;
    transactionId: string;
    at: string | null;
    seqNo: number | null;
    starts?: boolean;
  },
): Promise<ReusedTransaction | null> {
  const [row] = await sql`
    SELECT ended.note, named.noted,
      EXISTS (
        SELECT 1 FROM transaction_events te
        -- The handler always names an EVSE (0 for none), the CSMS end none.
        WHERE te.session_id = ended.id AND te.event_type = 'ended' AND te.payload ? 'evseId'
          AND te.timestamp < ${event.at}::timestamptz
          AND te.seq_no >= ${event.seqNo}::integer
      ) AS after_end
    FROM (
      SELECT cs.id, 'Transaction ' || cs.transaction_id || ' was used before by session ' || cs.id
        || '. The station was told to stop. Transaction ids must be unique (E01.FR.08).' AS note
      FROM charging_sessions cs
      JOIN charging_stations st ON st.id = cs.station_id
      WHERE cs.station_id = ${event.stationUuid} AND cs.transaction_id = ${event.transactionId}
        AND (cs.status <> 'active' OR cs.ended_at IS NOT NULL)
        AND st.ocpp_protocol IS DISTINCT FROM 'ocpp1.6'
    ) ended
    CROSS JOIN LATERAL (
      SELECT EXISTS (
        SELECT 1 FROM security_events se
        WHERE se.station_id = ${event.stationUuid} AND se.type = ${REUSED_TRANSACTION_ID_EVENT}
          AND se.tech_info = ended.note
          AND (${event.at}::timestamptz IS NULL OR se.timestamp <= ${event.at}::timestamptz)
          -- Another start is another charge.
          AND (NOT ${event.starts === true}::boolean OR se.timestamp = ${event.at}::timestamptz)
      ) AS noted
    ) named
  `;
  if (row == null) return null;
  const reused = event.starts === true || row['after_end'] === true || row['noted'] === true;
  return reused ? { note: row['note'] as string, noted: row['noted'] === true } : null;
}

/** The security log event of a terminal payment that belongs to no session. */
export const SETTLEMENT_NOT_RECORDED_EVENT = 'SettlementNotRecorded';

/**
 * A terminal payment the CSMS cannot store, because no session is its own: a warning in the
 * security log of the station, once per payment, so an operator can record it by hand.
 */
export async function noteUnrecordedSettlement(
  sql: postgres.Sql,
  settlement: {
    stationUuid: string;
    transactionId: string;
    /** In the major unit, as the station sent it. */
    amount: number;
    pspRef: string | null;
    status: string | null;
    at: string | null;
  },
): Promise<void> {
  const { stationUuid, transactionId, amount, pspRef, status, at } = settlement;
  const note =
    `Payment ${pspRef ?? 'without a reference'} of ${amount.toFixed(2)} (${status ?? 'no status'}) ` +
    `for transaction ${transactionId} belongs to no session. It was not recorded. Record it by hand.`;
  await sql`
    INSERT INTO security_events (station_id, type, severity, timestamp, tech_info)
    SELECT ${stationUuid}, ${SETTLEMENT_NOT_RECORDED_EVENT}, 'warning',
      COALESCE(${at}::timestamptz, now()), ${note}
    WHERE NOT EXISTS (
      SELECT 1 FROM security_events se
      WHERE se.station_id = ${stationUuid} AND se.type = ${SETTLEMENT_NOT_RECORDED_EVENT}
        AND se.tech_info = ${note}
    )
  `;
}
