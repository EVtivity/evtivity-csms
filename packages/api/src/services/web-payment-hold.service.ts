// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, gt, lt, lte, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import {
  db,
  getWebPaymentSettings,
  stationWebPaymentHoldCodes,
  stationWebPaymentHolds,
  chargingSessions,
} from '@evtivity/database';
import { clampHoldSeconds } from '@evtivity/lib/web-payment-settings';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import { lockEvseStarts, startOpen } from '@evtivity/payments';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import type { QrScan } from './web-payment.service.js';

// The EVSE hold after a valid dynamic QR code scan (OCPP 2.1 C25.FR.21): the
// CSMS sends NotifyWebPaymentStarted so the station shows the scan was taken
// and keeps local users off that EVSE for `timeout` seconds or until a
// RequestStartTransaction (C25.FR.22). The only writer of
// station_web_payment_holds and station_web_payment_hold_codes. Every failure leaves the EVSE without a hold and
// never touches the driver's payment.

/** The station's answer wait: nothing waits on it, it only decides the log line. */
const HOLD_REPLY_TIMEOUT_MS = 10_000;

type Logger = Pick<FastifyBaseLogger, 'info' | 'warn'>;

/** An EVSE by its row id and its number at the station. */
export interface EvseRef {
  id: string;
  evseId: number;
}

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
 * How long a claimed code interval is kept. A code validates while the current
 * interval is its own, the one before or the one after, so at most
 * 2 x ValidityTime (at most 7200 s) after its interval starts; the margin
 * covers clock skew between the API pods and the database.
 */
const HOLD_CODE_RETENTION = sql`interval '3 hours'`;

/**
 * Claims the hold of an EVSE for a scanned code, in one transaction under a
 * per-station lock, on the database clock. It succeeds only when no hold the
 * CSMS sent can still run on any EVSE of the station (one running hold per
 * station, I2c: someone who reads the display holds at most one EVSE at a
 * time), the code interval never held an EVSE of the station (I2b: the
 * one-time password does not name the EVSE, so one code must not hold a second
 * EVSE, also after the first moved on to a newer code), and the code is newer
 * than the one of the EVSE's last hold. A repeated validate of one code and a
 * new scan during a hold never send again. The claim is written before the
 * send: a lost send leaves the EVSE claimed, never held twice.
 */
export async function claimWebPaymentHold(
  scan: Pick<QrScan, 'stationDbId' | 'stationOcppId' | 'evseId' | 'codeStartedAt'>,
  holdSeconds: number,
): Promise<boolean> {
  const heldUntil = sql`now() + make_interval(secs => ${holdSeconds})`;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`evtivity:web-payment-hold:${scan.stationDbId}`}, 0))`,
    );
    const running = await tx
      .select({ evseId: stationWebPaymentHolds.evseId })
      .from(stationWebPaymentHolds)
      .where(
        and(
          eq(stationWebPaymentHolds.stationId, scan.stationDbId),
          gt(stationWebPaymentHolds.heldUntil, sql`now()`),
        ),
      )
      .limit(1);
    if (running.length > 0) return false;
    // A start waits at the EVSE for its session: the hold would keep that
    // driver's own local use off and protect nobody.
    await lockEvseStarts(tx, scan);
    if (await startOpen(scan, tx)) return false;
    const usedCode = await tx
      .select({ codeStartedAt: stationWebPaymentHoldCodes.codeStartedAt })
      .from(stationWebPaymentHoldCodes)
      .where(
        and(
          eq(stationWebPaymentHoldCodes.stationId, scan.stationDbId),
          eq(stationWebPaymentHoldCodes.codeStartedAt, scan.codeStartedAt),
        ),
      )
      .limit(1);
    if (usedCode.length > 0) return false;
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
    if (rows.length === 0) return false;
    // A plain insert: a second claim of the code (only without the lock)
    // raises on the primary key and rolls the whole claim back, toward no hold.
    await tx
      .insert(stationWebPaymentHoldCodes)
      .values({ stationId: scan.stationDbId, codeStartedAt: scan.codeStartedAt });
    await tx
      .delete(stationWebPaymentHoldCodes)
      .where(
        and(
          eq(stationWebPaymentHoldCodes.stationId, scan.stationDbId),
          lt(stationWebPaymentHoldCodes.codeStartedAt, sql`now() - ${HOLD_CODE_RETENTION}`),
        ),
      );
    return true;
  });
}

/**
 * After an Enable or rotate (a new secret, maybe a new ValidityTime): the code
 * intervals start over and the old codes no longer validate, so neither the
 * stored code of each EVSE nor the claimed code intervals order or refuse new
 * codes. `held_until` stays, so a hold that still runs is never extended and
 * still refuses a new one.
 */
export async function resetWebPaymentHoldCodes(stationDbId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`evtivity:web-payment-hold:${stationDbId}`}, 0))`,
    );
    await tx
      .update(stationWebPaymentHolds)
      // `updated_at` is when the last hold began (evseHeldByScan): a rotation
      // must not make a hold that a session ended count again.
      .set({ codeStartedAt: sql`'-infinity'::timestamptz` })
      .where(eq(stationWebPaymentHolds.stationId, stationDbId));
    await tx
      .delete(stationWebPaymentHoldCodes)
      .where(eq(stationWebPaymentHoldCodes.stationId, stationDbId));
  });
}

/**
 * Whether a dynamic QR code scan holds the EVSE right now for the driver who
 * scanned. The station keeps local users off, but a RequestStartTransaction
 * ends its hold (C25.FR.22), so the CSMS must not send one for a guest who came
 * by the printed link and has not paid yet. The hold ends here too once a
 * session ran at the EVSE after the scan. Only a new start asks this: the first
 * guest whose payment is confirmed has the EVSE, and a later scan does not
 * refuse a guest whose bank approved. It is the only point where dynamic QR codes touch a static
 * start: whether they are on, off or unconfirmed never matters.
 */
export async function evseHeldByScan(stationDbId: string, evse: EvseRef): Promise<boolean> {
  const [held] = await db
    .select({ evseId: stationWebPaymentHolds.evseId })
    .from(stationWebPaymentHolds)
    .where(
      and(
        eq(stationWebPaymentHolds.stationId, stationDbId),
        eq(stationWebPaymentHolds.evseId, evse.evseId),
        gt(stationWebPaymentHolds.heldUntil, sql`now()`),
        sql`NOT EXISTS (
          SELECT 1 FROM ${chargingSessions} cs
          WHERE cs.evse_id = ${evse.id}
            AND cs.status IN ('active', 'completed')
            AND cs.created_at >= ${stationWebPaymentHolds.updatedAt}
        )`,
      ),
    )
    .limit(1);
  return held != null;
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
