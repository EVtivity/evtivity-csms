// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, lt, lte, ne, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { db, getWebPaymentSettings, stationWebPaymentHolds } from '@evtivity/database';
import { clampHoldSeconds } from '@evtivity/lib/web-payment-settings';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import type { QrScan } from './web-payment.service.js';

// The EVSE hold after a valid dynamic QR code scan (OCPP 2.1 C25.FR.21): the
// CSMS sends NotifyWebPaymentStarted so the station shows the scan was taken
// and keeps local users off that EVSE for `timeout` seconds or until a
// RequestStartTransaction (C25.FR.22). The only writer of
// station_web_payment_holds. Every failure leaves the EVSE without a hold and
// never touches the driver's payment.

/** The station's answer wait: nothing waits on it, it only decides the log line. */
const HOLD_REPLY_TIMEOUT_MS = 10_000;

type Logger = Pick<FastifyBaseLogger, 'info' | 'warn'>;

export type WebPaymentHoldOutcome =
  | 'off'
  | 'not_ocpp21'
  | 'already_held'
  | 'claim_failed'
  | 'sent'
  | 'offline'
  | 'timeout'
  | 'failed';

/**
 * Claims the hold of an EVSE for a scanned code, in one transaction under a
 * per-station lock, on the database clock. It succeeds only when no hold the
 * CSMS sent can still run on that EVSE (`held_until` passed), the code is newer
 * than the one of its last hold, and no other EVSE of the station was held for
 * the same code: the one-time password does not name the EVSE, so one code
 * must not hold every EVSE. A repeated validate of one code and a new scan
 * during a hold never send again. The claim is written before the send: a lost
 * send leaves the EVSE claimed, never held twice.
 */
export async function claimWebPaymentHold(
  scan: Pick<QrScan, 'stationDbId' | 'evseId' | 'codeStartedAt'>,
  holdSeconds: number,
): Promise<boolean> {
  const heldUntil = sql`now() + make_interval(secs => ${holdSeconds})`;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`evtivity:web-payment-hold:${scan.stationDbId}`}, 0))`,
    );
    const sameCode = await tx
      .select({ evseId: stationWebPaymentHolds.evseId })
      .from(stationWebPaymentHolds)
      .where(
        and(
          eq(stationWebPaymentHolds.stationId, scan.stationDbId),
          eq(stationWebPaymentHolds.codeStartedAt, scan.codeStartedAt),
          ne(stationWebPaymentHolds.evseId, scan.evseId),
        ),
      )
      .limit(1);
    if (sameCode.length > 0) return false;
    const rows = await tx
      .insert(stationWebPaymentHolds)
      .values({
        stationId: scan.stationDbId,
        evseId: scan.evseId,
        heldUntil,
        codeStartedAt: scan.codeStartedAt,
      })
      .onConflictDoUpdate({
        target: [stationWebPaymentHolds.stationId, stationWebPaymentHolds.evseId],
        set: { heldUntil, codeStartedAt: scan.codeStartedAt, updatedAt: sql`now()` },
        setWhere: sql`${lte(stationWebPaymentHolds.heldUntil, sql`now()`)} AND ${lt(
          stationWebPaymentHolds.codeStartedAt,
          scan.codeStartedAt,
        )}`,
      })
      .returning({ stationId: stationWebPaymentHolds.stationId });
    return rows.length > 0;
  });
}

/**
 * After an Enable or rotate (a new secret, maybe a new ValidityTime): the code
 * intervals start over, so the stored code of each EVSE no longer orders new
 * codes. `held_until` stays, so a hold that still runs is never extended.
 */
export async function resetWebPaymentHoldCodes(stationDbId: string): Promise<void> {
  await db
    .update(stationWebPaymentHolds)
    .set({ codeStartedAt: sql`'-infinity'::timestamptz`, updatedAt: sql`now()` })
    .where(eq(stationWebPaymentHolds.stationId, stationDbId));
}

/**
 * Sends NotifyWebPaymentStarted for a valid scan when Settings > Payment turns
 * the hold on. Never throws and is never awaited by the validate reply.
 */
export async function holdEvseAfterScan(scan: QrScan, log: Logger): Promise<WebPaymentHoldOutcome> {
  const ids = { stationId: scan.stationOcppId, evseId: scan.evseId };
  try {
    const settings = await getWebPaymentSettings();
    if (!settings.holdEnabled) return 'off';
    if (!isOcpp21(scan.ocppProtocol)) return 'not_ocpp21';
    const timeout = clampHoldSeconds(settings.holdSeconds);
    if (!(await claimWebPaymentHold(scan, timeout))) return 'already_held';

    const result = await sendOcppCommandAndWait(
      scan.stationOcppId,
      'NotifyWebPaymentStarted',
      { evseId: scan.evseId, timeout },
      undefined,
      // An offline station never gets the hold on a later reconnect.
      { timeoutMs: HOLD_REPLY_TIMEOUT_MS, noQueue: true },
    );
    if (result.offline === true) {
      log.info(ids, 'EVSE hold not sent after QR scan: station offline');
      return 'offline';
    }
    if (result.timedOut === true) {
      log.warn(ids, 'EVSE hold after QR scan: no answer from the station');
      return 'timeout';
    }
    if (result.error != null) {
      log.warn({ ...ids, error: result.error }, 'EVSE hold after QR scan failed');
      return 'failed';
    }
    log.info({ ...ids, timeout }, 'EVSE held after QR scan (NotifyWebPaymentStarted)');
    return 'sent';
  } catch (err: unknown) {
    log.warn({ ...ids, err }, 'EVSE hold after QR scan not sent, payment goes on');
    return 'claim_failed';
  }
}
