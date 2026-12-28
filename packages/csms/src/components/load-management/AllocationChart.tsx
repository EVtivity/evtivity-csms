// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The limits load management sent at this site over a range, read from the
// allocation log: one step line per station limit and per EVSE limited on
// its own, the site limit as a reference line, the sessions and their tariffs
// below, and the CSV export of the same range.

import { useMemo, useState } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { Select } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Info } from 'lucide-react';
import { ExportButton } from '@/components/export-button';
import { ChartBody } from '@/components/charts/ChartBody';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useAuth, useHasPermission } from '@/lib/auth';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
import { formatNumber } from '@/lib/formatting';
import { formatChartTime, formatDateTime } from '@/lib/timezone';
import {
  COMPACT_CHART_BREAKPOINT,
  PHONE_CHART_BREAKPOINT,
  REFERENCE_LINE_COLOR,
  SERIES_COLORS,
  SERIES_OTHER_COLOR,
  escapeChartText,
  getGridColor,
} from '@/lib/chart-theme';
import {
  allocationReplyText,
  buildAllocationChartData,
  chartStartMs,
  seriesLabel,
  type AllocationPoint,
  type AllocationSeriesResponse,
} from './allocation-chart-data';
import { AllocationTimeline, type TimelinePart } from './AllocationTimeline';
import { useListPage } from '@/hooks/use-list-page';

/** Sessions per page of the session and tariff table. */

const RANGES = { '6h': 6, '24h': 24, '7d': 168 } as const;
type RangeKey = keyof typeof RANGES;

interface AllocationChartProps {
  siteId: string;
  timezone: string;
}

/** The query range for a preset, ending at the current minute (stable within a minute). */
function rangeOf(key: RangeKey, nowMs: number): { from: string; to: string } {
  const to = Math.ceil(nowMs / 60_000) * 60_000;
  return {
    from: new Date(to - RANGES[key] * 3_600_000).toISOString(),
    to: new Date(to).toISOString(),
  };
}

