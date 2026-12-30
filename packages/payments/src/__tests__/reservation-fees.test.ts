// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const methodRows: { value: unknown[] } = { value: [] };
  const chain: Record<string, unknown> = {};
  for (const method of ['from', 'where']) chain[method] = () => chain;
  chain['limit'] = () => Promise.resolve(methodRows.value);
  return {
    methodRows,
    db: { select: vi.fn(() => chain) },
    getCompanyCurrency: vi.fn(),
    getPlatformFeePercent: vi.fn(),
    getSitePaymentConfig: vi.fn(),
    recordPendingCharge: vi.fn(),
    findReservationCharge: vi.fn(),
    markChargeCaptured: vi.fn(),
    markChargeFailed: vi.fn(),
    findRecord: vi.fn(),
    sitePayoutReadiness: vi.fn(),
    writeReservationAudit: vi.fn(),
  };
});

vi.mock('@evtivity/database', () => ({
  db: m.db,
  driverPaymentMethods: { __table: 'driver_payment_methods' },
  getCompanyCurrency: m.getCompanyCurrency,
  getPlatformFeePercent: m.getPlatformFeePercent,
  writeReservationAudit: m.writeReservationAudit,
}));

vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ and: args }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
}));

vi.mock('../settings.js', () => ({ getSitePaymentConfig: m.getSitePaymentConfig }));
vi.mock('../payout-accounts.js', () => ({
  PAYOUT_NOT_READY_FAILURE: 'Payout account not ready',
  sitePayoutReadiness: m.sitePayoutReadiness,
}));

vi.mock('../payment-records.js', () => ({
  recordPendingCharge: m.recordPendingCharge,
  findReservationCharge: m.findReservationCharge,
  markChargeCaptured: m.markChargeCaptured,
  markChargeFailed: m.markChargeFailed,
  findRecord: m.findRecord,
}));

import {
  chargeReservationFee,
  reservationFeeBlocker,
  reservationFeeStatus,
} from '../reservation-fees.js';
import type { ReservationFeeInput } from '../reservation-fees.js';
import {
  PaymentDeclinedError,
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
  PaymentValidationError,
} from '../errors.js';
import type { PaymentContext } from '../context.js';
import type { PaymentProviderRegistry } from '../registry.js';

const provider = { id: 'stripe', chargeSavedMethod: vi.fn() };
const registry = { getPaymentProvider: vi.fn() };
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx: PaymentContext = {
  registry: registry as unknown as PaymentProviderRegistry,
  logger,
};

const baseInput: ReservationFeeInput = {
  type: 'reservation_cancellation',
  reservationId: 'rsv_1',
  driverId: 'drv_1',
  siteId: 'site_1',
  fee: { amountCents: 500 },
  basis: 'net',
  taxRate: '0.19',
};

beforeEach(() => {
  m.methodRows.value = [{ provider: 'stripe', customerId: 'cus_1', methodId: 'pm_1' }];
  m.getCompanyCurrency.mockResolvedValue('USD');
  m.getPlatformFeePercent.mockResolvedValue(10);
  m.getSitePaymentConfig.mockResolvedValue({
    configId: 3,
    payoutAccountId: 'acct_site',
    preAuthAmountCents: 5000,
  });
  m.sitePayoutReadiness.mockResolvedValue('ready');
  m.recordPendingCharge.mockResolvedValue(7);
  m.findReservationCharge.mockResolvedValue(7);
  m.markChargeCaptured.mockResolvedValue(true);
  m.markChargeFailed.mockResolvedValue(true);
  provider.chargeSavedMethod.mockResolvedValue({
    paymentId: 'pi_fee',
    amountCents: 595,
    applicationFeeCents: 50,
  });
  registry.getPaymentProvider.mockResolvedValue(provider);
});

describe('reservationFeeBlocker', () => {
  const target = { driverId: 'drv_1', siteId: 'site_1' };

  it('names what the charge would stop at, in its order', async () => {
    await expect(reservationFeeBlocker(target, ctx)).resolves.toBeNull();
    m.sitePayoutReadiness.mockResolvedValue('not_ready');
    await expect(reservationFeeBlocker(target, ctx)).resolves.toBe('payout_not_ready');
    registry.getPaymentProvider.mockRejectedValue(
      new PaymentProviderNotConfiguredError('stripe', 'no key'),
    );
    await expect(reservationFeeBlocker(target, ctx)).resolves.toBe('payments_not_configured');
    m.methodRows.value = [];
    await expect(reservationFeeBlocker(target, ctx)).resolves.toBe('no_payment_method');
  });
});

