// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { Leaf, Zap, Activity, TreePine } from 'lucide-react';
import { ExportButton } from '@/components/export-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { StatTile } from '@/components/ui/stat-tile';
import { DateRangeControl } from '@/components/DateRangeControl';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ListFilterBar } from '@/components/FilterBar';
import { api } from '@/lib/api';
import { SiteCombobox } from '@/components/site-combobox';
import { API_BASE_URL } from '@/lib/config';
import { useAuth } from '@/lib/auth';
import { presetRange } from '@/lib/date-range';
import { useUserTimezone } from '@/lib/timezone';
import { formatCo2, formatEnergy, formatNumber, uiLocale } from '@/lib/formatting';
import { CHART_COLORS, getGridColor, phoneAxisResponsive } from '@/lib/chart-theme';
import { LoadingLogo } from '@/components/loading-logo';
import { EmptyState, TableStateRow } from '@/components/ui/content-state';
import { InfoNote } from '@/components/ui/info-note';
import { useCanPickSites } from '@/components/picker-lookups';

interface SustainabilityReportData {
  cumulativeTotal: {
    co2AvoidedKg: number;
    energyWh: number;
    sessionCount: number;
    treesEquivalent: number;
    /** Sessions with energy at a site without a carbon region: no CO₂ figure. */
    notCountedSessionCount?: number;
  };
  monthlySummary: {
    month: string;
    co2AvoidedKg: number;
    energyWh: number;
    sessionCount: number;
  }[];
  siteBreakdown: {
    siteId: string;
    siteName: string;
    co2AvoidedKg: number;
    energyWh: number;
    sessionCount: number;
  }[];
}

