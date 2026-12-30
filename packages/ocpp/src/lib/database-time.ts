// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/**
 * The clock of the database. Drizzle turns off the date parser of the `client` it shares, so a
 * time comes back as text from there and as a Date from any other connection.
 */
export async function databaseNow(sql: postgres.Sql): Promise<Date> {
  const [row] = await sql<[{ now: Date | string }]>`SELECT clock_timestamp() AS now`;
  return new Date(row.now);
}
