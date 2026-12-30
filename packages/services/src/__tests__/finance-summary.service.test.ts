// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

// The folding and bucketing rules. The SQL sums against real rows are covered by
// integration 218-finance-summary.
const { select, execute } = vi.hoisted(() => ({ select: vi.fn(), execute: vi.fn() }));

vi.mock('@evtivity/database', () => ({
  db: { select, execute },
  standingPaymentSql: (alias: string) => `STANDING(${alias})`,
  invoices: {},
  drivers: {},
  fleets: {},
  invoiceRecipientNameSql: {},
  operatorStationIdSql: vi.fn(() => 'TRUE'),
  invoiceOutstandingCentsSql: vi.fn(() => ({})),
  invoicePaymentStateSql: vi.fn(() => ({})),
}));

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    and: vi.fn(() => ({})),
    eq: vi.fn(() => ({})),
    gt: vi.fn(() => ({})),
    gte: vi.fn(() => ({})),
    lt: vi.fn(() => ({})),
    inArray: vi.fn(() => ({})),
    isNotNull: vi.fn(() => ({})),
    count: vi.fn(() => ({})),
  };
});

import {
  AGE_BUCKETS,
  ageBucketOf,
  combineInvoiced,
  financeSummary,
  foldAgeBuckets,
  foldRevenue,
  monthKeys,
  refundRowsSql,
  toCents,
} from '../finance-summary.service.js';

const DAY = 24 * 3600_000;

describe('refundRowsSql', () => {
  // Without it PostgreSQL expects 100 refunds of every payment and compiles the
  // query for longer than it runs (10,000 payments: 1.7 s, with it 0.16 s).
  it('carries who paid and the reference of the payment of a recorded refund', () => {
    const { sql } = new PgDialect().sqlToQuery(refundRowsSql({ range: {}, source: 'recorded' }));
    expect(sql).toContain('rp.payer_fleet_id AS payer_fleet_id');
    expect(sql).toContain('AS payment_reference');
  });

  it('reads only the payments that have refunds', () => {
    const { sql } = new PgDialect().sqlToQuery(refundRowsSql({ range: {} }));
    expect(sql).toContain("pr.provider_refunds <> '[]'::jsonb");
  });
});

describe('toCents', () => {
  it('reads numbers, bigint strings and null', () => {
    expect(toCents(1234)).toBe(1234);
    expect(toCents('9007199254')).toBe(9007199254);
    expect(toCents(null)).toBe(0);
    expect(toCents(undefined)).toBe(0);
  });

  it('refuses a value that is not a number', () => {
    expect(() => toCents('abc')).toThrow('Not a number');
  });
});

describe('combineInvoiced', () => {
  it('subtracts credit notes (negative amounts) from invoices', () => {
    expect(
      combineInvoiced(
        { netCents: 10000, taxCents: 1900, grossCents: 11900 },
        { netCents: -2000, taxCents: -380, grossCents: -2380 },
      ),
    ).toEqual({ netCents: 8000, taxCents: 1520, grossCents: 9520 });
  });
});

describe('monthKeys', () => {
  it('lists every month across a year end', () => {
    expect(monthKeys('2025-11-15', '2026-02-03')).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
  });

  it('lists one month for a range inside it', () => {
    expect(monthKeys('2026-03-01', '2026-03-31')).toEqual(['2026-03']);
  });
});

describe('foldRevenue', () => {
  it('sums invoices, credit notes and received money per key, empty keys at 0', () => {
    const rows = foldRevenue(
      ['2026-01', '2026-02', '2026-03'],
      [
        { key: '2026-01', kind: 'invoice', net: '10000', tax: '1900', gross: '11900' },
        { key: '2026-01', kind: 'credit_note', net: '-2000', tax: '-380', gross: '-2380' },
        { key: '2026-03', kind: 'invoice', net: 500, tax: 95, gross: 595 },
        { key: '2025-12', kind: 'invoice', net: 1, tax: 1, gross: 2 },
      ],
      [
        { key: '2026-01', cents: '7000' },
        { key: '2026-02', cents: 1500 },
      ],
      () => ({ periodStart: null, periodEnd: null }),
    );
    expect(rows).toEqual([
      {
        key: '2026-01',
        periodStart: null,
        periodEnd: null,
        netCents: 8000,
        taxCents: 1520,
        grossCents: 9520,
        creditedCents: 2380,
        receivedCents: 7000,
      },
      {
        key: '2026-02',
        periodStart: null,
        periodEnd: null,
        netCents: 0,
        taxCents: 0,
        grossCents: 0,
        creditedCents: 0,
        receivedCents: 1500,
      },
      {
        key: '2026-03',
        periodStart: null,
        periodEnd: null,
        netCents: 500,
        taxCents: 95,
        grossCents: 595,
        creditedCents: 0,
        receivedCents: 0,
      },
    ]);
  });

  it('names the period of a period key', () => {
    const [row] = foldRevenue(['2026-01-01..2026-01-31'], [], [], (key) => {
      const [periodStart, periodEnd] = key.split('..');
      return { periodStart: periodStart ?? null, periodEnd: periodEnd ?? null };
    });
    expect(row?.periodStart).toBe('2026-01-01');
    expect(row?.periodEnd).toBe('2026-01-31');
  });
});

