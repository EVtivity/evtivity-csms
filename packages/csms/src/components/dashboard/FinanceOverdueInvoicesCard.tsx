// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { Badge } from '@/components/ui/badge';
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
import { overdueDays } from '@/lib/finance-dashboard';

/** The fields of a `GET /v1/invoices` row the card shows. */
export interface OverdueInvoiceRow {
  id: string;
  invoiceNumber: string;
  recipientName: string | null;
  dueAt: string | null;
  currency: string;
  outstandingCents: number;
}

/** Card body height while loading, failed or empty: about five table rows. */
const TABLE_BODY_HEIGHT = 240;

interface FinanceOverdueInvoicesCardProps {
  invoices: OverdueInvoiceRow[];
  state: QueryState;
  viewAllTo: string;
  /** The clock the overdue days are counted at. */
  now: Date;
}

/**
 * The invoices longest past their due date, at most five. Three columns, so the amount shows
 * in half a page: the recipient stands under the number, the days overdue under the date.
 */
export function FinanceOverdueInvoicesCard({
  invoices,
  state,
  viewAllTo,
  now,
}: FinanceOverdueInvoicesCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useCompanyTimezone();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  return (
    <ChartCard
      title={t('dashboard.finance.overdueInvoices')}
      info={t('dashboard.finance.overdueInvoicesInfo')}
      footer={
        <CardFooter variant="divided">
          <Link
            to={viewAllTo}
            className={buttonVariants({ variant: 'link', size: 'xs' })}
            data-testid="overdue-invoices-view-all"
          >
            {t('dashboard.finance.viewAllInInvoices')}
          </Link>
        </CardFooter>
      }
    >
      <ChartBody
        state={state}
        isEmpty={invoices.length === 0}
        emptyText={t('dashboard.finance.noOverdueInvoices')}
        height={TABLE_BODY_HEIGHT}
      >
        <Table data-testid="overdue-invoices-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t('dashboard.finance.columns.invoice')}</TableHead>
              <TableHead>{t('dashboard.finance.columns.due')}</TableHead>
              <TableHead className="text-right">
                {t('dashboard.finance.columns.outstanding')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invoices.map((invoice) => (
              <TableRow
                key={invoice.id}
                className={canOpen(`/invoices/${invoice.id}`) ? 'cursor-pointer' : undefined}
                onClick={
                  canOpen(`/invoices/${invoice.id}`)
                    ? () => {
                        void navigate(`/invoices/${invoice.id}`);
                      }
                    : undefined
                }
              >
                <TableCell className="font-medium text-link whitespace-nowrap">
                  {invoice.invoiceNumber}
                  <span className="block max-w-48 truncate font-normal text-muted-foreground">
                    {invoice.recipientName ?? t('common.na')}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {invoice.dueAt == null ? (
                    t('common.na')
                  ) : (
                    <span className="flex flex-col items-start gap-1">
                      {formatDate(invoice.dueAt, timezone)}
                      <Badge variant="destructive">
                        {t('dashboard.finance.daysOverdue', {
                          count: overdueDays(invoice.dueAt, now),
                        })}
                      </Badge>
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums whitespace-nowrap">
                  {formatCents(invoice.outstandingCents, invoice.currency)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ChartBody>
    </ChartCard>
  );
}
