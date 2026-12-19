// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useToast } from '@/components/ui/toast';
import { ExportButton } from '@/components/export-button';
import { API_BASE_URL } from '@/lib/config';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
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
  const canExport = useHasPermission('sessions:read');
  const { toast } = useToast();
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const range = useUrlDateRange();
  const [member, setMember] = useState<FleetMemberSelection | null>(null);
  const [card, setCard] = useState<FleetCardSelection | null>(null);
  const filterParams: Record<string, string> = {
    ...range.apiParams,
    ...(member != null ? { driverId: member.id } : {}),
    ...(card != null ? { tokenId: card.id } : {}),
  };
  const listSort = useListSort<SessionSortKey>(FLEET_SESSION_SORT_KEYS);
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
    isError,
    refetch,
  } = useQuery({
    queryKey: [...fleetSessionsKey(fleetId), page, limit, listSort.params, filterParams],
    queryFn: () =>
      api.get<{ data: SessionRow[]; total: number }>(
        `/v1/fleets/${fleetId}/sessions?${query.toString()}`,
      ),
  });

  const totalPages = pageCount(response?.total ?? 0);

  return (
    <>
      <TabPanel
        title={t('sessions.title')}
        actions={
          canExport ? (
            <ExportButton
              label={t('sites.exportCsv')}
              onClick={() => {
                const params = new URLSearchParams(filterParams).toString();
                downloadApiFile(
                  `${API_BASE_URL}/v1/fleets/${fleetId}/sessions/export${params !== '' ? `?${params}` : ''}`,
                  'fleet-sessions.csv',
                ).catch((err: unknown) => {
                  toast({ title: getErrorMessage(err, t), variant: 'destructive' });
                });
              }}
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
                setMember(next);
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
                  setCard(next);
                  setPage(1);
                }}
              />
            </FormField>
          )}
          <DateRangeControl
            layout="fields"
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
        <SessionsTable
          sessions={response?.data}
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
                  driverName: false,
                  vehicle: false,
                  guestSession: false,
                  co2Avoided: false,
                  cost: canReadPayments,
                },
                onRowClick: (session: { id: string }): void => {
                  setOpenSessionId(session.id);
                },
              }
            : {})}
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
