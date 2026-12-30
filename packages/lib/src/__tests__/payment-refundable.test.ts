// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { canRefundPayment, capturedCents, refundableCents } from '../payment-refundable.js';

const payment = { capturedAmountCents: 5000, refundedAmountCents: 1000 };

describe('capturedCents', () => {
  it.each([
    ['captured', 450, 450],
    ['partially_refunded', 450, 450],
    ['refunded', 450, 450],
    // The amount that failed stays on the record.
    ['failed', 450, 0],
    ['failed', null, null],
    ['pre_authorized', null, null],
    ['cancelled', 0, 0],
  ])('%s with %s on the record took %s', (status, capturedAmountCents, expected) => {
    expect(capturedCents({ status, capturedAmountCents })).toBe(expected);
  });
});

describe('refundableCents', () => {
  it('takes off what was refunded, what is pending and what has no answer', () => {
    expect(refundableCents(payment)).toBe(4000);
    expect(
      refundableCents({
        ...payment,
        providerRefunds: [
          { state: 'succeeded', amountCents: 1000 },
          { state: 'pending', amountCents: 500 },
          { state: 'failed', amountCents: 700 },
        ],
        openCall: { operation: 'refund', stoppedAt: null, request: { amountCents: 300 } },
      }),
    ).toBe(3200);
  });

  it('counts neither a stopped refund nor another request', () => {
    const request = { amountCents: 300 };
    const stoppedAt = '2026-12-27T00:00:00Z';
    expect(
      refundableCents({ ...payment, openCall: { operation: 'refund', stoppedAt, request } }),
    ).toBe(4000);
    expect(refundableCents({ ...payment, openCall: { operation: 'capture', request } })).toBe(4000);
  });

  it('is nothing without a capture', () => {
    expect(refundableCents({ capturedAmountCents: null, refundedAmountCents: 0 })).toBe(0);
  });
});

describe('canRefundPayment', () => {
  const taken = { status: 'captured', refundableCents: 3000 };
  const open = (operation: string, asksAgain: boolean) => ({ operation, asksAgain });

  it.each([
    [taken, true],
    [{ ...taken, status: 'partially_refunded' }, true],
    [{ ...taken, pendingOperation: 'adjust' }, true],
    [{ ...taken, pendingOperation: 'capture' }, false],
    [{ ...taken, status: 'pre_authorized' }, false],
    [{ ...taken, status: 'refunded', refundableCents: 0 }, false],
    [{ ...taken, refundableCents: 0 }, false],
    // The server asks again for a refund without an answer; one it gave up is the operator's again.
    [{ ...taken, openRequest: open('refund', true) }, false],
    [{ ...taken, openRequest: open('refund', false) }, true],
    [{ ...taken, openRequest: open('top_up', true) }, true],
  ])('%j: %s', (payment, expected) => {
    expect(canRefundPayment(payment)).toBe(expected);
  });
});
