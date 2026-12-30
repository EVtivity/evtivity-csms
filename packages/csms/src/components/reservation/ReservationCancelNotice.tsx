// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { formatDateTime } from '@/lib/timezone';

/** The answer of `DELETE /v1/reservations/:id`. */
export interface ReservationCancelResult {
  cancellationFeeChargedCents: number;
  /** The fee was not taken. */
  feeChargeFailed?: boolean;
  /** Nobody knows yet whether the fee was taken; counts before `feeChargeFailed`. */
  feeUnconfirmed?: boolean;
  /** Somebody else cancelled first: this cancel did nothing. */
  alreadyCancelled?: boolean;
  /** `station_cancel_failed`: the station refused or did not answer. */
  warning?: string;
}

/**
 * What a cancel left open, with what to do next: a fee that was not taken, and a station that
 * may still hold the connector. Nothing when the cancel did all that was asked.
 */
export function ReservationCancelNotice({
  result,
  feeAsked,
  reservation,
  timezone,
}: {
  result: ReservationCancelResult;
  feeAsked: boolean;
  reservation: { reservationId: number; stationOcppId: string; expiresAt: string };
  timezone: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const lines: string[] = [];
  if (result.alreadyCancelled === true) {
    lines.push(t('reservations.cancelResult.alreadyCancelled'));
  } else if (feeAsked && result.cancellationFeeChargedCents === 0) {
    lines.push(
      result.feeUnconfirmed === true
        ? t('reservations.cancelResult.feeUnconfirmed')
        : result.feeChargeFailed === true
          ? t('reservations.cancelResult.feeFailed')
          : t('reservations.cancelResult.feeNone'),
    );
  }
  if (result.warning === 'station_cancel_failed') {
    lines.push(
      t('reservations.cancelResult.stationFailed', {
        station: reservation.stationOcppId,
        time: formatDateTime(reservation.expiresAt, timezone),
        id: reservation.reservationId,
      }),
    );
  }
  if (lines.length === 0) return null;
  return (
    <Alert variant="warning" className="mb-4 items-start" data-testid="reservation-cancel-notice">
      <AlertTriangle className="mt-0.5 h-4 w-4" aria-hidden="true" />
      <div className="flex-1 space-y-2">
        <AlertTitle className="leading-snug">{t('reservations.cancelResult.title')}</AlertTitle>
        {lines.map((line) => (
          <AlertDescription key={line}>{line}</AlertDescription>
        ))}
      </div>
    </Alert>
  );
}
