// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { chargingSessions } from '@evtivity/database';

/** The sessions of a metrics query that ended: a running one is neither a success nor a failure. */
export const endedSessionCountSql = sql<number>`count(*) filter (where ${chargingSessions.status} <> 'active')::int`;

/** (Postgres counts can arrive as strings.) Completed sessions in percent of the ended ones, 100 while none has ended. */
export function sessionSuccessPercent(completed: number | string, ended: number): number {
  return ended > 0 ? Math.round((Number(completed) / ended) * 100) : 100;
}

/** A downtime in minutes to two decimals, so one of some seconds is not 0. */
export function roundDowntimeMinutes(minutes: number | string | null | undefined): number {
  return Math.round(Number(minutes ?? 0) * 100) / 100;
}
