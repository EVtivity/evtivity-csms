// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { DateRangeControl } from '@/components/DateRangeControl';
import { queryState } from '@/components/charts/ChartBody';
import {
  FinanceRevenueChart,
  type FinanceRevenueMonth,
} from '@/components/charts/FinanceRevenueChart';
import {
  OutstandingByAgeChart,
  type OutstandingByAgeData,
} from '@/components/charts/OutstandingByAgeChart';
import { StatCard, StatGrid } from '@/components/dashboard/StatCard';
import {
  FinanceOverdueInvoicesCard,
  type OverdueInvoiceRow,
} from '@/components/dashboard/FinanceOverdueInvoicesCard';
import {
  FinancePaymentsToAssignCard,
  type PaymentsToAssignData,
} from '@/components/dashboard/FinancePaymentsToAssignCard';
import { useDateRange } from '@/hooks/useDateRange';
import { api } from '@/lib/api';
import { formatCalendarDate, formatCents, formatNumberUpTo } from '@/lib/formatting';
import { financeLinks, periodChange, previousPeriod } from '@/lib/finance-dashboard';

/** `GET /v1/finance/summary`, the fields the cards show. */
export interface FinanceSummary {
  currency: string;
  issuedCount: number;
  invoiced: { grossCents: number };
  creditNotes: { count: number; grossCents: number };
  received: { totalCents: number };
  outstandingCents: number;
  overdue: { cents: number; count: number };
  unpaidCount: number;
  partiallyPaid: { count: number; cents: number };
  refunds: {
    providerCents: number;
    providerCount: number;
    recordedCents: number;
    recordedCount: number;
  } | null;
}

/** The default period: the last 30 days. */
const DEFAULT_PERIOD_DAYS = 30;
/** Rows of the two Dashboard tables. */
const TABLE_ROWS = 5;

/** The overdue invoices, longest past due first (the oldest due date). */
export const OVERDUE_INVOICES_URL = `/v1/invoices?paymentState=overdue&sort=dueAt&order=asc&page=1&limit=${String(TABLE_ROWS)}`;
export const PAYMENTS_TO_ASSIGN_URL = `/v1/finance/payments-to-assign?page=1&limit=${String(TABLE_ROWS)}`;

function summaryUrl(from: string, to: string): string {
  return `/v1/finance/summary?from=${from}&to=${to}`;
}

interface FinanceSectionProps {
  /** payments:read: the Refunds card and Payments to Assign. */
  canReadPayments: boolean;
}

/**
 * The finance cards of the Dashboard (invoices:read, all sites): the money
 * of a period against the period before, the open invoices of every period,
 * revenue by month and the invoices and payments that need action.
 */
