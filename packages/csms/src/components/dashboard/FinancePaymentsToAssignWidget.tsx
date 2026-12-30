// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { queryState } from '@/components/charts/ChartBody';
import {
  FinancePaymentsToAssignCard,
  type PaymentsToAssignData,
} from '@/components/dashboard/FinancePaymentsToAssignCard';
import { api } from '@/lib/api';
import { financeOpenLinks } from '@/lib/finance-dashboard';
import { FINANCE_TABLE_ROWS } from '@/components/dashboard/finance-panels';

export const PAYMENTS_TO_ASSIGN_URL = `/v1/finance/payments-to-assign?page=1&limit=${String(FINANCE_TABLE_ROWS)}`;

/** The Dashboard Payments to Assign panel (payments:read; never mounted without it). */
export function FinancePaymentsToAssignWidget(): React.JSX.Element {
  const toAssign = useQuery({
    queryKey: ['finance', 'payments-to-assign', FINANCE_TABLE_ROWS],
    queryFn: () => api.get<PaymentsToAssignData>(PAYMENTS_TO_ASSIGN_URL),
  });
  return (
    <FinancePaymentsToAssignCard
      data={toAssign.data}
      state={queryState(toAssign)}
      viewAllTo={financeOpenLinks(toAssign.data?.currency).paymentsToAssign}
    />
  );
}
