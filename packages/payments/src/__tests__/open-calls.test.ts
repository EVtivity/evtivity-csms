// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

const h = vi.hoisted(() => {
  const names = [
    'openPaymentCall',
    'findRecord',
    'markCaptured',
    'markCancelled',
    'markHoldFailed',
    'markTopUpCharged',
    'markTopUpDeclined',
    'recordLateTopUp',
    'dropOpenCall',
    'stopOpenCall',
    'claimOpenCall',
  ] as const;
  return Object.fromEntries(names.map((name) => [name, vi.fn()])) as Record<
    (typeof names)[number],
    Mock<(...args: never[]) => unknown>
  >;
});
vi.mock('../payment-records.js', () => ({ ...h, topUpTries: () => 0 }));

import { paymentFailure } from '@evtivity/lib/payment-failure';
import type { PaymentContext } from '../context.js';
import {
  PaymentDeclinedError,
  PaymentMethodOwnershipError,
  PaymentProviderNotConfiguredError,
  PaymentProviderPermissionError,
  PaymentProviderUnavailableError,
  PaymentValidationError,
} from '../errors.js';
import { keyKeptHours } from '../idempotency-keys.js';
import {
  cancelCall,
  captureCall,
  driveOpenCall,
  resumeOpenCall,
  topUpCall,
  topUpDeclinedReason,
} from '../open-calls.js';
import type { PaymentRecord } from '../payment-records.js';
import { callErrorOutcome } from '../provider-failure.js';
import { AdyenApiError } from '../providers/adyen/client.js';
import { wireRecordState } from './helpers/record-state.js';

const provider = {
  id: 'stripe',
  capabilities: { stateLookup: true },
  capture: vi.fn(),
  cancelHold: vi.fn(),
  chargeShortfall: vi.fn(),
  getPaymentState: vi.fn(),
  findCharge: vi.fn() as Mock | undefined,
};
const getPaymentProvider = vi.fn();
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx = { registry: { getPaymentProvider }, logger } as unknown as PaymentContext;

const HOLD = {
  id: 7,
  sessionId: 's1',
  driverId: 'd1',
  provider: 'stripe',
  providerPaymentId: 'pi_1',
  providerCustomerId: 'cus_1',
  providerPaymentMethodId: 'pm_1',
  currency: 'EUR',
  status: 'pre_authorized',
  capturedAmountCents: null,
  refundedAmountCents: 0,
  metadata: null,
} as unknown as PaymentRecord;
const split = { feeTax: 0.19, platformFeePercent: 5 };

const topUp = topUpCall(HOLD, {
  ...split,
  capturedCents: 5000,
  finalCostCents: 7000,
  askedBy: 'settlement',
});
const capture = captureCall(HOLD, {
  ...split,
  amountCents: 5000,
  merchantReference: 'sess_s1',
  authorizedCents: null,
  failureReason: null,
  onRefusal: 'fail',
  next: topUp,
});
const cancel = cancelCall(HOLD, {
  merchantReference: 'sess_s1',
  failureReason: null,
  onRefusal: 'fail',
});

async function opened(call: PaymentRecord['openCall'], over: Partial<PaymentRecord> = {}) {
  return (await h.openPaymentCall(...([{ ...HOLD, ...over }, call] as never[]))) as PaymentRecord;
}

const state = (local: string, capturedCents: number | null = null) => ({
  providerStatus: local,
  acceptableLocalStatuses: new Set([local]),
  capturedCents,
});
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000);

beforeEach(() => {
  wireRecordState(h);
  getPaymentProvider.mockResolvedValue(provider);
  provider.capture.mockResolvedValue({ state: 'succeeded' });
  provider.cancelHold.mockResolvedValue({ state: 'succeeded' });
  provider.chargeShortfall.mockResolvedValue({ paymentId: 'pi_top', amountCents: 2000 });
  provider.getPaymentState.mockResolvedValue(state('pre_authorized'));
  provider.findCharge = vi.fn().mockResolvedValue({ state: 'none' });
});

