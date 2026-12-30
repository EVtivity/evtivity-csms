// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  financeLinks,
  overdueDays,
  periodChange,
  periodLength,
  previousPeriod,
} from '../finance-dashboard';
import { readInvoiceFilters } from '../invoice-list-filters';
import { readPaymentFilters } from '../payment-list-filters';

describe('previousPeriod', () => {
  it('takes the same number of days right before the period', () => {
    expect(periodLength('2026-11-01', '2026-11-30')).toBe(30);
    expect(previousPeriod('2026-11-01', '2026-11-30')).toEqual({
      from: '2026-10-02',
      to: '2026-10-31',
    });
  });

  it('handles one day, a leap February and a year boundary', () => {
    expect(previousPeriod('2026-12-12', '2026-12-12')).toEqual({
      from: '2026-12-11',
      to: '2026-12-11',
    });
    expect(previousPeriod('2028-03-01', '2028-03-07')).toEqual({
      from: '2028-02-23',
      to: '2028-02-29',
    });
    expect(previousPeriod('2026-01-01', '2026-01-31')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
});

describe('periodChange', () => {
  it('is the percent change to one decimal', () => {
    expect(periodChange(12000, 10000)).toBe(20);
    expect(periodChange(7500, 10000)).toBe(-25);
    expect(periodChange(10001, 3000)).toBe(233.4);
    expect(periodChange(5000, 5000)).toBe(0);
  });

  it('measures against the size of a negative previous figure', () => {
    // Credit notes above invoices: -100 to 100 is a rise of 200 %.
    expect(periodChange(100, -100)).toBe(200);
  });

  it('has no percent when the previous period had nothing', () => {
    expect(periodChange(5000, 0)).toBeNull();
    expect(periodChange(0, 0)).toBeNull();
  });
});

describe('overdueDays', () => {
  const due = '2026-12-01T00:00:00.000Z';
  it('counts a started day, so the days and the age bucket agree', () => {
    expect(overdueDays(due, new Date('2026-11-30T00:00:00.000Z'))).toBe(0);
    expect(overdueDays(due, new Date('2026-12-01T00:00:00.001Z'))).toBe(1);
    expect(overdueDays(due, new Date('2026-12-02T00:00:00.000Z'))).toBe(1);
    expect(overdueDays(due, new Date('2026-12-31T00:00:00.000Z'))).toBe(30);
    // A moment after 60 days the invoice moves to "61 to 90 Days" (`ageBucketOf`).
    expect(overdueDays(due, new Date('2027-01-30T00:00:00.000Z'))).toBe(60);
    expect(overdueDays(due, new Date('2027-01-30T00:00:00.001Z'))).toBe(61);
  });
});

describe('financeLinks', () => {
  const links = financeLinks({ from: '2026-11-01', to: '2026-11-30' }, 'EUR');
  const invoiceFilters = (url: string) => readInvoiceFilters(new URL(url, 'http://x').searchParams);
  const paymentFilters = (url: string) => readPaymentFilters(new URL(url, 'http://x').searchParams);

  it('opens the Invoices list with the filters each card counts', () => {
    expect(links.overdue).toBe('/invoices?paymentState=overdue&currency=EUR');
    expect(invoiceFilters(links.overdue)).toEqual({ paymentState: 'overdue', currency: 'EUR' });
    expect(invoiceFilters(links.partiallyPaid)).toEqual({
      paymentState: 'partially_paid',
      currency: 'EUR',
    });
    // Not the status Issued: credit notes are issued too, and owe nothing.
    expect(invoiceFilters(links.outstanding)).toEqual({ paymentState: 'open', currency: 'EUR' });
    expect(invoiceFilters(links.invoiced)).toEqual({
      status: 'finalized',
      currency: 'EUR',
      issuedFrom: '2026-11-01',
      issuedTo: '2026-11-30',
    });
    expect(invoiceFilters(links.issued)).toEqual({
      kind: 'invoice',
      status: 'finalized',
      currency: 'EUR',
      issuedFrom: '2026-11-01',
      issuedTo: '2026-11-30',
    });
    expect(invoiceFilters(links.creditNotes)).toEqual({
      kind: 'credit_note',
      status: 'finalized',
      currency: 'EUR',
      issuedFrom: '2026-11-01',
      issuedTo: '2026-11-30',
    });
    for (const url of [links.overdue, links.partiallyPaid, links.outstanding, links.issued]) {
      expect(url.startsWith('/invoices?')).toBe(true);
    }
  });

  it('opens the Payments list with the filters each card counts', () => {
    expect(links.paymentsToAssign).toBe('/payments?unassigned=true&currency=EUR');
    expect(paymentFilters(links.paymentsToAssign)).toEqual({ unassigned: true, currency: 'EUR' });
    expect(paymentFilters(links.refunds)).toEqual({
      source: 'refund',
      status: 'succeeded',
      currency: 'EUR',
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(paymentFilters(links.received)).toEqual({
      source: 'ledger',
      status: 'not_reversed',
      assignments: true,
      currency: 'EUR',
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(links.refunds.startsWith('/payments?')).toBe(true);
  });
});
