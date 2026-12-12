// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { paymentStatusLabel, paymentStatusTone } from '../payment-list-labels';

const t = ((key: string) => key) as unknown as TFunction;

describe('payment list labels', () => {
  it('names each status in the words of its source', () => {
    expect(paymentStatusLabel(t, 'ledger', 'refunded')).toBe(
      'finance.payments.ledgerStatuses.refunded',
    );
    expect(paymentStatusLabel(t, 'provider', 'refunded')).toBe('payments.statuses.refunded');
    expect(paymentStatusLabel(t, 'refund', 'pending')).toBe(
      'finance.payments.refundStatuses.pending',
    );
    expect(paymentStatusLabel(t, undefined, 'pending')).toBe(
      'finance.payments.statusOptions.pending',
    );
  });

  it('gives each status a tone and an unknown one outline', () => {
    expect(paymentStatusTone('unallocated')).toBe('warning');
    expect(paymentStatusTone('failed')).toBe('destructive');
    expect(paymentStatusTone('allocated')).toBe('success');
    expect(paymentStatusTone('something')).toBe('outline');
  });
});
