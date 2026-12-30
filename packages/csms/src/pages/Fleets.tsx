// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { Card, CardContent } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { SearchInput } from '@/components/search-input';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';

/** The sort keys of `GET /v1/fleets` (`fleetListSort` in the API). */
const FLEET_SORT_KEYS = [
  'name',
  'description',
  'driverCount',
  'stationCount',
  'createdAt',
] as const;

interface Fleet {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  driverCount: number;
  stationCount: number;
}

export function Fleets(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const listSort = useListSort(FLEET_SORT_KEYS);

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: fleets,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Fleet>('fleets', '/v1/fleets', listSort.params, { search: listSearch });

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('fleets.title')}
        subtitle={t('fleets.subtitle')}
        actions={
          <CreateButton
            label={t('fleets.createFleet')}
            access="fleets:write"
            onClick={() => {
              void navigate('/fleets/new');
            }}
          />
        }
      />

      <Card>
        <CardContent className="p-4">
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('fleets.searchPlaceholder')}
            className="w-full sm:max-w-half-vw"
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={listSort}>
                  {t('fleets.fleetName')}
                </SortableTableHead>
                <SortableTableHead sortKey="description" sort={listSort}>
                  {t('common.description')}
                </SortableTableHead>
                <SortableTableHead sortKey="driverCount" sort={listSort}>
                  {t('fleets.drivers')}
                </SortableTableHead>
                <SortableTableHead sortKey="stationCount" sort={listSort}>
                  {t('fleets.stations')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.created')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={5}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={5}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {fleets?.map((fleet) => (
                <TableRow
                  key={fleet.id}
                  className="cursor-pointer"
                  data-testid={`fleet-row-${fleet.id}`}
                  onClick={() => {
                    void navigate(`/fleets/${fleet.id}`);
                  }}
                >
                  <TableCell className="font-medium text-link" data-testid="row-click-target">
                    <span className="block max-w-xs truncate" title={fleet.name}>
                      {fleet.name}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span
                      className="block max-w-md truncate"
                      title={fleet.description ?? undefined}
                    >
                      {fleet.description === '' ? '-' : (fleet.description ?? '-')}
                    </span>
                  </TableCell>
                  <TableCell>{fleet.driverCount}</TableCell>
                  <TableCell>{fleet.stationCount}</TableCell>
                  <TableCell>{formatDate(fleet.createdAt, timezone)}</TableCell>
                </TableRow>
              ))}
              {fleets?.length === 0 && (
                <TableStateRow colSpan={5}>
                  <EmptyState>{t('fleets.noFleetsFound')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
