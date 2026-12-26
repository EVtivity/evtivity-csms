// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import {
  INVOICE_PAYMENT_STATES,
  RECEIVED_PAYMENT_METHODS,
  RECORDABLE_PAYMENT_METHODS,
  type InvoicePaymentState,
  type ReceivedPaymentMethod,
} from '@evtivity/lib/invoice-payment-state';

export { INVOICE_PAYMENT_STATES, RECEIVED_PAYMENT_METHODS, RECORDABLE_PAYMENT_METHODS };
export type { InvoicePaymentState, ReceivedPaymentMethod };

/** The badge tone of each payment state; the badge always shows the state's name too. */
export const PAYMENT_STATE_VARIANT: Record<
  InvoicePaymentState,
  'warning' | 'info' | 'success' | 'destructive'
> = {
  unpaid: 'warning',
  partially_paid: 'info',
  paid: 'success',
  overdue: 'destructive',
};

export function paymentStateLabel(t: TFunction, state: InvoicePaymentState): string {
  return t(`finance.paymentStates.${state}`);
}

/**
 * The label of a payment method of the ledger, or of `mixed` (an invoice paid by
 * several methods), or of money debited from a prepaid RFID card. An unknown value shows as sent.
 */
export function paymentMethodLabel(t: TFunction, method: string): string {
  if (method === 'prepaid') return t('finance.paymentMethods.prepaid');
  if (method === 'mixed') return t('finance.paymentMethods.mixed');
  if ((RECEIVED_PAYMENT_METHODS as readonly string[]).includes(method)) {
    return t(`finance.paymentMethods.${method as ReceivedPaymentMethod}`);
  }
  return method;
}
