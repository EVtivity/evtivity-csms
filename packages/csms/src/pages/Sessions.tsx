// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { AlertTriangle } from 'lucide-react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import { RecalculateElectricityCostAction } from '@/components/ElectricityCostNotices';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { StationIdCombobox } from '@/components/station-id-combobox';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { SearchInput } from '@/components/search-input';
import {
  ALL_SESSIONS_SORT_KEYS,
  SessionsTable,
  SESSIONS_COLUMNS,
} from '@/components/SessionsTable';
import type { Session, SessionSortKey } from '@/components/SessionsTable';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { DateRangeControl } from '@/components/DateRangeControl';
import { DriverCombobox } from '@/components/driver-combobox';
import { SessionExportButton } from '@/components/session-export-button';
import { ListFilterBar } from '@/components/FilterBar';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, urlFilterValue } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useUrlDateRange } from '@/hooks/use-url-date-range';
import { useListSort } from '@/hooks/use-list-sort';
import { sessionSortTexts } from '@/lib/sort-texts';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { api } from '@/lib/api';
import {
  SITE_LOOKUP,
  useCanPickDrivers,
  useCanPickSites,
  useCanPickStations,
} from '@/components/picker-lookups';
import { useCanReadSource } from '@/navigation/route-access';

/** The choices of the Status filter; the API also takes `invalid`, which has no choice. */
const SESSION_STATUS_FILTERS = [
  'active',
  'idling',
  'completed',
  'invalid',
  'failed',
  'faulted',
  'manual_billing',
  'uncollected',
  'check_billing',
] as const;
const STATUS_FILTERS_WITHOUT_PAYMENTS = SESSION_STATUS_FILTERS.filter(
  (status) => status !== 'manual_billing' && status !== 'uncollected',
);