describe('ageBucketOf', () => {
  const due = new Date('2026-06-01T00:00:00Z');
  const at = (ms: number): Date => new Date(due.getTime() + ms);

  it.each([
    ['no due date', null, at(400 * DAY), 'notDue'],
    ['before the due date', due, at(-1), 'notDue'],
    ['exactly at the due date', due, at(0), 'notDue'],
    ['one millisecond late', due, at(1), 'days1To30'],
    ['30 days late', due, at(30 * DAY), 'days1To30'],
    ['30 days and 1 ms late', due, at(30 * DAY + 1), 'days31To60'],
    ['60 days late', due, at(60 * DAY), 'days31To60'],
    ['60 days and 1 ms late', due, at(60 * DAY + 1), 'days61To90'],
    ['90 days late', due, at(90 * DAY), 'days61To90'],
    ['90 days and 1 ms late', due, at(90 * DAY + 1), 'over90'],
  ] as const)('%s', (_label, dueAt, now, bucket) => {
    expect(ageBucketOf(dueAt, now)).toBe(bucket);
  });
});

describe('foldAgeBuckets', () => {
  it('returns every bucket in order with exact totals', () => {
    const folded = foldAgeBuckets([
      { bucket: 'over90', cents: 700, count: 1 },
      { bucket: 'notDue', cents: 1200, count: 2 },
      { bucket: 'days31To60', cents: 300, count: 1 },
    ]);
    expect(folded.buckets.map((b) => b.bucket)).toEqual([...AGE_BUCKETS]);
    expect(folded.buckets.map((b) => b.cents)).toEqual([1200, 0, 300, 0, 700]);
    expect(folded.buckets.map((b) => b.count)).toEqual([2, 0, 1, 0, 1]);
    expect(folded.totalCents).toBe(2200);
    expect(folded.totalCount).toBe(4);
  });
});

describe('financeSummary', () => {
  function selectReturning(rows: unknown[]) {
    const chain = {
      from: () => chain,
      where: () => chain,
      groupBy: () => chain,
      orderBy: () => chain,
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve),
    };
    return chain;
  }

  beforeEach(() => {
    select.mockReset();
    execute.mockReset();
    select
      .mockReturnValueOnce(
        selectReturning([
          { kind: 'invoice', count: 3, netCents: 10000, taxCents: 1900, grossCents: 11900 },
          { kind: 'credit_note', count: 1, netCents: -2000, taxCents: -380, grossCents: -2380 },
        ]),
      )
      .mockReturnValueOnce(
        selectReturning([
          {
            currency: 'EUR',
            outstandingCents: 4000,
            overdueCents: 1500,
            overdueCount: 1,
            unpaidCount: 2,
            partiallyPaidCents: 700,
            partiallyPaidCount: 1,
          },
          {
            currency: 'USD',
            outstandingCents: 900,
            overdueCents: 900,
            overdueCount: 1,
            unpaidCount: 3,
          },
          {
            currency: 'GBP',
            outstandingCents: 0,
            overdueCents: 0,
            overdueCount: 0,
            unpaidCount: 0,
          },
        ]),
      );
  });

  it('composes the figures and leaves refunds null without payments:read', async () => {
    execute.mockResolvedValueOnce([{ cents: '500', n: '1' }]).mockResolvedValueOnce([
      {
        arrived: '9500',
        allocated: '6500',
        held: '1000',
        unallocated: '1500',
        other_currency: '2',
      },
    ]);
    const summary = await financeSummary({
      range: {},
      now: new Date('2026-06-01T00:00:00Z'),
      currency: 'EUR',
      includeRefunds: false,
    });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(summary).toEqual({
      currency: 'EUR',
      issuedCount: 3,
      invoiced: { netCents: 8000, taxCents: 1520, grossCents: 9520 },
      creditNotes: { count: 1, grossCents: 2380 },
      received: {
        arrivedCents: 9500,
        refundedCents: 500,
        totalCents: 9000,
        allocatedCents: 6500,
        unallocatedCents: 1500,
        heldCents: 1000,
        otherCurrencyCount: 2,
      },
      outstandingCents: 4000,
      overdue: { cents: 1500, count: 1 },
      unpaidCount: 2,
      // Named, in no amount; a currency without open invoices is not told of.
      otherCurrencies: [{ currency: 'USD', openCount: 3, overdueCount: 1 }],
      partiallyPaid: { count: 1, cents: 700 },
      refunds: null,
      notInvoiced: null,
    });
  });

  it('adds provider and recorded refunds with payments:read', async () => {
    execute
      .mockResolvedValueOnce([{ cents: '300', n: '1' }])
      .mockResolvedValueOnce([
        { arrived: '9000', allocated: '6500', held: '0', unallocated: '2200' },
      ])
      .mockResolvedValueOnce([{ cents: '1200', n: '2' }])
      .mockResolvedValueOnce([{ cents: '700', n: '1' }]);
    const summary = await financeSummary({
      range: {},
      now: new Date('2026-06-01T00:00:00Z'),
      currency: 'EUR',
      includeRefunds: true,
    });
    expect(summary.refunds).toEqual({
      providerCents: 1200,
      providerCount: 2,
      recordedCents: 300,
      recordedCount: 1,
    });
    expect(summary.notInvoiced).toEqual({ cents: 700, count: 1 });
  });
});
