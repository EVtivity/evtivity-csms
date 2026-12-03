// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { DEFAULT_CURRENCY } from '@evtivity/lib/currency';
import { getErrorMessage } from '@/lib/error-message';
import { formatDate } from '@/lib/utils';
import { cancellationFeeApplies, cancellationFeeWarning } from '@/lib/reservation-fee';
import type { ReservationFee } from '@/lib/reservation-fee';
import { useDriverTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';

interface Reservation {
  id: string;
  reservationId: number;
  stationOcppId: string;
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

const RESERVATIONS_PAGE_SIZE = 10;

function statusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'info' {
  switch (status) {
    case 'scheduled':
      return 'info';
    case 'active':
      return 'default';
    case 'used':
      return 'secondary';
    case 'cancelled':
      return 'destructive';
    case 'expired':
      return 'outline';
    default:
      return 'outline';
  }
}

export function Reservations(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useDriverTimezone();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Holds the reservation pending cancel confirmation; null means dialog
  // closed. Storing the whole reservation rather than just id so the dialog
  // can render the station/time in the body without a re-lookup.
  const [pendingCancel, setPendingCancel] = useState<Reservation | null>(null);
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const [page, setPage] = useState(1);

  // The server splits Upcoming (scheduled, active) from Past and pages each.
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['portal-reservations', tab, page],
    queryFn: () =>
      api.get<ReservationsResponse>(
        `/v1/portal/reservations?period=${tab}&page=${String(page)}&limit=${String(RESERVATIONS_PAGE_SIZE)}`,
      ),
    placeholderData: keepPreviousData,
  });
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / RESERVATIONS_PAGE_SIZE));

  // A cancel that empties the last page steps back to the page before it.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  // Cancellation policy lives on /v1/portal/features so the cancel dialog can
  // warn the holder about a potential fee before they confirm.
  const { data: features } = usePortalFeatures();

  // The fee amount comes with each reservation (gross, on the terms
  // snapshotted when it was made); the window comes from the features.
  function feeWillApply(reservation: Reservation): boolean {
    return (
      features != null &&
      cancellationFeeApplies(reservation, features.reservationCancellationWindowMinutes ?? 0)
    );
  }

  const cancelMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/portal/reservations/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['portal-reservations'] });
      setPendingCancel(null);
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'reservations.cancelFailed'),
      });
      setPendingCancel(null);
    },
  });

  const items = data?.data ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">{t('reservations.title')}</h1>
        <CreateButton
          label={t('reservations.newReservation')}
          size="sm"
          onClick={() => {
            void navigate('/reservations/new');
          }}
        />
      </div>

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
          <Card
            key={reservation.id}
            className="cursor-pointer hover:shadow-md transition-shadow"
            onClick={() => {
              void navigate(`/reservations/${reservation.id}`);
            }}
          >
            <CardContent className="space-y-2 p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-base font-semibold">
                  {reservation.stationOcppId}
                </p>
                <Badge variant={statusVariant(reservation.status)} className="shrink-0">
                  {t(`reservations.${reservation.status}`)}
                </Badge>
              </div>
              <div className="space-y-0.5">
                {reservation.startsAt != null && (
                  <p className="text-sm text-muted-foreground">
                    {t('reservations.startsAt')}: {formatDate(reservation.startsAt, timezone)}
                  </p>
                )}
                <p className="text-sm text-muted-foreground">
                  {t('reservations.expiresAt')}: {formatDate(reservation.expiresAt, timezone)}
                </p>
              </div>
              {tab === 'upcoming' &&
                (reservation.status === 'active' || reservation.status === 'scheduled') && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-1"
                    disabled={cancelMutation.isPending}
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingCancel(reservation);
                    }}
                  >
                    {t('reservations.cancel')}
                  </Button>
                )}
            </CardContent>
          </Card>
        ))}
      </div>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      <ConfirmDialog
        open={pendingCancel != null}
        onOpenChange={(open) => {
          if (!open) setPendingCancel(null);
        }}
        title={t('reservations.confirmCancelTitle')}
        description={
          pendingCancel != null
            ? [
                pendingCancel.status === 'scheduled' && pendingCancel.startsAt != null
                  ? t('reservations.confirmCancelScheduledDescription', {
                      station: pendingCancel.stationOcppId,
                      startsTime: formatDate(pendingCancel.startsAt, timezone),
                      expiresTime: formatDate(pendingCancel.expiresAt, timezone),
                    })
                  : t('reservations.confirmCancelDescription', {
                      station: pendingCancel.stationOcppId,
                      time: formatDate(pendingCancel.expiresAt, timezone),
                    }),
                feeWillApply(pendingCancel) &&
                features != null &&
                pendingCancel.cancellationFee != null
                  ? cancellationFeeWarning(
                      t,
                      pendingCancel.cancellationFee,
                      features.currency ?? DEFAULT_CURRENCY,
                    )
                  : '',
              ]
                .filter(Boolean)
                .join(' ')
            : ''
        }
        confirmLabel={t('reservations.cancel')}
        cancelLabel={t('common.keep')}
        variant="destructive"
        isPending={cancelMutation.isPending}
        onConfirm={() => {
          if (pendingCancel != null) {
            cancelMutation.mutate(pendingCancel.id);
          }
          // Returning false keeps the dialog open until onSuccess closes it
          // -- prevents a flash where the dialog closes before the button's
          // pending spinner is visible.
          return false;
        }}
      />
    </div>
  );
}
