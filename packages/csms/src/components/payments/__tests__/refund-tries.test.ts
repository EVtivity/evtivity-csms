// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { RefundTries } from '../refund-tries';

const PAY = '/v1/sessions/ses_1/refund';
const LOST = new ApiError(0, { code: 'OFFLINE' });
const REFUSED = new ApiError(409, { code: 'REFUND_REFUSED' });
const SAVED = new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' });

let tries: RefundTries;
const press = (amount: string, payment = PAY) =>
  tries.next(payment, [amount], { amountCents: Number(amount) * 100 });

beforeEach(() => {
  tries = new RefundTries();
});

describe('RefundTries', () => {
  it.each([
    ['no connection', LOST],
    ['a server error', new ApiError(503, { code: 'REFUND_NOT_CONFIRMED' })],
    ['an unreadable answer', new TypeError('Failed to fetch')],
  ])('sends the same request again after %s, also in a window opened again', (_name, error) => {
    const first = press('10');
    tries.failed(error, first);
    expect(tries.repeats(PAY, ['10'])).toBe(true);
    tries.closed(PAY);
    expect(press('10')).toEqual(first);
  });

  it('keeps the id for other values after a lost answer, so the API can refuse them', () => {
    const first = press('10');
    tries.failed(LOST, first);
    const other = press('12');
    expect(tries.repeats(PAY, ['12'])).toBe(false);
    expect(other.body).toEqual({ amountCents: 1200, requestId: first.body.requestId });
    // The first try is saved: its values still repeat it.
    tries.failed(SAVED, other);
    expect(press('10')).toEqual(first);
    // Closed after the page said so, the next refund is wanted.
    tries.closed(PAY);
    expect(press('10').body.requestId).not.toBe(first.body.requestId);
  });

  it('starts anew after a refund and after a clear refusal', () => {
    const first = press('10');
    tries.succeeded(first);
    const second = press('10');
    expect(second.body.requestId).not.toBe(first.body.requestId);
    tries.failed(REFUSED, second);
    expect(press('10').body.requestId).not.toBe(second.body.requestId);
  });

  it('forgets a lost try once its repeat was refunded', () => {
    const first = press('10');
    tries.failed(LOST, first);
    tries.succeeded(press('10'));
    expect(tries.repeats(PAY, ['10'])).toBe(false);
  });

  // It says nothing about the refund: the first try may still be made.
  it.each([
    [403, 'FORBIDDEN'],
    [408, undefined],
    [429, 'RATE_LIMITED'],
    [409, 'PAYMENT_OPERATION_PENDING'],
    [400, 'PAYMENT_PROVIDER_NOT_CONFIGURED'],
  ])('keeps a lost try after %i %s', (status, code) => {
    const first = press('10');
    tries.failed(LOST, first);
    tries.failed(new ApiError(status, { code }), press('10'));
    expect(press('10')).toEqual(first);
    expect(press('12').body.requestId).toBe(first.body.requestId);
  });

  it('keeps the id of a confirmation whose answer was lost for other values', () => {
    const first = press('10');
    tries.failed(new ApiError(409, { code: 'PREPAID_CARD_UNUSABLE' }), first);
    const confirmed = { ...first, body: { ...first.body, acceptUnusableCard: true as const } };
    tries.failed(LOST, confirmed);
    expect(press('10')).toEqual(confirmed);
    expect(press('12').body.requestId).toBe(first.body.requestId);
  });

  it('takes the id of the lost request, whatever happened meanwhile', () => {
    const first = press('10');
    tries.succeeded(press('10'));
    press('10');
    tries.failed(LOST, first);
    expect(press('12').body.requestId).toBe(first.body.requestId);
  });

  it('remembers a bounded number of payments, a lost answer longest', () => {
    const first = press('10');
    tries.failed(LOST, first);
    const plain = press('10', 'plain');
    for (let i = 0; i < 250; i++) press('10', `other-${String(i)}`);
    expect(press('10')).toEqual(first);
    expect(press('10', 'plain').body.requestId).not.toBe(plain.body.requestId);
    tries.clear();
    expect(tries.repeats(PAY, ['10'])).toBe(false);
  });

  it('sends one id for two presses before the page changed', () => {
    expect(press('10')).toEqual(press('10'));
  });

  it('keeps payments apart', () => {
    const first = press('10');
    tries.failed(LOST, first);
    const other = press('10', '/v1/sessions/ses_2/refund');
    expect(other.body.requestId).not.toBe(first.body.requestId);
    tries.succeeded(other);
    expect(press('10')).toEqual(first);
  });
});
