// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { paymentsTestOnly } from '../payment-test-mode.js';

const none = { stripePublishableKey: null, adyenEnvironment: null };

describe('paymentsTestOnly', () => {
  it('passes no provider, the simulated one, Stripe test keys and the Adyen test environment', () => {
    expect(paymentsTestOnly({ ...none, provider: 'none' })).toBe(true);
    expect(paymentsTestOnly({ ...none, provider: undefined })).toBe(true);
    expect(paymentsTestOnly({ ...none, provider: 'simulated' })).toBe(true);
    expect(
      paymentsTestOnly({ ...none, provider: 'stripe', stripePublishableKey: 'pk_test_1' }),
    ).toBe(true);
    for (const secret of ['sk_test_1', 'rk_test_1']) {
      expect(
        paymentsTestOnly({
          ...none,
          provider: 'stripe',
          stripePublishableKey: 'pk_test_1',
          stripeSecretKey: secret,
        }),
      ).toBe(true);
    }
    expect(paymentsTestOnly({ ...none, provider: 'adyen', adyenEnvironment: 'test' })).toBe(true);
  });

  it('fails closed on live or missing keys, other Adyen values and unknown providers', () => {
    const stripe = { ...none, provider: 'stripe' };
    expect(paymentsTestOnly({ ...stripe, stripePublishableKey: 'pk_live_1' })).toBe(false);
    expect(paymentsTestOnly({ ...stripe, stripePublishableKey: '' })).toBe(false);
    expect(paymentsTestOnly({ ...stripe, stripePublishableKey: null })).toBe(false);
    // A live secret key with a test publishable key is live.
    expect(
      paymentsTestOnly({
        ...stripe,
        stripePublishableKey: 'pk_test_1',
        stripeSecretKey: 'sk_live_1',
      }),
    ).toBe(false);
    expect(
      paymentsTestOnly({ ...stripe, stripePublishableKey: 'pk_test_1', stripeSecretKey: null }),
    ).toBe(false);
    expect(paymentsTestOnly({ ...none, provider: 'adyen', adyenEnvironment: 'live' })).toBe(false);
    expect(paymentsTestOnly({ ...none, provider: 'adyen', adyenEnvironment: null })).toBe(false);
    expect(paymentsTestOnly({ ...none, provider: 'another' })).toBe(false);
  });
});
