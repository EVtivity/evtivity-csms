// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { recordSessionStopRequested } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import { CARD_CHARGE_SCOPE_REASON, USAGE_LIMIT_REASON } from '@evtivity/lib/fleet-usage-limits';
import type { AuthorizationStatusEnum } from '@evtivity/ocpp-protocol/generated/v2_1/enums/AuthorizationStatusEnum';
import type { TransactionEventRequest } from '@evtivity/ocpp-protocol/generated/v2_1/types/messages/TransactionEventRequest';

/**
 * Token statuses that refuse the transaction (StopTxOnInvalidId, E05). NoCredit
 * and ConcurrentTx are left to the payment gate and the station.
 */
const REFUSED: ReadonlySet<AuthorizationStatusEnum> = new Set<AuthorizationStatusEnum>([
  'Blocked',
  'Expired',
  'Invalid',
  'Unknown',
  'NotAllowedTypeEVSE',
  'NotAtThisLocation',
  'NotAtThisTime',
]);

/** The stopped reason that claims the stop, once per session (OCPP ReasonEnumType). */
export const REFUSED_TOKEN_STOP_REASON = 'DeAuthorized';

/**
 * True when a refused token's transaction may still run at the station although
 * the station never sees the refusal: an event the station queued while offline
 * (E04), or an event of a Local Controller member, whose controller answered it
 * while the CSMS was unreachable and drops the CSMS reply when it delivers it
 * late. Ended events need no stop, and a
 * charge scope or usage limit refusal (`reason`) is left to the payment gate.
 */
export async function mayNeedRefusedTokenStop(
  request: Pick<TransactionEventRequest, 'eventType' | 'offline'>,
  status: AuthorizationStatusEnum,
  controllerMember: () => Promise<boolean>,
  reason?: string | null,
): Promise<boolean> {
  if (request.eventType === 'Ended') return false;
  if (!REFUSED.has(status)) return false;
  // A fleet card outside its charge scope or past a usage limit stays with the
  // payment gate, as on OCPP 1.6.
  if (reason === CARD_CHARGE_SCOPE_REASON || reason === USAGE_LIMIT_REASON) return false;
  return request.offline === true || (await controllerMember());
}

/** True when the station is a member of a Local Controller. A failed read counts as a member. */
export async function isControllerMember(
  sql: postgres.Sql,
  stationDbId: string | null,
  logger: Logger,
): Promise<boolean> {
  if (stationDbId == null) return false;
  try {
    const rows = await sql<{ member: boolean }[]>`
      SELECT local_controller_id IS NOT NULL AS member
      FROM charging_stations WHERE id = ${stationDbId}
    `;
    return rows[0]?.member === true;
  } catch (err) {
    logger.warn({ err, stationDbId }, 'Controller membership read failed; counted as a member');
    return true;
  }
}

export interface RefusedStopDeps {
  sql: postgres.Sql;
  logger: Logger;
  /** Resolves once the event's projection created or updated the session (or timed out). */
  waitForSession: () => Promise<boolean>;
  /** Sends RequestStopTransaction to the station. */
  requestStop: (stationId: string, transactionId: string) => Promise<Record<string, unknown>>;
}

/**
 * Stops a running transaction whose token the CSMS refused in a late or
 * offline TransactionEvent: the station never got the refusal, so it would
 * charge to the end. Once per session: the call that sets the session's
 * stopped reason sends RequestStopTransaction; a duplicate event, a later
 * event with the token, or a session already ended sends nothing. When the
 * send fails, or the station answers anything but Accepted, the claim is
 * released, so the next event with the token tries again. Never throws (logged).
 */
export async function stopRefusedLateTransaction(
  deps: RefusedStopDeps,
  stationId: string,
  stationDbId: string | null,
  transactionId: string,
): Promise<boolean> {
  const { sql, logger } = deps;
  if (stationDbId == null) return false;
  try {
    await deps.waitForSession();
    const claimed = await sql<{ id: string }[]>`
      UPDATE charging_sessions
      SET stopped_reason = ${REFUSED_TOKEN_STOP_REASON}, updated_at = now()
      WHERE station_id = ${stationDbId} AND transaction_id = ${transactionId}
        AND status = 'active' AND stopped_reason IS NULL
      RETURNING id
    `;
    const sessionId = claimed[0]?.id;
    if (sessionId == null) return false;
    const release = async (): Promise<void> => {
      await sql`
        UPDATE charging_sessions SET stopped_reason = NULL, updated_at = now()
        WHERE id = ${sessionId} AND status = 'active'
          AND stopped_reason = ${REFUSED_TOKEN_STOP_REASON}
      `;
    };
    let answer: Record<string, unknown>;
    try {
      answer = await deps.requestStop(stationId, transactionId);
    } catch (err) {
      await release();
      logger.warn(
        { err, stationId, transactionId },
        'RequestStopTransaction for a refused late token failed; the next event tries again',
      );
      return false;
    }
    // Only an Accepted answer keeps the claim: a
    // Rejected stop releases it, so the next event with the token tries again
    // and the ceiling stops can still claim the session.
    if (answer['status'] !== 'Accepted') {
      await release();
      logger.warn(
        { stationId, transactionId, status: answer['status'] },
        'RequestStopTransaction for a refused late token was not accepted; the next event tries again',
      );
      return false;
    }
    await recordSessionStopRequested(sql, sessionId);
    logger.info(
      { stationId, transactionId, sessionId },
      'RequestStopTransaction sent for a late transaction with a refused token',
    );
    return true;
  } catch (err) {
    logger.error({ err, stationId, transactionId }, 'Refused late token stop failed');
    return false;
  }
}
