// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  discountAmountCents,
  discountFormFrom,
  discountRuleFromForm,
  invoiceDiscountTotals,
  lineListNet,
  normalizeDiscountPercent,
  percentDiscountCents,
  storedDiscountRule,
} from '../invoice-discount';

describe('normalizeDiscountPercent', () => {
  it('takes 0.01 to 100 with two decimals', () => {
    expect(normalizeDiscountPercent('12.5')).toBe('12.50');
    expect(normalizeDiscountPercent('0.01')).toBe('0.01');
    expect(normalizeDiscountPercent('100')).toBe('100.00');
    expect(normalizeDiscountPercent('7,25')).toBe('7.25');
  });

  it('refuses 0, above 100, three decimals and text', () => {
    for (const v of ['0', '0.00', '100.01', '1.234', 'abc', '', '-5']) {
      expect(normalizeDiscountPercent(v)).toBeNull();
    }
  });
});

describe('discountAmountCents', () => {
  it('reads major units as cents', () => {
    expect(discountAmountCents('2')).toBe(200);
    expect(discountAmountCents('0.01')).toBe(1);
    expect(discountAmountCents('1,50')).toBe(150);
  });

  it('refuses 0, three decimals and text', () => {
    for (const v of ['0', '0.001', 'x', '']) expect(discountAmountCents(v)).toBeNull();
  });
});

describe('discountRuleFromForm', () => {
  it('is no rule and no errors for No Discount', () => {
    expect(discountRuleFromForm({ kind: '', percent: '', amount: '', label: '' })).toEqual({
      rule: null,
      errors: {},
    });
  });

  it('builds a percent rule', () => {
    expect(
      discountRuleFromForm({ kind: 'percent', percent: '10', amount: '', label: ' Fleet ' }).rule,
    ).toEqual({ kind: 'percent', percent: '10.00', label: 'Fleet' });
  });

  it('builds a fixed rule in cents', () => {
    expect(
      discountRuleFromForm({ kind: 'fixed', percent: '', amount: '2.50', label: 'Promo' }).rule,
    ).toEqual({ kind: 'fixed', fixedCents: 250, label: 'Promo' });
  });

  it('flags the label and the value', () => {
    expect(
      discountRuleFromForm({ kind: 'percent', percent: '200', amount: '', label: '' }).errors,
    ).toEqual({ percent: true, label: true });
    expect(
      discountRuleFromForm({ kind: 'fixed', percent: '', amount: '0', label: 'x'.repeat(101) })
        .errors,
    ).toEqual({ amount: true, label: true });
  });
});

describe('stored rules', () => {
  it('turns the stored fields into the form and back into the PATCH shape', () => {
    const stored = {
      invoiceDiscountKind: 'fixed' as const,
      invoiceDiscountPercent: null,
      invoiceDiscountFixedCents: 150,
      invoiceDiscountLabel: 'Promo',
    };
    expect(discountFormFrom(stored)).toEqual({
      kind: 'fixed',
      percent: '',
      amount: '1.50',
      label: 'Promo',
    });
    expect(storedDiscountRule(stored)).toEqual({ kind: 'fixed', fixedCents: 150, label: 'Promo' });
    expect(storedDiscountRule({})).toBeNull();
    expect(
      storedDiscountRule({
        invoiceDiscountKind: 'percent',
        invoiceDiscountPercent: '12.5',
        invoiceDiscountLabel: 'L',
      }),
    ).toEqual({ kind: 'percent', percent: '12.50', label: 'L' });
  });
});

describe('invoice totals', () => {
  it('rounds a percent discount to the cent', () => {
    expect(percentDiscountCents(2000, '12.50')).toBe(250);
    expect(percentDiscountCents(333, '10.00')).toBe(33);
  });

  it('shows the list net of a discounted line and sums the discounts', () => {
    const lines = [
      { totalCents: 900, listNetCents: 1000, discountCents: 100 },
      { totalCents: 500, listNetCents: null, discountCents: 0 },
    ];
    expect(lineListNet(lines[0]!)).toBe(1000);
    expect(lineListNet(lines[1]!)).toBe(500);
    expect(invoiceDiscountTotals(lines)).toEqual({
      listSubtotalCents: 1500,
      discountsTotalCents: 100,
    });
  });

  it('keeps the sign of a credit note discount', () => {
    expect(
      invoiceDiscountTotals([{ totalCents: -900, listNetCents: -1000, discountCents: -100 }]),
    ).toEqual({ listSubtotalCents: -1000, discountsTotalCents: -100 });
  });

  it('is null without a discounted line', () => {
    expect(invoiceDiscountTotals([{ totalCents: 500, discountCents: 0 }])).toBeNull();
  });
});
