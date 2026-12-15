// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { queryState } from '@/components/charts/ChartBody';
import { StatCard, StatGrid } from '@/components/dashboard/StatCard';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';

/** `GET /v1/finance/session-revenue`, the fields the cards show. */
export interface FinanceSessionRevenue {
  currency: string;
  revenueCents: number;
  revenuePerSessionCents: number;
  transactions: number;
  netRevenueCents: number;
  taxCents: number;
  electricityCostCents: number;
  profitCents: number;
}

export function sessionRevenueUrl(from: string, to: string): string {
  return `/v1/finance/session-revenue?from=${from}&to=${to}`;
}

type CardSpec = readonly [keyof FinanceSessionRevenue, string];

/** Top row: where the money went, from what came in to what electricity cost. */
const MONEY_FLOW_CARDS = [
  ['revenueCents', 'revenue'],
  ['taxCents', 'tax'],
  ['netRevenueCents', 'netRevenue'],
  ['electricityCostCents', 'electricityCost'],
] as const satisfies readonly CardSpec[];

/** Second row: the result, then the volume figures. */
const RESULT_CARDS = [
  ['profitCents', 'profit'],
  ['transactions', 'transactions'],
  ['revenuePerSessionCents', 'revenuePerSession'],
] as const satisfies readonly CardSpec[];

/**
 * The Finance Manager's session revenue cards (payments:read, every site): the totals
 * of the Finance section's period, in two stat rows: the money flow, then the result and volume.
 */
export function FinanceRevenueCards({ from, to }: { from: string; to: string }): React.JSX.Element {
  const { t } = useTranslation();
  const figures = useQuery({
    queryKey: ['finance', 'session-revenue', from, to],
    queryFn: () => api.get<FinanceSessionRevenue>(sessionRevenueUrl(from, to)),
  });
  const data = figures.data;
  const state = queryState(figures);

  return (
    <div data-testid="finance-revenue-cards" className="space-y-4">
      {[MONEY_FLOW_CARDS, RESULT_CARDS].map((row, index) => (
        <StatGrid key={index}>
          {row.map(([field, key]) => (
            <StatCard
              key={key}
              title={t(`dashboard.finance.sessionRevenue.${key}`)}
              value={
                field === 'transactions'
                  ? (data?.transactions ?? 0)
                  : formatCents(data?.[field] ?? 0, data?.currency ?? '')
              }
              info={t(`dashboard.finance.sessionRevenue.${key}Info`)}
              state={state}
            />
          ))}
        </StatGrid>
      ))}
    </div>
  );
}
