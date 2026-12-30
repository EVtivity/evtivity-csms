// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { valueOrderOf, type ListSortOrder } from '@/hooks/use-list-sort';
import { onlineTexts } from '@/lib/sort-texts';
import { api } from '@/lib/api';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { useListPage } from '@/hooks/use-list-page';

interface MatchingStation {
  id: string;
  stationId: string;
  model: string | null;
  firmwareVersion?: string | null;
  isOnline?: boolean;
  siteName: string | null;
  vendorName: string | null;
}

interface MatchingStationsCardProps {
  endpoint: string;
  queryKey: string[];
  showFirmwareVersion?: boolean;
  /** The card title: the tab label when the card is a detail page tab. */
  title?: string;
}

type StatusFilter = 'all' | 'online' | 'offline';

/**
 * The sort keys of the matching stations previews of firmware campaigns, configuration
 * templates and smart charging templates (`matchingStationListSort` in the API).
 */
export const MATCHING_STATION_SORT_KEYS = [
  'station',
  'site',
  'vendor',
  'model',
  'firmwareVersion',
  'status',
] as const;

type MatchingStationSortKey = (typeof MATCHING_STATION_SORT_KEYS)[number];

interface CardSort {
  sort: MatchingStationSortKey | null;
  order: ListSortOrder;
}

export function MatchingStationsCard({
  endpoint,
  queryKey,
  showFirmwareVersion = false,
  title,
}: MatchingStationsCardProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  // The card sits on detail pages next to other sorted lists, so its sort is its own
  // state, not the page URL: ascending, then descending, then the default order.
  const [cardSort, setCardSort] = useState<CardSort>({ sort: null, order: 'asc' });
  const sort = {
    ...cardSort,
    toggle: (key: MatchingStationSortKey) => {
      setPage(1);
      setCardSort((prev) => {
        if (prev.sort !== key) return { sort: key, order: 'asc' };
        if (prev.order === 'asc') return { sort: key, order: 'desc' };
        return { sort: null, order: 'asc' };
      });
    },
  };

  const {
    data: matchingStations,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...queryKey, page, limit, statusFilter, cardSort, i18n.language],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (cardSort.sort != null) {
        params.set('sort', cardSort.sort);
        params.set('order', cardSort.order);
        if (cardSort.sort === 'status') {
          params.set('valueOrder', valueOrderOf(onlineTexts(t), i18n.language));
        }
      }
      return api.get<{ data: MatchingStation[]; total: number }>(
        `${endpoint}?${params.toString()}`,
      );
    },
  });

  const total = matchingStations?.total ?? 0;
  const totalPages = pageCount(total);

  function changeFilter(next: StatusFilter): void {
    setStatusFilter(next);
    setPage(1);
  }

  return (
    <TabPanel
      {...(title != null ? { title } : {})}
      isLoading={isLoading}
      isError={isError}
      onRetry={() => {
        void refetch();
      }}
      isEmpty={total === 0}
      emptyMessage={t('firmwareCampaigns.noMatchingStations')}
      actionsPosition="inline"
      actions={
        <Select
          aria-label={t('common.status')}
          className="w-auto"
          value={statusFilter}
          onChange={(e) => {
            changeFilter(e.target.value as StatusFilter);
          }}
        >
          <option value="all">{t('common.all')}</option>
          <option value="online">{t('status.online')}</option>
          <option value="offline">{t('status.offline')}</option>
        </Select>
      }
    >
      <>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="station" sort={sort}>
                  {t('nav.stations')}
                </SortableTableHead>
                <SortableTableHead sortKey="site" sort={sort}>
                  {t('firmwareCampaigns.site')}
                </SortableTableHead>
                <SortableTableHead sortKey="vendor" sort={sort}>
                  {t('firmwareCampaigns.vendor')}
                </SortableTableHead>
                <SortableTableHead sortKey="model" sort={sort}>
                  {t('firmwareCampaigns.model')}
                </SortableTableHead>
                {showFirmwareVersion && (
                  <SortableTableHead sortKey="firmwareVersion" sort={sort}>
                    {t('firmwareCampaigns.currentFirmware')}
                  </SortableTableHead>
                )}
                <SortableTableHead sortKey="status" sort={sort}>
                  {t('common.status')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {matchingStations?.data.map((station) => (
                <TableRow key={station.id}>
                  <TableCell className="font-medium">{station.stationId}</TableCell>
                  <TableCell>{station.siteName ?? '-'}</TableCell>
                  <TableCell>{station.vendorName ?? '-'}</TableCell>
                  <TableCell>{station.model ?? '-'}</TableCell>
                  {showFirmwareVersion && (
                    <TableCell className="text-xs">{station.firmwareVersion ?? '-'}</TableCell>
                  )}
                  <TableCell>
                    <StationOnlineBadge isOnline={station.isOnline === true} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </>
    </TabPanel>
  );
}
