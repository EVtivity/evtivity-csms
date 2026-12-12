// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The filters of the finance reports: the accepted values, the refusal of filters a type
// does not take, and the SQL every finance generator selects invoices with.

import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  allOf,
  assertAllSitesScope,
  financeFiltersError,
  invoiceFilterConditions,
  readFinanceFilters,
} from '../report-generators/finance-filters.js';

const dialect = new PgDialect();

function where(raw: Record<string, unknown>, timeZone = 'UTC') {
  return dialect.sqlToQuery(allOf(invoiceFilterConditions(readFinanceFilters(raw), timeZone)));
}

describe('financeFiltersError', () => {
  it('accepts every listed value of the filters the type takes, and empty values', () => {
    const accepted = ['periodBasis', 'status', 'recipientType', 'paymentMethod'] as const;
    expect(
      financeFiltersError(
        {
          periodBasis: 'billing',
          status: 'credited',
          recipientType: 'member',
          paymentMethod: 'cash',
        },
        accepted,
      ),
    ).toBeNull();
    expect(financeFiltersError({ status: '', paymentMethod: null }, accepted)).toBeNull();
  });

  it('refuses a filter the type does not take, sites and stations included', () => {
    expect(financeFiltersError({ stationId: 'st1' }, ['paymentMethod'])).toBe(
      'stationId does not apply to this report',
    );
    expect(financeFiltersError({ groupBy: 'month' }, ['paymentMethod'])).toBe(
      'groupBy does not apply to this report',
    );
  });

  it('refuses a value outside the list and a value that is no string', () => {
    expect(financeFiltersError({ refundSource: 'bank' }, ['refundSource'])).toBe(
      'refundSource must be one of provider, recorded',
    );
    expect(financeFiltersError({ groupBy: 1 }, ['groupBy'])).toBe(
      'groupBy must be one of month, period',
    );
  });
});

describe('readFinanceFilters', () => {
  it('defaults the period basis to the issue date and the grouping to months', () => {
    expect(readFinanceFilters({})).toEqual({
      dateFrom: undefined,
      dateTo: undefined,
      periodBasis: 'issued',
      status: undefined,
      recipientType: undefined,
      paymentMethod: undefined,
      groupBy: 'month',
      refundSource: undefined,
    });
  });

  it('reads values outside the lists and dates that are no days as unset', () => {
    const f = readFinanceFilters({ dateFrom: '2026-13-01', status: 'lost', periodBasis: 'x' });
    expect(f.dateFrom).toBeUndefined();
    expect(f.status).toBeUndefined();
    expect(f.periodBasis).toBe('issued');
  });
});

describe('invoiceFilterConditions', () => {
  it('bounds the issue date by whole days in the company time zone', () => {
    const q = where({ dateFrom: '2026-03-01', dateTo: '2026-03-31' }, 'Europe/Berlin');
    expect(q.sql).toBe('("invoices"."issued_at" >= $1 and "invoices"."issued_at" < $2)');
    expect(q.params).toEqual(['2026-02-28T23:00:00.000Z', '2026-03-31T22:00:00.000Z']);
  });

  it('matches billing periods by overlap and only invoices that carry one', () => {
    const q = where({ periodBasis: 'billing', dateFrom: '2026-03-01', dateTo: '2026-03-31' });
    expect(q.sql).toBe(
      '("invoices"."period_start" is not null and "invoices"."period_start" <= $1 and "invoices"."period_end" >= $2)',
    );
    expect(q.params).toEqual(['2026-03-31', '2026-03-01']);
  });

  it('adds the status, recipient type and payment method', () => {
    const q = where({ status: 'paid', recipientType: 'member', paymentMethod: 'cash' });
    expect(q.sql).toContain('"invoices"."status" = $1');
    expect(q.sql).toContain('"invoices"."member_billed" = $2');
    expect(q.sql).toContain('"received_payments"."method" = $3');
    expect(q.params).toEqual(['paid', true, 'cash']);
  });

  it('selects every invoice without filters', () => {
    expect(where({}).sql).toBe('TRUE');
  });
});

describe('assertAllSitesScope', () => {
  it('runs only for an all-site scope', () => {
    expect(() => {
      assertAllSitesScope(null);
    }).not.toThrow();
    expect(() => {
      assertAllSitesScope(['site-1']);
    }).toThrow('Finance reports cover every site');
    expect(() => {
      assertAllSitesScope([]);
    }).toThrow('Finance reports cover every site');
  });
});
