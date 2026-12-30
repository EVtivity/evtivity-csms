// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import {
  chargingStations,
  db,
  driverPaymentMethods,
  getCompanyCurrency,
  getPlatformFeePercent,
  paymentRecords,
  reservations,
  resolveReservationFeeTerms,
  writeReservationAudit,
} from '@evtivity/database';
import type { PaymentChargeType } from '@evtivity/database';
import {
  centsToMajorInput,
  priceFee,
  priceTimedFee,
  reservationHoldingMinutes,
} from '@evtivity/lib';
import type { PricedAmount, TaxBasis } from '@evtivity/lib';
import type { PaymentContext } from './context.js';
import { errorMessage } from './context.js';
import { PaymentDeclinedError, PaymentProviderNotConfiguredError } from './errors.js';
import { keyKeptHours, reservationFeeKey } from './idempotency-keys.js';
import { LOOKUP_MARGIN_MS } from './open-calls.js';
import { pinnedProvider } from './pinning.js';
import { Outages } from './outages.js';
import { callErrorOutcome, isNoAnswer } from './provider-failure.js';
import {
  findRecord,
  findReservationCharge,
  markChargeCaptured,
  markChargeFailed,
  recordPendingCharge,
  reservationFeeRequest,
  touchRecord,
} from './payment-records.js';
import { PAYOUT_NOT_READY_FAILURE, sitePayoutReadiness } from './payout-accounts.js';
import { getSitePaymentConfig } from './settings.js';
import type { FoundCharge, PaymentProvider } from './types.js';

/**
 * Reservation cancellation and no-show fees. The fee is entered in the
 * company tax basis, like tariff prices (net: tax is added; gross: tax is
 * included), and priced by the pricing engine (priceFee, priceTimedFee) at
 * the tax rate of the station's tariff for the driver. The caller passes the
 * reservation's fee terms (resolveReservationFeeTerms in @evtivity/database:
 * the snapshot taken at creation, or the current terms for an older
 * reservation). Each charge is a payment record (`charge_type`,
 * `reservation_id`, `tax_rate`), charged on the driver's default card through
 * the provider the card is saved with and the site's payout account, with the
 * platform fee of its net amount, and counted in revenue.
 */
export type ReservationFeeType = Extract<
  PaymentChargeType,
  'reservation_cancellation' | 'reservation_no_show'
>;

export interface ReservationFeeInput {
  type: ReservationFeeType;
  /** Internal reservation row id. */
  reservationId: string;
  driverId: string;
  siteId: string | null;
  /**
   * The fee in the tax basis: a flat amount in cents of the company currency
   * (cancellation fee), or a price per minute in major units times the
   * minutes held (no-show fee).
   */
  fee: { amountCents: number } | { pricePerMinute: string | number | null; minutes: number };
  /** The tax basis the fee is entered in. */
  basis: TaxBasis;
  /** Tax rate as a fraction (0.19); null for none. */
  taxRate: string | number | null;
  /** The currency the fee was agreed in; the company currency of now without it. */
  currency?: string;
  /**
   * False: the driver was told that nothing is charged without a default payment method. One
   * saved since is not charged; the fee is recorded as not collected.
   */
  hasPaymentMethod?: false;
}

/** The fee of a charge, net, tax, and gross, from the pricing engine. */
export function priceReservationFee(
  input: Pick<ReservationFeeInput, 'fee' | 'basis' | 'taxRate'>,
): PricedAmount {
  return 'amountCents' in input.fee
    ? priceFee({ amountCents: input.fee.amountCents, taxRate: input.taxRate, basis: input.basis })
    : priceTimedFee({
        pricePerMinute: input.fee.pricePerMinute,
        minutes: input.fee.minutes,
        taxRate: input.taxRate,
        basis: input.basis,
      });
}

export type ReservationFeeResult =
  | {
      status: 'charged';
      paymentRecordId: number;
      grossCents: number;
      netCents: number;
      taxCents: number;
      taxRate: number;
      currency: string;
    }
  /** Nothing charged: no amount, no default card, or payments not configured. */
  | { status: 'skipped'; reason: 'no_amount' | 'no_payment_method' | 'payments_not_configured' }
  /** The fee for this reservation and type was already recorded (a retry). */
  | { status: 'duplicate'; paymentRecordId: number }
  | { status: 'failed'; paymentRecordId: number; reason: string }
  /** The provider did not answer: the record stays `pending` and the settlement job asks again. */
  | {
      status: 'unconfirmed';
      paymentRecordId: number;
      reason: string;
      /** The provider did not answer at all (`isNoAnswer`). */
      noAnswer: boolean;
    };

