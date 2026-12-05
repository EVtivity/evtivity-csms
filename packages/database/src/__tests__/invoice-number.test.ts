// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { DEFAULT_INVOICE_NUMBERING } from '@evtivity/lib/invoice-number-pattern';
import type { InvoiceNumbering } from '@evtivity/lib/invoice-number-pattern';

const { getSystemTimezone } = vi.hoisted(() => ({ getSystemTimezone: vi.fn() }));
vi.mock('../lib/system-settings.js', () => ({ getSystemTimezone }));
const { raiseInvoiceIssueAlert } = vi.hoisted(() => ({ raiseInvoiceIssueAlert: vi.fn() }));
vi.mock('../lib/invoice-issue-alerts.js', () => ({ raiseInvoiceIssueAlert }));

const {
  allocateInvoiceNumber,
  findInvoiceNumberOverlap,
  invoiceNumberTakenError,
  nextInvoiceNumber,
  storedNumbering,
} = await import('../lib/invoice-number.js');

const dialect = new PgDialect();

interface Series {
  id: string;
  pattern: string;
  reset: string;
  start_at: number;
}

/** A small model of the three tables the allocation reads and writes. */
function fakeDatabase(options: { templates?: unknown[] } = {}) {
  const series: Series[] = [
    { id: 'ins_000000000001', pattern: 'INV-{YYYY}{MM}-{SEQ:4}', reset: 'never', start_at: 1 },
    { id: 'ins_000000000002', pattern: 'CN-{YYYY}{MM}-{SEQ:4}', reset: 'never', start_at: 1 },
  ];
  const counters = [
    { name: 'invoice', value: 41, series_id: 'ins_000000000001', period: '' },
    { name: 'credit_note', value: 0, series_id: 'ins_000000000002', period: '' },
  ];
  const statements: string[] = [];
  const templates = options.templates ?? [DEFAULT_INVOICE_NUMBERING];
  const tx = {
    execute: (q: SQL) => {
      const { sql: text, params } = dialect.sqlToQuery(q);
      const flat = text.replace(/\s+/g, ' ');
      statements.push(flat);
      if (flat.includes('pg_advisory_xact_lock')) return Promise.resolve([]);
      if (flat.startsWith('SELECT id FROM invoice_number_series')) {
        const [pattern, reset, startAt] = params;
        return Promise.resolve(
          series
            .filter((s) => s.pattern === pattern && s.reset === reset && s.start_at === startAt)
            .map((s) => ({ id: s.id })),
        );
      }
      if (flat.startsWith('SELECT pattern, reset, start_at FROM invoice_number_series')) {
        return Promise.resolve(series.map((s) => ({ ...s, start_at: String(s.start_at) })));
      }
      if (flat.includes('FROM invoice_templates')) {
        return Promise.resolve(templates.map((numbering) => ({ numbering })));
      }
      if (flat.startsWith('INSERT INTO invoice_number_series')) {
        const [id, pattern, reset, startAt] = params as [string, string, string, number];
        series.push({ id, pattern, reset, start_at: startAt });
        return Promise.resolve([]);
      }
      if (flat.startsWith('UPDATE invoice_number_counters')) {
        const [id, period] = params;
        const row = counters.find((c) => c.series_id === id && c.period === period);
        if (row == null) return Promise.resolve([]);
        row.value += 1;
        return Promise.resolve([{ value: String(row.value) }]);
      }
      if (flat.startsWith('SELECT value FROM invoice_number_counters')) {
        const [id, period] = params;
        return Promise.resolve(
          counters
            .filter((c) => c.series_id === id && c.period === period)
            .map((c) => ({ value: String(c.value) })),
        );
      }
      if (flat.startsWith('INSERT INTO invoice_number_counters')) {
        const [name, value, id, period] = params as [string, number, string, string];
        if (!counters.some((c) => c.series_id === id && c.period === period)) {
          counters.push({ name, value, series_id: id, period });
        }
        return Promise.resolve([]);
      }
      throw new Error(`Unexpected statement: ${flat}`);
    },
  };
  return { tx, series, counters, statements };
}

const JUNE = new Date('2026-06-15T12:00:00Z');

function numbering(overrides: Partial<InvoiceNumbering>): InvoiceNumbering {
  return { ...DEFAULT_INVOICE_NUMBERING, ...overrides };
}

beforeEach(() => {
  getSystemTimezone.mockReset();
  getSystemTimezone.mockResolvedValue('UTC');
});

