// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { paymentFailure } from '../payment-failure.js';

describe('paymentFailure', () => {
  it.each([
    ['Your card was declined.', 'declined'],
    ['Your credit card was declined.', 'declined'],
    ['Refused', 'declined'],
    ['Your card has insufficient funds.', 'insufficient_funds'],
    ['Your card has expired.', 'expired'],
    ['This payment requires authentication.', 'authentication'],
    ['The hold has expired.', 'other'],
    ['Amount must be positive', 'other'],
  ])('reads what the provider said: %s', (words, kind) => {
    expect(paymentFailure(words)).toEqual({ kind, words });
    // The same words with what the top-up stores around them.
    expect(paymentFailure(`Top-up declined: ${words}; shortfall 400c`)).toEqual({ kind, words });
    expect(
      paymentFailure(
        `Top-up declined: ${words}; shortfall 400c (last retry 2026-12-29T07:00:00.000Z)`,
      ),
    ).toEqual({ kind, words });
  });

  it('reads the reason of a webhook without what EVtivity puts before it', () => {
    expect(paymentFailure('Stripe webhook: Your card was declined.')).toEqual({
      kind: 'declined',
      words: 'Your card was declined.',
    });
    expect(paymentFailure('Adyen capture failed: Acquirer limit')).toEqual({
      kind: 'other',
      words: 'Acquirer limit',
    });
  });

  it.each([
    [
      'Top-up below the provider minimum charge (50c USD); shortfall 20c not collectable',
      'rest_too_small',
    ],
    ['Capture below the provider minimum charge (50c USD)', 'cost_too_small'],
    [
      'Guest shortfall: hold 5000c captured, 400c uncollected (no saved card for a top-up)',
      'guest_rest',
    ],
    [
      'Guest shortfall: the session ended with a cost and no card hold; uncollected',
      'guest_no_hold',
    ],
    ['Top-up declined: the provider captured 100c, not the amount asked', 'other_amount'],
    [
      'Top-up declined: the payment provider has no such charge; shortfall 400c (last retry 2026-12-29T07:00:00.000Z)',
      'no_charge',
    ],
    ['Not taken at the payment provider, as an operator found there', 'not_taken'],
    ['Only the top-up was collected. Your card was declined.', 'only_top_up'],
    ['The payment provider did not answer', 'no_answer'],
    [
      'Top-up declined: The payment provider did not answer; shortfall 400c (last retry 2026-12-29T07:00:00.000Z)',
      'no_answer',
    ],
    [
      'No provider answer within 24 hours; check the provider for a payment with the key fee-1',
      'no_answer',
    ],
    ['The payment provider no longer keeps the request and cannot look it up', 'no_answer'],
    ['Payout account not ready', 'account_not_ready'],
    ['This site cannot accept card payments yet', 'account_not_ready'],
    ['Stripe authorisation expired', 'hold_ended'],
    ['Adyen cancelled the authorisation', 'hold_ended'],
    ['Adyen refused it', 'no_reason'],
    ['Top-up declined: Stripe refused it; shortfall 400c', 'no_reason'],
    ['Stripe capture failed', 'no_reason'],
    ['The payment provider did not charge the fee', 'no_reason'],
    ['Unknown pre-auth error', 'no_reason'],
  ])('says nothing the provider did not say: %s', (stored, kind) => {
    expect(paymentFailure(stored)).toEqual({ kind, words: null });
  });
});
