// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useContext } from 'react';
import { DEFAULT_TIMEZONE } from '@evtivity/lib/timezone';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { StatTile } from '@/components/ui/stat-tile';
import type { StatTileTone } from '@/components/ui/stat-tile';
import { StationPowerChart } from '@/components/charts/StationPowerChart';
import { StationEnergyChart } from '@/components/charts/StationEnergyChart';
import { RevenueChart } from '@/components/charts/RevenueChart';
import { PopularTimesChart } from '@/components/charts/PopularTimesChart';
import { StationUptimeChart } from '@/components/charts/StationUptimeChart';
import { DateRangeControl } from '@/components/DateRangeControl';
import { ChartBody, queryState } from '@/components/charts/ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';
import { CHART_MAX_RANGE_DAYS } from '@/lib/date-range';
import { useDateRange } from '@/hooks/useDateRange';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useHasPermission } from '@/lib/auth';
import { SiteTimeZoneContext } from '@/lib/site-timezone';
import {
  formatCents,
  formatDowntime,
  formatDurationMinutes,
  formatEnergy,
  sessionSuccessText,
  formatPercentUpTo,
} from '@/lib/formatting';

interface EntityMetrics {
  uptimePercent: number | null;
  portCount: number;
  utilizationPercent: number;
  totalSessions: number;
  completedSessions: number;
  endedSessions: number;
  faultedSessions: number;
  sessionSuccessPercent: number;
  totalEnergyWh: number;
  avgSessionDurationMinutes: number;
  disconnectCount: number;
  avgDowntimeMinutes: number;
  maxDowntimeMinutes: number;
  totalRevenueCents: number | null;
  avgRevenueCentsPerSession: number | null;
  totalTransactions: number;
  totalElectricityCostCents: number | null;
  totalNetRevenueCents: number | null;
  totalTaxCents: number | null;
  totalProfitCents: number | null;
  costMissingSessionCount?: number;
  billedOnAccountCents?: number | null;
  billedOnAccountCount?: number;
  billedOnAccountElectricityCostCents?: number | null;
  uncollectedCents?: number | null;
  uncollectedSessionCount?: number;
  currency: string;
  periodMonths: number;
}

interface MeterValueSeries {
  measurand: string;
  unit: string | null;
  values: { timestamp: string; value: string }[];
}

export interface EntityMetricsTabProps {
  /** A station shows its uptime history too; a site reads only active power. */
  kind: 'station' | 'site';
  id: string;
}

function uptimeTone(pct: number): StatTileTone {
  if (pct >= 97) return 'success';
  if (pct >= 90) return 'warning';
  return 'destructive';
}

