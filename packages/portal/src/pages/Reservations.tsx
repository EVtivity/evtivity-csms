// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { driverTone, isOpenReservation } from '@evtivity/lib/record-status';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { Pagination } from '@/components/ui/pagination';
import { api } from '@/lib/api';
import { InfoNote } from '@/components/ui/info-note';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { useReservationCancel } from '@/hooks/use-reservation-cancel';
import { formatDate } from '@/lib/utils';
import type { ReservationFee } from '@/lib/reservation-fee';
import {
  reservationChargeAmount,
  reservationChargeLabel,
  type ReservationCharge,
} from '@/lib/reservation-charges';
import { useDriverTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { useListPage } from '@/hooks/use-list-page';
import { reservationStart } from '@evtivity/lib/reservation-window';

interface Reservation {
  charges?: ReservationCharge[];
  id: string;
  reservationId: number;
  stationOcppId: string;
  /** The times of the reservation count at the site. */
  siteTimezone?: string | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  /** Null when the reservation is not open or has no cancellation fee. */
  cancellationFee: ReservationFee | null;
}

interface ReservationsResponse {
  data: Reservation[];
  total: number;
}

export function Reservations(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useDriverTimezone();
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const { page, setPage, pageSize, pageCount } = useListPage();
  const { data: features } = usePortalFeatures();
  const newTurnedOff = features?.reservationEnabled === false;

  // The server splits Upcoming (scheduled, active) from Past and pages each.
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-reservations', tab, page, pageSize],
    queryFn: () =>
      api.get<ReservationsResponse>(
        `/v1/portal/reservations?period=${tab}&page=${String(page)}&limit=${String(pageSize)}`,
      ),
    placeholderData: keepPreviousData,
  });
  const totalPages = pageCount(data?.total ?? 0);

  // A cancel that empties the last page steps back to the page before it.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const cancel = useReservationCancel(timezone);

  const items = data?.data ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">{t('reservations.title')}</h1>
        {!newTurnedOff && (
          <CreateButton
            label={t('reservations.newReservation')}
            size="sm"
            onClick={() => {
              void navigate('/reservations/new');
            }}
          />
        )}
      </div>
      {newTurnedOff && <InfoNote>{t('reservations.newTurnedOff')}</InfoNote>}

      <SegmentedControl
        aria-label={t('reservations.viewLabel')}
        className="w-full"
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          setPage(1);
        }}
        options={[
          { value: 'upcoming', label: t('reservations.upcoming') },
          { value: 'past', label: t('reservations.past') },
        ]}
      />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {!isLoading && !isError && items.length === 0 && (
        <EmptyState>{t('reservations.noReservations')}</EmptyState>
      )}

      <div className="space-y-2">
        {items.map((reservation) => (
          <LinkCard
            key={reservation.id}
            hover="shadow"
            to={`/reservations/${reservation.id}`}
            actionPlacement="below"
            actionClassName="px-3 pb-3"
            action={
              tab === 'upcoming' &&
              isOpenReservation(reservation.status) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={cancel.isPending}
                  onClick={() => {
                    cancel.ask(reservation.id);
                  }}
                >
                  {t('reservations.cancel')}
                </Button>
              )
            }
          >
            <CardContent className="space-y-2 p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-base font-semibold">
                  {reservation.stationOcppId}
                </p>
                <Badge variant={driverTone('reservation', reservation.status)} className="shrink-0">
                  {t(`reservations.${reservation.status}`)}
                </Badge>
              </div>
              <div className="space-y-0.5">
                <p className="text-sm text-muted-foreground">
                  {t('reservations.startsAt')}:{' '}
                  {formatDate(reservationStart(reservation), reservation.siteTimezone ?? timezone)}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t('reservations.expiresAt')}:{' '}
                  {formatDate(reservation.expiresAt, reservation.siteTimezone ?? timezone)}
                </p>
                {(reservation.charges ?? []).map((charge) => (
                  <p key={charge.id} className="text-sm font-medium">
                    {reservationChargeLabel(charge, t)}: {reservationChargeAmount(charge, t)}
                  </p>
                ))}
              </div>
            </CardContent>
          </LinkCard>
        ))}
      </div>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      {cancel.dialog}
    </div>
  );
}
