// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { zonedDay } from '@evtivity/lib';

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Whether a monthly limit counts a session (`cs`): the one condition for every monthly limit of a
 * fleet, its members and RFID cards, and for what the pages show as used. It names the month of
 * the invoice (`fleetInvoicePeriod`, by the end, in the system timezone): an ended session counts
 * for the month it ended in, a running one for the current month with its whole cost.
 *
 * `at` asks for the month of an earlier time, for an end that is reported late: what ended in it,
 * and what still runs but reported nothing since, which may have ended in it too.
 */
export function countsForMonth(
  sql: Sql,
  timezone: string,
  at: Date | null = null,
): postgres.PendingQuery<postgres.Row[]> {
  const start = sql`(date_trunc('month', COALESCE(${at?.toISOString() ?? null}::timestamptz, now()) AT TIME ZONE ${timezone}))`;
  const from = sql`(${start} AT TIME ZONE ${timezone})`;
  if (at == null) return sql`(cs.status = 'active' OR cs.ended_at >= ${from})`;
  const until = sql`((${start} + interval '1 month') AT TIME ZONE ${timezone})`;
  return sql`(CASE WHEN cs.status = 'active' THEN COALESCE(cs.judged_at, cs.started_at) < ${until}
              ELSE cs.ended_at >= ${from} AND cs.ended_at < ${until} END)`;
}

/** Whether `at` lies in a month before the current one. */
export function isPastMonth(at: Date, timezone: string, now = new Date()): boolean {
  return zonedDay(at, timezone).slice(0, 7) < zonedDay(now, timezone).slice(0, 7);
}
