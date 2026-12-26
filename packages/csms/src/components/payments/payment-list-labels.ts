// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { BadgeProps } from '@/components/ui/badge';
import type { PaymentSource } from '@/lib/payment-list-filters';

type Tone = NonNullable<BadgeProps['variant']>;

/** The badge tone of each status; the badge always shows the status name too. */
const STATUS_TONE: Record<string, Tone> = {
  held: 'info',
  unallocated: 'warning',
  partially_allocated: 'info',
  allocated: 'success',
  refunded: 'secondary',
  reversed: 'secondary',
  pending: 'warning',
  pre_authorized: 'info',
  captured: 'success',
  partially_refunded: 'info',
  failed: 'destructive',
  cancelled: 'secondary',
  succeeded: 'success',
};

export function paymentStatusTone(status: string): Tone {
  return STATUS_TONE[status] ?? 'outline';
}

/** The label of a row status in the words of its source. An unknown value shows as sent. */
export function paymentStatusLabel(
  t: TFunction,
  source: PaymentSource | undefined,
  status: string,
): string {
  const key =
    source === 'ledger'
      ? `finance.payments.ledgerStatuses.${status}`
      : source === 'refund'
        ? `finance.payments.refundStatuses.${status}`
        : source === 'provider' || source === 'prepaid'
          ? `payments.statuses.${status}`
          : `finance.payments.statusOptions.${status}`;
  return t(key as never, { defaultValue: status });
}

/** The label of a source as a filter option (Recorded, Credit Card Payments, Refunds). */
export function paymentSourceLabel(t: TFunction, source: PaymentSource): string {
  return t(`finance.payments.sources.${source}`);
}

/**
 * The short label of a row's source in the list. The ledger row of a credit card payment is
 * the assignment of that payment to an invoice, not another payment.
 */
export function paymentSourceBadge(t: TFunction, source: PaymentSource, method?: string): string {
  if (source === 'ledger' && method === 'provider') return t('finance.payments.assignedToInvoice');
  return t(`finance.payments.sourceBadges.${source}`);
}
