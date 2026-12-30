// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { stateText } from '@/lib/state-text';
import { EntityLink } from '@/components/entity-link';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/timezone';
import { formatCents } from '@/lib/formatting';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListPage } from '@/hooks/use-list-page';
import { driverReservationsKey } from '@/lib/list-query-keys';
import { ReservationsOffNote } from '@/components/reservation/ReservationsOffNote';
import { reservationStart } from '@evtivity/lib/reservation-window';

/** The sort keys of `GET /v1/drivers/:id/reservations` (`driverReservationListSort` in the API). */
export const DRIVER_RESERVATION_SORT_KEYS = [
  'reservationId',
  'station',
  'status',
  'startsAt',
  'expiresAt',
  'cancellationFee',
] as const;

type DriverReservationSortKey = (typeof DRIVER_RESERVATION_SORT_KEYS)[number];

interface DriverReservation {
  id: string;
  reservationId: number;
  stationId: string;
  stationOcppId: string;
  siteName: string | null;
  /** IANA time zone of the site. */
  siteTimezone?: string | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  cancelledBy: string | null;
  cancelReason: string | null;
  cancelNote: string | null;
  cancellationFeeCents: number;
  /** The currency of its payment record; null without one. */
  cancellationFeeCurrency?: string | null;
}

interface Props {
  driverId: string;
  timezone: string;
}

export function DriverReservationsTab({ driverId, timezone }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const listSort = useListSort(DRIVER_RESERVATION_SORT_KEYS, {
    status: stateTexts(t, ['scheduled', 'active', 'in_use', 'used', 'cancelled', 'expired']),
  });
  // A new sort starts again at page 1.
  const sort: ListSort<DriverReservationSortKey> = {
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
  });

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...driverReservationsKey(driverId), page, limit, listSort.params],
    queryFn: () =>
      api.get<{ data: DriverReservation[]; total: number }>(
        `/v1/drivers/${driverId}/reservations?${query.toString()}`,
      ),
    enabled: driverId !== '',
  });

  const totalPages = pageCount(data?.total ?? 0);
  const reservations = data?.data ?? [];

  function formatCancelReason(r: DriverReservation): string {
    if (r.cancelledBy == null) return '-';
    // i18next type config requires literal keys; build dynamic keys here.
    const actor: string = t(`reservations.cancelledByActor.${r.cancelledBy}` as never);
    const reason: string =
      r.cancelReason != null ? t(`reservations.cancelReason.${r.cancelReason}` as never) : '';
    const note = r.cancelNote != null && r.cancelNote.trim() !== '' ? ` (${r.cancelNote})` : '';
    return reason !== '' ? `${actor} - ${reason}${note}` : `${actor}${note}`;
  }

  // For a fee without a payment record: the company currency of now (same
  // query as ReservationDetailsTab).
  const policyQuery = useQuery({
    queryKey: ['reservation-cancellation-policy'],
    queryFn: () =>
      api.get<{
        reservationCancellationFeeCents: number;
        reservationCancellationWindowMinutes: number;
        currency: string;
      }>('/v1/portal/features'),
    staleTime: 5 * 60_000,
  });

  function formatFee(r: DriverReservation): string {
    const currency = r.cancellationFeeCurrency ?? policyQuery.data?.currency;
    return r.cancellationFeeCents > 0 && currency != null
      ? formatCents(r.cancellationFeeCents, currency)
      : '-';
  }

  return (
    <TabPanel
      title={t('reservations.title')}
      isLoading={isLoading}
      isError={isError}
      onRetry={() => {
        void refetch();
      }}
      isEmpty={reservations.length === 0}
      emptyMessage={t('reservations.noReservations')}
    >
      <ReservationsOffNote className="mb-3" />
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableTableHead sortKey="reservationId" sort={sort}>
                {t('reservations.reservationId')}
              </SortableTableHead>
              <SortableTableHead sortKey="station" sort={sort}>
                {t('reservations.station')}
              </SortableTableHead>
              <SortableTableHead sortKey="status" sort={sort}>
                {t('common.status')}
              </SortableTableHead>
              <SortableTableHead sortKey="startsAt" sort={sort}>
                {t('reservations.startsAt')}
              </SortableTableHead>
              <SortableTableHead sortKey="expiresAt" sort={sort}>
                {t('reservations.expiresAt')}
              </SortableTableHead>
              <TableHead>{t('reservations.cancelReasonColumn')}</TableHead>
              <SortableTableHead sortKey="cancellationFee" sort={sort} className="text-right">
                {t('reservations.cancellationFee')}
              </SortableTableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reservations.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">
                  <EntityLink to={`/reservations/${r.id}`} className="text-link hover:underline">
                    #{String(r.reservationId)}
                  </EntityLink>
                </TableCell>
                <TableCell className="text-xs">
                  {r.stationOcppId}
                  {r.siteName != null && (
                    <span className="text-muted-foreground"> - {r.siteName}</span>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={operatorTone('reservation', r.status)}>
                    {stateText(t, r.status)}
                  </Badge>
                </TableCell>
                <TableCell className="text-xs">
                  {formatDateTime(reservationStart(r), r.siteTimezone ?? timezone)}
                </TableCell>
                <TableCell className="text-xs">
                  {formatDateTime(r.expiresAt, r.siteTimezone ?? timezone)}
                </TableCell>
                <TableCell className="text-xs">{formatCancelReason(r)}</TableCell>
                <TableCell className="text-xs text-right">{formatFee(r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </TabPanel>
  );
}
