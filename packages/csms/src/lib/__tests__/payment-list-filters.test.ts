// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
        'source=ledger&method=cash&status=unallocated&from=2026-01-01&to=2026-01-31&unassigned=true',
      ),
    );
    expect(filters).toEqual({
      source: 'ledger',
      method: 'cash',
      status: 'unallocated',
      from: '2026-01-01',
      to: '2026-01-31',
      unassigned: true,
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

  it('offers the statuses of the source, or every status once', () => {
    expect(statusesForSource('ledger')).toEqual(LEDGER_PAYMENT_STATUSES);
    expect(statusesForSource('refund')).toEqual(REFUND_STATUSES);
    const all = statusesForSource(undefined);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain('pre_authorized');
    expect(all).toContain('succeeded');
  });

  it('sends whole days as instants of the browser time, both ends included', () => {
    const params = paymentListApiParams({
      source: 'provider',
      method: 'provider',
      status: 'captured',
      from: '2026-03-01',
      to: '2026-03-31',
      unassigned: true,
    });
    expect(params).toEqual({
      source: 'provider',
      method: 'provider',
      status: 'captured',
      from: new Date('2026-03-01T00:00:00').toISOString(),
      to: new Date('2026-03-31T23:59:59.999').toISOString(),
      unassigned: 'true',
    });
    expect(paymentListApiParams({})).toEqual({});
  });
});
