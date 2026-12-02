// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The payment settings that decide whether payments can move real money, as
 * stored: the active provider, the Stripe keys (the secret key only where the
 * caller can decrypt it; undefined: not read) and the Adyen environment.
 */
export interface PaymentModeSettings {
  provider: unknown;
  stripePublishableKey: unknown;
  /** Decrypted secret key; undefined when the caller cannot read it (the simulator). */
  stripeSecretKey?: string | null;
  adyenEnvironment: unknown;
}

/**
 * True only when payments cannot move real money: no provider, the simulated
 * one, Stripe with a test publishable key and (when read) a test secret key, or
 * the Adyen test environment. Anything else, an unknown provider or an empty
 * Stripe key included, is live (fail closed). The site simulation is refused
 * and stopped while this is false.
 */
export function paymentsTestOnly(settings: PaymentModeSettings): boolean {
  const provider = typeof settings.provider === 'string' ? settings.provider : 'none';
  switch (provider) {
    case '':
    case 'none':
    case 'simulated':
      return true;
    case 'stripe': {
      const publishable =
        typeof settings.stripePublishableKey === 'string' ? settings.stripePublishableKey : '';
      if (!publishable.startsWith('pk_test_')) return false;
      if (settings.stripeSecretKey === undefined) return true;
      const secret = settings.stripeSecretKey ?? '';
      return secret.startsWith('sk_test_') || secret.startsWith('rk_test_');
    }
    case 'adyen':
      return settings.adyenEnvironment === 'test';
    default:
      return false;
  }
}