describe('callErrorOutcome: a decline is only what the provider said', () => {
  it.each<[string, unknown]>([
    ['a refused card', new PaymentDeclinedError('no')],
    ['a request the provider never accepts', new PaymentValidationError('no')],
    ['a payment method of another customer', new PaymentMethodOwnershipError()],
    ['an Adyen 422', new AdyenApiError(422, {})],
    [
      'a Stripe invalid request',
      Object.assign(new Error('x'), { type: 'StripeInvalidRequestError' }),
    ],
  ])('%s is declined', (_name, err) => {
    expect(callErrorOutcome(err)).toBe('declined');
  });

  it.each<[string, unknown]>([
    ['no answer', new PaymentProviderUnavailableError('timeout')],
    [
      'a key another request uses',
      Object.assign(new Error('x'), { type: 'StripeIdempotencyError' }),
    ],
    ['a wrong Stripe key', Object.assign(new Error('x'), { type: 'StripeAuthenticationError' })],
    [
      'a Stripe key without the permission',
      Object.assign(new Error('x'), { type: 'StripePermissionError' }),
    ],
    ['a missing permission', new PaymentProviderPermissionError('stripe', 'refunds')],
    ['an Adyen 401', new AdyenApiError(401, {})],
    ['an Adyen 403', new AdyenApiError(403, {})],
    ['a database error', new Error('ECONNRESET')],
    ['anything else', 'weird'],
  ])('%s is unknown', (_name, err) => {
    expect(callErrorOutcome(err)).toBe('unknown');
  });
});

