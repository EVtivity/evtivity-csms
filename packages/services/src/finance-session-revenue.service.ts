// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Session revenue of a period for the Finance Manager's Dashboard: revenue with and
// without tax, tax, revenue per session, transactions, electricity cost and profit,
// all totals of the period. The revenue items follow
// the shared definition of session-revenue.ts (ended sessions and reservation fees,
// minus refunds, company currency); electricity cost counts the sessions started in
// the period, as the operator Dashboard does. Every site, conformance stations left out.

import { and, gte, lt, sql } from 'drizzle-orm';
import { chargingSessions, db, inOperatorStation } from '@evtivity/database';
import { inCompanyCurrency } from './company-currency.js';
import { profitCents, queryRevenueTotal, revenueItem } from './session-revenue.js';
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
}

/** The figures of a period from its revenue totals and electricity cost. */
export function sessionRevenueFigures(input: {
  revenue: RevenueTotals;
  electricityCostCents: number;
  currency: string;
}): FinanceSessionRevenue {
  const { revenue, electricityCostCents, currency } = input;
  const profit = profitCents(revenue, electricityCostCents);
  return {
    currency,
    revenueCents: revenue.grossCents,
    revenuePerSessionCents:
      revenue.sessionCount > 0 ? Math.round(revenue.sessionGrossCents / revenue.sessionCount) : 0,
    transactions: revenue.itemCount,
    netRevenueCents: revenue.netCents,
    taxCents: revenue.taxCents,
    electricityCostCents,
    profitCents: profit,
    costMissingSessionCount: revenue.costMissingCount,
    costMissingRevenueCents: revenue.costMissingGrossCents,
  };
}

/** Session revenue of the instants `since` (inclusive) to `until` (exclusive). */
export async function financeSessionRevenue(input: {
  since: Date;
  until: Date;
  currency: string;
}): Promise<FinanceSessionRevenue> {
  const { since, until, currency } = input;
  const [revenue, [cost]] = await Promise.all([
    queryRevenueTotal({
      companyCurrency: currency,
      occurredSince: since,
      where: [sql`${revenueItem.occurredAt} < ${until.toISOString()}::timestamptz`],
    }),
    db
      .select({
        electricityCostCents:
          sql<number>`coalesce(sum(${chargingSessions.electricityCostCents}), 0)`.mapWith(Number),
      })
      .from(chargingSessions)
      .where(
        and(
          inCompanyCurrency(chargingSessions.currency, currency),
          inOperatorStation(chargingSessions.stationId),
          gte(chargingSessions.startedAt, since),
          lt(chargingSessions.startedAt, until),
        ),
      ),
  ]);
  return sessionRevenueFigures({
    revenue,
    electricityCostCents: cost?.electricityCostCents ?? 0,
    currency,
  });
}
