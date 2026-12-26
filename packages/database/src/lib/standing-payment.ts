// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Condition over a `payment_records` row under `alias`: the session is paid, or
 * may be, by this payment. A payment the provider refused and a hold that was
 * released took no money, so an account session with one stays on its fleet's
 * invoice; a payment whose outcome is not known yet (`open_call`) keeps it off
 * until it is, so nobody pays twice. The one definition for every query that
 * asks whether an account session was paid another way.
 */
export function standingPaymentSql(alias: string): string {
  return `(${alias}.status NOT IN ('failed', 'cancelled') OR ${alias}.open_call IS NOT NULL)`;
}