describe('reservationFeeStatus', () => {
  it('is null only without a record', async () => {
    m.findRecord.mockResolvedValue({ status: 'pending' });
    await expect(reservationFeeStatus('rsv_1', 'reservation_cancellation')).resolves.toBe(
      'pending',
    );
    m.findReservationCharge.mockResolvedValue(null);
    await expect(reservationFeeStatus('rsv_1', 'reservation_cancellation')).resolves.toBeNull();
  });
});

describe('chargeReservationFee', () => {
  it('charges the currency that was agreed, not the one of the company now', async () => {
    await chargeReservationFee({ ...baseInput, currency: 'EUR' }, ctx);
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ currency: 'EUR' }),
    );
  });

  it('records a failed fee without charging when the payout account is not ready', async () => {
    m.sitePayoutReadiness.mockResolvedValue('not_ready');

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'failed',
      paymentRecordId: 7,
      reason: 'Payout account not ready',
    });
    expect(m.sitePayoutReadiness).toHaveBeenCalledWith('site_1', ctx);
    expect(m.markChargeFailed).toHaveBeenCalledWith(7, 'Payout account not ready', ctx);
    expect(provider.chargeSavedMethod).not.toHaveBeenCalled();
  });

  it('charges the platform without checking readiness when the site has no payout account', async () => {
    m.getSitePaymentConfig.mockResolvedValue({
      configId: 3,
      payoutAccountId: null,
      preAuthAmountCents: 5000,
    });

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toMatchObject({
      status: 'charged',
    });
    expect(m.sitePayoutReadiness).not.toHaveBeenCalled();
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ payoutAccountId: null }),
    );
  });

  it('skips without an amount', async () => {
    await expect(
      chargeReservationFee({ ...baseInput, fee: { amountCents: 0 } }, ctx),
    ).resolves.toEqual({
      status: 'skipped',
      reason: 'no_amount',
    });
    expect(m.db.select).not.toHaveBeenCalled();
    expect(m.recordPendingCharge).not.toHaveBeenCalled();
  });

  it('skips when the driver has no default payment method', async () => {
    m.methodRows.value = [];

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'skipped',
      reason: 'no_payment_method',
    });
    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
    expect(m.recordPendingCharge).not.toHaveBeenCalled();
  });

  it('skips when the provider of the saved card is not configured', async () => {
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'skipped',
      reason: 'payments_not_configured',
    });
    expect(m.recordPendingCharge).not.toHaveBeenCalled();
  });

  it('rethrows an unexpected provider lookup error', async () => {
    registry.getPaymentProvider.mockRejectedValue(new Error('settings unreadable'));

    await expect(chargeReservationFee(baseInput, ctx)).rejects.toThrow('settings unreadable');
  });

  it('taxes the net fee at the given rate and records it before charging', async () => {
    const result = await chargeReservationFee(baseInput, ctx);

    expect(registry.getPaymentProvider).toHaveBeenCalledWith('stripe');
    expect(m.getSitePaymentConfig).toHaveBeenCalledWith('site_1');
    expect(m.recordPendingCharge).toHaveBeenCalledWith(
      {
        chargeType: 'reservation_cancellation',
        reservationId: 'rsv_1',
        driverId: 'drv_1',
        sitePaymentConfigId: 3,
        provider: 'stripe',
        customerId: 'cus_1',
        methodId: 'pm_1',
        currency: 'USD',
        taxRate: 0.19,
        feeRequest: { grossCents: 595, platformFeePercent: 10, payoutAccountId: 'acct_site' },
      },
      ctx,
    );
    expect(m.recordPendingCharge.mock.invocationCallOrder[0]).toBeLessThan(
      provider.chargeSavedMethod.mock.invocationCallOrder[0] ?? 0,
    );
    expect(m.getPlatformFeePercent).toHaveBeenCalledWith('site_1');
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith({
      customerId: 'cus_1',
      methodId: 'pm_1',
      grossCents: 595,
      currency: 'USD',
      feeTaxRate: 0.19,
      platformFeePercent: 10,
      payoutAccountId: 'acct_site',
      description: 'Reservation cancellation fee',
      metadata: { reservationId: 'rsv_1', type: 'reservation_cancellation_fee' },
      idempotencyKey: 'cancellation-fee-rsv_1',
    });
    expect(m.markChargeCaptured).toHaveBeenCalledWith(
      7,
      {
        provider: 'stripe',
        paymentId: 'pi_fee',
        amountCents: 595,
      },
      ctx,
    );
    expect(result).toEqual({
      status: 'charged',
      paymentRecordId: 7,
      grossCents: 595,
      netCents: 500,
      taxCents: 95,
      taxRate: 0.19,
      currency: 'USD',
    });
  });

  it('keeps the no-show idempotency key', async () => {
    await chargeReservationFee(
      { ...baseInput, type: 'reservation_no_show', reservationId: 'rsv_9' },
      ctx,
    );

    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Reservation no-show fee',
        idempotencyKey: 'no-show-fee-rsv_9',
        metadata: { reservationId: 'rsv_9', type: 'reservation_no_show_fee' },
      }),
    );
  });

  it('charges the amount untaxed without a tax rate', async () => {
    const result = await chargeReservationFee({ ...baseInput, taxRate: null }, ctx);

    expect(result).toMatchObject({ status: 'charged', grossCents: 500, taxCents: 0, taxRate: 0 });
  });

  it('TC-T3-22 cancellation fee on the net basis: 300 at 19 % charges 357', async () => {
    const result = await chargeReservationFee(
      { ...baseInput, fee: { amountCents: 300 }, basis: 'net', taxRate: '0.19' },
      ctx,
    );

    expect(result).toMatchObject({
      status: 'charged',
      netCents: 300,
      taxCents: 57,
      grossCents: 357,
    });
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ grossCents: 357, feeTaxRate: 0.19 }),
    );
    expect(m.markChargeCaptured).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ amountCents: 357 }),
      ctx,
    );
  });

  it('TC-T3-23 cancellation fee on the gross basis: 300 at 19 % charges 300, tax included once', async () => {
    const result = await chargeReservationFee(
      { ...baseInput, fee: { amountCents: 300 }, basis: 'gross', taxRate: '0.19' },
      ctx,
    );

    expect(result).toMatchObject({
      status: 'charged',
      netCents: 252,
      taxCents: 48,
      grossCents: 300,
    });
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ grossCents: 300 }),
    );
  });

  it('TC-T3-20 no-show fee on the net basis: 30 minutes at 0.10 and 19 % charges 357', async () => {
    const result = await chargeReservationFee(
      {
        ...baseInput,
        type: 'reservation_no_show',
        fee: { pricePerMinute: '0.10', minutes: 30 },
        basis: 'net',
        taxRate: '0.19',
      },
      ctx,
    );

    expect(result).toMatchObject({
      status: 'charged',
      netCents: 300,
      taxCents: 57,
      grossCents: 357,
    });
  });

  it('TC-T3-21 no-show fee on the gross basis: 30 minutes at 0.10 and 19 % charges 300', async () => {
    const result = await chargeReservationFee(
      {
        ...baseInput,
        type: 'reservation_no_show',
        fee: { pricePerMinute: '0.10', minutes: 30 },
        basis: 'gross',
        taxRate: '0.19',
      },
      ctx,
    );

    expect(result).toMatchObject({
      status: 'charged',
      netCents: 252,
      taxCents: 48,
      grossCents: 300,
    });
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ grossCents: 300 }),
    );
  });

  it('skips a no-show fee without a holding price', async () => {
    await expect(
      chargeReservationFee(
        { ...baseInput, type: 'reservation_no_show', fee: { pricePerMinute: null, minutes: 30 } },
        ctx,
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'no_amount' });
    expect(m.recordPendingCharge).not.toHaveBeenCalled();
  });

  it('charges without a site config or payout account for a reservation without a site', async () => {
    await chargeReservationFee({ ...baseInput, siteId: null }, ctx);

    expect(m.getSitePaymentConfig).not.toHaveBeenCalled();
    expect(m.recordPendingCharge).toHaveBeenCalledWith(
      expect.objectContaining({ sitePaymentConfigId: null }),
      ctx,
    );
    expect(provider.chargeSavedMethod).toHaveBeenCalledWith(
      expect.objectContaining({ payoutAccountId: null }),
    );
    expect(m.getPlatformFeePercent).toHaveBeenCalledWith(null);
  });

  it('charges nothing a second time for the same reservation and fee type', async () => {
    m.recordPendingCharge.mockResolvedValue(null);

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'duplicate',
      paymentRecordId: 7,
    });
    expect(m.findReservationCharge).toHaveBeenCalledWith('rsv_1', 'reservation_cancellation');
    expect(provider.chargeSavedMethod).not.toHaveBeenCalled();
  });

  it('reports record 0 on a duplicate whose record cannot be found', async () => {
    m.recordPendingCharge.mockResolvedValue(null);
    m.findReservationCharge.mockResolvedValue(null);

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'duplicate',
      paymentRecordId: 0,
    });
  });

  it('marks the record failed when the charge is declined', async () => {
    provider.chargeSavedMethod.mockRejectedValue(
      new PaymentDeclinedError('Your card was declined.'),
    );

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'failed',
      paymentRecordId: 7,
      reason: 'Your card was declined.',
    });
    expect(m.markChargeFailed).toHaveBeenCalledWith(7, 'Your card was declined.', ctx);
    expect(m.markChargeCaptured).not.toHaveBeenCalled();
  });

  it.each([
    ['a timeout', new PaymentProviderUnavailableError('timeout'), 'timeout'],
    ['anything that is no refusal', 'weird', 'Unknown payment error'],
  ])('keeps the fee pending after %s', async (_name, err, reason) => {
    provider.chargeSavedMethod.mockRejectedValue(err);

    await expect(chargeReservationFee(baseInput, ctx)).resolves.toEqual({
      status: 'unconfirmed',
      paymentRecordId: 7,
      reason,
      noAnswer: err instanceof PaymentProviderUnavailableError,
    });
    expect(m.markChargeFailed).not.toHaveBeenCalled();
    expect(m.writeReservationAudit).not.toHaveBeenCalled();
  });

  it('charges a simulated card through the simulated provider', async () => {
    m.methodRows.value = [{ provider: 'simulated', customerId: 'cus_sim_1', methodId: 'pm_sim_1' }];

    const result = await chargeReservationFee(baseInput, ctx);

    expect(registry.getPaymentProvider).toHaveBeenCalledWith('simulated');
    expect(result).toMatchObject({ status: 'charged', grossCents: 595 });
  });

  it('says nothing when the webhook recorded the charge first', async () => {
    m.markChargeCaptured.mockResolvedValue(false);
    m.findRecord.mockResolvedValue({ providerPaymentId: 'pi_fee' });
    expect(await chargeReservationFee(baseInput, ctx)).toMatchObject({ status: 'charged' });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs when the charged record had already moved on', async () => {
    m.markChargeCaptured.mockResolvedValue(false);
    m.findRecord.mockResolvedValue({ providerPaymentId: 'pi_other' });

    const result = await chargeReservationFee(baseInput, ctx);

    expect(result).toMatchObject({ status: 'charged', paymentRecordId: 7 });
    expect(logger.error).toHaveBeenCalledWith(
      { paymentRecordId: 7, paymentId: 'pi_fee' },
      'Reservation fee charged but its record had moved on; manual reconciliation required',
    );
  });
});

