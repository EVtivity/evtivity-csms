// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The providers of the tests that run once against a fake and once, with test
// keys, against the real API. Keys come from the environment of the test
// process only: never commit, print or log one.

import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { AdyenPaymentProvider } from '../providers/adyen/index.js';
import { StripePaymentProvider } from '../providers/stripe/index.js';
import type { BrowserContext, PaymentProvider } from '../types.js';
import { fakeAdyenProvider, TOKEN_ID } from './fake-adyen.js';
import { FakeStripeApi } from './fake-stripe-api.js';

export interface ProviderUnderTest {
  provider: PaymentProvider;
  customerId: string;
  methodId: string;
}

export interface StripeUnderTest extends ProviderUnderTest {
  api: Stripe;
}

function stripeProvider(client: Stripe): StripePaymentProvider {
  return new StripePaymentProvider({
    client,
    publishableKey: 'pk_test_unused',
    liveMode: false,
    webhookSecret: null,
    connectWebhookSecret: null,
  });
}

export function fakeStripeUnderTest(): Promise<StripeUnderTest> {
  const api = new FakeStripeApi().client() as unknown as Stripe;
  const customerId = `cus_${randomUUID()}`;
  return Promise.resolve({
    api,
    provider: stripeProvider(api),
    customerId,
    methodId: 'pm_card_visa',
  });
}

/** A new customer with Stripe's test Visa. Refuses anything but a test key. */
export async function realStripeUnderTest(): Promise<StripeUnderTest> {
  const secretKey = process.env['STRIPE_TEST_SECRET_KEY'] ?? '';
  if (!hasStripeTestKey) throw new Error('STRIPE_TEST_SECRET_KEY is not a test key');
  const api = new Stripe(secretKey, { maxNetworkRetries: 3 });
  const provider = stripeProvider(api);
  const { customerId } = await provider.createCustomer({
    email: 'contract-test@example.com',
    name: 'Contract Test',
    idempotencyKey: `lost_answers_${randomUUID()}`,
  });
  const attached = await api.paymentMethods.attach('pm_card_visa', { customer: customerId });
  return { api, provider, customerId, methodId: attached.id };
}

export const hasStripeTestKey = /^(sk|rk)_test_/.test(process.env['STRIPE_TEST_SECRET_KEY'] ?? '');

/**
 * The next call of `method` reaches Stripe and is done, and its answer is
 * lost. Returns how often the method was called since.
 */
export function dropNextAnswer(
  resource: Stripe['paymentIntents'] | Stripe['refunds'],
  method: 'capture' | 'create',
): () => number {
  const target = resource as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = target[method]?.bind(resource);
  if (real == null) throw new Error(`Stripe has no ${method} here`);
  let calls = 0;
  target[method] = async (...args) => {
    calls++;
    const answer = await real(...args);
    if (calls > 1) return answer;
    throw Object.assign(new Error('The answer was dropped by the test'), {
      type: 'StripeConnectionError',
    });
  };
  return () => calls;
}

export const ADYEN_TEST_BROWSER: BrowserContext = {
  origin: 'http://localhost:7101',
  returnUrl: 'http://localhost:7101/payments/return',
  info: {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    acceptHeader: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    language: 'en-US',
    colorDepth: 24,
    screenHeight: 900,
    screenWidth: 1440,
    timeZoneOffset: 0,
    javaEnabled: false,
  },
};

/** Card component state.data with Adyen's test-encrypted values. */
export function adyenTestCard(
  number: string,
  holderName?: string,
): { paymentMethod: Record<string, string> } {
  return {
    paymentMethod: {
      type: 'scheme',
      encryptedCardNumber: `test_${number}`,
      encryptedExpiryMonth: 'test_03',
      encryptedExpiryYear: 'test_2030',
      encryptedSecurityCode: 'test_737',
      ...(holderName != null ? { holderName } : {}),
    },
  };
}

export function fakeAdyenUnderTest(): Promise<ProviderUnderTest> {
  const { provider } = fakeAdyenProvider({}, { idempotencyReplay: true });
  return Promise.resolve({ provider, customerId: 'evt_fake', methodId: TOKEN_ID });
}

export const hasAdyenTestKey =
  (process.env['ADYEN_TEST_API_KEY'] ?? '') !== '' &&
  (process.env['ADYEN_TEST_MERCHANT_ACCOUNT'] ?? '') !== '';

/** A new shopper with a stored test Visa at an Adyen TEST account. Detach the method afterwards. */
export async function realAdyenUnderTest(): Promise<ProviderUnderTest> {
  const provider = new AdyenPaymentProvider({
    apiKey: process.env['ADYEN_TEST_API_KEY'] ?? '',
    merchantAccount: process.env['ADYEN_TEST_MERCHANT_ACCOUNT'] ?? '',
    clientKey: process.env['ADYEN_TEST_CLIENT_KEY'] ?? 'test_unused',
    environment: 'test',
    liveUrlPrefix: null,
    liveRegion: 'eu',
    hmacKey: null,
    hmacKeyPrevious: null,
    webhookUsername: null,
    webhookPassword: null,
    authorisationAdjustment: false,
  });
  const run = randomUUID().slice(0, 13);
  const customerId = `evt_${run}`;
  const step = await provider.submitMethodSetup({
    customerId,
    payload: { ...adyenTestCard('4111111111111111'), currency: 'USD' },
    browser: ADYEN_TEST_BROWSER,
    idempotencyKey: `async_${run}`,
  });
  if (step.status !== 'saved') throw new Error(`expected a saved method, got ${step.status}`);
  return { provider, customerId, methodId: step.method.methodId };
}