export function SustainabilityTab(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const canPickSites = useCanPickSites();

  const lastMonth = presetRange(30, useUserTimezone());
  const [fromDate, setFromDate] = useState(lastMonth.from);
  const [toDate, setToDate] = useState(lastMonth.to);
  const [siteId, setSiteId] = useState('');

  const queryParams = new URLSearchParams();
  if (fromDate !== '') queryParams.set('from', fromDate);
  if (toDate !== '') queryParams.set('to', toDate);
  if (siteId !== '') queryParams.set('siteId', siteId);

  const { data: report, isLoading } = useQuery({
    queryKey: ['carbon-report', fromDate, toDate, siteId],
    queryFn: () => api.get<SustainabilityReportData>(`/v1/carbon/report?${queryParams.toString()}`),
    enabled: fromDate !== '' && toDate !== '',
  });

  const notCounted = report?.cumulativeTotal.notCountedSessionCount ?? 0;

  const chartOptions = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'area',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      stroke: { curve: 'smooth', width: 2 },
      fill: {
        type: 'gradient',
        gradient: { shadeIntensity: 1, opacityFrom: 0.4, opacityTo: 0.05 },
      },
      xaxis: {
        categories: (report?.monthlySummary ?? []).map((m) => m.month),
        labels: {
          formatter: (val: string) => {
            const d = new Date(val + '-01');
            return d.toLocaleDateString(uiLocale(), {
              month: 'short',
              year: '2-digit',
              timeZone: 'UTC',
            });
          },
        },
      },
      yaxis: {
        title: { text: 'kg CO₂' },
        labels: {
          formatter: (val: number) => formatNumber(val, 0),
        },
      },
      tooltip: {
        y: {
          formatter: (val: number) => `${formatNumber(val, 1)} kg`,
        },
      },
      dataLabels: {
        formatter: (val: number) => formatNumber(val, 1),
      },
      colors: [CHART_COLORS.success],
      // The point labels run past the plot edges at phone width; the tooltip keeps the values.
      responsive: [
        phoneAxisResponsive(report?.monthlySummary.length ?? 0, {
          options: { dataLabels: { enabled: false } },
        }),
      ],
    }),
    [isDark, report?.monthlySummary, i18n.language],
  );

  const chartSeries = useMemo(
    () => [
      {
        name: t('sustainability.totalCo2Avoided'),
        data: (report?.monthlySummary ?? []).map((m) => Math.round(m.co2AvoidedKg * 10) / 10),
      },
    ],
    [t, report?.monthlySummary],
  );

  function handleExportCsv(): void {
    const params = new URLSearchParams();
    if (fromDate !== '') params.set('from', fromDate);
    if (toDate !== '') params.set('to', toDate);
    if (siteId !== '') params.set('siteId', siteId);

    const url = `${API_BASE_URL}/v1/carbon/report/export?${params.toString()}`;
    void fetch(url, {
      credentials: 'include',
    })
      .then((res) => res.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `sustainability-report-${fromDate}-${toDate}.csv`;
        a.click();
        URL.revokeObjectURL(a.href);
      });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 pt-6">
          <DateRangeControl
            from={fromDate}
            to={toDate}
            maxDate={lastMonth.to}
            onFromChange={setFromDate}
            onToChange={setToDate}
          />
          <div className="ml-auto">
            <ExportButton label={t('sustainability.exportCsv')} onClick={handleExportCsv} />
          </div>
          {canPickSites && (
            <ListFilterBar
              layout="inline"
              filters={
                <SiteCombobox
                  aria-label={t('common.filterBySite')}
                  value={siteId}
                  placeholder={t('sessions.allSites')}
                  onChange={(id) => {
                    setSiteId(id);
                  }}
                  className="w-64"
                />
              }
              phoneFilters={
                <SiteCombobox
                  aria-label={t('common.filterBySite')}
                  value={siteId}
                  placeholder={t('sessions.allSites')}
                  onChange={(id) => {
                    setSiteId(id);
                  }}
                  className="w-full"
                />
              }
              activeCount={siteId ? 1 : 0}
            />
          )}
        </CardContent>
      </Card>

      {isLoading && <LoadingLogo size="inline" />}

      {report?.cumulativeTotal != null && (
        <>
          {notCounted > 0 && (
            <InfoNote tone="warning">
              {t('sustainability.notCounted', { count: notCounted })}
            </InfoNote>
          )}
          <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label={t('sustainability.totalCo2Avoided')}
              icon={<Leaf className="h-4 w-4 text-success" />}
              value={
                // Nothing counted is not known, never 0 kg.
                report.cumulativeTotal.sessionCount === 0 && notCounted > 0
                  ? t('common.na')
                  : formatCo2(report.cumulativeTotal.co2AvoidedKg)
              }
              tone="success"
            />
            <StatTile
              label={t('dashboard.energyDelivered')}
              icon={<Zap className="h-4 w-4 text-link" />}
              value={formatEnergy(report.cumulativeTotal.energyWh)}
            />
            <StatTile
              label={t('dashboard.totalSessions')}
              icon={<Activity className="h-4 w-4 text-muted-foreground" />}
              value={formatNumber(report.cumulativeTotal.sessionCount, 0)}
            />
            <StatTile
              label={t('sustainability.treesEquivalent')}
              icon={<TreePine className="h-4 w-4 text-success" />}
              value={formatNumber(report.cumulativeTotal.treesEquivalent, 1)}
              tone="success"
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t('sustainability.monthlyTrend')}</CardTitle>
            </CardHeader>
            <CardContent>
              {report.monthlySummary.length > 0 ? (
                <ApexChart
                  label={t('sustainability.monthlyTrend')}
                  options={chartOptions}
                  series={chartSeries}
                  type="area"
                  height={300}
                />
              ) : (
                <EmptyState className="py-8">{t('sustainability.noData')}</EmptyState>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t('sustainability.siteBreakdown')}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('sites.siteName')}</TableHead>
                      <TableHead className="text-right">{t('sessions.energy')}</TableHead>
                      <TableHead className="text-right">{t('dashboard.totalSessions')}</TableHead>
                      <TableHead className="text-right">{t('dashboard.co2Avoided')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {report.siteBreakdown.map((site) => (
                      <TableRow key={site.siteId}>
                        <TableCell>{site.siteName}</TableCell>
                        <TableCell className="text-right">{formatEnergy(site.energyWh)}</TableCell>
                        <TableCell className="text-right">
                          {formatNumber(site.sessionCount, 0)}
                        </TableCell>
                        <TableCell className="text-right text-success">
                          {formatCo2(site.co2AvoidedKg)}
                        </TableCell>
                      </TableRow>
                    ))}
                    {report.siteBreakdown.length === 0 && (
                      <TableStateRow colSpan={4}>
                        <EmptyState>{t('sustainability.noData')}</EmptyState>
                      </TableStateRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
