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
import { formatNumber, formatPercentFixed, formatPercentUpTo } from '@/lib/formatting';
import { formatSimData, maskIccid } from '@/components/sim/sim-connectivity';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import {
  SIM_NEAR_LIMIT_PERCENT,
  type SimDashboardData,
  type SimDashboardLimitSim,
} from './sim-dashboard-data';

/** The bar name of a SIM: its label, else its station, else its masked ICCID. */
export function simBarLabel(sim: SimDashboardLimitSim): string {
  return sim.label ?? sim.stationOcppId ?? maskIccid(sim.iccid);
}

/** Red at or over the limit, amber from 80 percent, else blue. */
export function simLimitColor(usedPercent: number): string {
  if (usedPercent >= 100) return CHART_COLORS.destructive;
  if (usedPercent >= SIM_NEAR_LIMIT_PERCENT) return CHART_COLORS.warning;
  return CHART_COLORS.primary;
}

/**
 * The active SIMs with the highest share of their data limit used, from the
 * last Refresh of each: one bar each, colored by how close it is.
 */
export function SimDataLimitChart({
  data,
  info,
  state,
}: {
  data: SimDashboardData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const limit = data?.dataLimit;
  const sims = useMemo(() => limit?.sims ?? [], [limit]);
  const categories = useMemo(() => sims.map((s) => escapeChartText(simBarLabel(s))), [sims]);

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
      plotOptions: {
        bar: { horizontal: true, borderRadius: 4, barHeight: '60%', distributed: true },
      },
      xaxis: {
        type: 'category',
        ...valueAxis(sims.map((s) => s.usedPercent)),
        categories,
        labels: { formatter: (val: string) => formatPercentFixed(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      dataLabels: { enabled: false },
      legend: { show: false },
      tooltip: {
        y: {
          formatter: (val: number, opts?: { dataPointIndex?: number }) => {
            const sim = sims[opts?.dataPointIndex ?? -1];
            const share = formatPercentUpTo(val, 2);
            return sim == null
              ? share
              : escapeChartText(
                  t('dashboard.sims.usedOfLimit', {
                    share,
                    used: formatSimData(sim.usedBytes, sim.provider),
                    limit: formatSimData(sim.limitBytes, sim.provider),
                  }),
                );
          },
        },
      },
      colors: sims.map((s) => simLimitColor(s.usedPercent)),
      responsive: barRowsResponsive(
        sims.length,
        sims.map((s) => s.usedPercent),
        { label: (val) => formatPercentFixed(val, 0) },
      ),
    }),
    [isDark, categories, sims, t, i18n.language],
  );

  const series = useMemo(
    () => [
      {
        name: escapeChartText(t('dashboard.sims.usedShare')),
        data: sims.map((s) => s.usedPercent),
      },
    ],
    [t, sims],
  );

  return (
    <ChartCard
      title={t('dashboard.sims.dataLimitTitle')}
      info={info}
      description={
        limit == null
          ? undefined
          : t('dashboard.sims.limitSummary', {
              over: formatNumber(limit.overLimit, 0),
              near: formatNumber(limit.nearLimit, 0),
              count: limit.withLimit,
            })
      }
      testId="sim-data-limit-chart"
    >
      <ChartBody state={state} isEmpty={sims.length === 0} emptyText={t('dashboard.sims.noLimits')}>
        <ApexChart
          label={t('dashboard.sims.dataLimitTitle')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(sims.length)}
        />
      </ChartBody>
    </ChartCard>
  );
}