export function Sessions(): React.JSX.Element {
  const { t } = useTranslation();
  const canPickSites = useCanPickSites();
  const canPickStations = useCanPickStations();
  const timezone = useUserTimezone();
  // The filters and the search live in the URL (?siteId=, ?stationId=,
  // ?status=, ?costMissing=true, ?search=), so Back, a reload and a shared
  // link keep them. ?siteId=<id>&costMissing=true lists a site's sessions
  // without an electricity cost.
  const [searchParams, setSearchParams] = useSearchParams();
  const filterSiteId = urlFilterValue(searchParams.get('siteId'), URL_IDS.site);
  const filterStationId = urlFilterValue(searchParams.get('stationId'), URL_IDS.station);
  // The API refuses the two filters about payments without payments:read.
  const canSeePayments = useHasPermission('payments:read');
  const filterStatus = urlFilterValue(
    searchParams.get('status'),
    canSeePayments ? SESSION_STATUS_FILTERS : STATUS_FILTERS_WITHOUT_PAYMENTS,
  );
  const filterDriverId = urlFilterValue(searchParams.get('driverId'), URL_IDS.driver);
  const range = useUrlDateRange();
  const companyTimezone = useCompanyTimezone();
  const filterCostMissing = searchParams.get('costMissing') === 'true';
  const setFilters = useCallback(
    (changes: Record<string, string>) => {
      setSearchParams(
        () => {
          // From the URL as it is now, not `prev`: react-router passes the hook's
          // last rendered params, so a second change before the re-render (a
          // debounced search, then a filter) would drop the first one.
          const next = new URLSearchParams(window.location.search);
          for (const [key, value] of Object.entries(changes)) {
            if (value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // The site name of the Recalculate notice; the site filter reads the same query. A viewer
  // with `sites:search` only reads it through the site lookup (no `GET /v1/sites/:id`).
  const canReadSites = useCanReadSource('/sites');
  const { data: selectedSite } = useQuery({
    queryKey: [canReadSites ? 'sites' : 'sites-lookup', filterSiteId],
    queryFn: () =>
      api.get<{ name: string; timezone?: string | null }>(
        canReadSites
          ? `/v1/sites/${encodeURIComponent(filterSiteId)}`
          : SITE_LOOKUP.itemPath(filterSiteId),
      ),
    enabled: filterSiteId !== '' && canPickSites,
  });

  const { currency: companyCurrency } = useCompanyCurrency();
  const listSort = useListSort<SessionSortKey>(ALL_SESSIONS_SORT_KEYS, sessionSortTexts(t));
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { ...listSort.params };
    if (filterSiteId !== '') params.siteId = filterSiteId;
    if (filterStationId !== '') params.stationId = filterStationId;
    if (filterStatus !== '') params.status = filterStatus;
    if (filterDriverId !== '') params.driverId = filterDriverId;
    if (filterCostMissing) params.costMissing = 'true';
    const days: Record<string, string> = { ...range.dayParams };
    // The Uncollected cards count company days, and the list they open holds the same sessions.
    if (filterStatus === 'uncollected' && days.timeZone != null) days.timeZone = companyTimezone;
    return { ...params, ...days };
  }, [
    filterSiteId,
    filterStationId,
    filterStatus,
    filterDriverId,
    filterCostMissing,
    range.dayParams,
    companyTimezone,
    listSort.params,
  ]);
  const filterSiteName = filterSiteId !== '' ? selectedSite?.name : undefined;

  // A link can open the list already searched (`?search=`).
  const listSearch = useUrlSearch();
  const {
    total: listTotal,
    resultCount,
    data: sessions,
    otherCurrencies,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Session>('sessions', '/v1/sessions', extraParams, { search: listSearch });

  // The name of the filtered driver: the picked one, or read for a link that carries only the id.
  const canPickDrivers = useCanPickDrivers();
  const [pickedDriver, setPickedDriver] = useState<{ id: string; name: string } | null>(null);
  const { data: linkedDriver } = useQuery({
    queryKey: ['drivers', filterDriverId],
    queryFn: () =>
      api.get<{ firstName: string; lastName: string }>(
        `/v1/drivers/${encodeURIComponent(filterDriverId)}`,
      ),
    enabled: canPickDrivers && filterDriverId !== '' && pickedDriver?.id !== filterDriverId,
  });
  const selectedDriver =
    filterDriverId === ''
      ? null
      : pickedDriver?.id === filterDriverId
        ? pickedDriver
        : {
            id: filterDriverId,
            name:
              linkedDriver != null
                ? `${linkedDriver.firstName} ${linkedDriver.lastName}`.trim()
                : filterDriverId,
          };

  // The export covers what the list shows: its search and filters.
  const exportParams = new URLSearchParams(extraParams);
  exportParams.delete('sort');
  exportParams.delete('order');
  if (search !== '') exportParams.set('search', search);

  const { visibility, setVisibility } = useColumnVisibility('sessions', SESSIONS_COLUMNS);

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('sessions.title')}
        subtitle={t('sessions.subtitle')}
        actions={
          <SessionExportButton
            path="/v1/sessions/export"
            params={exportParams}
            fileName="sessions.csv"
          />
        }
      />

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('sessions.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <>
            {canPickSites && (
              <FormField id="field-sites-title" label={t('sites.title')} as="custom">
                <SiteCombobox
                  aria-label={t('sites.title')}
                  value={filterSiteId}
                  placeholder={t('sessions.allSites')}
                  onChange={(id) => {
                    setFilters({ siteId: id, stationId: '' });
                  }}
                />
              </FormField>
            )}
            {canPickStations && (
              <FormField id="field-stations-title" label={t('stations.title')} as="custom">
                <StationIdCombobox
                  aria-label={t('stations.title')}
                  value={filterStationId}
                  siteId={filterSiteId}
                  placeholder={t('sessions.allStations')}
                  onChange={(id) => {
                    setFilters({ stationId: id });
                  }}
                />
              </FormField>
            )}
            {canPickDrivers && (
              <FormField id="field-sessions-driver" label={t('sessions.driverName')}>
                <DriverCombobox
                  id="field-sessions-driver"
                  value={selectedDriver}
                  onSelect={(driver) => {
                    setPickedDriver(driver);
                    setFilters({ driverId: driver?.id ?? '' });
                  }}
                />
              </FormField>
            )}
            <DateRangeControl
              layout="fields"
              filter
              id="sessions-started"
              labels={{ from: t('sessions.startedFrom'), to: t('sessions.startedTo') }}
              from={range.from}
              to={range.to}
              onFromChange={range.setFrom}
              onToChange={range.setTo}
              onClear={range.clear}
            />
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={filterStatus}
                onChange={(e) => {
                  setFilters({ status: e.target.value });
                }}
              >
                <option value="">{t('sessions.allStatuses')}</option>
                <option value="active">{t('status.active')}</option>
                <option value="idling">{t('status.idle')}</option>
                <option value="completed">{t('status.completed')}</option>
                <option value="failed">{t('status.failed')}</option>
                <option value="faulted">{t('status.faulted')}</option>
                {canSeePayments && (
                  <>
                    <option value="manual_billing">{t('sessions.manualBilling')}</option>
                    <option value="uncollected">{t('sessions.uncollected')}</option>
                  </>
                )}
                <option value="check_billing">{t('sessions.checkBilling.badge')}</option>
              </Select>
            </FormField>
            <FormField
              id="field-sessions-electricity-cost"
              label={t('sessions.electricityCost')}
              as="custom"
            >
              <Select
                aria-label={t('sessions.electricityCost')}
                value={filterCostMissing ? 'missing' : ''}
                onChange={(e) => {
                  setFilters({ costMissing: e.target.value === 'missing' ? 'true' : '' });
                }}
              >
                <option value="">{t('sessions.electricityCostAll')}</option>
                <option value="missing">{t('sessions.electricityCostMissing')}</option>
              </Select>
            </FormField>
          </>
        );
        const activeFilterCount =
          (filterSiteId !== '' ? 1 : 0) +
          (filterStationId !== '' ? 1 : 0) +
          (filterStatus !== '' ? 1 : 0) +
          (filterDriverId !== '' ? 1 : 0) +
          (range.from !== '' || range.to !== '' ? 1 : 0) +
          (filterCostMissing ? 1 : 0);
        const columnsToggle = (
          <ColumnVisibilityToggle
            tableKey="sessions"
            columns={SESSIONS_COLUMNS}
            visibility={visibility}
            onChange={setVisibility}
          />
        );
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('sessions.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  setFilters({
                    siteId: '',
                    stationId: '',
                    status: '',
                    driverId: '',
                    from: '',
                    to: '',
                    costMissing: '',
                  });
                }}
                columns={columnsToggle}
              />
            </CardContent>
          </Card>
        );
      })()}

      {otherCurrencies != null && otherCurrencies.length > 0 && (
        <p className="text-sm text-muted-foreground" data-testid="sessions-other-currencies">
          {t('sessions.uncollectedOtherCurrencies', {
            currency: companyCurrency ?? '',
            list: otherCurrencies
              .map((other) =>
                t('dashboard.otherCurrencySessions', {
                  currency: other.currency,
                  count: other.sessionCount,
                }),
              )
              .join(', '),
          })}
        </p>
      )}

      {/* Only beside the sessions it speaks of: none left, nothing to recalculate. */}
      {filterCostMissing && listTotal > 0 && (
        <Alert variant="warning" data-testid="sessions-cost-missing-notice">
          <AlertTriangle />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {filterSiteName != null
                ? t('sessions.costMissingNotice')
                : t('sessions.costMissingSelectSite')}
            </span>
            {filterSiteName != null && (
              <RecalculateElectricityCostAction
                siteId={filterSiteId}
                siteName={filterSiteName}
                timezone={selectedSite?.timezone}
              />
            )}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="p-0">
          <SessionsTable
            sessions={sessions}
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            timezone={timezone}
            isLoading={isLoading}
            isError={isError}
            onRetry={refetch}
            visibility={visibility}
            sort={listSort}
            sortKeys={ALL_SESSIONS_SORT_KEYS}
          />
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
