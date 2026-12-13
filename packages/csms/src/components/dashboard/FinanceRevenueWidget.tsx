// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { queryState } from '@/components/charts/ChartBody';
import {
  FinanceRevenueChart,
  type FinanceRevenueMonth,
} from '@/components/charts/FinanceRevenueChart';
import { api } from '@/lib/api';

export const FINANCE_REVENUE_URL = '/v1/finance/revenue?groupBy=month';

/** The Dashboard Revenue by Month panel: invoiced and received of the last 12 months. */
export function FinanceRevenueWidget(): React.JSX.Element {
  const revenue = useQuery({
    queryKey: ['finance', 'revenue', 'month'],
    queryFn: () => api.get<{ currency: string; rows: FinanceRevenueMonth[] }>(FINANCE_REVENUE_URL),
  });
  return (
    <FinanceRevenueChart
      months={revenue.data?.rows ?? []}
      currency={revenue.data?.currency}
      state={queryState(revenue)}
    />
  );
}
