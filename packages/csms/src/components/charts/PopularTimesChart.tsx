// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { formatNumber, formatNumberUpTo, uiLocale } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import { CHART_COLORS, getGridColor, valueAxis } from '@/lib/chart-theme';
import { hourOfDayLabel } from '@evtivity/lib/calendar-date';
import { getZonedComponents } from '@evtivity/lib/time-window';
import { Users } from 'lucide-react';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { ChartCard } from '@/components/charts/ChartCard';

interface PopularTimesData {
  dow: number;
  hour: number;
  avgSessions: number;
}

interface PopularTimesChartProps {
  data: PopularTimesData[];
  weeks?: number;
  /** The time zone the days and hours of `data` count in: the site's. */
  timezone: string;
}

const DOW_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => i);

function getBusynessKey(ratio: number): string {
  if (ratio <= 0.25) return 'charts.usuallyNotBusy';
  if (ratio <= 0.5) return 'charts.usuallyALittleBusy';
  if (ratio <= 0.75) return 'charts.usuallyBusy';
  return 'charts.usuallyVeryBusy';
}

export function PopularTimesChart({
  data,
  weeks = 4,
  timezone,
}: PopularTimesChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const locale = uiLocale();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const { dayOfWeek: today, hour: currentHour } = getZonedComponents(new Date(), timezone);
  const [selectedDow, setSelectedDow] = useState(today);

  const dayData = HOURS.map((hour) => {
    const entry = data.find((d) => d.dow === selectedDow && d.hour === hour);
    return entry?.avgSessions ?? 0;
  });

  const maxAcrossAllDays = Math.max(...data.map((d) => d.avgSessions), 1);
  const maxForDay = Math.max(...dayData, 1);
  const currentHourValue = selectedDow === today ? (dayData[currentHour] ?? 0) : null;
  const busynessRatio = currentHourValue != null ? currentHourValue / maxAcrossAllDays : null;

  const barColors = dayData.map((_, i) =>
    selectedDow === today && i === currentHour ? CHART_COLORS.primary : `${CHART_COLORS.primary}99`,
  );

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'bar',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
        animations: { enabled: true, speed: 300 },
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: {
        borderColor: getGridColor(isDark),
        yaxis: { lines: { show: true } },
        xaxis: { lines: { show: false } },
      },
      plotOptions: {
        bar: {
          borderRadius: 4,
          borderRadiusApplication: 'end',
          columnWidth: '70%',
          distributed: true,
        },
      },
      legend: { show: false },
      dataLabels: { enabled: false },
      xaxis: {
        categories: HOURS.map((hour) => hourOfDayLabel(hour, locale)),
        labels: {
          style: { fontSize: '11px' },
          rotate: 0,
          hideOverlappingLabels: true,
        },
        axisBorder: { show: true },
        axisTicks: { show: false },
      },
      yaxis: {
        ...valueAxis([maxForDay]),
        labels: {
          formatter: (val: number) => formatNumber(val, 0),
        },
      },
      tooltip: {
        y: {
          formatter: (val: number) => `${formatNumberUpTo(val, 1)} ${t('charts.avgSessions')}`,
        },
      },
      colors: barColors,
      responsive: [
        {
          breakpoint: 768,
          options: {
            chart: { height: 220 },
            xaxis: {
              labels: {
                show: true,
                rotate: 0,
                hideOverlappingLabels: true,
              },
            },
          },
        },
      ],
    }),
    [isDark, barColors, maxForDay, locale, t],
  );

  const series = useMemo(() => [{ name: t('charts.avgSessions'), data: dayData }], [t, dayData]);

  return (
    <ChartCard
      title={t('charts.popularTimes')}
      info={t('charts.popularTimesInfo', { weeks: String(weeks) })}
      actions={
        <>
          <SegmentedControl
            aria-label={t('charts.popularTimes')}
            size="compact"
            className="w-full sm:w-auto"
            value={String(selectedDow)}
            onValueChange={(day) => {
              setSelectedDow(Number(day));
            }}
            options={DOW_KEYS.map((key, i) => ({ value: String(i), label: t(`charts.${key}`) }))}
          />
          {busynessRatio != null && (
            <div className="flex items-center gap-1.5 text-sm">
              <Users className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">{hourOfDayLabel(currentHour, locale)}:</span>
              <span className="text-muted-foreground">
                {t(getBusynessKey(busynessRatio) as never)}
              </span>
            </div>
          )}
        </>
      }
      headerLayout="below"
    >
      <ApexChart
        label={t('charts.popularTimes')}
        options={options}
        series={series}
        type="bar"
        height={280}
      />
    </ChartCard>
  );
}