const DESCRIPTION: Record<ReservationFeeType, string> = {
  reservation_cancellation: 'Reservation cancellation fee',
  reservation_no_show: 'Reservation no-show fee',
};

/**
 * Why a fee charge failed, as the reason of its `fee_failed` audit row
 * (`RESERVATION_FEE_FAILURE_REASONS` in `@evtivity/lib/ai-insights`).
 */
type FeeFailureReason = 'declined' | 'no_payment_method' | 'provider_error';

/**
 * Audits a charge outcome on the reservation (G17): `fee_charged` with the
 * amount, or `fee_failed` with its reason. The reservation insights read the
 * `fee_failed` rows. Fail-open: writeAudit logs and continues (P9).
 */
async function auditFee(
  input: ReservationFeeInput,
  ctx: PaymentContext,
  outcome:
    | { kind: 'charged'; paymentRecordId: number; grossCents: number; currency: string }
    | { kind: 'failed'; reason: FeeFailureReason; paymentRecordId: number | null; detail: string },
): Promise<void> {
  const label = input.type === 'reservation_no_show' ? 'no-show fee' : 'cancellation fee';
  await writeReservationAudit(
    outcome.kind === 'charged'
      ? {
          reservationId: input.reservationId,
          action: 'fee_charged',
          actor: 'system',
          notes: `${label} ${centsToMajorInput(outcome.grossCents)} ${outcome.currency}, payment record ${String(outcome.paymentRecordId)}`,
        }
      : {
          reservationId: input.reservationId,
          action: 'fee_failed',
          actor: 'system',
          reason: outcome.reason,
          notes:
            outcome.paymentRecordId != null
              ? `${label}, payment record ${String(outcome.paymentRecordId)}: ${outcome.detail}`
              : `${label}: ${outcome.detail}`,
        },
    undefined,
    {
      warn: (obj, msg) => {
        ctx.logger.warn(obj as object, msg);
      },
    },
  );
}

/** Whether a reservation fee could be charged to the driver: without a default method it never is. */
export async function driverHasDefaultPaymentMethod(driverId: string): Promise<boolean> {
  const rows = await db
    .select({ id: driverPaymentMethods.id })
    .from(driverPaymentMethods)
    .where(
      and(eq(driverPaymentMethods.driverId, driverId), eq(driverPaymentMethods.isDefault, true)),
    )
    .limit(1);
  return rows.length > 0;
}

/** Why a reservation fee cannot be charged at all, in the order the charge asks. */
export type ReservationFeeBlocker =
  | 'no_payment_method'
  | 'payments_not_configured'
  | 'payout_not_ready';

/**
 * Why a fee of this driver at this site would not be charged now, by the checks of the charge
 * itself; null when nothing stands in its way. Asked before a fee is offered.
 */
