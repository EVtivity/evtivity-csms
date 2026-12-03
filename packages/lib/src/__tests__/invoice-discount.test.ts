// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { DiscountableLine, InvoiceDiscountRule } from '../invoice-discount.js';
import {
  applyInvoiceDiscount,
  negateDiscountedLines,
  parseInvoiceDiscountRule,
} from '../invoice-discount.js';

function line(
  netCents: number,
  taxCents: number,
  taxRate = 0.19,
  sessionKey: string | null = null,
): DiscountableLine {
  return { sessionKey, netCents, taxCents, taxRate };
}

const percent = (value: string): InvoiceDiscountRule => ({
  kind: 'percent',
  percent: value,
  label: 'Fleet',
});
const fixed = (cents: number): InvoiceDiscountRule => ({
  kind: 'fixed',
  fixedCents: cents,
  label: 'Fleet',
});

describe('applyInvoiceDiscount', () => {
  it('returns the lines unchanged with rule null', () => {
    const [out] = applyInvoiceDiscount([line(1000, 190)], null);
    expect(out).toEqual({
      sessionKey: null,
      netCents: 1000,
      taxCents: 190,
      taxRate: 0.19,
      listNetCents: 1000,
      listTaxCents: 190,
      discountCents: 0,
      rule: null,
    });
  });

  it('discounts 100 % to a net and tax of 0', () => {
    const [out] = applyInvoiceDiscount([line(1234, 234)], percent('100'));
    expect(out).toMatchObject({
      discountCents: 1234,
      netCents: 0,
      taxCents: 0,
      listNetCents: 1234,
      listTaxCents: 234,
    });
    expect(out?.rule).toEqual({ kind: 'percent', percent: '100.00', label: 'Fleet' });
  });

  it('rounds 0.01 % half up', () => {
    // 5000 * 0.0001 = 0.5 cents rounds up to 1; 4999 gives 0.4999, which rounds to 0.
    const out = applyInvoiceDiscount(
      [line(5000, 950), line(4999, 950), line(15000, 2850)],
      percent('0.01'),
    );
    expect(out.map((l) => l.discountCents)).toEqual([1, 0, 2]);
    expect(out[0]).toMatchObject({ netCents: 4999, taxCents: 950 });
    // No discount: the tax stays as stored, even when taxOnNet would differ.
    expect(out[1]).toMatchObject({ netCents: 4999, taxCents: 950 });
  });

  it('recomputes the tax of a discounted line from its discounted net, half up', () => {
    // 1250 - 125 = 1125; 1125 * 0.19 = 213.75 -> 214. Stored tax 999 is replaced.
    const [out] = applyInvoiceDiscount([line(1250, 999)], percent('10'));
    expect(out).toMatchObject({
      discountCents: 125,
      netCents: 1125,
      taxCents: 214,
      listTaxCents: 999,
    });
  });

  it('caps a fixed amount above the session net at the session net', () => {
    const out = applyInvoiceDiscount(
      [line(300, 57, 0.19, 's1'), line(200, 38, 0.19, 's1'), line(400, 76, 0.19, 's2')],
      fixed(10_000),
    );
    expect(out.map((l) => l.discountCents)).toEqual([300, 200, 400]);
    expect(out.map((l) => l.netCents)).toEqual([0, 0, 0]);
    expect(out.map((l) => l.taxCents)).toEqual([0, 0, 0]);
  });

  it('applies a fixed amount per session and treats a null session key as its own session', () => {
    const out = applyInvoiceDiscount(
      [line(1000, 190), line(1000, 190), line(1000, 190, 0.19, 'a')],
      fixed(100),
    );
    expect(out.map((l) => l.discountCents)).toEqual([100, 100, 100]);
  });

  it('splits a fixed amount over a three-way tie with the extra cent to the earlier line', () => {
    const out = applyInvoiceDiscount(
      [line(1000, 190, 0.19, 's'), line(1000, 190, 0.19, 's'), line(1000, 190, 0.19, 's')],
      fixed(100),
    );
    expect(out.map((l) => l.discountCents)).toEqual([34, 33, 33]);
    expect(out.map((l) => l.taxCents)).toEqual([184, 184, 184]);
  });

  it('gives no discount to a zero-net or a negative-net line and keeps their tax', () => {
    const out = applyInvoiceDiscount(
      [line(0, 0, 0.19, 's'), line(-500, -95, 0.19, 's'), line(2000, 380, 0.19, 's')],
      fixed(1000),
    );
    // The session net is 1500, so the cap is 1000 and all of it goes to the positive line.
    expect(out.map((l) => l.discountCents)).toEqual([0, 0, 1000]);
    expect(out[1]).toMatchObject({ netCents: -500, taxCents: -95 });
    const pct = applyInvoiceDiscount([line(0, 0), line(-500, -95)], percent('50'));
    expect(pct.map((l) => l.discountCents)).toEqual([0, 0]);
    expect(pct[1]).toMatchObject({ netCents: -500, taxCents: -95 });
  });

  it('caps a fixed amount at the session net when a negative line lowers it', () => {
    const out = applyInvoiceDiscount(
      [line(-800, -152, 0.19, 's'), line(1000, 190, 0.19, 's')],
      fixed(500),
    );
    expect(out.map((l) => l.discountCents)).toEqual([0, 200]);
    const none = applyInvoiceDiscount(
      [line(-800, -152, 0.19, 's'), line(500, 95, 0.19, 's')],
      fixed(500),
    );
    expect(none.map((l) => l.discountCents)).toEqual([0, 0]);
  });

  it('copies the rule onto every line, even a line without a discount', () => {
    const out = applyInvoiceDiscount([line(0, 0), line(100, 19)], percent('5'));
    expect(out.map((l) => l.rule)).toEqual([
      { kind: 'percent', percent: '5.00', label: 'Fleet' },
      { kind: 'percent', percent: '5.00', label: 'Fleet' },
    ]);
  });

  it('refuses an invalid rule and amounts that are not whole cents', () => {
    expect(() => applyInvoiceDiscount([line(100, 19)], percent('0'))).toThrow(RangeError);
    expect(() => applyInvoiceDiscount([line(100, 19)], fixed(0))).toThrow(RangeError);
    expect(() => applyInvoiceDiscount([line(100.5, 19)], null)).toThrow(RangeError);
  });
});

