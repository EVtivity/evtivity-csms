// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { OpenPaymentCall } from '@evtivity/database';
import {
  NO_PAYMENT_ACTIONS,
  paymentActions,
  type PaymentActionFacts,
} from '../payment-attention.js';

const HOLD: PaymentActionFacts = {
  reason: 'hold_after_session',
  status: 'pre_authorized',
  chargeType: 'session',
  metadata: null,
  provider: 'stripe',
  providerPaymentId: 'pi_1',
  openCall: null,
  failureReason: null,
  preAuthAmountCents: 5000,
  capturedAmountCents: null,
  finalCostCents: 3000,
  onInvoice: false,
  completed: true,
};
const CAPTURED: PaymentActionFacts = {
  ...HOLD,
  reason: 'rest_refused',
  status: 'captured',
  capturedAmountCents: 5000,
  finalCostCents: 7000,
};

function open(operation: string, more: Record<string, unknown> = {}): OpenPaymentCall {
  return {
    operation,
    key: 'k',
    requestedAt: '2026-01-01T00:00:00.000Z',
    triedAt: '2026-01-01T00:00:00.000Z',
    request: { amountCents: 2500 },
    ...more,
  } as unknown as OpenPaymentCall;
}
const stopped = { stoppedAt: '2026-01-02T00:00:00.000Z' };

describe('paymentActions of an open hold', () => {
  it('captures the cost, at most the hold, or releases the hold', () => {
    expect(paymentActions(HOLD)).toEqual({
      ...NO_PAYMENT_ACTIONS,
      captureCents: 3000,
      releaseCents: 5000,
    });
    expect(paymentActions({ ...HOLD, finalCostCents: 7000 }).captureCents).toBe(5000);
  });

  it.each([
    ['the session is on an invoice', { onInvoice: true }],
    ['the session costs nothing', { finalCostCents: 0 }],
    ['the cost is not known', { finalCostCents: null }],
    ['the session was given up on', { completed: false }],
  ])('only releases it when %s', (_, facts) => {
    expect(paymentActions({ ...HOLD, ...facts })).toEqual({
      ...NO_PAYMENT_ACTIONS,
      releaseCents: 5000,
    });
  });

  it.each([
    ['nothing needs an operator', { reason: null }],
    ['a payment terminal or a prepaid balance paid', { provider: null }],
    ['the provider gave no payment ID', { providerPaymentId: null }],
    ['the provider still confirms a request', { reason: 'not_confirmed' as const }],
  ])('offers nothing when %s', (_, facts) => {
    expect(paymentActions({ ...HOLD, ...facts })).toEqual(NO_PAYMENT_ACTIONS);
  });

  it('asks only the open request again while the provider can still answer it', () => {
    const noAnswer = { ...HOLD, reason: 'no_answer' as const };
    expect(paymentActions({ ...noAnswer, openCall: open('capture') })).toEqual({
      ...NO_PAYMENT_ACTIONS,
      captureCents: 2500,
    });
    expect(paymentActions({ ...noAnswer, openCall: open('cancel') })).toEqual({
      ...NO_PAYMENT_ACTIONS,
      releaseCents: 5000,
    });
    expect(paymentActions({ ...noAnswer, openCall: open('check') })).toEqual(NO_PAYMENT_ACTIONS);
  });

  it('offers both again once nobody can answer it any more', () => {
    expect(
      paymentActions({ ...HOLD, reason: 'no_answer', openCall: open('capture', stopped) }),
    ).toEqual({ ...NO_PAYMENT_ACTIONS, captureCents: 3000, releaseCents: 5000 });
  });
});

