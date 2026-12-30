// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cn } from '@/lib/utils';
import { reservationStatusLabel } from '@/lib/reservation-status-label';
import { operatorTone } from '@evtivity/lib/record-status';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { sessionLabel } from '@/lib/session-label';
import { formatDateTime } from '@/lib/timezone';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useListSort } from '@/hooks/use-list-sort';
import { reservationStatusTexts } from '@/lib/reservation-status-label';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useState } from 'react';
import { ListFilterBar } from '@/components/FilterBar';
import { reservationStart } from '@evtivity/lib/reservation-window';

/** The sort keys of `GET /v1/reservations` (`reservationListSort` in the API). */
export const RESERVATION_SORT_KEYS = [
  'reservationId',
  'station',
  'driver',
  'status',
  'startsAt',
  'expiresAt',
  'createdAt',
] as const;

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

interface ReservationsTableProps {
  siteId?: string | undefined;
  stationId?: string | undefined;
  timezone: string;
  hideStationName?: boolean | undefined;
}

export function ReservationsTable({
  siteId,
  stationId,
  timezone,
  hideStationName,
}: ReservationsTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const [statusFilter, setStatusFilter] = useState('');
  const sort = useListSort(RESERVATION_SORT_KEYS, { status: reservationStatusTexts(t) });

  const extraParams: Record<string, string> = { ...sort.params };
  if (siteId != null) extraParams.siteId = siteId;
  if (stationId != null) extraParams.stationId = stationId;
  if (statusFilter !== '') extraParams.status = statusFilter;

  const {
    data: reservations,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
  } = usePaginatedQuery<Reservation>('reservations', '/v1/reservations', extraParams);

  const colSpan = hideStationName === true ? 7 : 8;

  return (
    <TabPanel
      body="flush"
      filterBar={
        <ListFilterBar
          layout="inline"
          filters={
            <Select
              aria-label={t('common.filterByStatus')}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="sm:w-44"
            >
              <option value="">{t('reservations.allStatuses')}</option>
              <option value="scheduled">{t('reservations.scheduled')}</option>
              <option value="active">{t('reservations.active')}</option>
              <option value="in_use">{t('reservations.in_use')}</option>
              <option value="used">{t('reservations.used')}</option>
              <option value="cancelled">{t('reservations.cancelled')}</option>
              <option value="expired">{t('reservations.expired')}</option>
            </Select>
          }
          activeCount={statusFilter ? 1 : 0}
        />
      }
    >
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableTableHead sortKey="reservationId" sort={sort}>
                {t('reservations.reservationId')}
              </SortableTableHead>
              {hideStationName !== true && (
                <SortableTableHead sortKey="station" sort={sort}>
                  {t('reservations.stationName')}
                </SortableTableHead>
              )}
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
              <TableStateRow colSpan={colSpan}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && !isLoading && (
              <TableStateRow colSpan={colSpan}>
                <ErrorState onRetry={refetch} />
              </TableStateRow>
            )}
            {reservations?.map((r) => (
              <TableRow
                key={r.id}
                className={canOpen(`/reservations/${r.id}`) ? 'cursor-pointer' : undefined}
                data-testid={`reservation-row-${r.id}`}
                onClick={
                  canOpen(`/reservations/${r.id}`)
                    ? () => {
                        void navigate(`/reservations/${r.id}`);
                      }
                    : undefined
                }
              >
                <TableCell
                  className={cn(
                    'whitespace-nowrap font-medium',
                    canOpen(`/reservations/${r.id}`) && 'text-link',
                  )}
                >
                  #{r.reservationId}
                </TableCell>
                {hideStationName !== true && (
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
                )}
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
            {!isLoading && !isError && reservations?.length === 0 && (
              <TableStateRow colSpan={colSpan}>
                <EmptyState>{t('reservations.noReservations')}</EmptyState>
              </TableStateRow>
            )}
          </TableBody>
        </Table>
      </div>
      <div className="border-t p-3">
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </div>
    </TabPanel>
  );
}
