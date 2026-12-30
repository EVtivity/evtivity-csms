// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  invoiceExportFilters,
  invoiceFiltersOutsideExport,
  invoiceListApiParams,
  readInvoiceFilters,
} from '../invoice-list-filters';

describe('readInvoiceFilters', () => {
  it('reads every filter the API takes from the URL', () => {
    const filters = readInvoiceFilters(
      new URLSearchParams(
        'paymentState=overdue&recipientType=fleet&paymentMethod=cash&status=issued&kind=invoice' +
          '&issuedFrom=2026-01-01&issuedTo=2026-01-31&dueFrom=2026-02-01&dueTo=2026-02-28' +
          '&periodFrom=2025-12-01&periodTo=2025-12-31',
      ),
    );
    expect(filters).toEqual({
      paymentState: 'overdue',
      recipientType: 'fleet',
      paymentMethod: 'cash',
      status: 'issued',
      kind: 'invoice',
      issuedFrom: '2026-01-01',
      issuedTo: '2026-01-31',
      dueFrom: '2026-02-01',
      dueTo: '2026-02-28',
      periodFrom: '2025-12-01',
      periodTo: '2025-12-31',
    });
  });

  it('drops values the API would refuse, so a broken link lists everything', () => {
    expect(
      readInvoiceFilters(
        new URLSearchParams('paymentState=late&kind=receipt&paymentMethod=mixed&dueTo=2026-2-3'),
      ),
    ).toEqual({});
  });
});

describe('invoiceListApiParams', () => {
  it('sends issue and due days as whole days in the user zone and billing days as days', () => {
    const params = invoiceListApiParams(
      {
        paymentState: 'unpaid',
        issuedFrom: '2026-03-01',
        issuedTo: '2026-03-31',
        dueTo: '2026-04-15',
        periodFrom: '2026-02-01',
      },
      'Europe/Berlin',
    );
    expect(params).toEqual({
      paymentState: 'unpaid',
      issuedFrom: '2026-02-28T23:00:00.000Z',
      issuedTo: '2026-03-31T21:59:59.999Z',
      dueTo: '2026-04-15T21:59:59.999Z',
      periodFrom: '2026-02-01',
    });
  });

  it('sends nothing without filters', () => {
    expect(invoiceListApiParams({}, 'UTC')).toEqual({});
  });
});

describe('invoiceExportFilters', () => {
  it('exports the issue period, status, recipient and payment method', () => {
    expect(
      invoiceExportFilters({
        issuedFrom: '2026-03-01',
        issuedTo: '2026-03-31',
        status: 'issued',
        recipientType: 'driver',
        paymentMethod: 'bank_transfer',
        paymentState: 'overdue',
      }),
    ).toEqual({
      periodBasis: 'issued',
      dateFrom: '2026-03-01',
      dateTo: '2026-03-31',
      status: 'issued',
      recipientType: 'driver',
      paymentMethod: 'bank_transfer',
    });
  });

  it('exports the billing period when only it is set', () => {
    expect(invoiceExportFilters({ periodFrom: '2026-01-01', periodTo: '2026-01-31' })).toEqual({
      periodBasis: 'billing',
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
    });
  });

  it('names the filters on screen the export leaves out', () => {
    expect(
      invoiceFiltersOutsideExport(
        { paymentState: 'paid', issuedFrom: '2026-01-01', periodTo: '2026-01-31' },
        'INV',
      ),
    ).toEqual(['search', 'paymentState', 'periodTo']);
    expect(invoiceFiltersOutsideExport({ periodTo: '2026-01-31', status: 'paid' }, '')).toEqual([]);
  });

  it('keeps the filters of the Dashboard links out of the report, which has none of them', () => {
    const filters = readInvoiceFilters(
      new URLSearchParams('status=finalized&currency=EUR&paymentState=open'),
    );
    expect(filters).toEqual({ status: 'finalized', currency: 'EUR', paymentState: 'open' });
    expect(invoiceExportFilters(filters)).toEqual({ periodBasis: 'issued' });
    expect(invoiceFiltersOutsideExport(filters, '')).toEqual([
      'paymentState',
      'currency',
      'status',
    ]);
  });
});
