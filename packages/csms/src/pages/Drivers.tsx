// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { CreateButton } from '@/components/create-button';
import { SearchInput } from '@/components/search-input';
import {
  DriversTable,
  DRIVERS_COLUMNS,
  DRIVER_SORT_KEYS,
  type Driver,
} from '@/components/DriversTable';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { ListFilterBar } from '@/components/FilterBar';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { activeTexts } from '@/lib/sort-texts';
import { useUserTimezone } from '@/lib/timezone';

const FILTERS = { status: ['active', 'inactive'] } as const;

export function Drivers(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const urlFilters = useUrlFilters(FILTERS);
  const listSort = useListSort(DRIVER_SORT_KEYS, activeTexts(t));

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: drivers,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Driver>(
    'drivers',
    '/v1/drivers',
    {
      status: urlFilters.values.status,
      ...listSort.params,
    },
    { search: listSearch },
  );

  const { visibility, setVisibility } = useColumnVisibility('drivers', DRIVERS_COLUMNS);

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('drivers.title')}
        subtitle={t('drivers.subtitle')}
        actions={
          <CreateButton
            label={t('drivers.addDriver')}
            access="drivers:write"
            onClick={() => {
              void navigate('/drivers/new');
            }}
          />
        }
      />

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('drivers.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <FormField id="field-common-status" label={t('common.status')} as="custom">
            <Select
              aria-label={t('common.status')}
              value={urlFilters.values.status}
              onChange={(e) => {
                urlFilters.set({ status: e.target.value });
              }}
            >
              <option value="">{t('drivers.allStatuses')}</option>
              <option value="active">{t('common.active')}</option>
              <option value="inactive">{t('common.inactive')}</option>
            </Select>
          </FormField>
        );
        const activeFilterCount = urlFilters.values.status !== '' ? 1 : 0;
        const columnsToggle = (
          <ColumnVisibilityToggle
            tableKey="drivers"
            columns={DRIVERS_COLUMNS}
            visibility={visibility}
            onChange={setVisibility}
          />
        );
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('drivers.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  urlFilters.clear();
                }}
                columns={columnsToggle}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="p-0">
          <DriversTable
            drivers={drivers}
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            timezone={timezone}
            isLoading={isLoading}
            isError={isError}
            onRetry={refetch}
            visibility={visibility}
            sort={listSort}
          />
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
