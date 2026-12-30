// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import {
  SESSION_SORT_KEYS,
  SessionsTable,
  type Session,
  type SessionSortKey,
} from '@/components/SessionsTable';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { sessionSortTexts } from '@/lib/sort-texts';
import { ListFilterBar } from '@/components/FilterBar';
import { api } from '@/lib/api';
import { useListPage } from '@/hooks/use-list-page';

export interface StationSessionsTabProps {
  stationId: string;
  timezone: string;
}

export function StationSessionsTab({
  stationId,
  timezone,
}: StationSessionsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    page: sessionsPage,
    setPage: setSessionsPage,
    pageSize: sessionsLimit,
    pageCount,
  } = useListPage();
  const [sessionsStatus, setSessionsStatus] = useState('');
  const listSort = useListSort<SessionSortKey>(SESSION_SORT_KEYS, sessionSortTexts(t));
  // A new sort starts again at page 1.
  const sessionsSort: ListSort<SessionSortKey> = {
    ...listSort,
    toggle: (key) => {
      setSessionsPage(1);
      listSort.toggle(key);
    },
  };

  const sessionsQueryParams = new URLSearchParams({
    page: String(sessionsPage),
    limit: String(sessionsLimit),
    ...listSort.params,
  });
  if (sessionsStatus !== '') sessionsQueryParams.set('status', sessionsStatus);
  const {
    data: sessionsResponse,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [
      'stations',
      stationId,
      'sessions',
      sessionsPage,
      sessionsLimit,
      sessionsStatus,
      listSort.params,
    ],
    queryFn: () =>
      api.get<{ data: Session[]; total: number }>(
        `/v1/stations/${stationId}/sessions?${sessionsQueryParams.toString()}`,
      ),
  });
  const sessionsData = sessionsResponse?.data;
  const sessionsTotalPages = pageCount(sessionsResponse?.total ?? 0);

  return (
    <TabPanel
      title={t('sessions.title')}
      filterBar={
        <ListFilterBar
          layout="inline"
          filters={
            <Select
              aria-label={t('common.filterByStatus')}
              value={sessionsStatus}
              onChange={(e) => {
                setSessionsStatus(e.target.value);
                setSessionsPage(1);
              }}
              className="sm:w-44"
            >
              <option value="">{t('sessions.allStatuses')}</option>
              <option value="active">{t('status.active')}</option>
              <option value="idling">{t('status.idle')}</option>
              <option value="completed">{t('status.completed')}</option>
              <option value="faulted">{t('status.faulted')}</option>
            </Select>
          }
          activeCount={sessionsStatus ? 1 : 0}
        />
      }
    >
      <SessionsTable
        sessions={sessionsData}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        page={sessionsPage}
        totalPages={sessionsTotalPages}
        onPageChange={setSessionsPage}
        timezone={timezone}
        hideStationName
        sort={sessionsSort}
      />
      <Pagination
        page={sessionsPage}
        totalPages={sessionsTotalPages}
        onPageChange={setSessionsPage}
      />
    </TabPanel>
  );
}
