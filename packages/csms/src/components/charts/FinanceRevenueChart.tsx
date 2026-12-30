// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { ChartCard } from './ChartCard';
import { ChartBody, ChartFill, type QueryState } from './ChartBody';
import { formatCalendarDate, formatCents } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  getGridColor,
  phoneAxisResponsive,
  categoryAxis,
  valueAxis,
} from '@/lib/chart-theme';

/** One month of `GET /v1/finance/revenue?groupBy=month`. */
export interface FinanceRevenueMonth {
  /** `YYYY-MM`. */
  key: string;
  grossCents: number;
  receivedCents: number;
}

interface FinanceRevenueChartProps {
  months: FinanceRevenueMonth[];
  /** The company currency of every amount; undefined while it loads. */
  currency: string | undefined;
  state?: QueryState;
}

/** The month name of a `YYYY-MM` key in the UI language, such as "Nov 26". */
export function revenueMonthLabel(key: string): string {
  return formatCalendarDate(`${key}-01`, { month: 'short', year: '2-digit', day: undefined });
}

/** Invoiced (invoices minus credit notes) and received money per month, side by side. */
export function FinanceRevenueChart({
  months,
  currency,
  state,
}: FinanceRevenueChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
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
      grid: { borderColor: getGridColor(isDark) },
      plotOptions: { bar: { borderRadius: 4, columnWidth: '70%' } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      xaxis: categoryAxis(months.map((m) => revenueMonthLabel(m.key))),
      yaxis: {
        ...valueAxis(
          months.flatMap((m) => [m.grossCents, m.receivedCents]),
          { smallestStep: 100 },
        ),
        labels: { formatter: money },
      },
      tooltip: { y: { formatter: money } },
      colors: [CHART_COLORS.primary, CHART_COLORS.success],
      responsive: [phoneAxisResponsive(months.length)],
    };
  }, [isDark, months, currency, i18n.language]);
  const series = useMemo(
    () => [
      { name: t('dashboard.finance.invoiced'), data: months.map((m) => m.grossCents) },
      { name: t('dashboard.finance.received'), data: months.map((m) => m.receivedCents) },
    ],
    [t, months],
  );
  return (
    <ChartCard
      title={t('dashboard.finance.revenueByMonth')}
      info={t('dashboard.finance.revenueByMonthInfo')}
      contentClassName="flex flex-col"
    >
      <ChartBody
        state={state}
        isEmpty={months.length === 0}
        emptyText={t('dashboard.finance.noRevenue')}
      >
        <ChartFill>
          {(height) => (
            <ApexChart
              label={t('dashboard.finance.revenueByMonth')}
              options={options}
              series={series}
              type="bar"
              height={height}
            />
          )}
        </ChartFill>
      </ChartBody>
    </ChartCard>
  );
}
