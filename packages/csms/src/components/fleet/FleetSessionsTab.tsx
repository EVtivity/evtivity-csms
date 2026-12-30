// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { formatCents, formatNumber } from '@/lib/formatting';
import { SessionExportButton } from '@/components/session-export-button';
import { DateRangeControl } from '@/components/DateRangeControl';
import { useUrlDateRange } from '@/hooks/use-url-date-range';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import {
  FLEET_SESSION_SORT_KEYS,
  SessionsTable,
  type SessionSortKey,
} from '@/components/SessionsTable';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { sessionSortTexts } from '@/lib/sort-texts';
import { api } from '@/lib/api';
import { useHasPermission, useIsFleetUser } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { FleetSessionDialog } from './FleetSessionDialog';
import { FleetMemberCombobox, type FleetMemberSelection } from './FleetMemberCombobox';
import { FleetCardCombobox, type FleetCardSelection } from './FleetCardCombobox';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';
import { fleetSessionsKey } from '@/lib/list-query-keys';

interface SessionRow {
  id: string;
  stationId: string;
  stationName: string | null;
  siteName: string | null;
  driverId: string | null;
  driverName: string | null;
  driverErased?: boolean;
  cardLabel?: string | null;
  transactionId: string | null;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  idleStartedAt: string | null;
  energyDeliveredWh: number | null;
  currentCostCents: number | null;
  finalCostCents: number | null;
  currency: string;
  freeVend: boolean | null;
  co2AvoidedKg: number | null;
  vehicleId?: string | null;
  vehicleName?: string | null;
  vehicleCapture?: { value: string; type: string; source: string } | null;
  autocharge?: boolean;
}

interface FleetSessionsTabProps {
  fleetId: string;
}

export function FleetSessionsTab({ fleetId }: FleetSessionsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  // A fleet user has no session, station or driver pages: a row opens the reduced view.
  const isFleetUser = useIsFleetUser();
  const canReadPayments = useHasPermission('payments:read');
  const canReadCards = useHasPermission('fleetCards:read');
  const canReadSessions = useHasPermission('sessions:read');
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const range = useUrlDateRange();
  // The picks are in the URL, so a reload and Back keep them; the names come from the pick,
  // after a reload from the rows, which all belong to it.
  const [searchParams, setSearchParams] = useSearchParams();
  const memberId = searchParams.get('member');
  const cardId = searchParams.get('card');
  const [names, setNames] = useState<Record<string, string>>({});
  const pick = (param: 'member' | 'card', next: { id: string; name: string } | null): void => {
    if (next != null) setNames((known) => ({ ...known, [next.id]: next.name }));
    setSearchParams(
      () => {
        const params = new URLSearchParams(window.location.search);
        if (next == null) params.delete(param);
        else params.set(param, next.id);
        return params;
      },
      { replace: true },
    );
  };
  const filterParams: Record<string, string> = {
    ...range.dayParams,
    ...(memberId != null ? { driverId: memberId } : {}),
    ...(cardId != null ? { tokenId: cardId } : {}),
  };
  const listSort = useListSort<SessionSortKey>(FLEET_SESSION_SORT_KEYS, sessionSortTexts(t));
  // A new sort starts again at page 1.
  const sessionsSort: ListSort<SessionSortKey> = {
    ...listSort,
    toggle: (key) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const query = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    ...listSort.params,
    ...filterParams,
  });

  const {
    data: response,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...fleetSessionsKey(fleetId), page, limit, listSort.params, filterParams],
    queryFn: () =>
      api.get<{
        data: SessionRow[];
        total: number;
        sums?: { energyWh: number; costCents?: number; currency?: string };
      }>(`/v1/fleets/${fleetId}/sessions?${query.toString()}`),
  });

  const totalPages = pageCount(response?.total ?? 0);
  const first = response?.data[0];
  const member: FleetMemberSelection | null =
    memberId == null
      ? null
      : {
          id: memberId,
          name: names[memberId] ?? first?.driverName ?? t('fleets.sessionFilters.pickedMember'),
        };
  const card: FleetCardSelection | null =
    cardId == null
      ? null
      : {
          id: cardId,
          name: names[cardId] ?? first?.cardLabel ?? t('fleets.sessionFilters.pickedCard'),
        };
  // Who charged: the member, else the RFID card nobody holds.
  const sessions = response?.data.map((row) => ({
    ...row,
    driverName:
      row.driverErased === true
        ? t('drivers.erasedName')
        : (row.driverName ?? row.cardLabel ?? null),
  }));

  return (
    <>
      <TabPanel
        title={t('sessions.title')}
        actions={
          canReadSessions ? (
            <SessionExportButton
              path={`/v1/fleets/${fleetId}/sessions/export`}
              params={new URLSearchParams(filterParams)}
              fileName="fleet-sessions.csv"
            />
          ) : undefined
        }
      >
        <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-4">
          <FormField id="fleet-sessions-member" label={t('fleets.sessionFilters.member')}>
            <FleetMemberCombobox
              id="fleet-sessions-member"
              fleetId={fleetId}
              value={member}
              activeOnly={false}
              onSelect={(next) => {
                pick('member', next);
                setPage(1);
              }}
            />
          </FormField>
          {canReadCards && (
            <FormField id="fleet-sessions-card" label={t('fleets.sessionFilters.rfidCard')}>
              <FleetCardCombobox
                id="fleet-sessions-card"
                fleetId={fleetId}
                value={card}
                onSelect={(next) => {
                  pick('card', next);
                  setPage(1);
                }}
              />
            </FormField>
          )}
          <DateRangeControl
            layout="fields"
            filter
            from={range.from}
            to={range.to}
            onFromChange={(value) => {
              range.setFrom(value);
              setPage(1);
            }}
            onToChange={(value) => {
              range.setTo(value);
              setPage(1);
            }}
            onClear={() => {
              range.clear();
              setPage(1);
            }}
          />
        </div>
      </TabPanel>
      <TabPanel>
        {response?.sums != null && response.total > 0 && (
          <p className="mb-4 text-sm" data-testid="fleet-sessions-sums">
            {t(response.sums.costCents != null ? 'fleets.sessionSumsCost' : 'fleets.sessionSums', {
              count: response.total,
              energy: formatNumber(response.sums.energyWh / 1000, 2),
              cost: formatCents(response.sums.costCents ?? 0, response.sums.currency ?? 'USD'),
            })}
          </p>
        )}
        <SessionsTable
          sessions={sessions}
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          timezone={timezone}
          isLoading={isLoading}
          isError={isError}
          onRetry={() => {
            void refetch();
          }}
          sort={sessionsSort}
          sortKeys={FLEET_SESSION_SORT_KEYS}
          emptyMessage={t(
            Object.keys(filterParams).length > 0
              ? 'fleets.sessionsEmpty.filtered'
              : 'fleets.sessionsEmpty.none',
          )}
          {...(isFleetUser
            ? {
                linkEntities: false,
                visibility: {
                  vehicle: false,
                  guestSession: false,
                  co2Avoided: false,
                  cost: canReadPayments,
                },
                // The session itself needs sessions:read, the list does not.
                ...(canReadSessions
                  ? {
                      onRowClick: (session: { id: string }): void => {
                        setOpenSessionId(session.id);
                      },
                    }
                  : {}),
              }
            : { visibility: { vehicle: canReadSessions } })}
        />
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>
      {openSessionId != null && (
        <FleetSessionDialog
          fleetId={fleetId}
          sessionId={openSessionId}
          onClose={() => {
            setOpenSessionId(null);
          }}
        />
      )}
    </>
  );
}
