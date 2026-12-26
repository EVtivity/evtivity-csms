// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { TerminalProviderError } from '@evtivity/payment-terminals';
import {
  PaymentDeclinedError,
  PaymentNotFoundError,
  PaymentOutcomePendingError,
  PaymentProviderNotConfiguredError,
  PaymentProviderPermissionError,
  PaymentProviderUnavailableError,
} from '../errors.js';
import { NO_ANSWER_LIMIT, Outages } from '../outages.js';
import { AdyenApiError } from '../providers/adyen/client.js';
import { callErrorOutcome, isNoAnswer } from '../provider-failure.js';
import { sessionSettler } from '../session-settler.js';
import type { SettlerFacts } from '../session-settler.js';

const hold = {
  paymentId: 'pi_1',
  openCall: false,
  pendingOperation: false,
  refused: false,
  placedAfterEnd: false,
};
const facts: SettlerFacts = { onInvoice: false, costKnown: true, hold, cardMoved: false };

describe('sessionSettler', () => {
  it.each<[string, Partial<SettlerFacts>, ReturnType<typeof sessionSettler>]>([
    ['a hold nobody asked about', {}, 'nobody'],
    ['a prepaid session without its debit', { hold: null }, 'nobody'],
    ['no final cost yet', { costKnown: false }, 'waiting'],
    ['an invoice', { onInvoice: true }, 'invoice'],
    ['a prepaid session on an invoice', { onInvoice: true, hold: null }, 'invoice'],
    [
      'an invoice, before a hold placed later',
      { onInvoice: true, hold: { ...hold, placedAfterEnd: true } },
      'invoice',
    ],
    ['a hold placed after the end', { hold: { ...hold, placedAfterEnd: true } }, 'operator'],
    ['a refused request', { hold: { ...hold, refused: true } }, 'operator'],
    ['a hold without a payment', { hold: { ...hold, paymentId: null } }, 'operator'],
    ['an RFID card of another driver', { hold: null, cardMoved: true }, 'operator'],
    ['an operation that waits', { hold: { ...hold, pendingOperation: true } }, 'provider'],
    [
      'an open call, also on an invoice',
      { onInvoice: true, hold: { ...hold, openCall: true } },
      'open_call',
    ],
  ])('%s', (_name, change, settler) => {
    expect(sessionSettler({ ...facts, ...change })).toBe(settler);
  });
});

describe('outages', () => {
  it('are counted for each provider, and end with an answer', () => {
    const outages = new Outages();
    for (let i = 0; i < NO_ANSWER_LIMIT; i++) outages.record('adyen', false);
    outages.record('stripe', false);
    expect(outages.isDown('adyen')).toBe(true);
    expect(outages.isDown('stripe')).toBe(false);
    expect(outages.down()).toEqual(['adyen']);
    outages.record('adyen', true);
    expect(outages.down()).toEqual([]);
  });

  it.each<[string, unknown, boolean]>([
    ['no connection', new PaymentProviderUnavailableError('timeout'), true],
    ['refused credentials (Stripe)', stripeError('StripeAuthenticationError'), true],
    // A key may lack one permission and do everything else.
    ['a missing permission', new PaymentProviderPermissionError('stripe', 'x'), false],
    ['a missing permission (Stripe)', stripeError('StripePermissionError'), false],
    ['a missing permission (Adyen)', new AdyenApiError(403, { message: 'x' }), false],
    ['refused credentials (Adyen)', new AdyenApiError(401, { message: 'x' }), true],
    ['a terminal provider without an answer', new TerminalProviderError('unavailable', 'x'), true],
    ['refused credentials (terminal)', new TerminalProviderError('auth', 'x'), true],
    ['an offline payment terminal', new TerminalProviderError('device_offline', 'x'), false],
    ['no result yet', new PaymentOutcomePendingError('Pending'), false],
    ['no such payment', new PaymentNotFoundError('No such payment_intent'), false],
    ['a refusal', new PaymentDeclinedError('declined'), false],
    ['a provider that is not configured', new PaymentProviderNotConfiguredError('stripe'), false],
    ['a database error', new Error('connection terminated'), false],
    ['no error at all', 'text', false],
  ])('%s is no answer: %s', (_name, err, expected) => {
    expect(isNoAnswer(err)).toBe(expected);
  });

  it('a payment without a result, or one the provider does not know, is no refusal', () => {
    expect(callErrorOutcome(new PaymentOutcomePendingError('Pending'))).toBe('unknown');
    expect(callErrorOutcome(new PaymentNotFoundError('No such payment_intent'))).toBe('unknown');
    const missing = (param: string) =>
      Object.assign(stripeError('StripeInvalidRequestError'), { code: 'resource_missing', param });
    expect(callErrorOutcome(missing('customer'))).toBe('unknown');
    // A saved card that is gone is a refusal.
    expect(callErrorOutcome(missing('payment_method'))).toBe('declined');
    expect(callErrorOutcome(new TerminalProviderError('not_found', 'x'))).toBe('unknown');
  });
});

function stripeError(type: string): Error {
  return Object.assign(new Error(type), { type });
}
