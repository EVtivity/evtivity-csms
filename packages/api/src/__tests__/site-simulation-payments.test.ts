// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { PaymentSettings } from '@evtivity/payments';
import { paymentsAreTestOnly } from '../lib/site-simulation-payments.js';

function settings(overrides: {
  provider: string;
  stripeKey?: string | null;
  publishableKey?: string | null;
  adyenEnvironment?: 'test' | 'live';
}): PaymentSettings {
  return {
    provider: overrides.provider,
    preAuthAmountCents: 5000,
    stripe: {
      secretKey: overrides.stripeKey ?? null,
      publishableKey:
        overrides.publishableKey === undefined ? 'pk_test_abc' : overrides.publishableKey,
      webhookSecret: null,
      connectWebhookSecret: null,
    },
    adyen: {
      apiKey: null,
      merchantAccount: null,
      clientKey: null,
      environment: overrides.adyenEnvironment ?? 'test',
      liveUrlPrefix: null,
      liveRegion: 'eu',
      hmacKey: null,
      hmacKeyPrevious: null,
      webhookUsername: null,
      webhookPassword: null,
      authorisationAdjustment: false,
    },
    simulated: {} as PaymentSettings['simulated'],
  };
}

describe('paymentsAreTestOnly (site simulation I-D4)', () => {
  it('allows no provider, the simulated one, Stripe test keys and the Adyen test environment', () => {
    expect(paymentsAreTestOnly(settings({ provider: 'none' }))).toBe(true);
    expect(paymentsAreTestOnly(settings({ provider: 'simulated' }))).toBe(true);
    expect(paymentsAreTestOnly(settings({ provider: 'stripe', stripeKey: 'sk_test_abc' }))).toBe(
      true,
    );
    expect(paymentsAreTestOnly(settings({ provider: 'stripe', stripeKey: 'rk_test_abc' }))).toBe(
      true,
    );
    expect(paymentsAreTestOnly(settings({ provider: 'adyen', adyenEnvironment: 'test' }))).toBe(
      true,
    );
  });

  it('refuses live keys, the Adyen live environment and an unknown provider', () => {
    // An unset key or a live publishable key fails closed (security review OO-L4).
    expect(paymentsAreTestOnly(settings({ provider: 'stripe', stripeKey: null }))).toBe(false);
    expect(
      paymentsAreTestOnly(
        settings({ provider: 'stripe', stripeKey: 'sk_test_abc', publishableKey: 'pk_live_abc' }),
      ),
    ).toBe(false);
    expect(paymentsAreTestOnly(settings({ provider: 'stripe', stripeKey: 'sk_live_abc' }))).toBe(
      false,
    );
    expect(paymentsAreTestOnly(settings({ provider: 'stripe', stripeKey: 'rk_live_abc' }))).toBe(
      false,
    );
    expect(paymentsAreTestOnly(settings({ provider: 'adyen', adyenEnvironment: 'live' }))).toBe(
      false,
    );
    expect(paymentsAreTestOnly(settings({ provider: 'another' }))).toBe(false);
  });
});
