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
  escapeChartText,
  valueAxis,
  barRowsResponsive,
  barRowsHeight,
} from '@/lib/chart-theme';
import { countText } from '@/lib/count-text';
import { formatNumber } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';

interface CityCounts {
  siteCount: number;
  stationCount: number;
}

export interface LocationsByCityData {
  cities: Array<CityCounts & { city: string | null }>;
  other: CityCounts;
}

/** Stations per city (horizontal bars), sites in the tooltip. */
export function LocationsByCityChart({
  data,
  info,
  state,
}: {
  data: LocationsByCityData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';

  const rows = useMemo(() => {
    const list = (data?.cities ?? []).map((c) => ({
      label: c.city ?? t('dashboard.unknownCity'),
      siteCount: c.siteCount,
      stationCount: c.stationCount,
    }));
    if (data != null && data.other.siteCount > 0) {
      list.push({ label: t('dashboard.otherCities'), ...data.other });
    }
    return list;
  }, [data, t]);

  const options = useMemo<ApexOptions>(
    () => ({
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
      xaxis: {
        type: 'category',
        ...valueAxis(rows.map((r) => r.stationCount)),
        categories: rows.map((r) => r.label),
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 150 } },
      dataLabels: { enabled: false },
      tooltip: {
        // Site and city names are user text; the tooltip title is HTML.
        x: { formatter: (val: string | number) => escapeChartText(val) },
        y: {
          formatter: (val: number, opts?: { dataPointIndex?: number }) =>
            t('dashboard.cityTooltip', {
              stations: countText(t, 'stations', val),
              sites: countText(t, 'sites', rows[opts?.dataPointIndex ?? -1]?.siteCount ?? 0),
            }),
        },
      },
      colors: [CHART_COLORS.accent],
      responsive: barRowsResponsive(
        rows.length,
        rows.map((r) => r.stationCount),
      ),
    }),
    [isDark, rows, t, i18n.language],
  );

  const series = useMemo(
    () => [{ name: t('dashboard.chartStations'), data: rows.map((r) => r.stationCount) }],
    [t, rows],
  );

  return (
    <ChartCard title={t('dashboard.locationsByCity')} info={info}>
      <ChartBody state={state} isEmpty={rows.length === 0} emptyText={t('dashboard.noLocations')}>
        <ApexChart
          label={t('dashboard.locationsByCity')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(rows.length)}
        />
      </ChartBody>
    </ChartCard>
  );
}
