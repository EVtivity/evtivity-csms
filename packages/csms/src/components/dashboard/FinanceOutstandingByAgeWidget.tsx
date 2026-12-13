// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { queryState } from '@/components/charts/ChartBody';
import {
  OutstandingByAgeChart,
  type OutstandingByAgeData,
} from '@/components/charts/OutstandingByAgeChart';
import { api } from '@/lib/api';
import { FINANCE_OPEN_LINKS } from '@/lib/finance-dashboard';

/** The Dashboard Outstanding by Age panel: the open invoices of every period by age. */
export function FinanceOutstandingByAgeWidget(): React.JSX.Element {
  const age = useQuery({
    queryKey: ['finance', 'outstanding-by-age'],
    queryFn: () => api.get<OutstandingByAgeData>('/v1/finance/outstanding-by-age'),
  });
  return (
    <OutstandingByAgeChart
      data={age.data}
      state={queryState(age)}
      viewAllTo={FINANCE_OPEN_LINKS.outstanding}
    />
  );
}
