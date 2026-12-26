// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import { errorMessage } from './context.js';
import { LOOKUP_MARGIN_MS, topUpDescriptions } from './open-calls.js';
import type { Outages } from './outages.js';
import {
  claimOpenCall,
  correctFailedPayment,
  dropOpenCall,
  findRecord,
  markTopUpCharged,
  reopenFailedHold,
  reservationFeeRequest,
  stopOpenCall,
} from './payment-records.js';
import type { PaymentRecord } from './payment-records.js';
import { pinnedProvider } from './pinning.js';
import { isMissing, isNoAnswer } from './provider-failure.js';
import { findFeeCharge } from './reservation-fees.js';
import type { PaymentProvider } from './types.js';

/** `found`: recorded now. `unknown`: an operator has to look. `as_recorded`: nothing changed. */
export type CheckOutcome = 'found' | 'unknown' | 'as_recorded';

/**
 * One record of an earlier release that may have taken a missing answer for a
 * decline. Only reads the provider: a payment that went through is recorded, a
 * hold that is still open goes back to the operator, anything else stays.
 */
async function checkRecord(
  record: PaymentRecord,
  provider: PaymentProvider,
  ctx: PaymentContext,
): Promise<CheckOutcome> {
  const key = record.openCall?.key ?? '';
  const done = async (): Promise<'as_recorded'> => {
    await dropOpenCall(record.id, key);
    return 'as_recorded';
  };
  const stop = async (): Promise<'unknown'> => {
    await stopOpenCall(record.id, key);
    return 'unknown';
  };
  if (record.status === 'failed' && record.chargeType !== 'session') {
    const charge = await findFeeCharge(provider, record);
    if (charge == null) return provider.findCharge == null ? stop() : done();
    if (charge.state === 'open') return 'unknown';
    if (charge.state !== 'charged' || record.providerPaymentId != null) return done();
    const { paymentId } = charge;
    const capturedCents = reservationFeeRequest(record.metadata)?.grossCents ?? 0;
    const row = await correctFailedPayment(record.id, { capturedCents, paymentId }, ctx);
    return row == null ? done() : 'found';
  }
  if (record.status === 'failed' && record.providerPaymentId != null) {
    if (provider.getPaymentState == null || !provider.capabilities.stateLookup) return stop();
    const state = await provider.getPaymentState(record.providerPaymentId);
    if (state.acceptableLocalStatuses?.has('captured') === true && state.capturedCents != null) {
      const { capturedCents } = state;
      const row = await correctFailedPayment(record.id, { capturedCents }, ctx);
      return row == null ? done() : 'found';
    }
    if (state.acceptableLocalStatuses?.has('pre_authorized') === true) {
      return (await reopenFailedHold(record.id, ctx)) == null ? done() : 'unknown';
    }
    return done();
  }
  if (record.status === 'captured' && record.sessionId != null) {
    if (provider.findCharge == null) return stop();
    const [session] = await db.execute<{ final_cost_cents: number | null }>(
      sql`SELECT final_cost_cents FROM charging_sessions WHERE id = ${record.sessionId}`,
    );
    const finalCostCents = session?.final_cost_cents ?? 0;
    const amountCents = finalCostCents - (record.capturedAmountCents ?? 0);
    if (amountCents <= 0 || record.providerCustomerId == null) return done();
    const charge = await provider.findCharge({
      customerId: record.providerCustomerId,
      amountCents,
      currency: record.currency,
      createdAfter: new Date(record.createdAt.getTime() - LOOKUP_MARGIN_MS),
      descriptions: topUpDescriptions(record.sessionId),
    });
    if (charge.state === 'open') return 'unknown';
    if (charge.state !== 'charged') return done();
    const { paymentId } = charge;
    const row = await markTopUpCharged(
      record.id,
      {
        key,
        capturedCents: finalCostCents,
        actorUserId: null,
        actionReason: `Found at the payment provider: top-up of ${String(amountCents)}c via ${paymentId}`,
        topUp: { paymentId, amountCents },
        previousCapturedCents: record.capturedAmountCents,
      },
      ctx,
    );
    return row == null ? done() : 'found';
  }
  return done();
}

/**
 * Looks one record of an earlier release up (`open_call` `check`). Null when it
 * was looked up meanwhile, or when the provider did not answer (`outages`): it
 * is tried again.
 */
export async function lookUpRecord(
  stored: PaymentRecord,
  ctx: PaymentContext,
  triedBefore: Date,
  outages?: Outages,
): Promise<CheckOutcome | null> {
  if (stored.openCall?.operation !== 'check') return null;
  const record = await claimOpenCall(stored.id, stored.openCall.key, triedBefore);
  if (record == null) return null;
  try {
    const provider = await pinnedProvider(ctx.registry, record.provider);
    const checked = await checkRecord(record, provider, ctx);
    outages?.record(record.provider, true);
    return checked;
  } catch (err) {
    outages?.record(record.provider, !isNoAnswer(err));
    if (isMissing(err)) {
      // Nobody can say what became of it: told once, not asked again.
      await stopOpenCall(record.id, stored.openCall.key, { missing: true });
      return 'unknown';
    }
    ctx.logger.warn(
      { paymentRecordId: record.id, reason: errorMessage(err, 'Unknown error') },
      'Payment of an earlier release not looked up; tried again',
    );
    return null;
  }
}

/** The record as it is after its own lookup: a refund or a retry does not wait for the job. */
export async function lookUpNow(
  record: PaymentRecord,
  ctx: PaymentContext,
): Promise<PaymentRecord> {
  if (record.openCall?.operation !== 'check' || record.openCall.stoppedAt != null) return record;
  await lookUpRecord(record, ctx, new Date(Date.now() + 1000));
  return (await findRecord(record.id)) ?? record;
}
