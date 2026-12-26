// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { buttonVariants } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ChartBody, type QueryState } from '@/components/charts/ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';
import { formatCents } from '@/lib/formatting';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDate } from '@/lib/timezone';

/** `GET /v1/finance/payments-to-assign`, the fields the card shows. */
export interface PaymentsToAssignData {
  currency: string;
  data: Array<{
    id: string;
    currency: string;
    remainderCents: number;
    receivedAt: string;
    payerName: string | null;
  }>;
  total: number;
  totalUnassignedCents: number;
  /** Payments in another currency with money to assign, not in the list. */
  otherCurrencyCount: number;
}

const TABLE_BODY_HEIGHT = 240;

interface FinancePaymentsToAssignCardProps {
  data: PaymentsToAssignData | undefined;
  state: QueryState;
  viewAllTo: string;
}

/** The newest received payments that still hold money to assign, at most five. */
export function FinancePaymentsToAssignCard({
  data,
  state,
  viewAllTo,
}: FinancePaymentsToAssignCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useCompanyTimezone();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const rows = data?.data ?? [];
  return (
    <ChartCard
      title={t('dashboard.finance.paymentsToAssign')}
      info={t('dashboard.finance.paymentsToAssignInfo')}
      description={
        data != null && data.total + data.otherCurrencyCount > 0 ? (
          <span className="flex flex-col text-sm text-muted-foreground">
            {data.total > 0 && (
              <span data-testid="payments-to-assign-total">
                {t('dashboard.finance.paymentsToAssignTotal', {
                  count: data.total,
                  amount: formatCents(data.totalUnassignedCents, data.currency),
                })}
              </span>
            )}
            {data.otherCurrencyCount > 0 && (
              <span data-testid="payments-to-assign-other-currency">
                {t('dashboard.finance.otherCurrencyPayments', { count: data.otherCurrencyCount })}
              </span>
            )}
          </span>
        ) : undefined
      }
      footer={
        <CardFooter variant="divided">
          <Link
            to={viewAllTo}
            className={buttonVariants({ variant: 'link', size: 'xs' })}
            data-testid="payments-to-assign-view-all"
          >
            {t('dashboard.finance.viewAllInPayments')}
          </Link>
        </CardFooter>
      }
    >
      <ChartBody
        state={state}
        isEmpty={rows.length === 0}
        emptyText={t('dashboard.finance.noPaymentsToAssign')}
        height={TABLE_BODY_HEIGHT}
      >
        <Table data-testid="payments-to-assign-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t('dashboard.finance.columns.received')}</TableHead>
              <TableHead>{t('dashboard.finance.columns.payer')}</TableHead>
              <TableHead className="text-right">
                {t('dashboard.finance.columns.unassigned')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((payment) => (
              <TableRow
                key={payment.id}
                className={
                  canOpen(`/payments/received/${payment.id}`) ? 'cursor-pointer' : undefined
                }
                onClick={
                  canOpen(`/payments/received/${payment.id}`)
                    ? () => {
                        void navigate(`/payments/received/${payment.id}`);
                      }
                    : undefined
                }
              >
                <TableCell className="font-medium text-link whitespace-nowrap">
                  {formatDate(payment.receivedAt, timezone)}
                </TableCell>
                <TableCell className="max-w-48 truncate">
                  {payment.payerName ?? t('finance.payments.noPayer')}
                </TableCell>
                <TableCell className="text-right tabular-nums whitespace-nowrap">
                  {formatCents(payment.remainderCents, payment.currency)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ChartBody>
    </ChartCard>
  );
}
