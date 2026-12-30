// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** Runs `work` in the transaction of the caller, or in one of its own when it has none. */
export async function inTransaction<T>(
  sql: postgres.Sql | postgres.TransactionSql,
  work: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  // Only the client of a transaction can set a savepoint.
  if ('savepoint' in sql) return work(sql);
  return await sql.begin(work);
}
