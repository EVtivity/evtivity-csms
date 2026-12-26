// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Test support for code that moves money through a provider: the golden
 * Stripe-call recorder used by the API, worker and OCPP integration tests,
 * the fake Adyen Checkout API with signed webhook bodies, and a Stripe API
 * that loses answers and keeps idempotency keys
 * (`@evtivity/payments/testing`). Not part of the runtime API.
 */
export {
  FAKE_LINK_CREATED,
  FAKE_LINK_EXPIRES_AT,
  FakeStripeError,
  fakeStripeModule,
  fakeStripeSignature,
  goldenJson,
  normalizeGolden,
  stripeRecorder,
} from './stripe-recorder.js';
export {
  adyenOptions,
  basicAuth,
  DOC_HMAC_KEY,
  fakeAdyen,
  fakeAdyenProvider,
  MERCHANT,
  MODIFICATION_PSP,
  PAYMENT_PSP,
  signedNotification,
  TOKEN_ID,
} from './fake-adyen.js';
export { FakeStripeApi } from './fake-stripe-api.js';
export type {
  FakeStripeCall,
  FakeStripeIntent,
  FakeStripeRefund,
  StripeFault,
  StripeMethod,
} from './fake-stripe-api.js';
export type { FakeAdyen, FakeAnswer, RecordedCall } from './fake-adyen.js';
export type {
  FakeIntent,
  FakePayoutAccount,
  FakePaymentMethodDomain,
  FakeRefund,
  FakeWebhookEndpoint,
  RecordedStripeCall,
} from './stripe-recorder.js';
export {
  ADYEN_TEST_BROWSER,
  adyenTestCard,
  dropNextAnswer,
  fakeAdyenUnderTest,
  fakeStripeUnderTest,
  hasAdyenTestKey,
  hasStripeTestKey,
  realAdyenUnderTest,
  realStripeUnderTest,
} from './live-providers.js';
export type { ProviderUnderTest, StripeUnderTest } from './live-providers.js';