describe('negateDiscountedLines', () => {
  it('negates every amount exactly, copies the rule and never yields -0', () => {
    const issued = applyInvoiceDiscount([line(1250, 238), line(0, 0)], percent('10'));
    const credit = negateDiscountedLines(issued);
    expect(credit[0]).toEqual({
      sessionKey: null,
      netCents: -1125,
      taxCents: -214,
      taxRate: 0.19,
      listNetCents: -1250,
      listTaxCents: -238,
      discountCents: -125,
      rule: { kind: 'percent', percent: '10.00', label: 'Fleet' },
    });
    expect(Object.is(credit[1]?.netCents, 0)).toBe(true);
    expect(Object.is(credit[1]?.discountCents, 0)).toBe(true);
  });
});

describe('parseInvoiceDiscountRule', () => {
  it('accepts valid rules and returns them in stored form', () => {
    expect(
      parseInvoiceDiscountRule({ kind: 'percent', percent: '12.5', label: '  Partner  ' }),
    ).toEqual({
      kind: 'percent',
      percent: '12.50',
      label: 'Partner',
    });
    expect(parseInvoiceDiscountRule({ kind: 'percent', percent: '0.01', label: 'a' })?.kind).toBe(
      'percent',
    );
    expect(parseInvoiceDiscountRule({ kind: 'percent', percent: '100', label: 'a' })).toMatchObject(
      { percent: '100.00' },
    );
    expect(
      parseInvoiceDiscountRule({
        kind: 'fixed',
        fixedCents: 100_000_000,
        label: 'x'.repeat(100),
        extra: 1,
      }),
    ).toEqual({
      kind: 'fixed',
      fixedCents: 100_000_000,
      label: 'x'.repeat(100),
    });
  });

  it.each([
    ['not an object', 'percent'],
    ['null', null],
    ['an unknown kind', { kind: 'gross', percent: '5', label: 'a' }],
    ['a percent of 0', { kind: 'percent', percent: '0', label: 'a' }],
    ['a percent of 0.00', { kind: 'percent', percent: '0.00', label: 'a' }],
    ['a percent above 100', { kind: 'percent', percent: '100.01', label: 'a' }],
    ['a percent with three decimals', { kind: 'percent', percent: '1.005', label: 'a' }],
    ['a percent with four digits', { kind: 'percent', percent: '1000', label: 'a' }],
    ['a negative percent', { kind: 'percent', percent: '-5', label: 'a' }],
    ['a percent number', { kind: 'percent', percent: 5, label: 'a' }],
    ['a percent with an exponent', { kind: 'percent', percent: '1e1', label: 'a' }],
    ['a percent with a trailing dot', { kind: 'percent', percent: '5.', label: 'a' }],
    ['a fixed amount of 0', { kind: 'fixed', fixedCents: 0, label: 'a' }],
    ['a fixed amount above the limit', { kind: 'fixed', fixedCents: 100_000_001, label: 'a' }],
    ['a fractional fixed amount', { kind: 'fixed', fixedCents: 10.5, label: 'a' }],
    ['a fixed amount as text', { kind: 'fixed', fixedCents: '100', label: 'a' }],
    ['a missing label', { kind: 'fixed', fixedCents: 100 }],
    ['a blank label', { kind: 'fixed', fixedCents: 100, label: '   ' }],
    ['a label of 101 characters', { kind: 'fixed', fixedCents: 100, label: 'x'.repeat(101) }],
    ['a label with a line break', { kind: 'fixed', fixedCents: 100, label: 'a\nb' }],
    ['a label with a C1 control character', { kind: 'fixed', fixedCents: 100, label: 'a\u0085b' }],
  ])('refuses %s', (_name, input) => {
    expect(parseInvoiceDiscountRule(input)).toBeNull();
  });

  it('never raises the gross: the tax of a discounted line is capped at its list tax', () => {
    // Net 667 with a stored tax of 125 (2 cents below taxOnNet): a 1 cent discount
    // would give tax 127 and a gross 1 cent above the list gross.
    const [line] = applyInvoiceDiscount(
      [{ sessionKey: 'ses_1', netCents: 667, taxCents: 125, taxRate: 0.19 }],
      { kind: 'fixed', fixedCents: 1, label: 'x' },
    );
    expect(line).toMatchObject({ netCents: 666, taxCents: 125, discountCents: 1 });
  });
});