export function AllocationChart({ siteId, timezone }: AllocationChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const mode = isDark ? 'dark' : 'light';
  const canReadSessions = useHasPermission('sessions:read');
  const [rangeKey, setRangeKey] = useState<RangeKey>('24h');
  // The session table page; another range starts at page 1 again.
  const {
    page: requestedPage,
    setPage: setTimelinePage,
    pageSize: timelinePageSize,
    pageCount: timelinePageCount,
  } = useListPage(rangeKey);
  const range = rangeOf(rangeKey, Date.now());
  const params = new URLSearchParams(range).toString();

  const seriesQuery = useQuery({
    queryKey: ['sites', siteId, 'load-management', 'allocations', 'series', range.from, range.to],
    queryFn: () =>
      api.get<AllocationSeriesResponse>(
        `/v1/sites/${siteId}/load-management/allocations/series?${params}`,
      ),
    staleTime: 10_000,
  });
  const timelineQuery = useQuery({
    queryKey: [
      'sites',
      siteId,
      'load-management',
      'allocations',
      'sessions',
      range.from,
      range.to,
      requestedPage,
      timelinePageSize,
    ],
    queryFn: () =>
      api.get<{ parts: TimelinePart[]; total?: number }>(
        `/v1/sites/${siteId}/load-management/allocations/sessions?${params}&page=${String(requestedPage)}&limit=${String(timelinePageSize)}`,
      ),
    staleTime: 10_000,
    enabled: canReadSessions,
    placeholderData: keepPreviousData,
  });
  const timelineTotalPages = timelinePageCount(timelineQuery.data?.total ?? 0);
  // A list that shrank past the page shows its last page.
  const shownPage = Math.min(requestedPage, timelineTotalPages);
  if (shownPage !== requestedPage && !timelineQuery.isPlaceholderData) {
    setTimelinePage(shownPage);
  }

  const endMs = new Date(range.to).getTime();
  const rangeStartMs = new Date(range.from).getTime();
  const chartSeries = useMemo(
    () =>
      buildAllocationChartData(
        Array.isArray(seriesQuery.data?.series) ? seriesQuery.data.series : [],
        Math.min(endMs, Date.now()),
        (item) => seriesLabel(item, (n) => t('loadManagement.chart.evse', { number: n })),
        t('loadManagement.chart.other'),
        SERIES_COLORS.light.length,
      ),
    [seriesQuery.data, endMs, t],
  );
  // A reply of another shape (an older API) draws no reference line.
  const references = (seriesQuery.data as Partial<AllocationSeriesResponse> | undefined)
    ?.references;
  const siteLimitKw = references?.siteLimitKw ?? null;

  const options = useMemo<ApexOptions>(() => {
    // The axis reaches the site limit, else its line lies above the plot and is never seen.
    const powerAxis = {
      min: 0,
      ...(siteLimitKw != null
        ? {
            max: (dataMax: number) =>
              Math.max(Number.isFinite(dataMax) ? dataMax : 0, siteLimitKw * 1.05),
            forceNiceScale: true,
          }
        : {}),
    };
    const pointText = (point: AllocationPoint | null | undefined): string =>
      point == null
        ? ''
        : [t(`loadManagement.reasons.${point.reason}`), allocationReplyText(t, point)].join(' · ');
    return {
      chart: {
        type: 'line',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
        animations: { enabled: false },
      },
      theme: { mode },
      colors: chartSeries.map((s, i) =>
        s.other ? SERIES_OTHER_COLOR[mode] : (SERIES_COLORS[mode][i] ?? SERIES_OTHER_COLOR[mode]),
      ),
      stroke: { width: 2, curve: 'stepline' },
      markers: { size: 0 },
      dataLabels: { enabled: false },
      // Left padding keeps the first time label in view (it was cut off at the plot edge).
      grid: { borderColor: getGridColor(isDark), strokeDashArray: 4, padding: { left: 24 } },
      legend: {
        show: true,
        showForSingleSeries: true,
        position: 'bottom',
        horizontalAlign: 'left',
      },
      annotations: {
        yaxis:
          siteLimitKw != null
            ? [
                {
                  y: siteLimitKw,
                  borderColor: REFERENCE_LINE_COLOR[mode],
                  strokeDashArray: 6,
                  label: {
                    text: escapeChartText(
                      t('loadManagement.chart.siteLimit', { kw: formatNumber(siteLimitKw, 1) }),
                    ),
                  },
                },
              ]
            : [],
      },
      xaxis: {
        type: 'datetime',
        min: chartStartMs(chartSeries, rangeStartMs, Math.min(endMs, Date.now())),
        labels: {
          datetimeUTC: false,
          // Short ticks (no year or seconds): the full date and time made each label so long
          // that on a phone the rotated labels left the plot area almost no height.
          formatter: (_value: string, timestamp?: number) =>
            timestamp == null ? '' : formatChartTime(timestamp, timezone),
          hideOverlappingLabels: true,
        },
      },
      yaxis: {
        ...powerAxis,
        title: { text: t('charts.kW') },
        labels: { formatter: (val: number) => formatNumber(val, 0) },
      },
      responsive: [
        {
          breakpoint: COMPACT_CHART_BREAKPOINT,
          options: { legend: { height: 48 } },
        },
        {
          breakpoint: PHONE_CHART_BREAKPOINT,
          options: {
            chart: { height: 360 },
            legend: { height: 48, fontSize: '11px' },
            xaxis: { tickAmount: 3, labels: { rotate: 0 } },
            yaxis: { ...powerAxis, title: { text: '' } },
          },
        },
      ],
      tooltip: {
        shared: false,
        intersect: false,
        x: {
          formatter: (val: number) => formatDateTime(new Date(val).toISOString(), timezone),
        },
        y: {
          formatter: (
            val: number | null,
            opts?: { seriesIndex?: number; dataPointIndex?: number },
          ) => {
            if (val == null) return '-';
            const point = chartSeries[opts?.seriesIndex ?? -1]?.points[opts?.dataPointIndex ?? -1];
            const detail = pointText(point);
            const value = t('charts.powerValue', { value: formatNumber(val, 1) });
            // Reason and reply labels are translations, the series names user text.
            return escapeChartText(detail === '' ? value : `${value} (${detail})`);
          },
        },
      },
    };
  }, [chartSeries, endMs, isDark, mode, rangeStartMs, siteLimitKw, t, timezone]);

  const series = useMemo(
    () => chartSeries.map((s) => ({ name: escapeChartText(s.name), data: s.data })),
    [chartSeries],
  );

  return (
    <TabPanel
      data-testid="allocation-chart"
      title={t('loadManagement.chart.title')}
      bodyClassName="space-y-4"
      actions={
        <>
          <Select
            aria-label={t('loadManagement.chart.range')}
            className="w-auto"
            value={rangeKey}
            onChange={(e) => {
              setRangeKey(e.target.value as RangeKey);
            }}
          >
            {(Object.keys(RANGES) as RangeKey[]).map((key) => (
              <option key={key} value={key}>
                {t(`loadManagement.chart.ranges.${key}`)}
              </option>
            ))}
          </Select>
          <ExportButton
            label={t('loadManagement.chart.export')}
            onClick={() => {
              downloadApiFile(
                `/v1/sites/${siteId}/load-management/allocations/export?${params}`,
                `load-allocations-${siteId}.csv`,
              ).catch((err: unknown) => {
                toast({ title: getErrorMessage(err, t), variant: 'destructive' });
              });
            }}
          />
        </>
      }
    >
      {seriesQuery.data?.truncated === true && (
        <Alert variant="info">
          <Info className="h-4 w-4" />
          <AlertDescription>{t('loadManagement.chart.truncated')}</AlertDescription>
        </Alert>
      )}
      <ChartBody
        state={{
          isLoading: seriesQuery.isLoading,
          isError: seriesQuery.isLoadingError,
          onRetry: () => {
            void seriesQuery.refetch();
          },
        }}
        isEmpty={chartSeries.length === 0}
        emptyText={t('loadManagement.chart.empty')}
      >
        <div data-testid="allocation-chart-plot">
          <ApexChart
            label={t('loadManagement.chart.title')}
            options={options}
            series={series}
            type="line"
            height={300}
          />
        </div>
      </ChartBody>
      {canReadSessions && (
        <AllocationTimeline
          parts={Array.isArray(timelineQuery.data?.parts) ? timelineQuery.data.parts : []}
          timezone={timezone}
          isLoading={timelineQuery.isLoading}
          isError={timelineQuery.isLoadingError}
          onRetry={() => {
            void timelineQuery.refetch();
          }}
          page={shownPage}
          totalPages={timelineTotalPages}
          onPageChange={(page) => {
            setTimelinePage(page);
          }}
        />
      )}
    </TabPanel>
  );
}
