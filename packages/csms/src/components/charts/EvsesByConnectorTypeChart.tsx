// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  escapeChartText,
  getGridColor,
  valueAxis,
  barRowsResponsive,
  barRowsHeight,
} from '@/lib/chart-theme';
import { countText } from '@/lib/count-text';
import { formatNumber } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { useConnectorTypeLabel } from '@/hooks/use-connector-type-label';
import { ChartCard } from '@/components/charts/ChartCard';

export interface EvsesByConnectorTypePoint {
  connectorType: string;
  evseCount: number;
  connectorCount: number;
}

/** EVSEs per connector type (bars), connectors in the tooltip. */
export function EvsesByConnectorTypeChart({
  data,
  info,
  state,
}: {
  data: EvsesByConnectorTypePoint[];
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';

  const typeLabel = useConnectorTypeLabel();
  // The axis and the tooltip show the shared display name ("CCS1", "J1772",
  // "Other" for the grouped `unknown`). An unknown vendor value is station
  // data, and ApexCharts writes the tooltip titles (the x formatter and the
  // axis tooltip category) as HTML, so the labels are escaped (security
  // review AI-L1, the case 306 rule).
  const labels = useMemo(
    () => data.map((d) => escapeChartText(typeLabel(d.connectorType))),
    [data, typeLabel],
  );

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'bar',
        toolbar: { show: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      // Horizontal bars: each connector type name gets its own row on the
      // category axis, so full names never overlap however many types there
      // are or however narrow the card is.
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '60%' } },
      xaxis: {
        type: 'category',
        ...valueAxis(data.map((d) => d.evseCount)),
        categories: labels,
        title: { text: t('dashboard.chartEvses') },
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: {
        labels: { maxWidth: 200 },
      },
      dataLabels: { enabled: false },
      tooltip: {
        x: {
          formatter: (val: number, opts?: { dataPointIndex?: number }) =>
            labels[opts?.dataPointIndex ?? -1] ?? String(val),
        },
        y: {
          formatter: (val: number, opts?: { dataPointIndex?: number }) =>
            t('dashboard.connectorTypeTooltip', {
              evses: countText(t, 'evses', val),
              connectors: countText(
                t,
                'connectors',
                data[opts?.dataPointIndex ?? -1]?.connectorCount ?? 0,
              ),
            }),
        },
      },
      colors: [CHART_COLORS.secondary],
      responsive: barRowsResponsive(
        data.length,
        data.map((d) => d.evseCount),
        { rowHeight: 36 },
      ),
    }),
    [isDark, labels, data, t, i18n.language],
  );

  const series = useMemo(
    () => [{ name: t('dashboard.chartEvses'), data: data.map((d) => d.evseCount) }],
    [t, data],
  );

  return (
    <ChartCard title={t('dashboard.evsesByConnectorType')} info={info}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('dashboard.noEvses')}>
        <ApexChart
          label={t('dashboard.evsesByConnectorType')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(data.length, 36)}
        />
      </ChartBody>
    </ChartCard>
  );
}
