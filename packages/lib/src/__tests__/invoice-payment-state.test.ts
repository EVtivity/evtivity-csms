// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  RECEIVED_PAYMENT_METHODS,
  RECORDABLE_PAYMENT_METHODS,
  invoicePaymentState,
} from '../invoice-payment-state.js';
import type { InvoicePaymentStateInput } from '../invoice-payment-state.js';

const NOW = new Date('2026-12-12T12:00:00Z');
const FUTURE = '2026-12-20T00:00:00Z';
const PAST = '2026-12-01T00:00:00Z';

function input(overrides: Partial<InvoicePaymentStateInput>): InvoicePaymentStateInput {
  return {
    status: 'issued',
    kind: 'invoice',
    totalCents: 10000,
    amountPaidCents: 0,
    dueAt: FUTURE,
    ...overrides,
  };
}

describe('invoicePaymentState', () => {
  it.each([
    ['issued, nothing paid', input({}), 'unpaid', 10000],
    ['issued, part paid', input({ amountPaidCents: 2500 }), 'partially_paid', 7500],
    ['issued, part paid, past due', input({ amountPaidCents: 2500, dueAt: PAST }), 'overdue', 7500],
    ['issued, nothing paid, past due', input({ dueAt: PAST }), 'overdue', 10000],
    ['issued, no due date', input({ dueAt: null }), 'unpaid', 10000],
    ['issued, zero total', input({ totalCents: 0, dueAt: PAST }), 'paid', 0],
    ['paid with its ledger sum', input({ status: 'paid', amountPaidCents: 10000 }), 'paid', 0],
    ['paid by an older pod, no ledger row', input({ status: 'paid', dueAt: PAST }), 'paid', 0],
    ['draft', input({ status: 'draft' }), null, 0],
    ['void', input({ status: 'void' }), null, 0],
    ['credited', input({ status: 'credited', amountPaidCents: 0, dueAt: PAST }), null, 0],
    ['credit note', input({ kind: 'credit_note', totalCents: -10000, dueAt: null }), null, 0],
  ] as const)('%s', (_label, invoice, state, outstanding) => {
    expect(invoicePaymentState(invoice, NOW)).toEqual({ state, outstandingCents: outstanding });
  });

  it('reads the due date as a Date or a string, and is not overdue at the due instant', () => {
    const dueAt = new Date(NOW.getTime());
    expect(invoicePaymentState(input({ dueAt }), NOW).state).toBe('unpaid');
    expect(invoicePaymentState(input({ dueAt: dueAt.toISOString() }), NOW).state).toBe('unpaid');
    expect(invoicePaymentState(input({ dueAt: new Date(NOW.getTime() - 1) }), NOW).state).toBe(
      'overdue',
    );
  });

  it('never shows a negative outstanding amount', () => {
    expect(invoicePaymentState(input({ amountPaidCents: 12000 }), NOW).outstandingCents).toBe(0);
  });
});

describe('payment methods', () => {
  it('lists the six methods, and people may record every one but provider', () => {
    expect(RECEIVED_PAYMENT_METHODS).toEqual([
      'bank_transfer',
      'cash',
      'direct_debit',
      'card_external',
      'provider',
      'other',
    ]);
    expect(RECORDABLE_PAYMENT_METHODS).toEqual([
      'bank_transfer',
      'cash',
      'direct_debit',
      'card_external',
      'other',
    ]);
  });
});
