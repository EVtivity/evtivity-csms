// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { DateRangeControl } from '@/components/DateRangeControl';
import { queryState } from '@/components/charts/ChartBody';
import { StatCard, StatGrid } from '@/components/dashboard/StatCard';
import { DashboardSectionHeader } from '@/components/dashboard/DashboardSectionHeader';
import { FinanceRevenueCards } from '@/components/dashboard/FinanceRevenueCards';
import { useDateRange } from '@/hooks/useDateRange';
import { api } from '@/lib/api';
import { formatCalendarDate, formatCents, formatPercentUpTo } from '@/lib/formatting';
import { financeLinks, periodChange, previousPeriod } from '@/lib/finance-dashboard';

/** `GET /v1/finance/summary`, the fields the cards show. */
export interface FinanceSummary {
  currency: string;
  issuedCount: number;
  invoiced: { grossCents: number };
  creditNotes: { count: number; grossCents: number };
  received: { totalCents: number; otherCurrencyCount: number };
  outstandingCents: number;
  overdue: { cents: number; count: number };
  unpaidCount: number;
  /** Open invoices in another currency, in none of the amounts; an API of v0.1.56 sends none. */
  otherCurrencies?: Array<{ currency: string; openCount: number; overdueCount: number }>;
  partiallyPaid: { count: number; cents: number };
  refunds: {
    providerCents: number;
    providerCount: number;
    recordedCents: number;
    recordedCount: number;
  } | null;
  /** Fleet sessions no invoice holds yet; null without payments:read. */
  notInvoiced: { cents: number; count: number } | null;
}

/** The default period: the last 30 days. */
const DEFAULT_PERIOD_DAYS = 30;
function summaryUrl(from: string, to: string): string {
  return `/v1/finance/summary?from=${from}&to=${to}`;
}

interface FinanceSectionProps {
  /** payments:read: the session revenue cards and the Refunds card. */
  canReadPayments: boolean;
}

/**
 * The finance stat cards of the Finance Manager's Dashboard (invoices:read, all sites):
 * the session revenue of the period (payments:read), the invoiced and received money
 * of a period against the period before and the open invoices of every period.
 * The finance charts and tables are layout panels (`FinanceRevenueWidget` and
 * the others), so a user moves and hides them like every other panel.
 */
