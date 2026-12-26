// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Info } from 'lucide-react';
import type { ReservationCancelCause } from '@evtivity/lib/reservation-cancel-cause';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { PageHeader } from '@/components/PageHeader';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import { CopyableId } from '@/components/copyable-id';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { Badge } from '@/components/ui/badge';
import { ErrorCard } from '@/components/ui/error-card';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { useReservationCancel } from '@/hooks/use-reservation-cancel';
import { DEFAULT_CURRENCY } from '@evtivity/lib/currency';
import { localTimeText } from '@/lib/local-time-text';
import { cn, formatCents, formatDate } from '@/lib/utils';
import { reservationFeeLabel, formatWindow, noShowFeeNote } from '@/lib/reservation-fee';
import type { ReservationFee } from '@/lib/reservation-fee';
import {
  reservationChargeAmount,
  reservationChargeLabel,
  type ReservationCharge,
} from '@/lib/reservation-charges';
import { useDriverTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

interface ReservationDetailData {
  id: string;
  reservationId: number;
  stationOcppId: string;
  /** The times of the reservation count at the site. */
  siteTimezone?: string | null;
  siteName: string | null;
  siteAddress: string | null;
  siteCity: string | null;
  siteState: string | null;
  evseId: number | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  sessionId: string | null;
  /** Null when the reservation is not open or has no cancellation fee. */
  /** Why it was cancelled, null when the driver did it or it was not cancelled. */
  cancelCause?: ReservationCancelCause | null;
  cancellationFee: ReservationFee | null;
  /** Null when the reservation is not open or has no holding fee. */
  noShowFee?: ReservationFee | null;
  /** Absent from an API of the release before. */
  charges?: ReservationCharge[];
  /** The reservation fee inside the cost of the session, null without one. */
  sessionFeeCents?: number | null;
  sessionCurrency?: string | null;
}

function statusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'info' {
  switch (status) {
    case 'scheduled':
      return 'info';
    case 'active':
      return 'default';
    case 'in_use':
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

export function ReservationDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const timezone = useDriverTimezone();

  const { data: reservation, isLoading } = useQuery({
    queryKey: ['portal-reservation', id],
    queryFn: () => api.get<ReservationDetailData>(`/v1/portal/reservations/${id ?? ''}`),
    enabled: id != null,
  });

  const { data: features } = usePortalFeatures();

  const cancel = useReservationCancel(timezone);

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (reservation == null) {
    return <ErrorCard message={t('reservationDetail.notFound')} />;
  }

  const address = [reservation.siteAddress, reservation.siteCity, reservation.siteState]
    .filter(Boolean)
    .join(', ');

  // Every time of the page in one time zone, the one the reservation counts in.
  const pageTimezone = reservation.siteTimezone ?? timezone;
  const charges = reservation.charges ?? [];
  const canCancel = reservation.status === 'active' || reservation.status === 'scheduled';

  const policyWindowMinutes = features?.reservationCancellationWindowMinutes ?? 0;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('reservationDetail.title')}
        subtitle={<CopyableId id={reservation.id} />}
      >
        <Badge variant={statusVariant(reservation.status)}>
          {t(`reservations.${reservation.status}`)}
        </Badge>
      </PageHeader>

      {reservation.status === 'cancelled' && reservation.cancelCause != null && (
        <Alert variant="info" data-testid="reservation-cancel-cause">
          <Info className="h-4 w-4" />
          <AlertDescription>
            {t(`reservations.cancelledBecause.${reservation.cancelCause}`)}
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('reservationDetail.station')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1">
          <p className="text-sm font-medium">{reservation.stationOcppId}</p>
          {reservation.siteName != null && (
            <p className="text-sm text-muted-foreground">{reservation.siteName}</p>
          )}
          {address.length > 0 && <p className="text-xs text-muted-foreground">{address}</p>}
          {reservation.evseId != null && (
            <p className="text-xs text-muted-foreground">
              {t('reservations.connector')}: {reservation.evseId}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('reservationDetail.schedule')}</CardTitle>
        </CardHeader>
        <CardContent>
          <DescriptionList>
            {reservation.startsAt != null && (
              <DescriptionItem label={t('reservations.startsAt')}>
                {formatDate(reservation.startsAt, pageTimezone)}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('reservations.expiresAt')}>
              {formatDate(reservation.expiresAt, pageTimezone)}
            </DescriptionItem>
            <DescriptionItem label={t('reservationDetail.createdAt')}>
              {formatDate(reservation.createdAt, pageTimezone)}
            </DescriptionItem>
          </DescriptionList>
          <p className="mt-3 text-xs text-muted-foreground">{localTimeText(pageTimezone, t)}</p>
        </CardContent>
      </Card>

      {features != null &&
        policyWindowMinutes > 0 &&
        canCancel &&
        reservation.cancellationFee != null && (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t('reservations.cancellationPolicy')}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                {t('reservations.cancellationPolicyText', {
                  fee: reservationFeeLabel(
                    t,
                    reservation.cancellationFee,
                    features.currency ?? DEFAULT_CURRENCY,
                  ),
                  window: formatWindow(t, policyWindowMinutes),
                })}
              </p>
            </CardContent>
          </Card>
        )}

      {features != null && reservation.noShowFee != null && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t('reservations.noShowFeeTitle')}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              {noShowFeeNote(t, reservation.noShowFee, features.currency ?? DEFAULT_CURRENCY)}
            </p>
          </CardContent>
        </Card>
      )}

      {(charges.length > 0 || reservation.sessionFeeCents != null) && (
        <Card data-testid="reservation-charges">
          <CardHeader>
            <CardTitle className="text-sm">{t('reservationCharges.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            <DescriptionList>
              {charges.map((charge) => (
                <DescriptionItem
                  key={charge.id}
                  label={
                    <>
                      {reservationChargeLabel(charge, t)}
                      <span className="block text-xs">
                        {formatDate(charge.chargedAt, pageTimezone)}
                      </span>
                    </>
                  }
                >
                  {reservationChargeAmount(charge, t)}
                </DescriptionItem>
              ))}
              {reservation.sessionFeeCents != null && reservation.sessionCurrency != null && (
                <DescriptionItem label={t('reservationCharges.inSession')}>
                  {formatCents(reservation.sessionFeeCents, reservation.sessionCurrency)}
                </DescriptionItem>
              )}
            </DescriptionList>
          </CardContent>
        </Card>
      )}

      {reservation.sessionId != null && (
        <LinkCard hover="shadow" to={`/sessions/${reservation.sessionId}`}>
          <CardContent className="flex items-center justify-between p-4">
            <div>
              <p className="text-sm font-medium">{t('reservationDetail.viewSession')}</p>
              <p className="text-xs text-muted-foreground">
                {t('reservationDetail.viewSessionHint')}
              </p>
            </div>
            <ChevronRight className="h-5 w-5 text-muted-foreground" />
          </CardContent>
        </LinkCard>
      )}

      {reservation.status === 'active' && (
        <Link
          to={`/start/${encodeURIComponent(reservation.stationOcppId)}${reservation.evseId != null ? `?evse=${String(reservation.evseId)}` : ''}`}
          className={cn(buttonVariants({ size: 'lg' }), 'w-full')}
        >
          {t('stationDetail.startCharging')}
        </Link>
      )}

      {canCancel && (
        <Button
          variant="destructive"
          className="w-full"
          size="lg"
          disabled={cancel.isPending}
          onClick={() => {
            cancel.ask(reservation.id);
          }}
        >
          {t('reservations.cancel')}
        </Button>
      )}

      {cancel.dialog}
    </div>
  );
}
