// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { chargingSessions, connectors, paymentRecords } from '@evtivity/database';

export const pausedByField = z
  .enum(['vehicle', 'charger'])
  .nullable()
  .describe(
    'Who paused a running session that gets no power now: the vehicle (idleStartedAt is set) or the charger. Null while it charges and after it ended',
  );

export const sessionPaymentField = z
  .object({
    status: z.string().max(50).describe('Status of the newest payment record of the session'),
    refundedCents: z.number().int().min(0).describe('What was refunded of the session, in cents'),
  })
  .loose()
  .nullable()
  .describe('The payment of the session, null without one (free, prepaid, billed to a fleet)');

export type SessionPaymentState = z.infer<typeof sessionPaymentField>;

/** `pausedByField` as a column, from what the connectors of the session's EVSE report now. */
export function sessionPausedBySql(): SQL<'vehicle' | 'charger' | null> {
  const s = chargingSessions;
  // Nested once more: drizzle writes the columns of a field without their table in a query of
  // one table, and `evse_id` would then be the connector's own.
  const paused = sql`CASE
    WHEN ${s.status} <> 'active' THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM ${connectors} paused_c
      WHERE paused_c.evse_id = ${s.evseId} AND paused_c.retired_at IS NULL
        AND paused_c.status = 'suspended_evse') THEN 'charger'
    WHEN ${s.idleStartedAt} IS NOT NULL THEN 'vehicle'
  END`;
  return sql<'vehicle' | 'charger' | null>`${paused}`;
}

/** `sessionPaymentField` as a column of a session list: no query of its own. */
export function sessionPaymentSql(): SQL<SessionPaymentState> {
  return sql<SessionPaymentState>`(
    SELECT jsonb_build_object(
      'status', (array_agg(state_p.status ORDER BY state_p.id DESC))[1],
      'refundedCents', COALESCE(SUM(state_p.refunded_amount_cents), 0))
    FROM ${paymentRecords} state_p
    WHERE state_p.session_id = ${chargingSessions.id}
    HAVING count(*) > 0)`;
}

/** What was refunded of a session, in cents, for a sum over sessions. */
export function sessionRefundedCentsSql(): SQL<number> {
  return sql<number>`COALESCE((
    SELECT SUM(refund_p.refunded_amount_cents) FROM ${paymentRecords} refund_p
    WHERE refund_p.session_id = ${chargingSessions.id}), 0)`;
}