describe('TC-RES-22: reservation fee audit rows', () => {
  function auditCall(): Record<string, unknown> {
    return (m.writeReservationAudit.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;
  }

  it('audits fee_charged with the amount after a capture', async () => {
    await chargeReservationFee({ ...baseInput, type: 'reservation_no_show' }, ctx);
    expect(m.writeReservationAudit).toHaveBeenCalledTimes(1);
    expect(auditCall()).toMatchObject({
      reservationId: 'rsv_1',
      action: 'fee_charged',
      actor: 'system',
    });
    expect(String(auditCall()['notes'])).toContain('no-show fee 5.95 USD');
  });

  it('audits fee_failed declined for a declined card', async () => {
    provider.chargeSavedMethod.mockRejectedValue(new PaymentDeclinedError('card declined'));
    await chargeReservationFee(baseInput, ctx);
    expect(auditCall()).toMatchObject({
      reservationId: 'rsv_1',
      action: 'fee_failed',
      reason: 'declined',
    });
  });

  it('audits fee_failed provider_error when the provider refuses the request', async () => {
    provider.chargeSavedMethod.mockRejectedValue(new PaymentValidationError('bad request'));
    await chargeReservationFee(baseInput, ctx);
    expect(auditCall()).toMatchObject({ action: 'fee_failed', reason: 'provider_error' });
  });

  it('audits fee_failed no_payment_method without a default card', async () => {
    m.methodRows.value = [];
    await chargeReservationFee(baseInput, ctx);
    expect(auditCall()).toMatchObject({ action: 'fee_failed', reason: 'no_payment_method' });
  });

  it('audits fee_failed provider_error for a payout account that is not ready', async () => {
    m.sitePayoutReadiness.mockResolvedValue('not_ready');
    await chargeReservationFee(baseInput, ctx);
    expect(auditCall()).toMatchObject({ action: 'fee_failed', reason: 'provider_error' });
  });

  it('audits nothing for a retry of a recorded fee or a fee without an amount', async () => {
    m.recordPendingCharge.mockResolvedValue(null);
    await chargeReservationFee(baseInput, ctx);
    await chargeReservationFee({ ...baseInput, fee: { amountCents: 0 } }, ctx);
    expect(m.writeReservationAudit).not.toHaveBeenCalled();
  });
});