describe('driveOpenCall', () => {
  it('captures, records it, then charges the top-up', async () => {
    provider.chargeShortfall.mockImplementation(() => {
      expect(h.markCaptured).toHaveBeenCalledOnce();
      return Promise.resolve({ paymentId: 'pi_top', amountCents: 2000 });
    });
    const outcome = await driveOpenCall(await opened(capture), ctx);
    expect(provider.chargeShortfall).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({
      state: 'done',
      record: { capturedAmountCents: 7000, openCall: null },
    });
  });

  it('looks a hold up before it asks again, and records what the provider says', async () => {
    provider.getPaymentState.mockResolvedValue(state('captured', 5000));
    expect(await driveOpenCall(await opened(capture), ctx, { again: true })).toMatchObject({
      state: 'done',
    });
    expect(provider.capture).not.toHaveBeenCalled();
  });

  it('fails a capture whose hold ended, and finishes a release whose hold ended', async () => {
    provider.getPaymentState.mockResolvedValue(state('cancelled'));
    expect(await driveOpenCall(await opened(capture), ctx, { again: true })).toMatchObject({
      state: 'declined',
      record: { status: 'failed' },
    });
    expect(await driveOpenCall(await opened(cancel), ctx, { again: true })).toMatchObject({
      state: 'done',
      record: { status: 'cancelled' },
    });
    expect(provider.capture).not.toHaveBeenCalled();
    expect(provider.cancelHold).not.toHaveBeenCalled();
  });

  it('records the capture when a release finds the hold captured', async () => {
    provider.cancelHold.mockRejectedValue(new PaymentDeclinedError('already captured'));
    provider.getPaymentState.mockResolvedValue(state('captured', 4000));
    expect(await driveOpenCall(await opened(cancel), ctx)).toMatchObject({
      state: 'done',
      record: { status: 'captured', capturedAmountCents: 4000 },
    });
  });

  it('keeps a call open while the provider is not configured or cannot be looked up', async () => {
    getPaymentProvider.mockRejectedValueOnce(new PaymentProviderNotConfiguredError('stripe'));
    expect(await driveOpenCall(await opened(capture), ctx)).toMatchObject({
      state: 'unknown',
      noAnswer: false,
    });
    provider.getPaymentState.mockRejectedValue(new PaymentProviderUnavailableError('timeout'));
    expect(await driveOpenCall(await opened(capture), ctx, { again: true })).toMatchObject({
      state: 'unknown',
      reason: 'timeout',
    });
    expect(provider.capture).not.toHaveBeenCalled();
    expect(h.stopOpenCall).not.toHaveBeenCalled();
  });

  const captured = { status: 'captured', capturedAmountCents: 5000 } as const;

  it('never sends a top-up as a new charge once its key is gone', async () => {
    const now = later(keyKeptHours('stripe') + 1);
    const again = { again: true, now };
    // The provider has no such charge: the daily retry may ask with a new key.
    expect(await driveOpenCall(await opened(topUp, captured), ctx, again)).toMatchObject({
      state: 'declined',
      reason: 'the payment provider has no such charge',
    });
    // It cannot say yet.
    provider.findCharge?.mockResolvedValue({ state: 'open' });
    expect(await driveOpenCall(await opened(topUp, captured), ctx, again)).toMatchObject({
      state: 'unknown',
      noAnswer: false,
    });
    // It cannot be asked at all.
    provider.findCharge = undefined;
    expect(await driveOpenCall(await opened(topUp, captured), ctx, again)).toMatchObject({
      state: 'unknown',
    });
    expect(h.stopOpenCall).toHaveBeenCalledExactlyOnceWith(7, 'topup_pi_1', {
      missing: false,
    });
    expect(provider.chargeShortfall).not.toHaveBeenCalled();
  });

  it('stops a capture nobody can answer any more', async () => {
    getPaymentProvider.mockResolvedValue({ ...provider, capabilities: { stateLookup: false } });
    const record = await opened(capture, { provider: 'adyen' });
    await driveOpenCall(record, ctx, { again: true, now: later(100) });
    expect(provider.capture).toHaveBeenCalledOnce();
    provider.capture.mockClear();
    const late = await opened(capture, { provider: 'adyen' });
    await driveOpenCall(late, ctx, { again: true, now: later(keyKeptHours('adyen') + 1) });
    expect(provider.capture).not.toHaveBeenCalled();
    expect(h.stopOpenCall).toHaveBeenCalledOnce();
  });

  it('records a top-up an operator closed as not taken while the provider was asked', async () => {
    h.markTopUpCharged.mockResolvedValue(null);
    const late = { ...HOLD, ...captured, openCall: null };
    h.recordLateTopUp.mockResolvedValue({
      ...late,
      metadata: { topUps: [{ paymentId: 'pi_top', amountCents: 2000, refundedCents: 0 }] },
    });
    await driveOpenCall(await opened(topUp, captured), ctx);
    expect(h.recordLateTopUp).toHaveBeenCalledWith(
      HOLD.id,
      topUp.key,
      { paymentId: 'pi_top', amountCents: 2000 },
      ctx,
    );
    expect(logger.error).not.toHaveBeenCalled();
    h.recordLateTopUp.mockResolvedValue(null);
  });

  it('logs a top-up it cannot record, unless the webhook did', async () => {
    h.markTopUpCharged.mockResolvedValue(null);
    await driveOpenCall(await opened(topUp, captured), ctx);
    expect(logger.error).toHaveBeenCalledOnce();
    logger.error.mockClear();
    const listed = { ...HOLD, ...captured, openCall: null };
    h.findRecord.mockResolvedValue({
      ...listed,
      metadata: { topUps: [{ paymentId: 'pi_top', amountCents: 2000, refundedCents: 0 }] },
    });
    await driveOpenCall(await opened(topUp, captured), ctx);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe('the reason a refused rest leaves', () => {
  it.each(['settlement', 'operator', 'daily_retry'] as const)(
    'is read back as what the provider said (%s)',
    (askedBy) => {
      const call = { ...topUp, request: { ...topUp.request, askedBy } };
      const words = 'Your card was declined.';
      expect(paymentFailure(topUpDeclinedReason(call, words))).toEqual({ kind: 'declined', words });
    },
  );
});

describe('resumeOpenCall', () => {
  const triedBefore = new Date();

  it('does nothing without a call to drive, or while its owner works on it', async () => {
    expect(await resumeOpenCall({ ...HOLD, openCall: null }, ctx, { triedBefore })).toBeNull();
    const check = { ...capture, operation: 'check' } as never;
    expect(await resumeOpenCall({ ...HOLD, openCall: check }, ctx, { triedBefore })).toBeNull();
    h.claimOpenCall.mockResolvedValue(null);
    expect(await resumeOpenCall(await opened(capture), ctx, { triedBefore })).toBeNull();
    expect(provider.capture).not.toHaveBeenCalled();
  });
});

describe('only the outcome model touches an open call', () => {
  // The state is written by payment-records.ts and decided in open-calls.ts;
  // refunds.ts and payment-settlement.ts drive the refund and the lookup.
  const ALLOWED: Record<string, string[]> = {
    'provider.capture(': ['open-calls.ts', 'terminal-payments.ts'],
    'provider.chargeShortfall(': ['open-calls.ts'],
    'source.refund(': ['refunds.ts'],
    'provider.refund(': ['terminal-payments.ts'],
    'openCall: ': [
      'open-calls.ts',
      'payment-records.ts',
      'refund-list.ts',
      'refunds.ts',
      'session-settler.ts',
      // What an operator found at a provider that cannot be asked any more.
      'stopped-calls.ts',
    ],
  };

  it.each(Object.entries(ALLOWED))('%s', (code, allowed) => {
    const dir = join(import.meta.dirname, '..');
    const users = readdirSync(dir)
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => readFileSync(join(dir, file), 'utf8').includes(code));
    expect(users.filter((file) => !allowed.includes(file))).toEqual([]);
  });
});
