// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryState } from '@/components/charts/ChartBody';
import {
  FinanceOverdueInvoicesCard,
  type OverdueInvoiceRow,
} from '@/components/dashboard/FinanceOverdueInvoicesCard';
import { api } from '@/lib/api';
import { FINANCE_OPEN_LINKS } from '@/lib/finance-dashboard';
import { FINANCE_TABLE_ROWS } from '@/components/dashboard/finance-panels';

/** The overdue invoices, longest past due first (the oldest due date). */
export const OVERDUE_INVOICES_URL = `/v1/invoices?paymentState=overdue&sort=dueAt&order=asc&page=1&limit=${String(FINANCE_TABLE_ROWS)}`;

/** The Dashboard Overdue Invoices panel. */
export function FinanceOverdueInvoicesWidget(): React.JSX.Element {
  const [now] = useState(() => new Date());
  const overdue = useQuery({
    queryKey: ['invoices', 'dashboard-overdue'],
    queryFn: () => api.get<{ data: OverdueInvoiceRow[]; total: number }>(OVERDUE_INVOICES_URL),
  });
  return (
    <FinanceOverdueInvoicesCard
      invoices={overdue.data?.data ?? []}
      state={queryState(overdue)}
      viewAllTo={FINANCE_OPEN_LINKS.overdue}
      now={now}
    />
  );
}
