// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, sql } from 'drizzle-orm';
import { chargingSessions, chargingStations, client, db, sites } from '@evtivity/database';
import { dispatchDriverNotification, notificationMoney } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import type { PaymentLogger } from './context.js';
import { dispatchFeeRefundNotification } from './fee-refund-notice.js';
import { notifyPaymentAttention } from './payment-attention-notice.js';
import { NOTHING_TO_TELL } from './payment-settlement.js';
import { claimPaidAndInvoiced } from './payment-watch.js';
import { sendGuestReceiptForSession } from './guest-payments.js';
import { dispatchSessionReceiptIfDue } from './session-receipt-notice.js';
import type { PaymentWebhookNotice } from './webhooks.js';

export interface WebhookNoticeDeps {
  /** Notification template directories of the calling process. */
  templatesDirs: string[];
  /** The address of the CSMS dashboard (`CSMS_URL`), for the links to operators. */
  csmsUrl: string;
  /** The process's pub/sub client, for the operator UI refresh (`csms_events`). */
  pubsub: PubSubClient | null;
  logger: PaymentLogger;
}

interface SessionRef {
  transactionId: string | null;
  stationOcppId: string | null;
  stationUuid: string | null;
  siteId: string | null;
  siteName: string | null;
  finalCostCents: number | null;
}

const NO_SESSION: SessionRef = {
  transactionId: null,
  stationOcppId: null,
  stationUuid: null,
  siteId: null,
  siteName: null,
  finalCostCents: null,
};

async function sessionRef(sessionId: string | null): Promise<SessionRef> {
  if (sessionId == null) return NO_SESSION;
  const [row] = await db
    .select({
      transactionId: chargingSessions.transactionId,
      stationOcppId: chargingStations.stationId,
      stationUuid: chargingStations.id,
      // The site the session happened at; the station's current site only
      // for a row without one (inserted by an older release).
      siteId: sql<string | null>`COALESCE(${chargingSessions.siteId}, ${chargingStations.siteId})`,
      siteName: sites.name,
      finalCostCents: chargingSessions.finalCostCents,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
    .leftJoin(
      sites,
      eq(sites.id, sql`COALESCE(${chargingSessions.siteId}, ${chargingStations.siteId})`),
    )
    .where(eq(chargingSessions.id, sessionId));
  return row ?? NO_SESSION;
}

/**
 * Tells the driver and the operator UI what a payment webhook changed
 * (`ingestPaymentWebhook` returns the notices; the API webhook route and the
 * worker's delivery job call this). A capture that failed after the session
 * ended sends `payment.CaptureFailed` (the driver may already hold a receipt,
 * D-A6); a confirmed async refund sends `payment.Refunded` (a reservation fee
 * refund `payment.FeeRefunded`); a session settled
 * after its authorisation adjustment sends `session.PaymentReceived`. A
 * confirmed capture of a session payment (and a session settled after its
 * adjustment) sends the `session.Receipt` the settlement held back while the
 * capture was pending (`dispatchSessionReceiptIfDue`, once per session). Every record
 * change refreshes the operator UI (`payment.settled` on `csms_events`).
 * Everything here is fail-open (P9): a failure is logged at warn.
 */
export async function dispatchPaymentWebhookNotices(
  notices: PaymentWebhookNotice[],
  deps: WebhookNoticeDeps,
): Promise<void> {
  for (const notice of notices) {
    const record = notice.record;
    try {
      const session = await sessionRef(record.sessionId);
      if (notice.kind === 'unknown_refund' || notice.kind === 'paid_twice') {
        const list = notice.kind === 'paid_twice' ? 'found' : 'unknown';
        // Told now: the settlement job does not tell the same payment and invoice again.
        if (notice.kind === 'paid_twice') await claimPaidAndInvoiced(new Date(0), record.id);
        await notifyPaymentAttention(
          { ...NOTHING_TO_TELL, [list]: [record.id], differences: 0 },
          deps,
        );
        continue;
      }
      if (notice.kind === 'taken_refused') {
        await notifyPaymentAttention(
          { ...NOTHING_TO_TELL, failed: [record.id], differences: 0 },
          deps,
        );
      }
      if (notice.kind === 'capture_failed' && record.driverId != null) {
        await dispatchDriverNotification(
          client,
          'payment.CaptureFailed',
          record.driverId,
          {
            stationId: session.stationOcppId ?? '',
            transactionId: session.transactionId ?? '',
            // A hold that was never captured has no captured amount: the cost it was for.
            amountFormatted: notificationMoney(
              notice.amountCents ?? record.capturedAmountCents ?? session.finalCostCents ?? 0,
              record.currency,
            ),
            reason: (notice.reason ?? 'Capture failed').slice(0, 200),
          },
          deps.templatesDirs,
          deps.pubsub ?? undefined,
        );
      }
      if (notice.kind === 'session_paid' && record.driverId != null) {
        await dispatchDriverNotification(
          client,
          'session.PaymentReceived',
          record.driverId,
          {
            siteName: session.siteName ?? '',
            stationId: session.stationOcppId ?? '',
            transactionId: session.transactionId ?? '',
            amountCents: notice.amountCents,
            amountFormatted: notificationMoney(notice.amountCents, record.currency),
            currency: record.currency,
          },
          deps.templatesDirs,
          deps.pubsub ?? undefined,
        );
      }
      if (
        (notice.kind === 'capture_confirmed' || notice.kind === 'session_paid') &&
        record.chargeType === 'session' &&
        record.sessionId != null
      ) {
        if (record.driverId != null) {
          await dispatchSessionReceiptIfDue(record.sessionId, deps);
        } else {
          await sendGuestReceiptForSession(record.sessionId, deps);
        }
      }
      // A reservation fee refund has its own event (no session to name).
      if (notice.kind === 'refund_succeeded' && record.chargeType !== 'session') {
        await dispatchFeeRefundNotification(record, notice.amountCents, deps);
      }
      if (
        notice.kind === 'refund_succeeded' &&
        record.driverId != null &&
        record.chargeType === 'session'
      ) {
        await dispatchDriverNotification(
          client,
          'payment.Refunded',
          record.driverId,
          {
            amountCents: notice.amountCents,
            amountFormatted: notificationMoney(notice.amountCents, record.currency),
            currency: record.currency,
            transactionId: record.sessionId,
          },
          deps.templatesDirs,
          deps.pubsub ?? undefined,
        );
      }
      if (deps.pubsub != null) {
        await deps.pubsub.publish(
          'csms_events',
          JSON.stringify({
            eventType: 'payment.settled',
            stationId: session.stationUuid,
            siteId: session.siteId,
            sessionId: record.sessionId,
            paymentRecordId: record.id,
            change: notice.kind,
          }),
        );
      }
    } catch (err) {
      deps.logger.warn(
        { err, paymentRecordId: record.id, kind: notice.kind },
        'Payment webhook notification failed; continuing',
      );
    }
  }
}
