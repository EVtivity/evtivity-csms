// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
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
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { RESERVATION_SORT_KEYS } from '@/components/ReservationsTable';
import { sessionLabel } from '@/lib/session-label';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { reservationStatusVariant } from '@/lib/status-variants';
import { LoadingState, TableStateRow, EmptyState } from '@/components/ui/content-state';
import { useCanPickSites, useCanPickStations } from '@/components/picker-lookups';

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

function getStatusLabel(status: string, t: (key: string) => string): string {
  switch (status) {
    case 'active':
      return t('reservations.active');
    case 'scheduled':
      return t('reservations.scheduled');
    case 'in_use':
      return t('reservations.in_use');
    case 'used':
      return t('reservations.used');
    case 'cancelled':
      return t('reservations.cancelled');
    case 'expired':
      return t('reservations.expired');
    default:
      return status;
  }
}

export function Reservations(): React.JSX.Element {
  const { t } = useTranslation();
  const canPickSites = useCanPickSites();
  const canPickStations = useCanPickStations();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const [statusFilter, setStatusFilter] = useState('');
  const [siteFilter, setSiteFilter] = useState('');
  const [stationFilter, setStationFilter] = useState('');

  const sort = useListSort(RESERVATION_SORT_KEYS);
  const listSearch = useUrlSearch();
  const {
    total: listTotal,
    data: reservations,
    isLoading,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Reservation>(
    'reservations',
    '/v1/reservations',
    {
      status: statusFilter,
      siteId: siteFilter,
      stationId: stationFilter,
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
          <CreateButton
            access="reservations:write"
            label={t('reservations.create')}
            onClick={() => {
              void navigate('/reservations/new');
            }}
          />
        }
      />

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={listTotal}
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
                  value={siteFilter}
                  placeholder={t('reservations.allSites')}
                  onChange={(id) => {
                    setSiteFilter(id);
                    setStationFilter('');
                    setPage(1);
                  }}
                />
              </FormField>
            )}
            {canPickStations && (
              <FormField id="field-stations-title" label={t('stations.title')} as="custom">
                <StationIdCombobox
                  aria-label={t('stations.title')}
                  value={stationFilter}
                  siteId={siteFilter}
                  placeholder={t('reservations.allStations')}
                  onChange={(id) => {
                    setStationFilter(id);
                    setPage(1);
                  }}
                />
              </FormField>
            )}
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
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
          (siteFilter !== '' ? 1 : 0) +
          (stationFilter !== '' ? 1 : 0) +
          (statusFilter !== '' ? 1 : 0);
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('reservations.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  setSiteFilter('');
                  setStationFilter('');
                  setStatusFilter('');
                  setPage(1);
                }}
                gridClassName="md:grid-cols-2 lg:grid-cols-4"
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
                    <Badge variant={reservationStatusVariant(r.status)}>
                      {getStatusLabel(r.status, t as (key: string) => string)}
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
                    {r.startsAt != null ? (
                      formatDateTime(r.startsAt, r.siteTimezone ?? timezone)
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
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
