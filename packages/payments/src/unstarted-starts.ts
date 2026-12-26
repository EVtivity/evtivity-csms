// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  EV_CONNECT_TIMEOUT_REASON,
  failUnstartedRemoteSession,
  guestSessions,
  remoteStartTimeoutDelayMs,
  writeCsmsSessionAudit,
  writeReservationAudit,
} from '@evtivity/database';
import type { UnstartedSession } from '@evtivity/database';
import type { PubSubClient } from '@evtivity/lib';
import type { PaymentContext, PaymentLogger } from './context.js';
import { openGuestStart } from './evse-start-claim.js';
import type { EvseStartPlace } from './evse-start-claim.js';
import {
  GUEST_REFERENCE_PREFIX,
  guestTransactionNotStarted,
  linkStartedGuestSession,
} from './guest-payments.js';
import { cancelKey } from './idempotency-keys.js';
import { pinnedProvider } from './pinning.js';
import { cancelOpenSessionHold } from './session-payments.js';
import type { OpenHoldCancelOutcome } from './session-payments.js';

/**
 * Remote starts the station accepted but never turned into a transaction
 * (the driver did not plug in before the station's connection timeout). The
 * worker runs these when the start's timeout job fires. Nothing is captured
 * and no receipt is sent: the session fails at cost 0 and its hold is
 * cancelled. A start whose transaction began meanwhile is left alone. Both
 * are safe to run again (a retried job): the hold cancel only moves an open
 * hold and carries its cancel key.
 */

const NO_EV_CONNECTED = 'No EV connected after the remote start';

export type UnstartedStartOutcome =
  | { outcome: 'failed' | 'closed'; session: UnstartedSession; hold: OpenHoldCancelOutcome }
  | { outcome: 'skipped' | 'not_found' };

/**
 * A driver's portal start: fails the session (`EVConnectTimeout`, cost 0,
 * only while still active and without a reported transaction, P5) and then
 * cancels its open hold (`cancel_<paymentId>`). The session is failed first
 * (P4), so a provider error leaves no billable session; the error is thrown
 * and a retry finds the session `closed` and cancels again.
 */
export async function closeUnstartedRemoteStart(
  sessionId: string,
  ctx: PaymentContext,
): Promise<UnstartedStartOutcome> {
  const result = await failUnstartedRemoteSession(sessionId);
  if (result.outcome === 'skipped' || result.outcome === 'not_found') return result;
  const hold = await cancelOpenSessionHold(sessionId, NO_EV_CONNECTED, ctx);
  return { ...result, hold };
}

/**
 * Announces a driver start this process just failed, for the timeout job and
 * the close of an expired start: the session audit row, the reservation
 * timeline and the operator UI refresh, as the projection's failure paths.
 * Only the caller whose update failed the session calls it (outcome `failed`,
 * P7). Fail-open (P9).
 */
export async function announceUnstartedSession(
  session: UnstartedSession,
  actorLabel: string,
  logger: PaymentLogger,
  pubsub: PubSubClient | null,
): Promise<void> {
  const auditLog = {
    warn: (obj: unknown, msg?: string) => {
      logger.warn(obj as object, msg);
    },
  };
  await writeCsmsSessionAudit(
    {
      sessionId: session.id,
      action: 'faulted',
      actor: 'system',
      actorLabel,
      before: { status: 'active' },
      after: { status: 'failed', stoppedReason: EV_CONNECT_TIMEOUT_REASON, finalCostCents: 0 },
      notes: 'The station reported no transaction for the remote start',
    },
    undefined,
    auditLog,
  );
  if (session.reservationId != null) {
    try {
      await writeReservationAudit(
        {
          reservationId: session.reservationId,
          action: 'session_failed',
          actor: 'system',
          notes: `session ${session.id}: failed: ${EV_CONNECT_TIMEOUT_REASON}`,
        },
        undefined,
        auditLog,
      );
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id },
        'Failed to write session_failed reservation audit',
      );
    }
  }
  if (pubsub == null) return;
  try {
    await pubsub.publish(
      'csms_events',
      JSON.stringify({
        eventType: 'session.ended',
        stationId: session.stationUuid,
        siteId: session.siteId,
        sessionId: session.id,
      }),
    );
  } catch (err) {
    logger.warn({ err, sessionId: session.id }, 'session.ended publish failed; continuing');
  }
}

/**
 * How long the start request itself can take before the timeout job is
 * scheduled: two answers of up to 35 s each and the pause between them.
 */
const START_REQUEST_MARGIN_MS = 90_000;

/**
 * Closes a driver's start that outlived the station's connection timeout and
 * the margin of its timeout job, so it blocks its EVSE and its driver no
 * longer than that when the job was never scheduled: the API process ended
 * between recording the start and its answer, or the publish was lost.
 * Without it the start would wait for the stale session cleanup, hours later.
 * Returns whether the start is closed. A hold that cannot be cancelled is
 * logged: the session is closed first, and the provider ends the hold itself.
 */