export async function reservationFeeBlocker(
  target: { driverId: string; siteId: string | null },
  ctx: PaymentContext,
): Promise<ReservationFeeBlocker | null> {
  const [method] = await db
    .select({ provider: driverPaymentMethods.provider })
    .from(driverPaymentMethods)
    .where(
      and(
        eq(driverPaymentMethods.driverId, target.driverId),
        eq(driverPaymentMethods.isDefault, true),
      ),
    )
    .limit(1);
  if (method == null) return 'no_payment_method';
  try {
    await pinnedProvider(ctx.registry, method.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return 'payments_not_configured';
    throw err;
  }
  if (target.siteId == null) return null;
  return (await sitePayoutReadiness(target.siteId, ctx)) === 'not_ready'
    ? 'payout_not_ready'
    : null;
}

/** The status of the payment record of a reservation fee; null when none was written. */
export async function reservationFeeStatus(
  reservationId: string,
  type: ReservationFeeType,
): Promise<string | null> {
  const recordId = await findReservationCharge(reservationId, type);
  return recordId == null ? null : ((await findRecord(recordId))?.status ?? null);
}

/**
 * Charges a reservation fee once. The payment record is inserted as `pending`
 * before the card is charged (unique per reservation and fee type, so a retry
 * or a concurrent call charges nothing), then marked `captured`, or `failed`
 * when the provider refused it. A crash or a call without an answer leaves the
 * `pending` record for the settlement job.
 * The idempotency key derives from the reservation id
 * (`cancellation-fee-<id>`, `no-show-fee-<id>`).
 */
export async function chargeReservationFee(
  input: ReservationFeeInput,
  ctx: PaymentContext,
): Promise<ReservationFeeResult> {
  const charge = priceReservationFee(input);
  if (charge.grossCents <= 0) return { status: 'skipped', reason: 'no_amount' };
  const taxRate = charge.taxRate;

  const [method] = await db
    .select({
      provider: driverPaymentMethods.provider,
      customerId: driverPaymentMethods.providerCustomerId,
      methodId: driverPaymentMethods.providerPaymentMethodId,
    })
    .from(driverPaymentMethods)
    .where(
      and(
        eq(driverPaymentMethods.driverId, input.driverId),
        eq(driverPaymentMethods.isDefault, true),
      ),
    )
    .limit(1);
  if (method == null || input.hasPaymentMethod === false) {
    await auditFee(input, ctx, {
      kind: 'failed',
      reason: 'no_payment_method',
      paymentRecordId: null,
      detail: 'the driver has no default payment method',
    });
    return { status: 'skipped', reason: 'no_payment_method' };
  }
  const customerId = method.customerId;
  const methodId = method.methodId;

  let provider: PaymentProvider;
  try {
    provider = await pinnedProvider(ctx.registry, method.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      await auditFee(input, ctx, {
        kind: 'failed',
        reason: 'provider_error',
        paymentRecordId: null,
        detail: 'the payment provider of the card is not configured',
      });
      return { status: 'skipped', reason: 'payments_not_configured' };
    }
    throw err;
  }

  const [currency, site, platformFeePercent] = await Promise.all([
    input.currency ?? getCompanyCurrency(),
    input.siteId != null ? getSitePaymentConfig(input.siteId) : Promise.resolve(null),
    getPlatformFeePercent(input.siteId),
  ]);
  const payoutAccountId = site?.payoutAccountId ?? null;

  // The request is stored with the record: a resume after a crash sends the
  // same parameters with the same key, which the provider requires (G11).
  const recordId = await recordPendingCharge(
    {
      chargeType: input.type,
      reservationId: input.reservationId,
      driverId: input.driverId,
      sitePaymentConfigId: site?.configId ?? null,
      provider: provider.id,
      customerId,
      methodId,
      currency,
      taxRate,
      feeRequest: { grossCents: charge.grossCents, platformFeePercent, payoutAccountId },
    },
    ctx,
  );
  if (recordId == null) {
    const existing = await findReservationCharge(input.reservationId, input.type);
    return { status: 'duplicate', paymentRecordId: existing ?? 0 };
  }

  return chargeRecordedFee(
    recordId,
    input,
    charge,
    { provider, customerId, methodId, currency, payoutAccountId, platformFeePercent },
    ctx,
  );
}

interface RecordedFeeTarget {
  provider: PaymentProvider;
  customerId: string;
  methodId: string;
  currency: string;
  payoutAccountId: string | null;
  platformFeePercent: number;
}

/**
 * Charges a recorded `pending` fee once on the provider with the reservation
 * key (`cancellation-fee-<id>`, `no-show-fee-<id>`), then marks the record
 * `captured` or `failed` (a refusal) and audits the outcome. Shared by the
 * first charge and the resume of a record whose charge never answered: the
 * same key makes the provider replay the first answer (P7). A resume does not
 * check the payout account again: the first call may have charged already.
 */
async function chargeRecordedFee(
  recordId: number,
  input: ReservationFeeInput,
  charge: PricedAmount,
  target: RecordedFeeTarget,
  ctx: PaymentContext,
  resumed = false,
): Promise<ReservationFeeResult> {
  const { provider, customerId, methodId, currency } = target;
  const taxRate = charge.taxRate;
  // O5, fail closed: a payout account that is not ready gets no charge, and
  // the charge is not moved to the platform either.
  const readiness =
    !resumed && input.siteId != null && target.payoutAccountId != null
      ? await sitePayoutReadiness(input.siteId, ctx)
      : 'none';
  if (readiness === 'not_ready') {
    await markChargeFailed(recordId, PAYOUT_NOT_READY_FAILURE, ctx);
    await auditFee(input, ctx, {
      kind: 'failed',
      reason: 'provider_error',
      paymentRecordId: recordId,
      detail: PAYOUT_NOT_READY_FAILURE,
    });
    ctx.logger.warn(
      { paymentRecordId: recordId, reservationId: input.reservationId, siteId: input.siteId },
      'Reservation fee not charged: the payout account of the site is not ready',
    );
    return { status: 'failed', paymentRecordId: recordId, reason: PAYOUT_NOT_READY_FAILURE };
  }

  let paymentId: string;
  try {
    const result = await provider.chargeSavedMethod({
      customerId,
      methodId,
      grossCents: charge.grossCents,
      currency,
      feeTaxRate: taxRate,
      platformFeePercent: target.platformFeePercent,
      payoutAccountId: target.payoutAccountId,
      description: DESCRIPTION[input.type],
      metadata: { reservationId: input.reservationId, type: `${input.type}_fee` },
      idempotencyKey: reservationFeeKey(input.type, input.reservationId),
    });
    paymentId = result.paymentId;
  } catch (err) {
    const reason = errorMessage(err, 'Unknown payment error');
    if (callErrorOutcome(err) === 'unknown') {
      ctx.logger.warn(
        { err, paymentRecordId: recordId, reservationId: input.reservationId },
        'Reservation fee outcome not known; asked again with the same key',
      );
      return {
        status: 'unconfirmed',
        paymentRecordId: recordId,
        reason,
        noAnswer: isNoAnswer(err),
      };
    }
    await markChargeFailed(recordId, reason, ctx);
    await auditFee(input, ctx, {
      kind: 'failed',
      reason: err instanceof PaymentDeclinedError ? 'declined' : 'provider_error',
      paymentRecordId: recordId,
      detail: reason,
    });
    return { status: 'failed', paymentRecordId: recordId, reason };
  }

  if (
    !(await markChargeCaptured(
      recordId,
      {
        provider: provider.id,
        paymentId,
        amountCents: charge.grossCents,
      },
      ctx,
    )) &&
    // The provider's webhook can record the charge first.
    (await findRecord(recordId))?.providerPaymentId !== paymentId
  ) {
    ctx.logger.error(
      { paymentRecordId: recordId, paymentId },
      'Reservation fee charged but its record had moved on; manual reconciliation required',
    );
  }
  await auditFee(input, ctx, {
    kind: 'charged',
    paymentRecordId: recordId,
    grossCents: charge.grossCents,
    currency,
  });
  return {
    status: 'charged',
    paymentRecordId: recordId,
    grossCents: charge.grossCents,
    netCents: charge.netCents,
    taxCents: charge.taxCents,
    taxRate,
    currency,
  };
}

/**
 * A reservation fee record whose charge has not answered for this long is asked
 * again by the settlement job (G11). A call and its repeats take little more
 * than a minute, so a running charge is left alone.
 */
export const RESERVATION_FEE_RESUME_AFTER_MINUTES = 10;
const RESERVATION_FEE_RESUME_LIMIT = 200;

export interface ReservationFeeResumeResult {
  /** Records asked again with their key. */
  resumed: number;
  /** Records the provider no longer answers and cannot look up: marked failed for an operator to check. */
  expired: number;
  /** Their record ids. */
  expiredIds: number[];
  /** Cancellation fees charged now: the caller stores them on the reservation. */
  cancellationFees: LateCancellationFee[];
  /** Records that could not be resumed (reservation missing, provider lookup failed). */
  errors: string[];
}

/** A cancellation fee whose charge was confirmed after the cancellation. */
export interface LateCancellationFee {
  reservationId: string;
  grossCents: number;
}

function noteLateFee(
  result: ReservationFeeResumeResult,
  type: ReservationFeeType,
  reservationId: string,
  grossCents: number,
): void {
  // The no-show fee state follows the payment record on its next settle run.
  if (type === 'reservation_cancellation') {
    result.cancellationFees.push({ reservationId, grossCents });
  }
}

/** The `ReservationFeeInput` of a recorded fee, rebuilt from the reservation's terms. */
async function feeInputOfRecord(
  reservationId: string,
  type: ReservationFeeType,
  driverId: string,
): Promise<ReservationFeeInput | null> {
  const [row] = await db
    .select({
      stationId: reservations.stationId,
      driverId: reservations.driverId,
      siteId: chargingStations.siteId,
      startsAt: reservations.startsAt,
      createdAt: reservations.createdAt,
      expiresAt: reservations.expiresAt,
      feeTaxBasis: reservations.feeTaxBasis,
      feeTaxRate: reservations.feeTaxRate,
      feePerMinute: reservations.feePerMinute,
      feeCancellationCents: reservations.feeCancellationCents,
    })
    .from(reservations)
    .innerJoin(chargingStations, eq(reservations.stationId, chargingStations.id))
    .where(eq(reservations.id, reservationId))
    .limit(1);
  if (row == null) return null;
  const terms = await resolveReservationFeeTerms(row);
  return {
    type,
    reservationId,
    driverId,
    siteId: row.siteId,
    fee:
      type === 'reservation_no_show'
        ? {
            pricePerMinute: terms.feePerMinute,
            minutes: reservationHoldingMinutes({
              startsAt: row.startsAt,
              createdAt: row.createdAt,
              expiresAt: row.expiresAt,
            }),
          }
        : { amountCents: terms.cancellationFeeCents },
    basis: terms.basis,
    taxRate: terms.taxRate,
  };
}

type FeeRecord = Pick<
  typeof paymentRecords.$inferSelect,
  | 'id'
  | 'chargeType'
  | 'reservationId'
  | 'driverId'
  | 'provider'
  | 'providerCustomerId'
  | 'providerPaymentMethodId'
  | 'currency'
  | 'metadata'
  | 'createdAt'
>;

/**
 * Looks a fee charge up that the provider no longer replays. Null when the
 * provider cannot be asked.
 */
export async function findFeeCharge(
  provider: PaymentProvider,
  record: Omit<FeeRecord, 'providerPaymentMethodId' | 'driverId'>,
): Promise<FoundCharge | null> {
  const grossCents = reservationFeeRequest(record.metadata)?.grossCents;
  if (provider.findCharge == null || record.providerCustomerId == null || grossCents == null) {
    return null;
  }
  return provider.findCharge({
    customerId: record.providerCustomerId,
    amountCents: grossCents,
    currency: record.currency,
    createdAfter: new Date(record.createdAt.getTime() - LOOKUP_MARGIN_MS),
    metadata: {
      reservationId: record.reservationId ?? '',
      type: `${record.chargeType}_fee`,
    },
  });
}

/** A fee past its key window: what the provider says, else failed with a reason that names the key. */
async function settleExpiredFee(
  record: FeeRecord,
  provider: PaymentProvider,
  key: string,
  result: ReservationFeeResumeResult,
  ctx: PaymentContext,
): Promise<void> {
  const reservationId = record.reservationId as string;
  const type = record.chargeType as ReservationFeeType;
  const amountCents = reservationFeeRequest(record.metadata)?.grossCents ?? 0;
  const found = await findFeeCharge(provider, record);
  if (found?.state === 'open') return;
  const input: ReservationFeeInput = {
    type,
    reservationId,
    driverId: record.driverId ?? '',
    siteId: null,
    fee: { amountCents: 0 },
    basis: 'net',
    taxRate: null,
  };
  if (found?.state === 'charged') {
    const { paymentId } = found;
    if (
      await markChargeCaptured(record.id, { provider: provider.id, paymentId, amountCents }, ctx)
    ) {
      noteLateFee(result, type, reservationId, amountCents);
      await auditFee(input, ctx, {
        kind: 'charged',
        paymentRecordId: record.id,
        grossCents: amountCents,
        currency: record.currency,
      });
      result.resumed++;
    }
    return;
  }
  const reason =
    found != null
      ? 'The payment provider did not charge the fee'
      : `No provider answer within ${String(keyKeptHours(record.provider))} hours; check the provider for a payment with the key ${key}`;
  // Nobody can answer for it any more: it stays open for an operator (`settleStoppedCall`).
  if (!(await markChargeFailed(record.id, reason, ctx, found == null ? key : null))) return;
  if (found == null) {
    result.expired++;
    result.expiredIds.push(record.id);
  }
  await auditFee(input, ctx, {
    kind: 'failed',
    reason: 'provider_error',
    paymentRecordId: record.id,
    detail: reason,
  });
  ctx.logger.warn(
    { paymentRecordId: record.id, reservationId, key },
    'Reservation fee without a provider answer past the key window; marked failed',
  );
}

/**
 * Asks reservation fees again that are `pending` without a provider payment
 * (G11): the process crashed after `recordPendingCharge`, or the provider did
 * not answer. While the provider keeps the key (`keyKeptHours`) the stored
 * request is sent again with it, so the provider replays a charge that went
 * through and makes one that did not. After that the charge is looked up; a
 * provider that cannot be asked leaves the record `failed` with a reason
 * naming the key, audited `fee_failed`. Fail-open per record: one that cannot be
 * resumed (its provider is not configured, its reservation is gone) goes to the
 * back, and operators are told after a day (payment-watch.ts).
 */
export async function resumeStaleReservationFees(
  ctx: PaymentContext,
  now: Date = new Date(),
  outages: Outages = new Outages(),
  /** The run of the caller is over: the rest waits for the next one. */
  isOver: () => boolean = () => false,
): Promise<ReservationFeeResumeResult> {
  const result: ReservationFeeResumeResult = {
    resumed: 0,
    expired: 0,
    expiredIds: [],
    cancellationFees: [],
    errors: [],
  };
  const staleBefore = new Date(now.getTime() - RESERVATION_FEE_RESUME_AFTER_MINUTES * 60_000);
  const records: FeeRecord[] = await db
    .select({
      id: paymentRecords.id,
      chargeType: paymentRecords.chargeType,
      reservationId: paymentRecords.reservationId,
      driverId: paymentRecords.driverId,
      provider: paymentRecords.provider,
      providerCustomerId: paymentRecords.providerCustomerId,
      providerPaymentMethodId: paymentRecords.providerPaymentMethodId,
      currency: paymentRecords.currency,
      metadata: paymentRecords.metadata,
      createdAt: paymentRecords.createdAt,
    })
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.status, 'pending'),
        isNull(paymentRecords.providerPaymentId),
        isNotNull(paymentRecords.reservationId),
        inArray(paymentRecords.chargeType, ['reservation_cancellation', 'reservation_no_show']),
        lt(paymentRecords.createdAt, staleBefore),
      ),
    )
    .orderBy(paymentRecords.updatedAt, paymentRecords.id)
    .limit(RESERVATION_FEE_RESUME_LIMIT);

  for (const record of records) {
    if (isOver()) break;
    if (outages.isDown(record.provider)) continue;
    // Behind the others, whatever this try brings.
    await touchRecord(record.id);
    const reservationId = record.reservationId as string;
    const type = record.chargeType as ReservationFeeType;
    const key = reservationFeeKey(type, reservationId);
    try {
      const provider = await pinnedProvider(ctx.registry, record.provider);
      const ageHours = (now.getTime() - record.createdAt.getTime()) / 3_600_000;
      if (ageHours >= keyKeptHours(record.provider)) {
        await settleExpiredFee(record, provider, key, result, ctx);
        outages.record(record.provider, true);
        continue;
      }
      const customerId = record.providerCustomerId;
      const methodId = record.providerPaymentMethodId;
      if (record.driverId == null || customerId == null || methodId == null) {
        result.errors.push(`Reservation fee record ${String(record.id)} misses its payment ids`);
        continue;
      }
      const input = await feeInputOfRecord(reservationId, type, record.driverId);
      if (input == null) {
        result.errors.push(
          `Reservation fee record ${String(record.id)}: reservation ${reservationId} not found`,
        );
        continue;
      }
      // The stored request keeps the parameters the key was first sent with:
      // a provider refuses a reused key with other parameters. A record from
      // before the request was stored is repriced on the reservation's terms.
      const stored = reservationFeeRequest(record.metadata);
      const priced = priceReservationFee(input);
      const site =
        stored == null && input.siteId != null ? await getSitePaymentConfig(input.siteId) : null;
      const charged = await chargeRecordedFee(
        record.id,
        input,
        stored != null ? { ...priced, grossCents: stored.grossCents } : priced,
        {
          provider,
          customerId,
          methodId,
          currency: record.currency,
          payoutAccountId:
            stored != null ? stored.payoutAccountId : (site?.payoutAccountId ?? null),
          platformFeePercent:
            stored != null ? stored.platformFeePercent : await getPlatformFeePercent(input.siteId),
        },
        ctx,
        true,
      );
      outages.record(record.provider, !(charged.status === 'unconfirmed' && charged.noAnswer));
      if (charged.status === 'unconfirmed') continue;
      if (charged.status === 'charged') {
        noteLateFee(result, type, reservationId, charged.grossCents);
      }
      result.resumed++;
    } catch (err) {
      if (isNoAnswer(err)) outages.record(record.provider, false);
      ctx.logger.warn(
        { err, paymentRecordId: record.id, reservationId },
        'Resuming a stale reservation fee failed',
      );
      result.errors.push(
        `Reservation fee record ${String(record.id)} not resumed: ${errorMessage(err, 'Unknown error')}`,
      );
    }
  }
  return result;
}
