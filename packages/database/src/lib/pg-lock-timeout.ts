// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/**
 * Runs `work` in one transaction that waits at most `timeoutMs` for each lock.
 * A longer wait ends it with `isPgLockTimeout` and nothing is stored, so a row
 * held elsewhere never keeps a connection of the pool.
 */
export async function withLockTimeout<T>(
  sql: postgres.Sql,
  timeoutMs: number,
  work: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  const done: { result?: T } = {};
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', ${String(timeoutMs)}, true)`;
    done.result = await work(tx);
  });
  return done.result as T;
}
