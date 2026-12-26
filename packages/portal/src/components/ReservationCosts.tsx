// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CardSection } from '@/components/ui/card-section';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { priceForDisplay, type PriceDisplay, type TaxBasis } from '@evtivity/lib/price-display';
import { ErrorState } from '@/components/ui/content-state';
import { api, getApiErrorCode, type ApiError } from '@/lib/api';
import { formatWindow, reservationFeeLabel, type ReservationFee } from '@/lib/reservation-fee';
import { cn, formatUnitPrice } from '@/lib/utils';

/** `GET /v1/portal/chargers/:stationId/reservation-quote`. */
interface ReservationQuote {
  /** Names these fees; the reservation sends it back. Absent from older servers. */
  termsKey?: string;
  currency: string;
  reservationFee: {
    pricePerMinute: string;
    taxBasis: TaxBasis;
    taxRate: number;
    maxGrossCents: number;
  } | null;
  cancellationFee: (ReservationFee & { windowMinutes: number; dueNow: boolean }) | null;
}

export interface ReservationCostsQuery {
  stationId: string;
  evseId: number | null;
  startsAt: Date | null;
  expiresAt: Date;
}

export interface ReservationQuoteState {
  /** The quote of the chosen window, or of the last one while the new one loads. */
  quote: ReservationQuote | undefined;
  /** True once `quote` is the one of the chosen window: only then is it booked. */
  isCurrent: boolean;
  error: unknown;
  retry: () => void;
  /** Shows the quote a refused reservation came back with. */
  replace: (quote: ReservationQuote) => void;
}

/** The quote of now, when the reservation was refused because the fees changed. */
export function changedQuote(err: unknown): ReservationQuote | null {
  if (getApiErrorCode(err) !== 'RESERVATION_FEES_CHANGED') return null;
  return ((err as ApiError).body as { details: ReservationQuote }).details;
}

/**
 * What a reservation for the chosen window costs, before it is made: the fee per minute,
 * also due when the driver comes, what it costs when nobody comes, and the cancellation
 * fee. The API computes the amounts with the engine that charges them. Null while no
 * window is chosen.
 */
export function useReservationQuote(query: ReservationCostsQuery | null): ReservationQuoteState {
  const params = new URLSearchParams();
  if (query != null) {
    params.set('expiresAt', query.expiresAt.toISOString());
    if (query.startsAt != null) params.set('startsAt', query.startsAt.toISOString());
    if (query.evseId != null) params.set('evseId', String(query.evseId));
  }
  const queryClient = useQueryClient();
  const queryKey = ['reservation-quote', query?.stationId ?? null, params.toString()];
  const { data, isPlaceholderData, error, refetch } = useQuery({
    queryKey,
    queryFn: () =>
      api.get<ReservationQuote>(
        `/v1/portal/chargers/${encodeURIComponent(query?.stationId ?? '')}/reservation-quote?${params.toString()}`,
      ),
    enabled: query != null,
    // The amounts of the last window stay while the next one loads.
    placeholderData: (previous) => previous,
  });
  return {
    quote: data,
    isCurrent: query != null && data != null && !isPlaceholderData,
    error,
    retry: () => void refetch(),
    replace: (quote) => {
      queryClient.setQueryData(queryKey, quote);
    },
  };
}

export function ReservationCosts({
  state,
  priceDisplay,
}: {
  state: ReservationQuoteState;
  priceDisplay: PriceDisplay;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { quote: data, isCurrent, error, retry } = state;

  if (data == null) {
    // Never a booking without its price: the fees that could not be read are named so.
    return error != null ? (
      <ErrorState className="py-2" message={t('reservations.costsUnavailable')} onRetry={retry} />
    ) : null;
  }
  const { reservationFee, cancellationFee, currency } = data;
  return (
    <CardSection
      className={cn('space-y-2', !isCurrent && 'opacity-50')}
      aria-busy={!isCurrent}
      data-testid="reservation-costs"
    >
      <p className="text-sm font-semibold">{t('reservations.costsTitle')}</p>
      {reservationFee == null && cancellationFee == null && (
        <p className="text-sm">{t('reservations.costsNone')}</p>
      )}
      {reservationFee != null && (
        <div data-testid="reservation-cost-fee">
          <p className="text-sm font-medium">
            {t('reservations.costsFee', {
              price: formatUnitPrice(
                priceForDisplay(
                  Number(reservationFee.pricePerMinute),
                  reservationFee.taxRate,
                  priceDisplay,
                  reservationFee.taxBasis,
                ),
                currency,
              ),
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('reservations.costsFeeHint', {
              max: reservationFeeLabel(
                t,
                { grossCents: reservationFee.maxGrossCents, taxRate: reservationFee.taxRate },
                currency,
              ),
            })}
          </p>
        </div>
      )}
      {cancellationFee != null && (
        <div data-testid="reservation-cost-cancel">
          <p className="text-sm font-medium">
            {t('reservations.costsCancel', {
              fee: reservationFeeLabel(t, cancellationFee, currency),
              window: formatWindow(t, cancellationFee.windowMinutes),
            })}
          </p>
          {cancellationFee.dueNow && (
            <p className="text-xs text-muted-foreground">{t('reservations.costsCancelNow')}</p>
          )}
        </div>
      )}
    </CardSection>
  );
}