describe('allocateInvoiceNumber with the default numbering', () => {
  it('continues the existing invoice counter: INV-YYYYMM-NNNN', async () => {
    const { tx, counters } = fakeDatabase();
    const result = await allocateInvoiceNumber(tx as never, {
      kind: 'invoice',
      numbering: DEFAULT_INVOICE_NUMBERING,
      issuedAt: JUNE,
    });
    expect(result).toEqual({
      number: 'INV-202606-0042',
      seriesId: 'ins_000000000001',
      period: '',
      value: 42,
    });
    // The row earlier builds update by name is the one that moved.
    expect(counters.find((c) => c.name === 'invoice')?.value).toBe(42);
  });

  it('numbers credit notes from the credit note counter: CN-YYYYMM-NNNN', async () => {
    const { tx } = fakeDatabase();
    const result = await allocateInvoiceNumber(tx as never, {
      kind: 'credit_note',
      numbering: DEFAULT_INVOICE_NUMBERING,
      issuedAt: JUNE,
    });
    expect(result.number).toBe('CN-202606-0001');
  });

  it('takes the month of the issue time in the system timezone', async () => {
    getSystemTimezone.mockResolvedValue('America/New_York');
    const { tx } = fakeDatabase();
    // 23:30 on June 30 in New York is already July 1 in UTC.
    const result = await allocateInvoiceNumber(tx as never, {
      kind: 'invoice',
      numbering: DEFAULT_INVOICE_NUMBERING,
      issuedAt: new Date('2026-07-01T03:30:00Z'),
    });
    expect(result.number).toBe('INV-202606-0042');
  });

  it('falls back to UTC for an invalid timezone', async () => {
    getSystemTimezone.mockResolvedValue('Mars/Olympus');
    const { tx } = fakeDatabase();
    const result = await allocateInvoiceNumber(tx as never, {
      kind: 'invoice',
      numbering: DEFAULT_INVOICE_NUMBERING,
      issuedAt: new Date('2026-06-30T22:30:00Z'),
    });
    expect(result.number).toBe('INV-202606-0042');
  });

  it('increments the counter row of the series and period, without a sequence or a lock', async () => {
    const { tx, statements } = fakeDatabase();
    await allocateInvoiceNumber(tx as never, {
      kind: 'invoice',
      numbering: DEFAULT_INVOICE_NUMBERING,
      issuedAt: JUNE,
    });
    expect(statements).toContain(
      'UPDATE invoice_number_counters SET value = value + 1 WHERE series_id = $1 AND period = $2 RETURNING value',
    );
    expect(statements.join(' ')).not.toMatch(/nextval|setval|_seq|pg_advisory/);
  });
});

describe('allocateInvoiceNumber with a series of its own', () => {
  const yearly = numbering({
    invoicePattern: 'RE-{YYYY}-{SEQ:5}',
    creditNotePattern: 'GS-{YYYY}-{SEQ:5}',
    reset: 'yearly',
    startAt: 100,
  });

  it('creates the series under the lock and starts each period at the start number', async () => {
    const db = fakeDatabase({ templates: [DEFAULT_INVOICE_NUMBERING, yearly] });
    const first = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: yearly,
      issuedAt: JUNE,
    });
    expect(first.number).toBe('RE-2026-00100');
    expect(first.period).toBe('2026');
    expect(db.statements.some((s) => s.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(db.series.filter((s) => s.pattern === 'RE-{YYYY}-{SEQ:5}')).toHaveLength(1);
    const second = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: yearly,
      issuedAt: JUNE,
    });
    expect(second.number).toBe('RE-2026-00101');
    const nextYear = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: yearly,
      issuedAt: new Date('2027-01-02T12:00:00Z'),
    });
    expect(nextYear.number).toBe('RE-2027-00100');
    expect(db.series.filter((s) => s.pattern === 'RE-{YYYY}-{SEQ:5}')).toHaveLength(1);
  });

  it('shares the series of an equal numbering written another way', async () => {
    const db = fakeDatabase();
    const a = numbering({ invoicePattern: 'R-{SEQ}', creditNotePattern: 'G-{SEQ}' });
    const b = numbering({ invoicePattern: 'R-{SEQ:1}', creditNotePattern: 'G-{SEQ}' });
    const first = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: a,
      issuedAt: JUNE,
    });
    const second = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: b,
      issuedAt: JUNE,
    });
    expect([first.number, second.number]).toEqual(['R-1', 'R-2']);
    expect(first.seriesId).toBe(second.seriesId);
  });

  it('refuses a new series that overlaps a series that issued numbers, creating nothing', async () => {
    const db = fakeDatabase({ templates: [] });
    const clash = numbering({ invoicePattern: 'INV-{YYYY}{MM}-{SEQ:5}' });
    await expect(
      allocateInvoiceNumber(db.tx as never, { kind: 'invoice', numbering: clash, issuedAt: JUNE }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBER_PATTERN_OVERLAP' });
    expect(db.series).toHaveLength(2);
    expect(db.counters).toHaveLength(2);
    expect(raiseInvoiceIssueAlert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'number_overlap' }),
    );
  });

  it("refuses a new series that overlaps another template's numbering", async () => {
    const other = numbering({ invoicePattern: 'X-{SEQ}', creditNotePattern: 'Y-{SEQ}' });
    const db = fakeDatabase({ templates: [other] });
    const clash = numbering({ invoicePattern: 'X-1{SEQ}', creditNotePattern: 'Z-{SEQ}' });
    await expect(
      allocateInvoiceNumber(db.tx as never, { kind: 'invoice', numbering: clash, issuedAt: JUNE }),
    ).rejects.toMatchObject({ code: 'INVOICE_NUMBER_PATTERN_OVERLAP' });
  });
});

