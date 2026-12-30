// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { cancellationFeeWarning, type ReservationFee } from '@/lib/reservation-fee';
import { formatDate } from '@/lib/utils';

/** What a cancel costs now, decided by the server; grossCents 0 is free. */
type CancelPrice = ReservationFee & { currency: string };

interface Cancellable {
  id: string;
  status: string;
  stationOcppId: string;
  startsAt: string | null;
  expiresAt: string;
  siteTimezone?: string | null;
  /** Absent when the server could not work it out. */
  cancellationFeeNow?: CancelPrice | null;
}

interface Question {
  reservation: Cancellable;
  price: CancelPrice;
  /** The price is another one than the driver was asked with before. */
  changed: boolean;
}

function changedPrice(err: unknown): CancelPrice | null {
  if (getApiErrorCode(err) !== 'RESERVATION_CANCEL_FEE_CHANGED') return null;
  return ((err as ApiError).body as { details: CancelPrice }).details;
}

/**
 * Cancels a reservation, for the list and the detail page. The server says what the cancel
 * costs, asked when the driver clicks and never taken from a setting the page holds. The
 * driver agrees to that amount, and the server charges no other one: when it changed in
 * between, the dialog asks again with the new amount.
 */
export function useReservationCancel(timezone: string | undefined): {
  ask: (id: string) => void;
  isPending: boolean;
  dialog: React.JSX.Element;
} {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState<Question | null>(null);

  const refresh = (id: string): void => {
    void queryClient.invalidateQueries({ queryKey: ['portal-reservation', id] });
    void queryClient.invalidateQueries({ queryKey: ['portal-reservations'] });
  };
  const fail = (title: string): void => {
    toast({ variant: 'destructive', title });
  };

  const readMutation = useMutation({
    mutationFn: (id: string) => api.get<Cancellable>(`/v1/portal/reservations/${id}`),
    onSuccess: (reservation) => {
      if (reservation.cancellationFeeNow != null) {
        setQuestion({ reservation, price: reservation.cancellationFeeNow, changed: false });
        return;
      }
      // Null: it is over meanwhile. Absent: never asked without its price.
      refresh(reservation.id);
      fail(
        t(
          reservation.cancellationFeeNow === null
            ? 'errors.RESERVATION_NOT_ACTIVE'
            : 'reservations.costsUnavailable',
        ),
      );
    },
    onError: (err: unknown) => {
      fail(getErrorMessage(err, t, 'reservations.costsUnavailable'));
    },
  });

  const cancelMutation = useMutation({
    mutationFn: ({ reservation, price }: Question) =>
      api.delete<{
        feeChargeFailed?: boolean;
        feeUnconfirmed?: boolean;
        alreadyCancelled?: boolean;
      }>(
        `/v1/portal/reservations/${reservation.id}?agreedFeeCents=${String(price.grossCents)}&agreedCurrency=${price.currency}`,
      ),
    onSuccess: (reply, { reservation }) => {
      refresh(reservation.id);
      setQuestion(null);
      // The driver agreed to a fee: he is told when it was not taken.
      if (reply.alreadyCancelled === true) {
        toast({ title: t('reservations.alreadyCancelled') });
      } else if (reply.feeUnconfirmed === true) {
        toast({ variant: 'warning', title: t('reservations.cancelledFeeUnconfirmed') });
      } else if (reply.feeChargeFailed === true) {
        toast({ variant: 'warning', title: t('reservations.cancelledFeeNotTaken') });
      }
    },
    onError: (err: unknown, asked) => {
      const price = changedPrice(err);
      if (price != null) {
        setQuestion({ ...asked, price, changed: true });
        return;
      }
      refresh(asked.reservation.id);
      setQuestion(null);
      fail(getErrorMessage(err, t, 'reservations.cancelFailed'));
    },
  });

  const describe = ({ reservation: r, price, changed }: Question): string => {
    const zone = r.siteTimezone ?? timezone;
    const what =
      r.status === 'scheduled' && r.startsAt != null
        ? t('reservations.confirmCancelScheduledDescription', {
            station: r.stationOcppId,
            startsTime: formatDate(r.startsAt, zone),
            expiresTime: formatDate(r.expiresAt, zone),
          })
        : t('reservations.confirmCancelDescription', {
            station: r.stationOcppId,
            time: formatDate(r.expiresAt, zone),
          });
    const costs =
      price.grossCents > 0
        ? cancellationFeeWarning(t, price, price.currency)
        : t('reservations.cancelFree');
    return [what, ...(changed ? [t('reservations.cancelFeeChanged')] : []), costs].join(' ');
  };

  return {
    ask: (id) => {
      readMutation.mutate(id);
    },
    isPending: readMutation.isPending || cancelMutation.isPending,
    dialog: (
      <ConfirmDialog
        open={question != null}
        onOpenChange={(open) => {
          if (!open) setQuestion(null);
        }}
        title={t('reservations.confirmCancelTitle')}
        description={question != null ? describe(question) : ''}
        confirmLabel={t('reservations.cancel')}
        cancelLabel={t('reservations.keep')}
        variant="destructive"
        isPending={cancelMutation.isPending}
        onConfirm={() => {
          if (question != null) cancelMutation.mutate(question);
          // The dialog closes when the cancel is done, or asks again.
          return false;
        }}
      />
    ),
  };
}
