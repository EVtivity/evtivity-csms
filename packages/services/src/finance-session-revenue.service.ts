// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Session revenue of a period for the Finance Manager's Dashboard: revenue with and
// without tax, tax, revenue per session, transactions, electricity cost and profit,
// all totals of the period. The revenue items follow
// the shared definition of session-revenue.ts (ended sessions and reservation fees,
// minus refunds, company currency); electricity cost is the cost of the same billed
// sessions, dated with their revenue (itemProfitCents), as on the operator Dashboard
// money row. Every site, conformance stations left out.

import { sql } from 'drizzle-orm';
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
}

/**
 * The figures of a period from its revenue totals. Electricity cost and
 * profit come from the same revenue items (itemProfitCents), so a fleet
 * invoice paid in a later period moves the session's cost with its revenue.
 */
export function sessionRevenueFigures(input: {
  revenue: RevenueTotals;
  currency: string;
}): FinanceSessionRevenue {
  const { revenue, currency } = input;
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
  return sessionRevenueFigures({ revenue, currency });
}
