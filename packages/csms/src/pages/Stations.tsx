// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_STATUSES, statusLabelKey } from '@evtivity/lib/charger-status';
import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { SearchInput } from '@/components/search-input';
import { Pagination } from '@/components/ui/pagination';
import { StationsTable, STATIONS_COLUMNS, STATION_SORT_KEYS } from '@/components/StationsTable';
import type { Station } from '@/components/StationsTable';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { ListFilterBar } from '@/components/FilterBar';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, URL_YES_NO, useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { stationSortTexts } from '@/lib/sort-texts';
import { useUserTimezone } from '@/lib/timezone';
import { useCanPickSites } from '@/components/picker-lookups';

/** The filters of the list, under the names `GET /v1/stations` takes. */
const STATION_FILTERS = {
  siteId: URL_IDS.site,
  status: STATION_STATUSES,
  onboardingStatus: ['pending', 'accepted', 'blocked'],
  isOnline: URL_YES_NO,
  isSimulator: URL_YES_NO,
  aiInsights: ['in_scope', 'suppressed'],
} as const;

export function Stations(): React.JSX.Element {
  const timezone = useUserTimezone();
  const canPickSites = useCanPickSites();
  const { t } = useTranslation();
  const navigate = useNavigate();
  // In the URL, so another page (the Dashboard faults number) can link to the filtered list.
  const filters = useUrlFilters(STATION_FILTERS);

  const listSort = useListSort(STATION_SORT_KEYS, stationSortTexts(t));

  const extraParams = useMemo(() => {
    const params = { ...listSort.params, ...filters.params };
    return Object.keys(params).length > 0 ? params : undefined;
  }, [filters.params, listSort.params]);

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: stations,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Station>('stations', '/v1/stations', extraParams, { search: listSearch });

  const { visibility, setVisibility } = useColumnVisibility('stations', STATIONS_COLUMNS);

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('stations.title')}
        subtitle={t('stations.subtitle')}
        actions={
          <CreateButton
            access="stations:write"
            label={t('stations.addStation')}
            onClick={() => {
              void navigate('/stations/new');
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
            placeholder={t('stations.searchPlaceholder')}
            className="w-full"
          />
        );
        const filterFields = (
          <>
            {canPickSites && (
              <FormField id="field-sites-title" label={t('sites.title')} as="custom">
                <SiteCombobox
                  aria-label={t('sites.title')}
                  value={filters.values.siteId}
                  placeholder={t('stations.allSites')}
                  onChange={(id) => {
                    filters.set({ siteId: id });
                  }}
                />
              </FormField>
            )}
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={filters.values.status}
                onChange={(e) => {
                  filters.set({ status: e.target.value });
                }}
              >
                <option value="">{t('stations.allStatuses')}</option>
                {STATION_STATUSES.filter((status) => status !== 'unknown').map((status) => (
                  <option key={status} value={status}>
                    {t(statusLabelKey(status))}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField
              id="field-stations-connectivity"
              label={t('stations.connectivity')}
              as="custom"
            >
              <Select
                aria-label={t('stations.connectivity')}
                value={filters.values.isOnline}
                onChange={(e) => {
                  filters.set({ isOnline: e.target.value });
                }}
              >
                <option value="">{t('stations.allOnline')}</option>
                <option value="true">{t('status.online')}</option>
                <option value="false">{t('status.offline')}</option>
              </Select>
            </FormField>
            <FormField
              id="field-stations-onboarding-status"
              label={t('stations.onboardingStatus')}
              as="custom"
            >
              <Select
                aria-label={t('stations.onboardingStatus')}
                value={filters.values.onboardingStatus}
                onChange={(e) => {
                  filters.set({ onboardingStatus: e.target.value });
                }}
              >
                <option value="">{t('stations.onboardingStatusFilter')}</option>
                <option value="pending">{t('status.pending')}</option>
                <option value="accepted">{t('status.accepted')}</option>
                <option value="blocked">{t('status.blocked')}</option>
              </Select>
            </FormField>
            <FormField id="field-stations-type" label={t('stations.type')} as="custom">
              <Select
                aria-label={t('stations.type')}
                value={filters.values.isSimulator}
                onChange={(e) => {
                  filters.set({ isSimulator: e.target.value });
                }}
              >
                <option value="">{t('stations.allTypes')}</option>
                <option value="true">{t('stations.simulatorOnly')}</option>
                <option value="false">{t('stations.realOnly')}</option>
              </Select>
            </FormField>
            <FormField
              id="field-stations-ai-insights-label"
              label={t('stations.aiInsights.label')}
              as="custom"
            >
              <Select
                aria-label={t('stations.aiInsights.label')}
                value={filters.values.aiInsights}
                onChange={(e) => {
                  filters.set({ aiInsights: e.target.value });
                }}
              >
                <option value="">{t('stations.aiInsights.allScopes')}</option>
                <option value="in_scope">{t('stations.aiInsights.inScope')}</option>
                <option value="suppressed">{t('stations.aiInsights.suppressed')}</option>
              </Select>
            </FormField>
          </>
        );
        const activeFilterCount = Object.keys(filters.params).length;
        const columnsToggle = (
          <ColumnVisibilityToggle
            tableKey="stations"
            columns={STATIONS_COLUMNS}
            visibility={visibility}
            onChange={setVisibility}
          />
        );
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('stations.search')}
                filters={filterFields}
                activeCount={activeFilterCount}
                onClearAll={filters.clear}
                columns={columnsToggle}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <StationsTable
            stations={stations}
            timezone={timezone}
            showSite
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
