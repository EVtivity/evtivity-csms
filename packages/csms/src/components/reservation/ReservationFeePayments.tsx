// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { canRefundPayment } from '@evtivity/lib/payment-refundable';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ErrorState } from '@/components/ui/content-state';
import { TabPanel } from '@/components/ui/tab-panel';
import { useTranslation } from 'react-i18next';
import { SessionPaymentTab, type PaymentRecord } from '@/components/session/SessionPaymentTab';
import type { PaymentAttentionReason } from '@/components/session/SessionPaymentAttention';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { formatCents } from '@/lib/formatting';

/** A cancellation or no-show fee payment record of a reservation. */
export interface FeePaymentRecord extends PaymentRecord {
  chargeType: 'reservation_cancellation' | 'reservation_no_show';
  /** Why an operator has to look at the payment, null when nothing is to do. */
  attentionReason?: PaymentAttentionReason | null;
  /** The amount of a fee only an operator can answer for. */
  settleCents?: number | null;
  settleRequestedAt?: string | null;
}

/** A fee has no hold and no rest to charge: Refund, or the answer to a request nobody can answer. */
const NO_ACTIONS = {
  detail: null,
  captureCents: null,
  releaseCents: null,
  topUpCents: null,
  settleCents: null,
};

const FEE_TITLE_I18N = {
  reservation_cancellation: 'reservations.feePayment.cancellation',
  reservation_no_show: 'reservations.feePayment.noShow',
} as const;

/** Query key of a reservation's fee payments (`payment.settled` refreshes every reservation's). */
export function reservationFeePaymentsKey(reservationId: string): readonly unknown[] {
  return ['reservation-fee-payments', reservationId];
}

/** The fee payments of a reservation, with `payments:read` only. The page and the list share it. */
function useFeePaymentsQuery(reservationId: string): UseQueryResult<FeePaymentRecord[]> {
  const canRead = useHasPermission('payments:read');
  return useQuery({
    queryKey: reservationFeePaymentsKey(reservationId),
    queryFn: () => api.get<FeePaymentRecord[]>(`/v1/reservations/${reservationId}/fee-payments`),
    enabled: canRead && reservationId !== '',
    staleTime: 30_000,
  });
}

/** The fee payments of a reservation, empty without `payments:read`. */
export function useReservationFeePayments(reservationId: string): FeePaymentRecord[] {
  const canRead = useHasPermission('payments:read');
  const { data } = useFeePaymentsQuery(reservationId);
  return canRead ? (data ?? []) : [];
}

export interface ReservationFeePaymentsProps {
  reservationId: string;
  timezone: string;
}

/**
 * The fee payments of a reservation, each with the refund dialog of a session
 * payment. Shown with `payments:read`; Refund needs `payments:write`.
 */
export function ReservationFeePayments({
  reservationId,
  timezone,
}: ReservationFeePaymentsProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const canWrite = useHasPermission('payments:write');
  const queryKey = reservationFeePaymentsKey(reservationId);
  const { isLoadingError, refetch } = useFeePaymentsQuery(reservationId);
  const data = useReservationFeePayments(reservationId);

  if (isLoadingError) {
    return (
      <TabPanel title={t('reservations.feePayments')}>
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      </TabPanel>
    );
  }
  if (data.length === 0) return null;

  return (
    <div className="space-y-6">
      {data.map((payment) => (
        <SessionPaymentTab
          key={payment.id}
          sessionId=""
          payment={{
            ...payment,
            attention:
              payment.attentionReason == null
                ? null
                : {
                    ...NO_ACTIONS,
                    reason: payment.attentionReason,
                    settleCents: payment.settleCents ?? null,
                    settleRequestedAt: payment.settleRequestedAt ?? null,
                  },
          }}
          canRefund={canWrite && canRefundPayment(payment)}
          formatCents={formatCents}
          timezone={timezone}
          title={t(FEE_TITLE_I18N[payment.chargeType])}
          refundPath={`/v1/reservations/${reservationId}/fee-payments/${String(payment.id)}/refund`}
          refundDescription={t('reservations.refundDescription')}
          invalidateKey={queryKey}
          showPreAuth={false}
        />
      ))}
    </div>
  );
}
