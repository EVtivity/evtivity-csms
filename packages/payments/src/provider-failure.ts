// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { TerminalProviderError } from '@evtivity/payment-terminals';
import {
  PaymentDeclinedError,
  PaymentMethodOwnershipError,
  PaymentNotFoundError,
  PaymentOperationNotSupportedError,
  PaymentOutcomePendingError,
  PaymentProviderPermissionError,
  PaymentProviderUnavailableError,
  PaymentValidationError,
} from './errors.js';
import { AdyenApiError } from './providers/adyen/client.js';

/**
 * A payment provider call an operator made that failed at the provider.
 * `provider_refused`: the provider answered no, so the call changed nothing.
 * `provider_unavailable`: no answer (network, timeout, 5xx), or an earlier request
 * with the same key still runs or differs, so it is not known whether the provider did it.
 */
export type ProviderFailure =
  | { status: 'provider_refused'; reason: string }
  | { status: 'provider_unavailable'; reason: string };

/**
 * Stripe refuses a key that an earlier request used with other values or still uses: that
 * earlier request may have done it, so this is no plain refusal.
 */
function isUnsettledKey(err: Error): boolean {
  return (err as { type?: unknown }).type === 'StripeIdempotencyError';
}

/** Stripe's own error classes (`StripeInvalidRequestError`, `StripePermissionError`, ...). */
function isStripeError(err: Error): boolean {
  const type = (err as { type?: unknown }).type;
  return typeof type === 'string' && type.startsWith('Stripe');
}

/**
 * The provider's failure behind an error of a provider call, or null for any
 * other error (a bug or a database failure), which the caller rethrows.
 */
export function providerFailure(err: unknown): ProviderFailure | null {
  if (!(err instanceof Error)) return null;
  const reason = err.message;
  if (
    err instanceof PaymentProviderUnavailableError ||
    isUnsettledKey(err) ||
    (err instanceof TerminalProviderError && err.kind === 'unavailable')
  ) {
    return { status: 'provider_unavailable', reason };
  }
  if (
    err instanceof PaymentDeclinedError ||
    err instanceof PaymentNotFoundError ||
    err instanceof PaymentValidationError ||
    err instanceof PaymentOperationNotSupportedError ||
    err instanceof PaymentProviderPermissionError ||
    err instanceof AdyenApiError ||
    err instanceof TerminalProviderError ||
    isStripeError(err)
  ) {
    return { status: 'provider_refused', reason };
  }
  return null;
}

/** Errors that say the provider did not look at the payment (wrong credentials, a busy device), not that it refused it. */
function isNotAnswered(err: Error): boolean {
  const type = (err as { type?: unknown }).type;
  return (
    err instanceof PaymentProviderPermissionError ||
    type === 'StripeAuthenticationError' ||
    type === 'StripePermissionError' ||
    (err instanceof AdyenApiError && (err.status === 401 || err.status === 403)) ||
    (err instanceof TerminalProviderError &&
      (err.retryable || err.kind === 'auth' || err.kind === 'device_offline'))
  );
}

/**
 * Whether the provider does not know the payment or the customer. We know them,
 * so these are the credentials of another account, or data somebody deleted:
 * no refusal, and nothing the CSMS can find out. A saved card that is gone is
 * a refusal (`param` names the payment method).
 */
export function isMissing(err: unknown): boolean {
  if (err instanceof PaymentNotFoundError) return true;
  if (err instanceof TerminalProviderError) return err.kind === 'not_found';
  if (!(err instanceof Error)) return false;
  const { code, param } = err as { code?: unknown; param?: unknown };
  return isStripeError(err) && code === 'resource_missing' && param !== 'payment_method';
}

/**
 * What an error of a money call says about the money: `declined` only when the
 * provider refused this payment (or the CSMS refused the request before it was
 * sent). Everything else is `unknown`: no answer, a 5xx, refused credentials, a
 * database error. An unknown call is asked again with the same key.
 */
export function callErrorOutcome(err: unknown): 'declined' | 'unknown' {
  if (err instanceof PaymentMethodOwnershipError) return 'declined';
  if (isMissing(err)) return 'unknown';
  if (err instanceof Error && isNotAnswered(err)) return 'unknown';
  return providerFailure(err)?.status === 'provider_refused' ? 'declined' : 'unknown';
}

/**
 * The failure of a money call for its caller. `provider_refused` is the one
 * answer that ends a call; `provider_unavailable` leaves it open.
 */
export function callFailure(err: unknown): ProviderFailure {
  return {
    status: callErrorOutcome(err) === 'declined' ? 'provider_refused' : 'provider_unavailable',
    reason: err instanceof Error ? err.message : 'The payment provider did not answer',
  };
}

/**
 * Whether the provider itself refused a money call. False for a request the
 * CSMS refused before it was sent, and for every unknown outcome.
 */
export function isProviderRefusal(err: unknown): boolean {
  if (
    err instanceof PaymentValidationError ||
    err instanceof PaymentMethodOwnershipError ||
    err instanceof PaymentOperationNotSupportedError ||
    (err instanceof TerminalProviderError && err.kind === 'unsupported')
  ) {
    return false;
  }
  return callErrorOutcome(err) === 'declined';
}

/**
 * Whether an error says that the provider does not answer, so that asking it
 * for another payment is of no use now: no connection, a 5xx, a rate limit or
 * refused credentials. False for every answer about this one payment ("no such
 * payment", "still in progress"), for a permission the credentials lack for one
 * kind of call, for a payment terminal that is offline or busy, for a provider
 * that is not configured and for an error of the CSMS itself.
 */
export function isNoAnswer(err: unknown): boolean {
  if (err instanceof PaymentOutcomePendingError || !(err instanceof Error)) return false;
  return (
    err instanceof PaymentProviderUnavailableError ||
    (err instanceof TerminalProviderError && (err.kind === 'unavailable' || err.kind === 'auth')) ||
    (err as { type?: unknown }).type === 'StripeAuthenticationError' ||
    (err instanceof AdyenApiError && err.status === 401)
  );
}