export async function closeExpiredRemoteStart(
  sessionId: string,
  ctx: PaymentContext,
  pubsub: PubSubClient | null,
): Promise<boolean> {
  const [start] = await db.execute<{
    station_uuid: string;
    ocpp_protocol: string | null;
    age_ms: number;
  }>(sql`
    SELECT st.id AS station_uuid, st.ocpp_protocol,
           (EXTRACT(EPOCH FROM (now() - cs.created_at)) * 1000)::float8 AS age_ms
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    WHERE cs.id = ${sessionId}
      AND cs.status = 'active'
      AND cs.remote_start_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM transaction_events te WHERE te.session_id = cs.id)`);
  if (start == null) return false;
  const openMs =
    (await remoteStartTimeoutDelayMs({
      id: start.station_uuid,
      ocppProtocol: start.ocpp_protocol,
    })) + START_REQUEST_MARGIN_MS;
  if (start.age_ms <= openMs) return false;
  const result = await failUnstartedRemoteSession(sessionId);
  if (result.outcome === 'skipped' || result.outcome === 'not_found') return false;
  if (result.outcome === 'failed') {
    await announceUnstartedSession(result.session, 'remote-start-expired', ctx.logger, pubsub);
  }
  try {
    await cancelOpenSessionHold(sessionId, NO_EV_CONNECTED, ctx);
  } catch (err) {
    ctx.logger.warn({ err, sessionId }, 'Failed to cancel the hold of an expired start');
  }
  return true;
}

/**
 * Ends the guest starts a reservation holder's accepted start replaced at the station:
 * the open ones recorded after the reservation was made. Each guest session
 * fails and its hold is cancelled now, not at the guest's timeout. Best
 * effort: a failed cancel is tried again by the guest's timeout job.
 */
export async function endGuestStartsAfterReservation(
  { stationOcppId, evseId }: EvseStartPlace,
  ctx: PaymentContext,
): Promise<void> {
  try {
    const rows = await db.execute<{ id: number }>(openGuestStart({ stationOcppId, evseId }));
    for (const { id } of rows) {
      try {
        await failUnstartedGuestSession(id, ctx);
      } catch (err) {
        ctx.logger.warn({ err, guestSessionId: id }, 'Failed to cancel a replaced guest start');
      }
    }
  } catch (err) {
    ctx.logger.warn({ err }, 'Failed to read the guest starts a reservation replaces');
  }
}

export type UnstartedGuestOutcome =
  | { outcome: 'failed' | 'closed'; holdCancelled: boolean }
  | { outcome: 'skipped' | 'not_found' };

/**
 * A guest start: a guest session still `payment_authorized` (its start was
 * sent, no charging session was linked, no transaction carries its token)
 * becomes `failed` and its hold is cancelled (`cancel_<paymentId>`, the key
 * of every cancel of that payment). The claim comes first, so only the call
 * that failed the row (or a retry of it) cancels (P5). A guest whose
 * transaction started but was never linked (a lost bridge publish, finding
 * G2) is linked instead and `skipped`. A guest session that charges, ended,
 * or expired is left alone. A retry of a session this already failed cancels
 * again.
 */
export async function failUnstartedGuestSession(
  guestSessionId: number,
  ctx: PaymentContext,
): Promise<UnstartedGuestOutcome> {
  const unstarted = and(
    eq(guestSessions.id, guestSessionId),
    sql`${guestSessions.startRequestedAt} IS NOT NULL`,
    sql`${guestSessions.chargingSessionId} IS NULL`,
  );
  const columns = {
    provider: guestSessions.provider,
    paymentId: guestSessions.providerPaymentId,
    sessionToken: guestSessions.sessionToken,
  };
  let outcome: 'failed' | 'closed' = 'failed';
  let [guest] = await db
    .update(guestSessions)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(
      and(unstarted, eq(guestSessions.status, 'payment_authorized'), guestTransactionNotStarted()),
    )
    .returning(columns);
  if (guest == null && (await linkStartedGuestSession(guestSessionId, ctx)) != null) {
    return { outcome: 'skipped' };
  }
  if (guest == null) {
    [guest] = await db
      .select(columns)
      .from(guestSessions)
      .where(and(unstarted, eq(guestSessions.status, 'failed')));
    if (guest == null) {
      const [exists] = await db
        .select({ id: guestSessions.id })
        .from(guestSessions)
        .where(eq(guestSessions.id, guestSessionId));
      return { outcome: exists == null ? 'not_found' : 'skipped' };
    }
    outcome = 'closed';
  }
  if (guest.paymentId == null) return { outcome, holdCancelled: false };
  const provider = await pinnedProvider(ctx.registry, guest.provider);
  await provider.cancelHold({
    paymentId: guest.paymentId,
    merchantReference: `${GUEST_REFERENCE_PREFIX}${guest.sessionToken}`,
    idempotencyKey: cancelKey(guest.paymentId),
  });
  ctx.logger.info({ guestSessionId, reason: NO_EV_CONNECTED }, 'Guest hold cancelled');
  return { outcome, holdCancelled: true };
}
