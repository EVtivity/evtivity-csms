// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueries } from '@tanstack/react-query';
import { ChevronRight, FileText, Leaf } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { api } from '@/lib/api';
import { costContainsTax } from '@evtivity/lib/price-display';
import {
  formatCents,
  formatEnergy,
  formatDuration,
  formatDistance,
  formatMonthYear,
  formatNumber,
} from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { StatusDot, type StatusDotTone } from '@/components/ui/status-dot';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';
import { useListPage } from '@/hooks/use-list-page';
interface Session {
  id: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: string | null;
  finalCostCents: number | null;
  taxCents: number | null;
  currency: string;
  stationName: string | null;
  siteName: string | null;
  siteCity: string | null;
}

interface SessionsResponse {
  data: Session[];
  total: number;
}

interface MonthlySummary {
  totalCostCents: number;
  totalEnergyWh: number;
  sessionCount: number;
  currency: string;
  totalCo2AvoidedKg: number | null;
}

type Metric = 'cost' | 'energy' | 'distance';

function statusDotTone(status: string): StatusDotTone {
  switch (status) {
    case 'active':
      return 'success';
    case 'completed':
      return 'muted';
    case 'failed':
      return 'destructive';
    default:
      return 'warning';
  }
}

function formatMonthParam(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${String(y)}-${m}`;
}

// Trailing-trend chart height in px (matches the mobile app's 6-month bars).
const CHART_HEIGHT = 110;

function shiftMonthParam(date: Date, delta: number): string {
  return formatMonthParam(new Date(date.getFullYear(), date.getMonth() + delta, 1));
}

function monthParamToDate(param: string): Date {
  const [y, m] = param.split('-');
  return new Date(Number(y), Number(m) - 1, 1);
}

function monthAbbrev(param: string, locale: string): string {
  return monthParamToDate(param).toLocaleDateString(locale, { month: 'short' });
}

export function Activity(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const distanceUnit = useAuth((s) => s.driver?.distanceUnit ?? 'miles');
  const [selectedMonth, setSelectedMonth] = useState(() => new Date());
  const [selectedMetric, setSelectedMetric] = useState<Metric>('cost');

  const monthParam = formatMonthParam(selectedMonth);

  const { data: summary } = useQuery({
    queryKey: ['portal-monthly-summary', monthParam],
    queryFn: () =>
      api.get<MonthlySummary>(`/v1/portal/sessions/monthly-summary?month=${monthParam}`),
  });

  // Trailing 6 months ending at the selected month, for the trend chart. Each
  // month shares its cache key with the single-month summary above, so the
  // selected month is not fetched twice.
  const trendMonths = Array.from({ length: 6 }, (_, k) => shiftMonthParam(selectedMonth, k - 5));
  const trendQueries = useQueries({
    queries: trendMonths.map((m) => ({
      queryKey: ['portal-monthly-summary', m],
      queryFn: () => api.get<MonthlySummary>(`/v1/portal/sessions/monthly-summary?month=${m}`),
    })),
  });

  // A new month starts again on its first page.
  const {
    page: sessionsPage,
    setPage: setSessionsPage,
    pageSize: sessionsPageSize,
    pageCount: sessionsPageCount,
  } = useListPage(monthParam);
  const {
    data: sessionsData,
    isLoading: sessionsLoading,
    isError: sessionsError,
    refetch: refetchSessions,
  } = useQuery({
    queryKey: ['portal-sessions-month', monthParam, sessionsPage, sessionsPageSize],
    queryFn: () =>
      api.get<SessionsResponse>(
        `/v1/portal/sessions?month=${monthParam}&limit=${String(sessionsPageSize)}&page=${String(sessionsPage)}`,
      ),
  });
  const sessionsTotalPages = sessionsPageCount(sessionsData?.total ?? 0);

  const { data: efficiencyData } = useQuery({
    queryKey: ['portal-vehicle-efficiency'],
    queryFn: () => api.get<{ efficiencyMiPerKwh: number }>('/v1/portal/vehicles/efficiency'),
  });

  const efficiency = efficiencyData?.efficiencyMiPerKwh ?? 3.5;

  function prevMonth(): void {
    setSelectedMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1));
  }

  function nextMonth(): void {
    const next = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 1);
    if (next <= new Date()) {
      setSelectedMonth(next);
    }
  }

  const totalEnergyWh = summary?.totalEnergyWh ?? 0;
  const totalMiles = (totalEnergyWh / 1000) * efficiency;

  let centerText = 'n/a';
  if (selectedMetric === 'cost') {
    if (summary != null) centerText = formatCents(summary.totalCostCents, summary.currency);
  } else if (selectedMetric === 'energy') {
    centerText = formatEnergy(totalEnergyWh);
  } else if (distanceUnit === 'km') {
    const totalKm = totalMiles * 1.60934;
    centerText = `${formatNumber(totalKm, 0)} ${t('activity.km')}`;
  } else {
    centerText = `${formatNumber(totalMiles, 0)} ${t('activity.miles')}`;
  }

  // Per-month value for the trend bars. Energy and distance scale together, so
  // both use total energy; cost uses total cost.
  const metricValue = (s: MonthlySummary | undefined): number => {
    if (s == null) return 0;
    if (selectedMetric === 'cost') return s.totalCostCents;
    return s.totalEnergyWh;
  };
  const trendValues = trendQueries.map((q) => metricValue(q.data));
  const trendMax = Math.max(...trendValues, 1);
  const trendLoading = trendQueries.some((q) => q.isLoading);

  const sessionList = sessionsData?.data ?? [];

  return (
    <div className="space-y-4 pb-20">
      {/* Month selector */}
      <PrevNextButtons
        prevLabel={t('activity.previousMonth')}
        nextLabel={t('activity.nextMonth')}
        onPrev={prevMonth}
        onNext={nextMonth}
      >
        <span className="text-sm font-semibold">{formatMonthYear(selectedMonth)}</span>
      </PrevNextButtons>

      <SegmentedControl
        aria-label={t('activity.metricLabel')}
        className="w-full"
        value={selectedMetric}
        onValueChange={setSelectedMetric}
        options={[
          { value: 'cost', label: t('activity.cost') },
          { value: 'energy', label: t('activity.energy') },
          { value: 'distance', label: t('activity.distance') },
        ]}
      />

      {/* 6-month trend */}
      <Card>
        <CardContent className="space-y-4 py-6">
          <div className="text-center">
            <p className="text-xl font-bold">{centerText}</p>
            {selectedMetric === 'cost' && (
              <p className="text-xs text-muted-foreground">{t('common.inclTax')}</p>
            )}
            <p className="text-xs text-muted-foreground">
              {summary?.sessionCount ?? 0} {t('activity.sessions')}
            </p>
          </div>
          {trendLoading ? (
            <div className="flex justify-center">
              <LoadingState />
            </div>
          ) : (
            <div
              className="flex items-end justify-between gap-2"
              style={{ height: CHART_HEIGHT + 28 }}
            >
              {trendMonths.map((m, i) => {
                const active = m === monthParam;
                const value = trendValues[i] ?? 0;
                const barHeight = Math.max((value / trendMax) * CHART_HEIGHT, value > 0 ? 6 : 2);
                return (
                  <button
                    key={m}
                    type="button"
                    aria-label={m}
                    onClick={() => {
                      setSelectedMonth(monthParamToDate(m));
                    }}
                    className="flex flex-1 flex-col items-center gap-1.5"
                  >
                    <div
                      style={{ height: barHeight }}
                      className={`w-full rounded-t-md transition-colors ${
                        active ? 'bg-primary' : 'bg-muted-foreground/25'
                      }`}
                    />
                    <span
                      className={`text-xs ${
                        active ? 'font-semibold text-foreground' : 'text-muted-foreground'
                      }`}
                    >
                      {monthAbbrev(m, i18n.language)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Carbon impact card */}
      {summary?.totalCo2AvoidedKg != null && summary.totalCo2AvoidedKg > 0 && (
        <Card>
          <CardContent className="flex items-center gap-3 p-3">
            <Leaf className="h-5 w-5 text-success" />
            <span className="text-sm font-medium text-success">
              {t('activity.co2AvoidedMessage', {
                amount: formatNumber(summary.totalCo2AvoidedKg, 1),
              })}
            </span>
          </CardContent>
        </Card>
      )}

      {/* Monthly statement banner */}
      <LinkCard hover="shadow" to={`/activity/statement?month=${monthParam}`}>
        <CardContent className="flex items-center gap-3 p-3">
          <FileText className="h-5 w-5 text-link" />
          <span className="flex-1 text-sm font-medium">{t('activity.monthlyStatement')}</span>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
        </CardContent>
      </LinkCard>

      {/* Session list */}
      {sessionsLoading && <LoadingState />}

      {sessionsError && (
        <ErrorState
          onRetry={() => {
            void refetchSessions();
          }}
        />
      )}

      {!sessionsLoading && !sessionsError && sessionList.length === 0 && (
        <EmptyState>{t('activity.noSessions')}</EmptyState>
      )}

      <div className="space-y-2">
        {sessionList.map((session) => (
          <LinkCard key={session.id} to={`/sessions/${session.id}`}>
            <CardContent className="flex items-center gap-3 p-3">
              <StatusDot
                tone={statusDotTone(session.status)}
                label={t(`sessionStatus.${session.status}`, { defaultValue: session.status })}
              />
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm font-medium">
                  {session.siteName ?? session.stationName ?? t('activity.unknownStation')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {session.siteCity ?? ''}
                  {session.siteCity != null && ' - '}
                  {formatDistance(session.energyDeliveredWh, efficiency, distanceUnit)}
                </p>
              </div>
              <div className="text-right">
                <p className="text-sm font-medium">
                  {formatCents(session.finalCostCents, session.currency)}
                </p>
                {costContainsTax(session.finalCostCents, session.taxCents) && (
                  <p className="text-xs text-muted-foreground">{t('common.inclTax')}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {formatDuration(session.startedAt, session.endedAt)}
                </p>
              </div>
            </CardContent>
          </LinkCard>
        ))}
      </div>

      <Pagination
        page={sessionsPage}
        totalPages={sessionsTotalPages}
        onPageChange={(page) => {
          setSessionsPage(page);
        }}
      />
    </div>
  );
}
