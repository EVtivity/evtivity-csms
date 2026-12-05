// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_NUMBERING,
  invoiceNumberDateParts,
  invoiceNumberPatternProblems,
  invoiceNumberPeriod,
  invoiceNumberSeries,
  invoiceNumberingProblems,
  invoiceNumberingSchema,
  normalizeInvoiceNumberPattern,
  patternOverlap,
  renderInvoiceNumber,
  seriesOverlap,
} from '../invoice-number-pattern.js';

const JUNE_15 = { year: '2026', month: '06', day: '15' };

describe('normalizeInvoiceNumberPattern', () => {
  it('writes {SEQ} as {SEQ:1} and keeps everything else', () => {
    expect(normalizeInvoiceNumberPattern('RE-{YYYY}-{SEQ}')).toBe('RE-{YYYY}-{SEQ:1}');
    expect(normalizeInvoiceNumberPattern('INV-{YYYY}{MM}-{SEQ:4}')).toBe('INV-{YYYY}{MM}-{SEQ:4}');
  });

  it('is null for a pattern with a problem', () => {
    expect(normalizeInvoiceNumberPattern('RE {SEQ}')).toBeNull();
  });
});

describe('invoiceNumberPatternProblems', () => {
  it('accepts the default patterns', () => {
    expect(invoiceNumberPatternProblems('INV-{YYYY}{MM}-{SEQ:4}', 'never')).toEqual([]);
    expect(invoiceNumberPatternProblems('CN-{YYYY}{MM}-{SEQ:4}', 'never')).toEqual([]);
  });

  it.each([
    ['', 'empty'],
    ['RE {SEQ}', 'invalid_character'],
    ['RE-ä{SEQ}', 'invalid_character'],
    ['RE}{SEQ}', 'invalid_character'],
    ['RE-{SEQ', 'unknown_token'],
    ['RE-{YEAR}-{SEQ}', 'unknown_token'],
    ['RE-{SEQ:0}', 'unknown_token'],
    ['RE-{SEQ:11}', 'unknown_token'],
    ['RE-{seq}', 'unknown_token'],
    ['RE-{YYYY}', 'sequence_missing'],
    ['RE-{SEQ}-{SEQ:2}', 'sequence_repeated'],
  ])('refuses %j with %s', (pattern, problem) => {
    expect(invoiceNumberPatternProblems(pattern, 'never')).toContain(problem);
  });

  it('measures the length at the widest values', () => {
    // 36 literal characters + 4 (year) + 10 (sequence at 10 digits) = 50.
    const fits = `${'A'.repeat(36)}{YYYY}{SEQ}`;
    expect(invoiceNumberPatternProblems(fits, 'never')).toEqual([]);
    expect(invoiceNumberPatternProblems(`A${fits}`, 'never')).toEqual(['too_long']);
    // A padding wider than 10 digits is impossible; 10 is the widest.
    expect(invoiceNumberPatternProblems(`${'A'.repeat(40)}{SEQ:10}`, 'never')).toEqual([]);
    expect(invoiceNumberPatternProblems(`${'A'.repeat(41)}{SEQ:10}`, 'never')).toEqual([
      'too_long',
    ]);
  });

  it('needs a year for a yearly reset and a year and month for a monthly one', () => {
    expect(invoiceNumberPatternProblems('RE-{SEQ}', 'yearly')).toEqual(['reset_needs_year']);
    expect(invoiceNumberPatternProblems('RE-{YY}-{SEQ}', 'yearly')).toEqual([]);
    expect(invoiceNumberPatternProblems('RE-{YYYY}-{SEQ}', 'monthly')).toEqual([
      'reset_needs_month',
    ]);
    expect(invoiceNumberPatternProblems('RE-{MM}-{SEQ}', 'monthly')).toEqual(['reset_needs_year']);
    expect(invoiceNumberPatternProblems('RE-{YYYY}{MM}-{SEQ}', 'monthly')).toEqual([]);
  });
});

describe('invoiceNumberingProblems', () => {
  it('names the field of each problem', () => {
    expect(
      invoiceNumberingProblems({
        invoicePattern: 'RE {SEQ}',
        creditNotePattern: 'GS-{SEQ}',
        reset: 'yearly',
        startAt: 1,
      }),
    ).toEqual([
      'numbering_invalid_character:invoicePattern',
      'numbering_reset_needs_year:creditNotePattern',
    ]);
  });

  it('refuses an invoice and a credit note pattern that overlap without being equal', () => {
    expect(
      invoiceNumberingProblems({
        invoicePattern: 'RE-{SEQ}',
        creditNotePattern: 'RE-1{SEQ}',
        reset: 'never',
        startAt: 1,
      }),
    ).toEqual(['numbering_patterns_overlap']);
    expect(
      invoiceNumberingProblems({
        invoicePattern: 'RE-{SEQ}',
        creditNotePattern: 'RE-{SEQ:1}',
        reset: 'never',
        startAt: 1,
      }),
    ).toEqual([]);
  });

  it('refuses a start number that is no whole number from 1 to 999,999,999', () => {
    for (const startAt of [0, 1.5, Number.NaN, 1_000_000_000]) {
      expect(invoiceNumberingProblems({ ...DEFAULT_INVOICE_NUMBERING, startAt })).toEqual([
        'numbering_start_invalid:startAt',
      ]);
    }
    expect(
      invoiceNumberingProblems({ ...DEFAULT_INVOICE_NUMBERING, startAt: 999_999_999 }),
    ).toEqual([]);
  });

  it('has no problem for the defaults', () => {
    expect(invoiceNumberingProblems(DEFAULT_INVOICE_NUMBERING)).toEqual([]);
  });
});

