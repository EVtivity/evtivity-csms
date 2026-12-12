// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/PageHeader';
import { api } from '@/lib/api';
import {
  formatCents,
  formatEnergy,
  formatDuration,
  formatDistance,
  formatDate,
  formatNumber,
} from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import { useAuth } from '@/lib/auth';
import { costContainsTax } from '@evtivity/lib/price-display';
import type { SessionAccountBilling } from '@/lib/fleet-billing';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface StatementSession {
  id: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: string | null;
  finalCostCents: number | null;
  taxCents: number | null;
  currency: string;
  siteName: string | null;
  siteCity: string | null;
  co2AvoidedKg: number | null;
  accountBilling: SessionAccountBilling | null;
}

interface StatementResponse {
  month: string;
  driverName: string;
  sessions: StatementSession[];
  totals: {
    totalCostCents: number;
    currency: string;
    totalEnergyWh: number;
    sessionCount: number;
    totalCo2AvoidedKg: number | null;
    /** Sessions billed in an earlier currency, left out of totalCostCents. */
    otherCurrencySessionCount: number;
    /** Sessions invoiced to a fleet, left out of totalCostCents. */
    fleetBilledSessionCount: number;
  };
}

function monthLabel(month: string, locale: string): string {
  const [yearStr, monthStr] = month.split('-');
  const date = new Date(Number(yearStr), Number(monthStr) - 1, 1);
  const end = new Date(Number(yearStr), Number(monthStr), 0);
  // e.g. "October 1 – 31, 2026" (en) or "1.–31. Oktober 2026" (de)
  return new Intl.DateTimeFormat(locale, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).formatRange(date, end);
}

export function MonthlyStatement(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useDriverTimezone();
  const distanceUnit = useAuth((s) => s.driver?.distanceUnit ?? 'miles');
  const [searchParams] = useSearchParams();

  const now = new Date();
  const month =
    searchParams.get('month') ??
    `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['portal-monthly-statement', month],
    queryFn: () =>
      api.get<StatementResponse>(`/v1/portal/sessions/monthly-statement?month=${month}`),
  });

  const { data: efficiencyData } = useQuery({
    queryKey: ['portal-vehicle-efficiency'],
    queryFn: () => api.get<{ efficiencyMiPerKwh: number }>('/v1/portal/vehicles/efficiency'),
  });
  const efficiency = efficiencyData?.efficiencyMiPerKwh ?? 3.5;
  const hasCo2Data = data?.sessions.some((s) => s.co2AvoidedKg != null) === true;
  // The cost column (and its total) reads "incl. tax" only when a session's
  // cost actually contains tax, the rule the session lists label each row by.
  const costsIncludeTax =
    data?.sessions.some((s) => costContainsTax(s.finalCostCents, s.taxCents)) === true;

  return (
    <div className="space-y-4">
      <PageHeader title={t('statement.title')} />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {data != null && (
        <>
          <div className="space-y-1">
            <p className="text-sm font-medium">{data.driverName}</p>
            <p className="text-xs text-muted-foreground">
              {t('statement.period')}: {monthLabel(data.month, i18n.language)}
            </p>
          </div>

          {data.sessions.length === 0 ? (
            <EmptyState>{t('statement.noSessions')}</EmptyState>
          ) : (
            <div>
              <Table>
                <TableHeader>
                  <TableRow className="text-xs text-muted-foreground">
                    <TableHead>{t('statement.location')}</TableHead>
                    <TableHead className="text-right">{t('activity.energy')}</TableHead>
                    <TableHead className="hidden md:table-cell text-right">
                      {t('statement.duration')}
                    </TableHead>
                    <TableHead className="hidden md:table-cell text-right">
                      {t('statement.miles')}
                    </TableHead>
                    <TableHead className="text-right">
                      {costsIncludeTax ? t('statement.costInclTax') : t('statement.cost')}
                    </TableHead>
                    {hasCo2Data && (
                      <TableHead className="hidden md:table-cell text-right">
                        {t('statement.co2Avoided')}
                      </TableHead>
                    )}
                    <TableHead className="hidden md:table-cell text-right">
                      {t('statement.date')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.sessions.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        {s.siteName ?? 'n/a'}
                        {s.siteCity != null && (
                          <span className="text-xs text-muted-foreground">, {s.siteCity}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {formatEnergy(s.energyDeliveredWh)}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-right">
                        {formatDuration(s.startedAt, s.endedAt)}
                      </TableCell>
                      <TableCell className="hidden md:table-cell text-right">
                        {formatDistance(s.energyDeliveredWh, efficiency, distanceUnit)}
                      </TableCell>
                      <TableCell className="text-right">
                        {/* A session invoiced to its fleet is not the driver's to
                            pay: it is listed as billed to the fleet and stays out
                            of the total. */}
                        {s.accountBilling?.invoicedTo === 'fleet'
                          ? s.accountBilling.fleetName != null
                            ? t('fleetBilling.billedTo', { fleet: s.accountBilling.fleetName })
                            : t('fleetBilling.billedOnAccount')
                          : formatCents(s.finalCostCents, s.currency)}
                      </TableCell>
                      {hasCo2Data && (
                        <TableCell className="hidden md:table-cell text-right text-success">
                          {s.co2AvoidedKg != null ? `${formatNumber(s.co2AvoidedKg, 2)} kg` : 'n/a'}
                        </TableCell>
                      )}
                      <TableCell className="hidden md:table-cell text-right text-xs whitespace-nowrap">
                        {formatDate(s.startedAt, timezone)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
                <TableFooter>
                  <TableRow divided={false}>
                    <TableCell>{t('statement.total')}</TableCell>
                    <TableCell className="text-right">
                      {formatEnergy(data.totals.totalEnergyWh)}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-right">n/a</TableCell>
                    <TableCell className="hidden md:table-cell text-right">
                      {formatDistance(data.totals.totalEnergyWh, efficiency, distanceUnit)}
                    </TableCell>
                    <TableCell className="text-right">
                      {formatCents(data.totals.totalCostCents, data.totals.currency)}
                    </TableCell>
                    {hasCo2Data && (
                      <TableCell className="hidden md:table-cell text-right text-success">
                        {data.totals.totalCo2AvoidedKg != null
                          ? `${formatNumber(data.totals.totalCo2AvoidedKg, 2)} kg`
                          : 'n/a'}
                      </TableCell>
                    )}
                    <TableCell className="hidden md:table-cell text-right">n/a</TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
              {data.totals.otherCurrencySessionCount > 0 && (
                <p className="px-2 pt-3 text-xs text-muted-foreground">
                  {t('statement.otherCurrencyNote', {
                    count: data.totals.otherCurrencySessionCount,
                    currency: data.totals.currency,
                  })}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
