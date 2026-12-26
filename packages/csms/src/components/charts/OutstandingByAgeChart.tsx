// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';
import { ChartCard } from './ChartCard';
import { ChartBody, CHART_HEIGHT, type QueryState } from './ChartBody';
import { formatCents } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import { CHART_COLORS, getGridColor } from '@/lib/chart-theme';

/** The buckets of `GET /v1/finance/outstanding-by-age`, in order. */
export const AGE_BUCKETS = ['notDue', 'days1To30', 'days31To60', 'days61To90', 'over90'] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export interface OutstandingByAgeData {
  currency: string;
  buckets: Array<{ bucket: AgeBucket; cents: number; count: number }>;
  totalCents: number;
  totalCount: number;
  /** Who owes the most, every open invoice of a customer added up. */
  customers: Array<{
    driverId: string | null;
    fleetId: string | null;
    name: string | null;
    cents: number;
    count: number;
  }>;
}

interface OutstandingByAgeChartProps {
  data: OutstandingByAgeData | undefined;
  state?: QueryState;
  /** The list of every open invoice. */
  viewAllTo: string;
}

/** What open invoices of every period still owe, by days past the due date. */
export function OutstandingByAgeChart({
  data,
  state,
  viewAllTo,
}: OutstandingByAgeChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const rows = useMemo(
    () =>
      AGE_BUCKETS.map(
        (bucket) =>
          data?.buckets.find((b) => b.bucket === bucket) ?? { bucket, cents: 0, count: 0 },
      ),
    [data],
  );
  const currency = data?.currency;
  const options = useMemo<ApexOptions>(() => {
    const money = (val: number): string => (currency != null ? formatCents(val, currency) : '');
    return {
      chart: {
        type: 'bar',
        toolbar: { show: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: {
        borderColor: getGridColor(isDark),
        xaxis: { lines: { show: true } },
        yaxis: { lines: { show: false } },
      },
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '60%' } },
      dataLabels: { enabled: false },
      xaxis: {
        type: 'category',
        categories: rows.map((r) => t(`dashboard.finance.ageBuckets.${r.bucket}`)),
        labels: { formatter: (val: string) => money(Number(val)) },
      },
      yaxis: { labels: { maxWidth: 140 } },
      tooltip: {
        y: {
          formatter: (val: number, opts?: { dataPointIndex?: number }) =>
            t('dashboard.finance.ageTooltip', {
              amount: money(val),
              count: rows[opts?.dataPointIndex ?? -1]?.count ?? 0,
            }),
        },
      },
      colors: [CHART_COLORS.warning],
      // Money labels on the value axis need room: fewer ticks on a phone, so
      // "$50.00" and "$100.00" never overlap.
      responsive: [
        { breakpoint: 768, options: { chart: { height: 250 }, xaxis: { tickAmount: 2 } } },
      ],
    };
  }, [isDark, rows, currency, t, i18n.language]);
  const series = useMemo(
    () => [{ name: t('dashboard.finance.outstanding'), data: rows.map((r) => r.cents) }],
    [t, rows],
  );
  return (
    <ChartCard
      title={t('dashboard.finance.outstandingByAge')}
      info={t('dashboard.finance.outstandingByAgeInfo')}
      footer={
        <CardFooter variant="divided">
          <Link to={viewAllTo} className={buttonVariants({ variant: 'link', size: 'xs' })}>
            {t('dashboard.finance.viewAllInInvoices')}
          </Link>
        </CardFooter>
      }
    >
      <ChartBody
        state={state}
        isEmpty={(data?.totalCount ?? 0) === 0}
        emptyText={t('dashboard.finance.noOpenInvoices')}
      >
        <ApexChart
          label={t('dashboard.finance.outstandingByAge')}
          options={options}
          series={series}
          type="bar"
          height={CHART_HEIGHT}
        />
        {data != null && (
          <p className="flex flex-wrap justify-between gap-2 text-sm" data-testid="age-total">
            <span className="font-medium">{t('dashboard.finance.outstanding')}</span>
            <span className="tabular-nums">
              {t('dashboard.finance.ageTotal', {
                amount: formatCents(data.totalCents, data.currency),
                count: data.totalCount,
              })}
            </span>
          </p>
        )}
        {data != null && data.customers.length > 0 && (
          <div className="mt-4 space-y-1 text-sm" data-testid="outstanding-customers">
            <p className="font-medium">{t('dashboard.finance.mostOwedBy')}</p>
            {data.customers.map((customer) => (
              <p
                key={customer.fleetId ?? customer.driverId ?? ''}
                className="flex justify-between gap-2"
              >
                {customer.name == null ? (
                  <span>{t('common.na')}</span>
                ) : (
                  <Link
                    to={`${viewAllTo}&search=${encodeURIComponent(customer.name)}`}
                    className="min-w-0 truncate text-link hover:underline"
                  >
                    {customer.name}
                  </Link>
                )}
                <span className="shrink-0 tabular-nums">
                  {t('dashboard.finance.ageTotal', {
                    amount: formatCents(customer.cents, data.currency),
                    count: customer.count,
                  })}
                </span>
              </p>
            ))}
          </div>
        )}
      </ChartBody>
    </ChartCard>
  );
}
