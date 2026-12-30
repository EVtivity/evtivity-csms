// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sessionListRefetch } from '@/lib/session-state';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueries } from '@tanstack/react-query';
import { ChevronRight, FileText, Leaf } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { api } from '@/lib/api';
import { costContainsTax } from '@evtivity/lib/price-display';
import { sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import type { SessionAccountBilling } from '@/lib/fleet-billing';
import {
  formatCents,
  formatDate,
  formatEnergy,
  formatDuration,
  formatDistance,
  formatMonthYear,
  formatNumber,
} from '@/lib/utils';
import {
  reservationChargeAmount,
  reservationChargeLabel,
  type ReservationCharge,
} from '@/lib/reservation-charges';
import { useAuth } from '@/lib/auth';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { StatusDot, type StatusDotTone } from '@/components/ui/status-dot';
import { PrevNextButtons } from '@/components/ui/prev-next-buttons';
import { useDriverTimezone } from '@/lib/timezone';
import { zonedDay } from '@evtivity/lib/timezone';
import { useListPage } from '@/hooks/use-list-page';
import { PressArea } from '@/components/ui/press-area';
interface Session {
  id: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: string | null;
  finalCostCents: number | null;
  currentCostCents?: number | null;
  /** Who paused a running session, null while it charges. */
  pausedBy?: 'vehicle' | 'charger' | null;
  taxCents: number | null;
  currency: string;
  stationName: string | null;
  siteName: string | null;
  siteCity: string | null;
  payment?: { status: string; refundedCents: number } | null;
  accountBilling?: SessionAccountBilling | null;
}

interface SessionsResponse {
  data: Session[];
  total: number;
}

interface MonthlySummary {
  totalCostCents: number;
  /** Sessions and reservation charges: what the driver pays for the month. */
  totalChargedCents?: number;
  /** Absent from an API of the release before. */
  reservationCharges?: ReservationCharge[];
  totalEnergyWh: number;
  sessionCount: number;
  currency: string;
  totalCo2AvoidedKg: number | null;
}

function paidCents(summary: MonthlySummary): number {
  return summary.totalChargedCents ?? summary.totalCostCents;
}

/** What was refunded, or that the payment failed. */
function paymentNote(session: Session, t: TFunction): string | null {
  const { payment, currency, finalCostCents } = session;
  if (payment == null) return null;
  if (payment.refundedCents > 0) {
    return t('activity.refunded', { amount: formatCents(payment.refundedCents, currency) });
  }
  const owed = session.accountBilling == null && (finalCostCents ?? 0) > 0;
  return payment.status === 'failed' && owed ? t('activity.paymentFailed') : null;
}

/** Whether it charges or stands, for a session that runs. */
function runningLabel(session: Session, t: TFunction): string | null {
  if (session.status !== 'active') return null;
  if (session.pausedBy == null) return t('sessionDetail.charging');
  return t(session.pausedBy === 'charger' ? 'status.suspended_evse' : 'sessionDetail.idle');
}

/** The fleet a session is billed to, whose cost is not in the driver's total. */
function fleetNote(session: Session, t: TFunction): string | null {
  const billing = session.accountBilling;
  if (billing?.fleetName == null) return null;
  const member = billing.invoicedTo === 'member';
  return t(member ? 'fleetBilling.memberSessionLine' : 'fleetBilling.sessionLine', {
    fleet: billing.fleetName,
    state: t(`fleetBilling.${member ? 'stateMember' : 'state'}.${billing.state}`),
  });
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
  const timezone = useDriverTimezone();
  // The month in the driver's zone, as the API counts it, never the browser's.
  const [selectedMonth, setSelectedMonth] = useState(() =>
    monthParamToDate(zonedDay(new Date(), timezone)),
  );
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
    isLoadingError: sessionsError,
    refetch: refetchSessions,
  } = useQuery({
    queryKey: ['portal-sessions-month', monthParam, sessionsPage, sessionsPageSize],
    queryFn: () =>
      api.get<SessionsResponse>(
        `/v1/portal/sessions?month=${monthParam}&limit=${String(sessionsPageSize)}&page=${String(sessionsPage)}`,
      ),
    refetchInterval: (q) => sessionListRefetch(q.state.data?.data),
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
    if (formatMonthParam(next) <= zonedDay(new Date(), timezone).slice(0, 7)) {
      setSelectedMonth(next);
    }
  }

  const totalEnergyWh = summary?.totalEnergyWh ?? 0;

  let centerText = '-';
  if (selectedMetric === 'cost') {
    if (summary != null) centerText = formatCents(paidCents(summary), summary.currency);
  } else if (selectedMetric === 'energy') {
    centerText = formatEnergy(totalEnergyWh);
  } else {
    centerText = formatDistance(totalEnergyWh, efficiency, distanceUnit);
  }

  // Per-month value for the trend bars. Energy and distance scale together, so
  // both use total energy; cost uses total cost.
  const metricValue = (s: MonthlySummary | undefined): number => {
    if (s == null) return 0;
    if (selectedMetric === 'cost') return paidCents(s);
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
              {t('activity.sessionCount', { count: summary?.sessionCount ?? 0 })}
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
                  <PressArea
                    key={m}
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
                  </PressArea>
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
        {sessionList.map((session) => {
          const running = runningLabel(session, t);
          const fleet = fleetNote(session, t);
          const costCents = sessionDisplayCostCents(session);
          return (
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
                  {fleet != null && <p className="text-xs text-muted-foreground">{fleet}</p>}
                </div>
                <div className="text-right">
                  <p className="text-sm font-medium">{formatCents(costCents, session.currency)}</p>
                  {costContainsTax(costCents, session.taxCents) && (
                    <p className="text-xs text-muted-foreground">{t('common.inclTax')}</p>
                  )}
                  {paymentNote(session, t) != null && (
                    <p className="text-xs font-medium">{paymentNote(session, t)}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {running ?? formatDuration(session.startedAt, session.endedAt)}
                  </p>
                </div>
              </CardContent>
            </LinkCard>
          );
        })}
      </div>

      {sessionsPage === 1 && (summary?.reservationCharges?.length ?? 0) > 0 && (
        <div className="space-y-2" data-testid="activity-reservation-charges">
          <p className="text-sm font-semibold">{t('reservationCharges.title')}</p>
          {summary?.reservationCharges?.map((charge) => {
            const row = (
              <CardContent className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{reservationChargeLabel(charge, t)}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {[charge.siteName, charge.stationName, formatDate(charge.chargedAt, timezone)]
                      .filter((part) => part != null)
                      .join(' - ')}
                  </p>
                </div>
                <p className="text-right text-sm font-medium">
                  {reservationChargeAmount(charge, t)}
                </p>
              </CardContent>
            );
            return charge.reservationId != null ? (
              <LinkCard key={charge.id} to={`/reservations/${charge.reservationId}`}>
                {row}
              </LinkCard>
            ) : (
              <Card key={charge.id}>{row}</Card>
            );
          })}
        </div>
      )}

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
