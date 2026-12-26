// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const stripe = vi.hoisted(() => ({ configs: [] as unknown[] }));
vi.mock('stripe', () => ({
  default: vi.fn(function (_key: string, config: unknown) {
    stripe.configs.push(config);
    return {};
  }),
}));

import { GUEST_START_SETTLE_SECONDS } from '../guest-start-request.js';
import {
  PROVIDER_CALL_MAX_MS,
  PROVIDER_REQUEST_TIMEOUT_MS,
  PROVIDER_RETRIES,
} from '../provider-timeouts.js';
import { stripeProviderFactory } from '../providers/stripe/index.js';

/** How long the station has for its answer to a start (sendOcppCommandAndWait). */
const STATION_ANSWER_MS = 35_000;

describe('the time a guest start can take', () => {
  it('ends before its key counts as unanswered: a hold, the station and the release', () => {
    expect(2 * PROVIDER_CALL_MAX_MS + STATION_ANSWER_MS).toBeLessThan(
      GUEST_START_SETTLE_SECONDS * 1000,
    );
  });

  it('is the limit of the Stripe client, whose own default is 80 seconds a try', async () => {
    await stripeProviderFactory.create({
      stripe: { secretKey: 'sk_test_x', publishableKey: 'pk_test_x' },
    } as never);
    expect(stripe.configs).toEqual([
      { timeout: PROVIDER_REQUEST_TIMEOUT_MS, maxNetworkRetries: PROVIDER_RETRIES },
    ]);
  });
});
