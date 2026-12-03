// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Property test of invoice line discounts (invariants I1 to I6): random
// invoices and rules against the independent oracle, with the credit note
// built by negation. A failure prints the seed and the shrunk counterexample;
// rerun with that seed to reproduce.

import fc from 'fast-check';
import { describe, expect, inject, it } from 'vitest';
import type { DiscountableLine, DiscountedLine, InvoiceDiscountRule } from '../invoice-discount.js';
import { applyInvoiceDiscount, negateDiscountedLines } from '../invoice-discount.js';
import { taxBreakdownWithGross, taxOnNet } from '../price-display.js';
import { oracleApplyInvoiceDiscount } from '../testing/invoice-discount-oracle.js';

declare module 'vitest' {
  export interface ProvidedContext {
    coverageRun: boolean;
  }
}

const SEED = 20261203;
const RUNS = 2000;
// Measured 1.1 s for the 2,000 runs (2026-12-03, local, no coverage); coverage runs skip the check.
const BUDGET_MS = 5_000;
const RATES = [0, 0.07, 0.077, 0.19, 0.2, 0.21] as const;

const lineArb = fc.record({
  netCents: fc.oneof(
    fc.integer({ min: 0, max: 10_000_000 }),
    fc.integer({ min: 0, max: 200 }),
    fc.constant(0),
  ),
  taxRate: fc.constantFrom(...RATES),
  // Gross-priced and split lines can hold a tax a few cents off taxOnNet of their net.
  taxOffset: fc.constantFrom(0, 0, 0, -1, 1, -2, 2, -3, 3),
});

const sessionArb = fc.record({
  lines: fc.array(lineArb, { minLength: 1, maxLength: 3 }),
  keyless: fc.boolean(),
});

const invoiceArb = fc
  .array(sessionArb, { minLength: 1, maxLength: 20 })
  .map((sessions): DiscountableLine[] =>
    sessions.flatMap((session, s) =>
      session.lines.map((l) => ({
        sessionKey: session.keyless && session.lines.length === 1 ? null : `ses_${String(s)}`,
        netCents: l.netCents,
        taxCents: Math.max(0, taxOnNet(l.netCents, l.taxRate) + l.taxOffset),
        taxRate: l.taxRate,
      })),
    ),
  )
  .filter((lines) => lines.length >= 1 && lines.length <= 60);

const percentArb = fc
  .oneof(fc.integer({ min: 1, max: 10_000 }), fc.constantFrom(1, 50, 1250, 5000, 9999, 10_000))
  .map(
    (h): InvoiceDiscountRule => ({
      kind: 'percent',
      percent: `${String(Math.floor(h / 100))}.${String(h % 100).padStart(2, '0')}`,
      label: 'Partner discount',
    }),
  );

const fixedArb = fc
  .oneof(fc.integer({ min: 1, max: 1_000_000 }), fc.integer({ min: 1, max: 300 }))
  .map(
    (cents): InvoiceDiscountRule => ({ kind: 'fixed', fixedCents: cents, label: 'Per session' }),
  );

const ruleArb = fc.oneof(percentArb, fixedArb, fc.constant(null));

function sum(lines: readonly DiscountedLine[], pick: (l: DiscountedLine) => number): number {
  return lines.reduce((total, l) => total + pick(l), 0);
}

function checkCase(lines: DiscountableLine[], rule: InvoiceDiscountRule | null): void {
  const invoice = applyInvoiceDiscount(lines, rule);
  const expected = oracleApplyInvoiceDiscount(
    lines,
    rule == null
      ? null
      : rule.kind === 'percent'
        ? { kind: 'percent', percent: rule.percent }
        : { kind: 'fixed', fixedCents: rule.fixedCents },
  );
  expect(invoice).toHaveLength(lines.length);
  invoice.forEach((got, i) => {
    const input = lines[i] as DiscountableLine;
    const want = expected.lines[i];
    // I1 and I3 against the oracle.
    expect({
      discountCents: got.discountCents,
      netCents: got.netCents,
      taxCents: got.taxCents,
    }).toEqual({
      discountCents: want?.discountCents,
      netCents: want?.netCents,
      taxCents: want?.taxCents,
    });
    expect(got.netCents).toBe(got.listNetCents - got.discountCents);
    // I2.
    expect(got.discountCents).toBeGreaterThanOrEqual(0);
    if (input.netCents <= 0) expect(got.discountCents).toBe(0);
    else expect(got.discountCents).toBeLessThanOrEqual(got.listNetCents);
    expect(got.netCents).toBeGreaterThanOrEqual(0);
    // I3: a line without a discount keeps its tax exactly.
    if (got.discountCents === 0) expect(got.taxCents).toBe(input.taxCents);
    // I5.
    expect(got.listNetCents + got.listTaxCents).toBe(input.netCents + input.taxCents);
    // A discount never raises the gross, so never the tax (owner decision D-2).
    expect(got.taxCents).toBeLessThanOrEqual(got.listTaxCents);
    expect(got.netCents + got.taxCents).toBeLessThanOrEqual(got.listNetCents + got.listTaxCents);
    expect(got.rule).toEqual(rule);
  });
  // I4: totals and the tax summary per rate.
  const net = sum(invoice, (l) => l.netCents);
  const tax = sum(invoice, (l) => l.taxCents);
  expect({ netCents: net, taxCents: tax, grossCents: net + tax }).toEqual(expected.totals);
  expect(
    taxBreakdownWithGross(invoice).map(({ taxRate, netCents, taxCents, grossCents }) => ({
      taxRate,
      netCents,
      taxCents,
      grossCents,
    })),
  ).toEqual(expected.byRate);
  // I6: the credit note cancels the invoice per line, per rate and in total.
  const credit = negateDiscountedLines(invoice);
  credit.forEach((c, i) => {
    const l = invoice[i] as DiscountedLine;
    expect(c.netCents + l.netCents).toBe(0);
    expect(c.taxCents + l.taxCents).toBe(0);
    expect(c.listNetCents + l.listNetCents).toBe(0);
    expect(c.listTaxCents + l.listTaxCents).toBe(0);
    expect(c.discountCents + l.discountCents).toBe(0);
    expect(c.taxRate).toBe(l.taxRate);
    expect(c.sessionKey).toBe(l.sessionKey);
    expect(c.rule).toEqual(l.rule);
  });
  for (const rate of taxBreakdownWithGross([...invoice, ...credit])) {
    expect({ net: rate.netCents, tax: rate.taxCents, gross: rate.grossCents }).toEqual({
      net: 0,
      tax: 0,
      gross: 0,
    });
  }
  expect(sum([...invoice, ...credit], (l) => l.netCents + l.taxCents)).toBe(0);
}

describe('invoice discount properties', () => {
  it('agree with the oracle on 2,000 random invoices, rules and credit notes (I1 to I6)', () => {
    const started = performance.now();
    fc.assert(fc.property(invoiceArb, ruleArb, checkCase), { seed: SEED, numRuns: RUNS });
    const elapsed = performance.now() - started;
    if (!inject('coverageRun')) {
      expect(elapsed, `property test budget ${String(BUDGET_MS)} ms`).toBeLessThan(BUDGET_MS);
    }
  }, 60_000);
});
