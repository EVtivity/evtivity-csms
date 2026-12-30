// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { reservationStatusLabel } from '@/lib/reservation-status-label';
import { operatorTone } from '@evtivity/lib/record-status';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { SearchInput } from '@/components/search-input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { StationIdCombobox } from '@/components/station-id-combobox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { CreateButton } from '@/components/create-button';
import { ListFilterBar } from '@/components/FilterBar';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { reservationStatusTexts } from '@/lib/reservation-status-label';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { ReservationsOffNote } from '@/components/reservation/ReservationsOffNote';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { RESERVATION_SORT_KEYS } from '@/components/ReservationsTable';
import { sessionLabel } from '@/lib/session-label';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { useCanPickSites, useCanPickStations } from '@/components/picker-lookups';
import { reservationStart } from '@evtivity/lib/reservation-window';

interface Reservation {
  id: string;
  reservationId: number;
  stationId: string;
  stationOcppId: string;
  siteName: string | null;
  /** IANA time zone of the site. */
  siteTimezone?: string | null;
  evseOcppId: number | null;
  driverId: string | null;
  driverFirstName: string | null;
  driverLastName: string | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  sessionId: string | null;
  sessionStartedAt?: string | null;
}

const FILTERS = {
  status: ['scheduled', 'active', 'in_use', 'used', 'cancelled', 'expired'],
  siteId: URL_IDS.site,
  stationId: URL_IDS.station,
} as const;

export function Reservations(): React.JSX.Element {
  const { t } = useTranslation();
  const canPickSites = useCanPickSites();
  const canPickStations = useCanPickStations();
  const timezone = useUserTimezone();
  const { reservationEnabled } = useFeatureFlags().flags;
  const navigate = useNavigate();
  const urlFilters = useUrlFilters(FILTERS);

  const sort = useListSort(RESERVATION_SORT_KEYS, { status: reservationStatusTexts(t) });
  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: reservations,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Reservation>(
    'reservations',
    '/v1/reservations',
    {
      status: urlFilters.values.status,
      siteId: urlFilters.values.siteId,
      stationId: urlFilters.values.stationId,
      ...sort.params,
    },
    { search: listSearch },
  );

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('reservations.title')}
        subtitle={t('reservations.subtitle')}
        actions={
          reservationEnabled ? (
            <CreateButton
              access="reservations:write"
              label={t('reservations.create')}
              onClick={() => {
                void navigate('/reservations/new');
              }}
            />
          ) : undefined
        }
      />
      <ReservationsOffNote />

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('reservations.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <>
            {canPickSites && (
              <FormField id="field-sites-title" label={t('sites.title')} as="custom">
                <SiteCombobox
                  aria-label={t('sites.title')}
                  value={urlFilters.values.siteId}
                  placeholder={t('reservations.allSites')}
                  onChange={(id) => {
                    urlFilters.set({ siteId: id, stationId: '' });
                    setPage(1);
                  }}
                />
              </FormField>
            )}
            {canPickStations && (
              <FormField id="field-stations-title" label={t('stations.title')} as="custom">
                <StationIdCombobox
                  aria-label={t('stations.title')}
                  value={urlFilters.values.stationId}
                  siteId={urlFilters.values.siteId}
                  placeholder={t('reservations.allStations')}
                  onChange={(id) => {
                    urlFilters.set({ stationId: id });
                    setPage(1);
                  }}
                />
              </FormField>
            )}
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={urlFilters.values.status}
                onChange={(e) => {
                  urlFilters.set({ status: e.target.value });
                  setPage(1);
                }}
              >
                <option value="">{t('reservations.allStatuses')}</option>
                <option value="scheduled">{t('reservations.scheduled')}</option>
                <option value="active">{t('reservations.active')}</option>
                <option value="in_use">{t('reservations.in_use')}</option>
                <option value="used">{t('reservations.used')}</option>
                <option value="cancelled">{t('reservations.cancelled')}</option>
                <option value="expired">{t('reservations.expired')}</option>
              </Select>
            </FormField>
          </>
        );
        const activeFilterCount =
          (urlFilters.values.siteId !== '' ? 1 : 0) +
          (urlFilters.values.stationId !== '' ? 1 : 0) +
          (urlFilters.values.status !== '' ? 1 : 0);
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('reservations.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  urlFilters.clear();
                  setPage(1);
                }}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="reservationId" sort={sort}>
                  {t('reservations.reservationId')}
                </SortableTableHead>
                <SortableTableHead sortKey="station" sort={sort}>
                  {t('reservations.stationName')}
                </SortableTableHead>
                <SortableTableHead sortKey="driver" sort={sort}>
                  {t('reservations.driverName')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={sort}>
                  {t('common.status')}
                </SortableTableHead>
                <TableHead>{t('reservations.session')}</TableHead>
                <SortableTableHead sortKey="startsAt" sort={sort}>
                  {t('reservations.startsAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="expiresAt" sort={sort}>
                  {t('reservations.expiresAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={sort}>
                  {t('reservations.createdAt')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={8}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={8}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {reservations?.map((r) => (
                <TableRow
                  key={r.id}
                  className="cursor-pointer"
                  data-testid={`reservation-row-${r.id}`}
                  onClick={() => {
                    void navigate(`/reservations/${r.id}`);
                  }}
                >
                  <TableCell className="whitespace-nowrap font-medium text-link">
                    #{r.reservationId}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <EntityLink
                      to={`/stations/${r.stationId}`}
                      className="text-link hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      {r.siteName != null ? `${r.siteName} / ${r.stationOcppId}` : r.stationOcppId}
                    </EntityLink>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.driverFirstName != null ? (
                      <EntityLink
                        to={`/drivers/${r.driverId ?? ''}`}
                        className="text-link hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {r.driverFirstName} {r.driverLastName}
                      </EntityLink>
                    ) : (
                      '-'
                    )}
                  </TableCell>
                  <TableCell data-testid="row-click-target">
                    <Badge variant={operatorTone('reservation', r.status)}>
                      {reservationStatusLabel(r.status, t)}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {r.sessionId != null ? (
                      <EntityLink
                        to={`/sessions/${r.sessionId}`}
                        className="text-link hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {sessionLabel(
                          t,
                          { stationOcppId: r.stationOcppId, startedAt: r.sessionStartedAt },
                          r.siteTimezone ?? timezone,
                        )}
                      </EntityLink>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {formatDateTime(reservationStart(r), r.siteTimezone ?? timezone)}
                  </TableCell>
                  <TableCell>{formatDateTime(r.expiresAt, r.siteTimezone ?? timezone)}</TableCell>
                  <TableCell>{formatDateTime(r.createdAt, r.siteTimezone ?? timezone)}</TableCell>
                </TableRow>
              ))}
              {reservations?.length === 0 && (
                <TableStateRow colSpan={8}>
                  <EmptyState>{t('reservations.noReservations')}</EmptyState>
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
