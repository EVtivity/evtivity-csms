// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Session revenue of a period for the Finance Manager's Dashboard: revenue with and
// without tax, tax, revenue per session, transactions, electricity cost and profit,
// all totals of the period. The revenue items follow
// the shared definition of session-revenue.ts (ended sessions and reservation fees,
// minus refunds, company currency); electricity cost is the cost of the same billed
// sessions, dated with their revenue (itemProfitCents), as on the operator Dashboard
// money row. Every site, conformance stations left out.

import { sql } from 'drizzle-orm';
import { db, operatorStationIdSql } from '@evtivity/database';
import { paymentOwedSql, paymentWaitingSql } from './payment-owed.js';
import { itemProfitCents, queryRevenueTotal, revenueItem } from './session-revenue.js';
import type { RevenueTotals } from './session-revenue.js';

export interface FinanceSessionRevenue {
  currency: string;
  revenueCents: number;
  revenuePerSessionCents: number;
  /** Billed sessions plus reservation fee charges of the period. */
  transactions: number;
  netRevenueCents: number;
  taxCents: number;
  electricityCostCents: number;
  profitCents: number;
  /** Sessions without an electricity cost, left out of the profit. */
  costMissingSessionCount: number;
  costMissingRevenueCents: number;
  /** Sessions nobody can be billed for: not part of the revenue. */
  uncollectedCents: number;
  uncollectedSessionCount: number;
  /**
   * The part of the revenue drivers still owe (`paymentOwedSql`): a declined or short credit
   * card payment of a session started in the period. It counts as revenue and tax.
   */
  owedCents: number;
  owedSessionCount: number;
  /** The part of the revenue the payment provider has not answered for (`paymentWaitingSql`): not owed. */
  waitingCents: number;
  waitingSessionCount: number;
}

interface OpenRevenue {
  owed: { cents: number; count: number };
  waiting: { cents: number; count: number };
}

/** What drivers still owe, and what the payment provider has not answered for, of the sessions started in the period. */
async function sessionsOpen(since: Date, until: Date, currency: string): Promise<OpenRevenue> {
  type Sum = string | number | null;
  const rows = await db.execute<{ owed: Sum; owed_n: Sum; waiting: Sum; waiting_n: Sum }>(sql`
    SELECT SUM(o.owed)::bigint AS owed, COUNT(*) FILTER (WHERE o.owed > 0) AS owed_n,
           SUM(o.waiting)::bigint AS waiting, COUNT(*) FILTER (WHERE o.waiting > 0) AS waiting_n
    FROM (SELECT ${paymentOwedSql('cs', 'pr')} AS owed, ${paymentWaitingSql('cs', 'pr')} AS waiting
    FROM charging_sessions cs
    JOIN payment_records pr ON pr.session_id = cs.id
    WHERE cs.started_at >= ${since.toISOString()}::timestamptz
      AND cs.started_at < ${until.toISOString()}::timestamptz
      AND upper(cs.currency) = ${currency}
      AND ${sql.raw(operatorStationIdSql('cs.station_id'))}) o`);
  const row = rows[0];
  return {
    owed: { cents: Number(row?.owed ?? 0), count: Number(row?.owed_n ?? 0) },
    waiting: { cents: Number(row?.waiting ?? 0), count: Number(row?.waiting_n ?? 0) },
  };
}

/**
 * The figures of a period from its revenue totals. Electricity cost and
 * profit come from the same revenue items (itemProfitCents), so a fleet
 * invoice paid in a later period moves the session's cost with its revenue.
 */
export function sessionRevenueFigures(input: {
  revenue: RevenueTotals;
  open: OpenRevenue;
  currency: string;
}): FinanceSessionRevenue {
  const { revenue, open, currency } = input;
  return {
    currency,
    revenueCents: revenue.grossCents,
    revenuePerSessionCents:
      revenue.sessionCount > 0 ? Math.round(revenue.sessionGrossCents / revenue.sessionCount) : 0,
    transactions: revenue.itemCount,
    netRevenueCents: revenue.netCents,
    taxCents: revenue.taxCents,
    electricityCostCents: revenue.sessionElectricityCostCents,
    profitCents: itemProfitCents(revenue),
    costMissingSessionCount: revenue.costMissingCount,
    costMissingRevenueCents: revenue.costMissingGrossCents,
    uncollectedCents: revenue.uncollectedCents,
    uncollectedSessionCount: revenue.uncollectedCount,
    owedCents: open.owed.cents,
    owedSessionCount: open.owed.count,
    waitingCents: open.waiting.cents,
    waitingSessionCount: open.waiting.count,
  };
}

/** Session revenue of the instants `since` (inclusive) to `until` (exclusive). */
export async function financeSessionRevenue(input: {
  since: Date;
  until: Date;
  currency: string;
}): Promise<FinanceSessionRevenue> {
  const { since, until, currency } = input;
  const revenue = await queryRevenueTotal({
    companyCurrency: currency,
    occurredSince: since,
    where: [sql`${revenueItem.occurredAt} < ${until.toISOString()}::timestamptz`],
  });
  return sessionRevenueFigures({
    revenue,
    open: await sessionsOpen(since, until, currency),
    currency,
  });
}
