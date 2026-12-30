// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** `inPaymentTransaction` for tests that mock the record writers: the transaction of the test's database. */
export function paymentTransactionOf(
  transaction: (fn: (tx: never) => Promise<unknown>) => Promise<unknown>,
) {
  return (ctx: object, run: (tx: never, ctx: object) => Promise<unknown>): Promise<unknown> =>
    transaction((tx) => run(tx, { ...ctx, notes: [] }));
}
