// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { providerFailure } from '../provider-failure.js';

const error = (type: string): Error => Object.assign(new Error('no'), { type });

describe('providerFailure', () => {
  it('knows no outcome when an earlier request holds the same key', () => {
    const conflict = new Stripe.errors.StripeIdempotencyError({
      type: 'idempotency_error',
      message: 'Keys for idempotent requests can only be used with the same parameters',
    });
    expect(providerFailure(conflict)?.status).toBe('provider_unavailable');
  });

  it('takes every other Stripe answer as a refusal, and no other error', () => {
    expect(providerFailure(error('StripeInvalidRequestError'))?.status).toBe('provider_refused');
    expect(providerFailure(new Error('bug'))).toBeNull();
  });
});