export function FinanceSection({ canReadPayments }: FinanceSectionProps): React.JSX.Element {
  const { t } = useTranslation();
  const range = useDateRange(DEFAULT_PERIOD_DAYS);
  const from = range.effectiveFrom;
  const to = range.effectiveTo;
  const previous = previousPeriod(from, to);
  const [now] = useState(() => new Date());

  const summary = useQuery({
    queryKey: ['finance', 'summary', from, to],
    queryFn: () => api.get<FinanceSummary>(summaryUrl(from, to)),
  });
  const previousSummary = useQuery({
    queryKey: ['finance', 'summary', previous.from, previous.to],
    queryFn: () => api.get<FinanceSummary>(summaryUrl(previous.from, previous.to)),
  });
  const revenue = useQuery({
    queryKey: ['finance', 'revenue', 'month'],
    queryFn: () =>
      api.get<{ currency: string; rows: FinanceRevenueMonth[] }>(
        '/v1/finance/revenue?groupBy=month',
      ),
  });
  const age = useQuery({
    queryKey: ['finance', 'outstanding-by-age'],
    queryFn: () => api.get<OutstandingByAgeData>('/v1/finance/outstanding-by-age'),
  });
  const overdue = useQuery({
    queryKey: ['invoices', 'dashboard-overdue'],
    queryFn: () => api.get<{ data: OverdueInvoiceRow[]; total: number }>(OVERDUE_INVOICES_URL),
  });
  const toAssign = useQuery({
    queryKey: ['finance', 'payments-to-assign', TABLE_ROWS],
    queryFn: () => api.get<PaymentsToAssignData>(PAYMENTS_TO_ASSIGN_URL),
    enabled: canReadPayments,
  });

  const links = financeLinks({ from, to });
  const data = summary.data;
  const currency = data?.currency ?? '';
  const state = queryState(summary);
  const money = (cents: number | undefined): string => formatCents(cents ?? 0, currency);
  const previousRange = {
    from: formatCalendarDate(previous.from),
    to: formatCalendarDate(previous.to),
  };

  function link(to: string, label: string): React.JSX.Element {
    return (
      <Link to={to} className={buttonVariants({ variant: 'link', size: 'xs' })}>
        {label}
      </Link>
    );
  }

  /** The change of a period figure against the previous period, in words. */
  function changeLine(pick: (s: FinanceSummary) => number, testId: string): React.ReactNode {
    if (data == null || previousSummary.data == null) return null;
    const change = periodChange(pick(data), pick(previousSummary.data));
    const value = change == null ? '' : `${formatNumberUpTo(Math.abs(change), 1)}%`;
    const key =
      change == null
        ? 'dashboard.finance.changeNoBase'
        : change > 0
          ? 'dashboard.finance.changeUp'
          : change < 0
            ? 'dashboard.finance.changeDown'
            : 'dashboard.finance.changeNone';
    return (
      <p className="text-xs text-muted-foreground" data-testid={testId}>
        {t(key, { value })}
      </p>
    );
  }

  const refunds = data?.refunds;
  return (
    <section
      className="space-y-4"
      data-testid="dashboard-finance"
      aria-labelledby="finance-heading"
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0 space-y-1">
          <h2 id="finance-heading" className="text-xl font-semibold">
            {t('dashboard.finance.title')}
          </h2>
          {data != null && (
            <p className="text-sm text-muted-foreground">
              {t('dashboard.finance.subtitle', { currency: data.currency })}
            </p>
          )}
        </div>
        <DateRangeControl
          days={range.days}
          from={range.customFrom}
          to={range.customTo}
          onPresetChange={range.handlePreset}
          onCustomChange={range.handleCustom}
        />
      </div>

      <StatGrid>
        <StatCard
          title={t('dashboard.finance.invoiced')}
          value={money(data?.invoiced.grossCents)}
          info={t('dashboard.finance.invoicedInfo', previousRange)}
          state={state}
          extra={
            <>
              {changeLine((s) => s.invoiced.grossCents, 'finance-invoiced-change')}
              {link(links.invoiced, t('dashboard.finance.viewInvoices'))}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.received')}
          value={money(data?.received.totalCents)}
          info={t('dashboard.finance.receivedInfo', previousRange)}
          state={state}
          extra={
            <>
              {changeLine((s) => s.received.totalCents, 'finance-received-change')}
              {link(links.received, t('dashboard.finance.viewPayments'))}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.outstanding')}
          value={money(data?.outstandingCents)}
          info={t('dashboard.finance.outstandingInfo')}
          state={state}
          extra={
            <>
              <p className="text-xs text-muted-foreground">
                {t('dashboard.finance.openInvoices', { count: data?.unpaidCount ?? 0 })}
              </p>
              {link(links.outstanding, t('dashboard.finance.viewInvoices'))}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.overdue')}
          value={money(data?.overdue.cents)}
          info={t('dashboard.finance.overdueInfo')}
          state={state}
          extra={
            <>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-muted-foreground">
                  {t('dashboard.finance.pastDue', { count: data?.overdue.count ?? 0 })}
                </p>
                {(data?.overdue.count ?? 0) > 0 && (
                  <Badge variant="destructive" data-testid="finance-needs-action">
                    {t('dashboard.finance.needsAction')}
                  </Badge>
                )}
              </div>
              {link(links.overdue, t('dashboard.finance.viewInvoices'))}
            </>
          }
        />
      </StatGrid>

      <StatGrid>
        <StatCard
          title={t('dashboard.finance.invoicesIssued')}
          value={String(data?.issuedCount ?? 0)}
          info={t('dashboard.finance.invoicesIssuedInfo')}
          state={state}
          extra={link(links.issued, t('dashboard.finance.viewInvoices'))}
        />
        <StatCard
          title={t('dashboard.finance.partiallyPaid')}
          value={String(data?.partiallyPaid.count ?? 0)}
          info={t('dashboard.finance.partiallyPaidInfo')}
          state={state}
          extra={
            <>
              <p className="text-xs text-muted-foreground">
                {t('dashboard.finance.stillOwed', { amount: money(data?.partiallyPaid.cents) })}
              </p>
              {link(links.partiallyPaid, t('dashboard.finance.viewInvoices'))}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.creditNotes')}
          value={String(data?.creditNotes.count ?? 0)}
          info={t('dashboard.finance.creditNotesInfo')}
          state={state}
          extra={
            <>
              <p className="text-xs text-muted-foreground">{money(data?.creditNotes.grossCents)}</p>
              {link(links.creditNotes, t('dashboard.finance.viewInvoices'))}
            </>
          }
        />
        {canReadPayments && (
          <StatCard
            title={t('dashboard.finance.refunds')}
            value={String((refunds?.providerCount ?? 0) + (refunds?.recordedCount ?? 0))}
            info={t('dashboard.finance.refundsInfo')}
            state={state}
            extra={
              <>
                <p className="text-xs text-muted-foreground">
                  {money((refunds?.providerCents ?? 0) + (refunds?.recordedCents ?? 0))}
                </p>
                {link(links.refunds, t('dashboard.finance.viewPayments'))}
              </>
            }
          />
        )}
      </StatGrid>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <FinanceRevenueChart
            months={revenue.data?.rows ?? []}
            currency={revenue.data?.currency}
            state={queryState(revenue)}
          />
        </div>
        <div className="min-w-0">
          <OutstandingByAgeChart
            data={age.data}
            state={queryState(age)}
            viewAllTo={links.outstanding}
          />
        </div>
      </div>

      <div className={`grid grid-cols-1 gap-4 ${canReadPayments ? 'lg:grid-cols-2' : ''}`}>
        <div className="min-w-0">
          <FinanceOverdueInvoicesCard
            invoices={overdue.data?.data ?? []}
            state={queryState(overdue)}
            viewAllTo={links.overdue}
            now={now}
          />
        </div>
        {canReadPayments && (
          <div className="min-w-0">
            <FinancePaymentsToAssignCard
              data={toAssign.data}
              state={queryState(toAssign)}
              viewAllTo={links.paymentsToAssign}
            />
          </div>
        )}
      </div>
    </section>
  );
}