/** The Metrics tab of a station or a site: the stat tiles, then the charts. */
export function EntityMetricsTab({ kind, id }: EntityMetricsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  // The zone the API counts the days and Popular Times in: the site's, and its default for a station without one.
  const siteTimezone = useContext(SiteTimeZoneContext) ?? DEFAULT_TIMEZONE;
  // Revenue, tax, cost and profit need payments:read, as the API.
  const canReadPayments = useHasPermission('payments:read');
  const canReadSessions = useHasPermission('sessions:read');
  const resource = kind === 'station' ? 'stations' : 'sites';
  const base = `/v1/${resource}/${id}`;

  const energyRange = useDateRange(7, siteTimezone);
  const revenueRange = useDateRange(7, siteTimezone);

  function dateControl(range: ReturnType<typeof useDateRange>): React.JSX.Element {
    return (
      <DateRangeControl
        days={range.days}
        timezone={range.timezone}
        from={range.customFrom}
        to={range.customTo}
        maxRangeDays={CHART_MAX_RANGE_DAYS}
        onPresetChange={range.handlePreset}
        onCustomChange={range.handleCustom}
      />
    );
  }

  const {
    data: metrics,
    isLoading: metricsLoading,
    isLoadingError: metricsError,
    error: metricsFailure,
    refetch: refetchMetrics,
  } = useQuery({
    queryKey: [resource, id, 'metrics'],
    queryFn: () => api.get<EntityMetrics>(`${base}/metrics`),
    refetchInterval: 60_000,
  });

  const power = useQuery({
    queryKey: [resource, id, 'meter-values'],
    queryFn: () =>
      api.get<MeterValueSeries[]>(`${base}/meter-values?hours=24&measurand=Power.Active.Import`),
    refetchInterval: 30_000,
  });

  const energy = useQuery({
    queryKey: [resource, id, 'energy-history', energyRange.dateQuery],
    queryFn: () =>
      api.get<{ date: string; energyWh: number }[]>(
        `${base}/energy-history?${energyRange.dateQuery}`,
      ),
  });

  const revenue = useQuery({
    queryKey: [resource, id, 'revenue-history', revenueRange.dateQuery],
    queryFn: () =>
      api.get<{ date: string; revenueCents: number | null; sessionCount: number }[]>(
        `${base}/revenue-history?${revenueRange.dateQuery}`,
      ),
  });

  const popularTimes = useQuery({
    queryKey: [resource, id, 'popular-times'],
    queryFn: () =>
      api.get<{ dow: number; hour: number; avgSessions: number }[]>(
        `${base}/popular-times?weeks=4`,
      ),
  });

  const uptime = useQuery({
    queryKey: [resource, id, 'uptime-history'],
    queryFn: () =>
      api.get<{ date: string; uptimePercent: number }[]>(`${base}/uptime-history?days=30`),
    enabled: kind === 'station',
  });

  // The site or station is gone: one message, no cards of a record that has no numbers.
  if (metricsError && metricsFailure instanceof ApiError && metricsFailure.status === 404) {
    return (
      <TabPanel
        title={t(kind === 'station' ? 'stations.metrics' : 'sites.metrics')}
        isError
        errorMessage={getErrorMessage(metricsFailure, t)}
      />
    );
  }

  /** The card of a chart that could not be read. The charts without data show no card at all. */
  function failedChart(title: string, query: Parameters<typeof queryState>[0]): React.JSX.Element {
    return (
      <ChartCard title={title}>
        <ChartBody state={queryState(query)} isEmpty={false} emptyText="">
          {null}
        </ChartBody>
      </ChartCard>
    );
  }

  return (
    <>
      <TabPanel
        title={t(kind === 'station' ? 'stations.metrics' : 'sites.metrics')}
        description={
          metrics != null ? t('metrics.periodNote', { months: metrics.periodMonths }) : undefined
        }
        isLoading={metricsLoading}
        isError={metricsError}
        onRetry={() => {
          void refetchMetrics();
        }}
      >
        {metrics != null && (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            <StatTile
              label={t('metrics.uptime')}
              value={
                metrics.uptimePercent == null
                  ? t('common.na')
                  : formatPercentUpTo(metrics.uptimePercent, 2)
              }
              {...(metrics.uptimePercent != null && { tone: uptimeTone(metrics.uptimePercent) })}
            />
            <StatTile
              label={t('metrics.utilization')}
              value={formatPercentUpTo(metrics.utilizationPercent, 2)}
            />
            <StatTile
              label={t('metrics.sessionSuccess')}
              value={sessionSuccessText(metrics, t('common.na'))}
              hint={`${String(metrics.completedSessions)}/${String(metrics.endedSessions)}`}
            />
            <StatTile
              label={t('metrics.energyDelivered')}
              value={formatEnergy(metrics.totalEnergyWh)}
            />
            <StatTile
              label={t('metrics.avgSession')}
              value={formatDurationMinutes(metrics.avgSessionDurationMinutes)}
            />
            <StatTile
              label={t('metrics.faultedSessions')}
              value={String(metrics.faultedSessions)}
            />
            <StatTile label={t('metrics.disconnects')} value={String(metrics.disconnectCount)} />
            <StatTile
              label={t('metrics.avgDowntime')}
              value={formatDowntime(metrics.avgDowntimeMinutes)}
            />
            <StatTile
              label={t('metrics.maxDowntime')}
              value={formatDowntime(metrics.maxDowntimeMinutes)}
            />
            {canReadPayments && (
              <>
                <StatTile
                  label={t('metrics.totalRevenue')}
                  value={formatCents(metrics.totalRevenueCents ?? 0, metrics.currency)}
                />
                <StatTile
                  label={t('metrics.netRevenue')}
                  value={formatCents(metrics.totalNetRevenueCents ?? 0, metrics.currency)}
                />
                <StatTile
                  label={t('metrics.taxCollected')}
                  value={formatCents(metrics.totalTaxCents ?? 0, metrics.currency)}
                />
                <StatTile
                  label={t('metrics.revenuePerSession')}
                  value={formatCents(metrics.avgRevenueCentsPerSession ?? 0, metrics.currency)}
                />
                <StatTile
                  label={t('metrics.totalTransactions')}
                  value={String(metrics.totalTransactions)}
                />
                <StatTile
                  label={t('metrics.electricityCost')}
                  value={formatCents(metrics.totalElectricityCostCents ?? 0, metrics.currency)}
                />
                <StatTile
                  label={t('metrics.profit')}
                  value={formatCents(metrics.totalProfitCents ?? 0, metrics.currency)}
                  tone={(metrics.totalProfitCents ?? 0) >= 0 ? 'success' : 'destructive'}
                  hint={
                    (metrics.costMissingSessionCount ?? 0) > 0
                      ? t('metrics.costMissing', { count: metrics.costMissingSessionCount })
                      : undefined
                  }
                />
                {(metrics.billedOnAccountCount ?? 0) > 0 && (
                  <StatTile
                    label={t('dashboard.billedOnAccount')}
                    value={formatCents(metrics.billedOnAccountCents ?? 0, metrics.currency)}
                    info={t('dashboard.info.billedOnAccount')}
                    hint={t('metrics.billedOnAccountHint', {
                      cost: formatCents(
                        metrics.billedOnAccountElectricityCostCents ?? 0,
                        metrics.currency,
                      ),
                    })}
                  />
                )}
                {(metrics.uncollectedSessionCount ?? 0) > 0 && (
                  <StatTile
                    label={t('metrics.uncollected')}
                    value={formatCents(metrics.uncollectedCents ?? 0, metrics.currency)}
                    info={t('dashboard.info.uncollected')}
                    hint={t('metrics.uncollectedSessions', {
                      count: metrics.uncollectedSessionCount,
                    })}
                    linkTo={
                      canReadSessions
                        ? `/sessions?status=uncollected&${kind}Id=${encodeURIComponent(id)}`
                        : undefined
                    }
                    linkLabel={t('dashboard.uncollectedLink')}
                  />
                )}
              </>
            )}
          </div>
        )}
      </TabPanel>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {power.isLoadingError && failedChart(t('charts.powerKw'), power)}
        {power.data != null && <StationPowerChart data={power.data} />}
        <StationEnergyChart
          data={energy.data ?? []}
          state={queryState(energy)}
          actions={dateControl(energyRange)}
        />
      </div>

      {canReadPayments && (
        <RevenueChart
          data={(revenue.data ?? []).map((d) => ({ ...d, revenueCents: d.revenueCents ?? 0 }))}
          state={queryState(revenue)}
          currency={metrics?.currency}
          currencyError={metricsError}
          onRetry={() => {
            void refetchMetrics();
          }}
          actions={dateControl(revenueRange)}
        />
      )}

      {uptime.isLoadingError && failedChart(t('charts.uptimePerDay'), uptime)}
      {kind === 'station' && uptime.data != null && uptime.data.length > 0 && (
        <StationUptimeChart data={uptime.data} />
      )}

      {popularTimes.isLoadingError && failedChart(t('charts.popularTimes'), popularTimes)}
      {popularTimes.data != null && popularTimes.data.length > 0 && (
        <PopularTimesChart data={popularTimes.data} timezone={siteTimezone} />
      )}
    </>
  );
}
