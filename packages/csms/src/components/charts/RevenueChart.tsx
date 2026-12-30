// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  getGridColor,
  formatChartDateLabel,
  categoryChartResponsive,
  axisTitle,
  categoryAxis,
  lineMarkers,
  valueAxis,
} from '@/lib/chart-theme';
import { formatCents } from '@/lib/formatting';
import { LoadingLogo } from '@/components/loading-logo';
import { CHART_HEIGHT, ChartBody, ChartPlaceholder, type QueryState } from './ChartBody';
import { ErrorState } from '@/components/ui/content-state';
import { ChartCard } from '@/components/charts/ChartCard';

interface RevenueChartProps {
  data: { date: string; revenueCents: number; sessionCount: number }[];
  /** Undefined while the currency loads or after it failed to load. */
  currency: string | undefined;
  currencyError?: boolean;
  onRetry?: () => void;
  title?: string;
  /** What the amounts are, in the tooltip and for screen readers: revenue, or a fleet's cost. */
  seriesName?: string;
  actions?: React.ReactNode;
  info?: string;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function RevenueChart({
  data,
  currency,
  currencyError = false,
  onRetry,
  title,
  seriesName,
  actions,
  info,
  state,
}: RevenueChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const resolvedTitle = title ?? t('charts.revenuePerDay');
  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'line',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      stroke: { curve: 'smooth', width: 2 },
      markers: lineMarkers(data.length),
      xaxis: {
        ...categoryAxis(data.map((d) => d.date)),
        labels: { formatter: formatChartDateLabel },
      },
      yaxis: {
        ...valueAxis(
          data.map((d) => d.revenueCents),
          { smallestStep: 100 },
        ),
        ...axisTitle(currency ?? '', (val) => (currency != null ? formatCents(val, currency) : '')),
      },
      tooltip: {
        y: {
          formatter: (val: number) => (currency != null ? formatCents(val, currency) : ''),
        },
      },
      colors: [CHART_COLORS.violet],
      responsive: categoryChartResponsive(data.length),
    }),
    [isDark, data, currency, i18n.language],
  );

  const series = useMemo(
    () => [{ name: seriesName ?? t('charts.revenue'), data: data.map((d) => d.revenueCents) }],
    [t, data, seriesName],
  );

  return (
    <ChartCard title={resolvedTitle} info={info} actions={actions}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('charts.noRevenueData')}>
        {currency == null && currencyError ? (
          <ChartPlaceholder>
            <ErrorState onRetry={onRetry} />
          </ChartPlaceholder>
        ) : currency == null ? (
          <ChartPlaceholder>
            <LoadingLogo size="inline" />
          </ChartPlaceholder>
        ) : (
          <ApexChart
            label={resolvedTitle}
            options={options}
            series={series}
            type="line"
            height={CHART_HEIGHT}
          />
        )}
      </ChartBody>
    </ChartCard>
  );
}