export function FinanceSection({ canReadPayments }: FinanceSectionProps): React.JSX.Element {
  const { t } = useTranslation();
  const range = useDateRange(DEFAULT_PERIOD_DAYS);
  const from = range.effectiveFrom;
  const to = range.effectiveTo;
  const previous = previousPeriod(from, to);

  const summary = useQuery({
    queryKey: ['finance', 'summary', from, to],
    queryFn: () => api.get<FinanceSummary>(summaryUrl(from, to)),
  });
  const previousSummary = useQuery({
    queryKey: ['finance', 'summary', previous.from, previous.to],
    queryFn: () => api.get<FinanceSummary>(summaryUrl(previous.from, previous.to)),
  });
  const data = summary.data;
  const links = financeLinks({ from, to }, data?.currency);
  const currency = data?.currency ?? '';
  const state = queryState(summary);
  const money = (cents: number | undefined): string => formatCents(cents ?? 0, currency);
  const previousRange = {
    // In a sentence: a short month ends in a dot in German ("27. Nov."), before the dot of the text.
    from: formatCalendarDate(previous.from, { dateStyle: 'medium' }),
    to: formatCalendarDate(previous.to, { dateStyle: 'medium' }),
  };

  // The whole card links to its filtered list, named by its title and target.
  const toInvoices = (to: string) => ({
    linkTo: to,
    linkLabel: t('dashboard.finance.viewInvoices'),
  });
  const toPayments = (to: string) => ({
    linkTo: to,
    linkLabel: t('dashboard.finance.viewPayments'),
  });

  /** The change of a period figure against the previous period, in words. */
  function changeLine(pick: (s: FinanceSummary) => number, testId: string): React.ReactNode {
    if (data == null || previousSummary.data == null) return null;
    const change = periodChange(pick(data), pick(previousSummary.data));
    const value = change == null ? '' : formatPercentUpTo(Math.abs(change), 1);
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

  /** One line per currency whose open or overdue invoices the figure leaves out. */
  function otherCurrencyLines(count: 'openCount' | 'overdueCount'): React.ReactNode {
    return data?.otherCurrencies
      ?.filter((other) => other[count] > 0)
      .map((other) => (
        <p key={other.currency} data-testid={`finance-${count}-${other.currency}`}>
          {t('dashboard.finance.otherCurrencyInvoices', {
            count: other[count],
            currency: other.currency,
          })}
        </p>
      ));
  }

  const refunds = data?.refunds;
  return (
    <section
      className="space-y-4"
      data-testid="dashboard-finance"
      aria-labelledby="finance-heading"
    >
      <DashboardSectionHeader
        headingId="finance-heading"
        title={t('dashboard.finance.title')}
        subtitle={
          data != null ? t('dashboard.finance.subtitle', { currency: data.currency }) : undefined
        }
        actions={
          <DateRangeControl
            days={range.days}
            timezone={range.timezone}
            from={range.customFrom}
            to={range.customTo}
            onPresetChange={range.handlePreset}
            onCustomChange={range.handleCustom}
          />
        }
      />

      {canReadPayments && <FinanceRevenueCards from={from} to={to} />}

      <StatGrid>
        <StatCard
          title={t('dashboard.finance.invoiced')}
          value={money(data?.invoiced.grossCents)}
          info={t('dashboard.finance.invoicedInfo', previousRange)}
          state={state}
          {...toInvoices(links.invoiced)}
          extra={changeLine((s) => s.invoiced.grossCents, 'finance-invoiced-change')}
        />
        <StatCard
          title={t('dashboard.finance.received')}
          value={money(data?.received.totalCents)}
          info={t('dashboard.finance.receivedInfo', previousRange)}
          state={state}
          // The Payments page needs payments:read.
          {...(canReadPayments ? toPayments(links.received) : {})}
          extra={
            <>
              {changeLine((s) => s.received.totalCents, 'finance-received-change')}
              {(data?.received.otherCurrencyCount ?? 0) > 0 && (
                <p data-testid="finance-received-other-currency">
                  {t('dashboard.finance.otherCurrencyPayments', {
                    count: data?.received.otherCurrencyCount ?? 0,
                  })}
                </p>
              )}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.outstanding')}
          value={money(data?.outstandingCents)}
          info={t('dashboard.finance.outstandingInfo')}
          state={state}
          {...toInvoices(links.outstanding)}
          extra={
            <>
              <p>{t('dashboard.finance.openInvoices', { count: data?.unpaidCount ?? 0 })}</p>
              {otherCurrencyLines('openCount')}
              {(data?.notInvoiced?.count ?? 0) > 0 && (
                <p data-testid="finance-not-invoiced">
                  {t('dashboard.finance.notInvoiced', {
                    amount: money(data?.notInvoiced?.cents),
                    count: data?.notInvoiced?.count ?? 0,
                  })}
                </p>
              )}
            </>
          }
        />
        <StatCard
          title={t('dashboard.finance.overdue')}
          value={money(data?.overdue.cents)}
          info={t('dashboard.finance.overdueInfo')}
          state={state}
          {...toInvoices(links.overdue)}
          extra={
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span>{t('dashboard.finance.pastDue', { count: data?.overdue.count ?? 0 })}</span>
                {(data?.overdue.count ?? 0) > 0 && (
                  <Badge variant="destructive" data-testid="finance-needs-action">
                    {t('dashboard.finance.needsAction')}
                  </Badge>
                )}
              </div>
              {otherCurrencyLines('overdueCount')}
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
          {...toInvoices(links.issued)}
        />
        <StatCard
          title={t('dashboard.finance.partiallyPaid')}
          value={String(data?.partiallyPaid.count ?? 0)}
          info={t('dashboard.finance.partiallyPaidInfo')}
          state={state}
          {...toInvoices(links.partiallyPaid)}
          extra={t('dashboard.finance.stillOwed', { amount: money(data?.partiallyPaid.cents) })}
        />
        <StatCard
          title={t('dashboard.finance.creditNotes')}
          value={String(data?.creditNotes.count ?? 0)}
          info={t('dashboard.finance.creditNotesInfo')}
          state={state}
          {...toInvoices(links.creditNotes)}
          extra={money(data?.creditNotes.grossCents)}
        />
        {canReadPayments && (
          <StatCard
            title={t('dashboard.finance.refunds')}
            value={String((refunds?.providerCount ?? 0) + (refunds?.recordedCount ?? 0))}
            info={t('dashboard.finance.refundsInfo')}
            state={state}
            {...toPayments(links.refunds)}
            extra={money((refunds?.providerCents ?? 0) + (refunds?.recordedCents ?? 0))}
          />
        )}
      </StatGrid>
    </section>
  );
}