describe('invoiceNumberingSchema', () => {
  it('holds today format: INV and CN, year and month, four digits, no reset, from 1', () => {
    expect(DEFAULT_INVOICE_NUMBERING).toEqual({
      invoicePattern: 'INV-{YYYY}{MM}-{SEQ:4}',
      creditNotePattern: 'CN-{YYYY}{MM}-{SEQ:4}',
      reset: 'never',
      startAt: 1,
    });
    expect(invoiceNumberingSchema.safeParse(DEFAULT_INVOICE_NUMBERING).success).toBe(true);
  });

  it('refuses unknown fields, a start number below 1 and a pattern over 100 characters', () => {
    const base = { ...DEFAULT_INVOICE_NUMBERING };
    expect(invoiceNumberingSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(invoiceNumberingSchema.safeParse({ ...base, startAt: 0 }).success).toBe(false);
    expect(invoiceNumberingSchema.safeParse({ ...base, startAt: 1.5 }).success).toBe(false);
    expect(invoiceNumberingSchema.safeParse({ ...base, startAt: 1_000_000_000 }).success).toBe(
      false,
    );
    expect(
      invoiceNumberingSchema.safeParse({ ...base, invoicePattern: 'A'.repeat(101) }).success,
    ).toBe(false);
  });
});

describe('renderInvoiceNumber', () => {
  it('renders today numbers for the default patterns', () => {
    expect(renderInvoiceNumber('INV-{YYYY}{MM}-{SEQ:4}', JUNE_15, 42)).toBe('INV-202606-0042');
    expect(renderInvoiceNumber('CN-{YYYY}{MM}-{SEQ:4}', JUNE_15, 1)).toBe('CN-202606-0001');
  });

  it('renders every token and grows the sequence past its padding', () => {
    expect(renderInvoiceNumber('R/{YY}.{MM}.{DD}/{SEQ:3}', JUNE_15, 7)).toBe('R/26.06.15/007');
    expect(renderInvoiceNumber('R{SEQ:3}', JUNE_15, 12345)).toBe('R12345');
    expect(renderInvoiceNumber('R{SEQ}', JUNE_15, 9)).toBe('R9');
  });

  it('refuses a pattern with a problem', () => {
    expect(() => renderInvoiceNumber('R {SEQ}', JUNE_15, 1)).toThrow(/invalid_character/);
  });
});

describe('invoiceNumberDateParts', () => {
  it('takes the date in the timezone, UTC for an invalid one', () => {
    const at = new Date('2026-06-30T22:30:00Z');
    expect(invoiceNumberDateParts(at, 'UTC')).toEqual({ year: '2026', month: '06', day: '30' });
    expect(invoiceNumberDateParts(at, 'Europe/Berlin')).toEqual({
      year: '2026',
      month: '07',
      day: '01',
    });
    expect(invoiceNumberDateParts(at, 'Mars/Olympus')).toEqual({
      year: '2026',
      month: '06',
      day: '30',
    });
  });
});

describe('invoiceNumberPeriod', () => {
  it('is empty without a reset, the year or the year and month otherwise', () => {
    expect(invoiceNumberPeriod('never', JUNE_15)).toBe('');
    expect(invoiceNumberPeriod('yearly', JUNE_15)).toBe('2026');
    expect(invoiceNumberPeriod('monthly', JUNE_15)).toBe('2026-06');
  });
});

describe('invoiceNumberSeries', () => {
  it('is the normalized pattern of the kind with the reset and start number', () => {
    const numbering = {
      invoicePattern: 'RE-{YYYY}-{SEQ}',
      creditNotePattern: 'GS-{YYYY}-{SEQ}',
      reset: 'yearly' as const,
      startAt: 100,
    };
    expect(invoiceNumberSeries(numbering, 'invoice')).toEqual({
      pattern: 'RE-{YYYY}-{SEQ:1}',
      reset: 'yearly',
      startAt: 100,
    });
    expect(invoiceNumberSeries(numbering, 'credit_note').pattern).toBe('GS-{YYYY}-{SEQ:1}');
  });
});

describe('patternOverlap', () => {
  it('finds no overlap between different prefixes', () => {
    expect(patternOverlap('INV-{YYYY}{MM}-{SEQ:4}', 'CN-{YYYY}{MM}-{SEQ:4}')).toBeNull();
    expect(patternOverlap('RE-{SEQ}', 'GS-{SEQ}')).toBeNull();
  });

  it('finds an equal pattern overlapping itself', () => {
    expect(patternOverlap('RE-{SEQ:4}', 'RE-{SEQ:4}')).toBe('RE-0001');
  });

  it('finds a literal digit that the other pattern sequence prints', () => {
    // RE-1{SEQ} issues RE-11; RE-{SEQ} issues RE-11 at 11.
    expect(patternOverlap('RE-1{SEQ}', 'RE-{SEQ}')).not.toBeNull();
  });

  it('follows the padding: a 4-digit padding never prints 3 digits', () => {
    expect(patternOverlap('RE-{SEQ:4}', 'RE-{SEQ:3}')).toBe('RE-1000');
    expect(patternOverlap('RE-{SEQ:4}A', 'RE-{SEQ:3}A')).toBe('RE-1000A');
    // A padded value never starts with 0 once it is wider than its padding.
    expect(patternOverlap('RE-{SEQ:4}', 'RE-0{SEQ:4}')).toBeNull();
  });

  it('never prints the all-zero value', () => {
    expect(patternOverlap('RE-{SEQ:2}', 'RE-00')).toBeNull();
    expect(patternOverlap('RE-{SEQ:2}', 'RE-01{SEQ}')).toBeNull();
  });

  it('knows the month and day ranges', () => {
    expect(patternOverlap('R{MM}-{SEQ}', 'R13-{SEQ}')).toBeNull();
    expect(patternOverlap('R{MM}-{SEQ}', 'R12-{SEQ}')).not.toBeNull();
    expect(patternOverlap('R{DD}-{SEQ}', 'R32-{SEQ}')).toBeNull();
    expect(patternOverlap('R{DD}-{SEQ}', 'R31-{SEQ}')).not.toBeNull();
    expect(patternOverlap('R{DD}-{SEQ}', 'R00-{SEQ}')).toBeNull();
  });

  it('folds letter case', () => {
    expect(patternOverlap('inv-{SEQ}', 'INV-{SEQ}')).not.toBeNull();
  });

  it('compares a year token with a fixed year', () => {
    expect(patternOverlap('RE-{YYYY}-{SEQ}', 'RE-2026-{SEQ}')).not.toBeNull();
    expect(patternOverlap('RE-{YYYY}-{SEQ}', 'RE-26-{SEQ}')).toBeNull();
  });

  it('finds no overlap when a separator never matches a digit', () => {
    expect(patternOverlap('RE-{YYYY}-{SEQ:4}', 'RE-{SEQ}')).toBeNull();
  });

  it('gives a number both patterns can issue', () => {
    const example = patternOverlap('RE-{YYYY}{SEQ:4}', 'RE-{SEQ}', new Date('2026-06-15T12:00Z'));
    expect(example).toBe('RE-20260001');
    // A fixed text overlaps a pattern exactly when the pattern can issue it.
    expect(patternOverlap('RE-20260001', 'RE-{YYYY}{SEQ:4}')).toBe('RE-20260001');
    expect(patternOverlap('RE-20260001', 'RE-{SEQ}')).toBe('RE-20260001');
  });

  it('tries the numbers of the other pattern too', () => {
    // A never issues R1...: its year is 2026. B issues R1001-1, which A could issue in year 1001.
    expect(patternOverlap('R{YYYY}-{SEQ}', 'R1{SEQ:3}-1', new Date('2026-06-15T12:00Z'))).toBe(
      'R1001-1',
    );
  });

  it('falls back to the shortest common text', () => {
    // In June A issues R061, B issues R11, R110: neither issues the other's. Both can issue R111.
    expect(patternOverlap('R{MM}{SEQ}', 'R1{SEQ}', new Date('2026-06-15T12:00Z'))).toBe('R111');
  });

  it('prefers a realistic example from the current date', () => {
    expect(
      patternOverlap('RE-{YYYY}-{SEQ:4}', 'RE-2026-{SEQ}', new Date('2026-06-15T12:00Z')),
    ).toBe('RE-2026-1000');
  });
});

describe('seriesOverlap', () => {
  const series = { pattern: 'RE-{YYYY}-{SEQ:4}', reset: 'never' as const, startAt: 1 };

  it('is null for the same series: templates share it', () => {
    expect(seriesOverlap(series, { ...series })).toBeNull();
  });

  it('is an overlap for the same pattern with another reset or start number', () => {
    expect(seriesOverlap(series, { ...series, reset: 'yearly' })).not.toBeNull();
    expect(seriesOverlap(series, { ...series, startAt: 1000 })).not.toBeNull();
  });
});