describe('a request nobody can answer any more, at a provider that cannot be looked up', () => {
  const adyen = { ...HOLD, provider: 'adyen', reason: 'no_answer' as const };
  const settles = (settleCents: number) => ({
    ...NO_PAYMENT_ACTIONS,
    settleCents,
    settleRequestedAt: '2026-01-01T00:00:00.000Z',
  });

  it('asks the operator only whether it was taken, also on an invoice', () => {
    const topUp = open('top_up', {
      ...stopped,
      request: { capturedCents: 5000, finalCostCents: 7000 },
    });
    for (const onInvoice of [false, true]) {
      expect(paymentActions({ ...adyen, onInvoice, openCall: open('capture', stopped) })).toEqual(
        settles(2500),
      );
      expect(
        paymentActions({ ...adyen, ...{ status: 'captured' }, onInvoice, openCall: topUp }),
      ).toEqual(settles(2000));
    }
  });

  it('asks for a payment of an earlier release what may have been taken', () => {
    const check = { ...adyen, openCall: open('check', stopped) };
    expect(paymentActions({ ...check, status: 'failed', finalCostCents: 7000 })).toEqual(
      settles(5000),
    );
    expect(
      paymentActions({
        ...check,
        status: 'captured',
        capturedAmountCents: 5000,
        finalCostCents: 7000,
      }),
    ).toEqual(settles(2000));
  });

  it('asks at Stripe only for a payment that is not in the account of today', () => {
    const stripe = { ...adyen, provider: 'stripe' };
    const of = (extra: Record<string, unknown>) =>
      paymentActions({ ...stripe, openCall: open('capture', { ...stopped, ...extra }) });
    expect(of({ missing: true })).toEqual(settles(2500));
    expect(of({}).settleCents).toBeNull();
  });

  it('never while the provider is still asked, nor for a release or a refund', () => {
    expect(paymentActions({ ...adyen, openCall: open('capture') }).settleCents).toBeNull();
    for (const operation of ['cancel', 'refund']) {
      expect(paymentActions({ ...adyen, openCall: open(operation, stopped) }).settleCents).toBe(
        null,
      );
    }
  });
});

describe('paymentActions beside an invoice', () => {
  it('charges nothing: neither the rest nor a hold asked for before', () => {
    const invoiced = { onInvoice: true, reason: 'no_answer' as const };
    expect(paymentActions({ ...CAPTURED, ...invoiced, openCall: open('top_up') })).toEqual(
      NO_PAYMENT_ACTIONS,
    );
    expect(paymentActions({ ...CAPTURED, ...invoiced, openCall: open('top_up', stopped) })).toEqual(
      NO_PAYMENT_ACTIONS,
    );
    expect(paymentActions({ ...HOLD, ...invoiced, openCall: open('capture') })).toEqual(
      NO_PAYMENT_ACTIONS,
    );
  });
});

describe('paymentActions of a captured payment', () => {
  it('charges the rest again after a refusal or a missing answer', () => {
    const rest = { ...NO_PAYMENT_ACTIONS, topUpCents: 2000 };
    expect(paymentActions(CAPTURED)).toEqual(rest);
    expect(paymentActions({ ...CAPTURED, reason: 'no_answer', openCall: open('top_up') })).toEqual(
      rest,
    );
    expect(
      paymentActions({ ...CAPTURED, reason: 'no_answer', openCall: open('top_up', stopped) }),
    ).toEqual(rest);
  });

  it.each([
    ['a refund has no answer', { reason: 'no_answer' as const, openCall: open('refund') }],
    ['the refund came back', { reason: 'refund_returned' as const }],
    ['the payment covers the cost', { finalCostCents: 5000 }],
    ['the payment was refunded', { status: 'partially_refunded' }],
    [
      'the rest is below the smallest charge of the provider',
      { failureReason: 'Top-up below the provider minimum charge (50c EUR); shortfall 20c' },
    ],
  ])('charges nothing when %s', (_, facts) => {
    expect(paymentActions({ ...CAPTURED, ...facts })).toEqual(NO_PAYMENT_ACTIONS);
  });

  it('has nothing for a refused payment: an invoice collects it', () => {
    expect(paymentActions({ ...CAPTURED, reason: 'refused', status: 'failed' })).toEqual(
      NO_PAYMENT_ACTIONS,
    );
  });
});
