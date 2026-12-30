// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  LEDGER_PAYMENT_STATUSES,
  REFUND_STATUSES,
  paymentListApiParams,
  readPaymentFilters,
  statusesForSource,
} from '../payment-list-filters';

describe('payment list filters', () => {
  it('reads every valid filter from the URL', () => {
    const filters = readPaymentFilters(
      new URLSearchParams(
        'source=ledger&method=cash&status=unallocated&from=2026-01-01&to=2026-01-31&unassigned=true&needsAttention=true',
      ),
    );
    expect(filters).toEqual({
      source: 'ledger',
      method: 'cash',
      status: 'unallocated',
      from: '2026-01-01',
      to: '2026-01-31',
      unassigned: true,
      needsAttention: true,
    });
  });

  it('reads a value the API would refuse as unset', () => {
    expect(
      readPaymentFilters(
        new URLSearchParams(
          'source=bank&method=mixed&status=late&from=2026-13-01&to=x&unassigned=yes',
        ),
      ),
    ).toEqual({});
  });

  it('drops a status the chosen source does not have', () => {
    expect(readPaymentFilters(new URLSearchParams('source=refund&status=captured'))).toEqual({
      source: 'refund',
    });
    expect(readPaymentFilters(new URLSearchParams('status=captured'))).toEqual({
      status: 'captured',
    });
  });

  it('takes a currency and every received payment that is not reversed', () => {
    const filters = readPaymentFilters(
      new URLSearchParams('source=ledger&status=not_reversed&currency=EUR'),
    );
    expect(filters).toEqual({ source: 'ledger', status: 'not_reversed', currency: 'EUR' });
    expect(paymentListApiParams(filters, 'UTC')).toMatchObject({
      status: 'not_reversed',
      currency: 'EUR',
    });
    expect(readPaymentFilters(new URLSearchParams('currency=eur1'))).toEqual({});
  });

  it('offers the statuses of the source, or every status once', () => {
    expect(statusesForSource('ledger')).toEqual(['not_reversed', ...LEDGER_PAYMENT_STATUSES]);
    expect(statusesForSource('refund')).toEqual(REFUND_STATUSES);
    const all = statusesForSource(undefined);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain('pre_authorized');
    expect(all).toContain('succeeded');
  });

  it('sends whole days in the user zone, both ends included', () => {
    const params = paymentListApiParams(
      {
        source: 'provider',
        method: 'provider',
        status: 'captured',
        from: '2026-03-01',
        to: '2026-03-31',
        unassigned: true,
        needsAttention: true,
      },
      'America/New_York',
    );
    expect(params).toEqual({
      source: 'provider',
      method: 'provider',
      status: 'captured',
      from: '2026-03-01T05:00:00.000Z',
      to: '2026-04-01T03:59:59.999Z',
      unassigned: 'true',
      needsAttention: 'true',
      hideInvoiceAssignments: 'true',
    });
  });

  it('hides the assignments of credit card payments to invoices unless asked for', () => {
    expect(paymentListApiParams({}, 'UTC')).toEqual({ hideInvoiceAssignments: 'true' });
    const shown = readPaymentFilters(new URLSearchParams('assignments=true'));
    expect(paymentListApiParams(shown, 'UTC')).toEqual({});
  });
});
