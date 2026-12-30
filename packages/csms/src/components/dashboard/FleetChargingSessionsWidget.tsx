// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Pagination } from '@/components/ui/pagination';
import { SessionsTable, type Session } from '@/components/SessionsTable';
import { ErrorState } from '@/components/ui/content-state';
import { FleetSessionDialog } from '@/components/fleet/FleetSessionDialog';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { ChartCard } from '@/components/charts/ChartCard';
import { useListPage } from '@/hooks/use-list-page';

/** Rows per page of the Dashboard Charging Sessions item. */

type FleetDashboardSession = Session & { fleetId: string | null };

interface FleetChargingSessionsWidgetProps {
  /** The fleet of the Dashboard fleet picker, null for every assigned fleet. */
  fleetId: string | null;
}

/**
 * The newest charging sessions billed to a fleet user's fleets, newest first,
 * 20 a page. A row opens the reduced fleet session view; no RFID card value or
 * transaction id, the cost only with payments:read.
 */
export function FleetChargingSessionsWidget({
  fleetId,
}: FleetChargingSessionsWidgetProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const canReadPayments = useHasPermission('payments:read');
  const { page, setPage, pageSize, pageCount } = useListPage();
  const [open, setOpen] = useState<{ fleetId: string; sessionId: string } | null>(null);

  // A new fleet starts again at page 1.
  useEffect(() => {
    setPage(1);
  }, [fleetId]);

  const query = useQuery({
    queryKey: ['dashboard', 'fleet-sessions', fleetId, page, pageSize],
    queryFn: () =>
      api.get<{ data: FleetDashboardSession[]; total: number }>(
        `/v1/fleets/dashboard-sessions?${new URLSearchParams({
          page: String(page),
          limit: String(pageSize),
          ...(fleetId != null ? { fleetId } : {}),
        }).toString()}`,
      ),
    refetchInterval: 30_000,
    placeholderData: (previous) => previous,
  });
  const totalPages = pageCount(query.data?.total ?? 0);
  // Sessions move while the card is open: step back when the page runs past the end.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  return (
    <>
      <ChartCard
        title={t('dashboard.fleet.chargingSessions')}
        info={t('dashboard.fleet.chargingSessionsInfo')}
        testId="fleet-charging-sessions"
      >
        {query.isLoadingError ? (
          <ErrorState
            onRetry={() => {
              void query.refetch();
            }}
          />
        ) : (
          <div className="space-y-4">
            <SessionsTable
              compact
              sessions={query.data?.data}
              page={page}
              totalPages={totalPages}
              onPageChange={setPage}
              timezone={timezone}
              isLoading={query.isLoading}
              emptyMessage={t('dashboard.fleet.noChargingSessions')}
              linkEntities={false}
              visibility={{
                driverName: false,
                vehicle: false,
                guestSession: false,
                co2Avoided: false,
                cost: canReadPayments,
              }}
              onRowClick={(session: { id: string }): void => {
                const row = query.data?.data.find((s) => s.id === session.id);
                if (row?.fleetId != null) setOpen({ fleetId: row.fleetId, sessionId: row.id });
              }}
            />
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        )}
      </ChartCard>
      {open != null && (
        <FleetSessionDialog
          fleetId={open.fleetId}
          sessionId={open.sessionId}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
    </>
  );
}
