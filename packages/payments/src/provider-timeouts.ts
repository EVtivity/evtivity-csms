// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * How long one call to a payment provider may take, the same for every provider. A guest
 * start waits for at most two of them (the hold, and its release when the start fails) and
 * for the station, and all of it has to end before the start key counts as unanswered
 * (`GUEST_START_SETTLE_SECONDS`, provider-timeouts.test.ts). A repeated call carries its
 * idempotency key, so a hold is never placed twice.
 */
export const PROVIDER_REQUEST_TIMEOUT_MS = 20_000;
export const PROVIDER_RETRIES = 2;
/** The waits between the attempts of one call, at most (stripe-node waits up to 5 s each). */
export const PROVIDER_BACKOFF_MS = 10_000;

/** The longest one call can take, its repeats included. */
export const PROVIDER_CALL_MAX_MS =
  PROVIDER_REQUEST_TIMEOUT_MS * (PROVIDER_RETRIES + 1) + PROVIDER_BACKOFF_MS;
