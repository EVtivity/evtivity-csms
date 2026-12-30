// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { paymentFailure } from '@evtivity/lib/payment-failure';

/**
 * Why a payment failed, in the language of the page. Only a reason EVtivity does not know stays
 * in the words of the payment provider.
 */
export function paymentFailureText(stored: string, t: TFunction): string {
  const { kind, words } = paymentFailure(stored);
  return kind === 'other' ? (words ?? stored) : t(`sessions.paymentFailure.${kind}`);
}