describe('findInvoiceNumberOverlap', () => {
  it('names the two patterns and a number both can issue', async () => {
    const db = fakeDatabase({ templates: [] });
    const overlap = await findInvoiceNumberOverlap(db.tx as never, [
      { pattern: 'INV-{YYYY}{MM}-{SEQ:3}', reset: 'never', startAt: 1 },
    ]);
    expect(overlap?.pattern).toBe('INV-{YYYY}{MM}-{SEQ:3}');
    expect(overlap?.otherPattern).toBe('INV-{YYYY}{MM}-{SEQ:4}');
    expect(overlap?.example).toMatch(/^INV-\d{6}-\d{4}$/);
  });

  it('passes the same series and a disjoint one', async () => {
    const db = fakeDatabase({ templates: [DEFAULT_INVOICE_NUMBERING] });
    expect(
      await findInvoiceNumberOverlap(db.tx as never, [
        { pattern: 'INV-{YYYY}{MM}-{SEQ:4}', reset: 'never', startAt: 1 },
        { pattern: 'RE-{SEQ}', reset: 'never', startAt: 1 },
      ]),
    ).toBeNull();
  });

  it('excludes the template being saved', async () => {
    const db = fakeDatabase({ templates: [] });
    await findInvoiceNumberOverlap(db.tx as never, [], 'ivt_1');
    expect(db.statements.find((s) => s.includes('FROM invoice_templates'))).toContain('<>');
  });
});

describe('nextInvoiceNumber', () => {
  it('shows the counter plus one and allocates nothing', async () => {
    const db = fakeDatabase();
    const next = await nextInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: DEFAULT_INVOICE_NUMBERING,
      at: JUNE,
    });
    expect(next).toBe('INV-202606-0042');
    expect(db.counters.find((c) => c.name === 'invoice')?.value).toBe(41);
    expect(db.statements.join(' ')).not.toMatch(/UPDATE|INSERT|pg_advisory/);
  });

  it('shows the start number of a series or period without a counter', async () => {
    const db = fakeDatabase();
    const yearly = numbering({
      invoicePattern: 'RE-{YYYY}-{SEQ:3}',
      creditNotePattern: 'GS-{YYYY}-{SEQ:3}',
      reset: 'yearly',
      startAt: 7,
    });
    expect(
      await nextInvoiceNumber(db.tx as never, { kind: 'credit_note', numbering: yearly, at: JUNE }),
    ).toBe('GS-2026-007');
    expect(db.series).toHaveLength(2);
  });
});

describe('storedNumbering', () => {
  it("reads today's numbering for a document without one", () => {
    expect(storedNumbering(undefined)).toEqual(DEFAULT_INVOICE_NUMBERING);
    const own = numbering({ invoicePattern: 'R-{SEQ}' });
    expect(storedNumbering(own)).toEqual(own);
  });

  it('never reads an invalid numbering as the default series (review L7)', () => {
    expect(storedNumbering({ invoicePattern: 'X' })).toBeNull();
    expect(storedNumbering(numbering({ invoicePattern: 'R {SEQ}' }))).toBeNull();
  });
});

describe('a stored numbering that later rules make invalid (review L7)', () => {
  it('refuses the issue with INVOICE_NUMBERING_INVALID and raises the alert, allocating nothing', async () => {
    const db = fakeDatabase({ templates: [] });
    const invalid = numbering({ invoicePattern: 'R {SEQ}' });
    await expect(
      allocateInvoiceNumber(db.tx as never, {
        kind: 'invoice',
        numbering: invalid,
        issuedAt: JUNE,
        templateRevisionId: 'ivr_000000000009',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'INVOICE_NUMBERING_INVALID' });
    expect(db.series).toHaveLength(2);
    expect(db.counters.map((c) => c.value)).toEqual([41, 0]);
    expect(raiseInvoiceIssueAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'numbering_invalid',
        templateRevisionId: 'ivr_000000000009',
      }),
    );
  });

  it('leaves an invalid template numbering out of the overlap check', async () => {
    const db = fakeDatabase({ templates: [numbering({ invoicePattern: 'R {SEQ}' })] });
    const fresh = numbering({ invoicePattern: 'R-{SEQ}', creditNotePattern: 'G-{SEQ}' });
    const result = await allocateInvoiceNumber(db.tx as never, {
      kind: 'invoice',
      numbering: fresh,
      issuedAt: JUNE,
    });
    expect(result.number).toBe('R-1');
  });
});

describe('invoiceNumberTakenError', () => {
  it('turns the unique violation of the invoice number into INVOICE_NUMBER_TAKEN', () => {
    const err = { code: '23505', constraint_name: 'invoices_invoice_number_unique' };
    expect(invoiceNumberTakenError(err, 'RE-1')).toMatchObject({
      statusCode: 409,
      code: 'INVOICE_NUMBER_TAKEN',
    });
    expect(raiseInvoiceIssueAlert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'number_taken', invoiceNumber: 'RE-1' }),
    );
    expect(invoiceNumberTakenError({ code: '23505', constraint_name: 'other' }, 'RE-1')).toBeNull();
    expect(invoiceNumberTakenError(new Error('x'), 'RE-1')).toBeNull();
  });
});
