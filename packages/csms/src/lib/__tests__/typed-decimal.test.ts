// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { parseMajorInputToCents } from '@evtivity/lib/currency';
import { readTypedDecimal, UNREADABLE_NUMBER } from '../typed-decimal';

const money = (text: string, language: string) => {
  const read = readTypedDecimal(text, { language, decimalScale: 2 });
  return read.value ?? read.problem;
};

describe('readTypedDecimal', () => {
  it.each([
    // text, en, de
    ['1,234.50', '1234.50', '1234.50'],
    ['1.234,50', '1234.50', '1234.50'],
    ['1 234,50', '1234.50', '1234.50'],
    ['1 234.50', '1234.50', '1234.50'],
    ['1 234,50', '1234.50', '1234.50'],
    ["1'234.50", '1234.50', '1234.50'],
    ['1,234,567.89', '1234567.89', '1234567.89'],
    ['1.234.567,89', '1234567.89', '1234567.89'],
    ['1,234,567', '1234567', '1234567'],
    ['1.234.567', '1234567', '1234567'],
    ['12,5', '12.5', '12.5'],
    ['12.5', '12.5', '12.5'],
    ['0,49', '0.49', '0.49'],
    ['.5', '0.5', '0.5'],
    ['12.', '12', '12'],
    ['007', '7', '7'],
    ['100', '100', '100'],
    ['', '', ''],
    // One separator before three digits: the UI language decides.
    ['1,234', '1234', 'decimals'],
    ['1.234', 'decimals', '1234'],
    // Not clear or not allowed: refused, never cut.
    ['1,23.45', 'unclear', 'unclear'],
    ['1.2.3', 'unclear', 'unclear'],
    ['1,234.50.1', 'unclear', 'unclear'],
    ['12 34', 'unclear', 'unclear'],
    ['1 234 5', 'unclear', 'unclear'],
    ['1 234.567,00', 'unclear', 'unclear'],
    ['1a2', 'unclear', 'unclear'],
    ['1e5', 'unclear', 'unclear'],
    [',', 'unclear', 'unclear'],
    ['-', 'unclear', 'unclear'],
    ['-5', 'negative', 'negative'],
    ['−5', 'negative', 'negative'],
    ['1.2345', 'decimals', 'decimals'],
  ])('%s', (text, en, de) => {
    expect([money(text, 'en'), money(text, 'de')]).toEqual([en, de]);
  });

  it('reads the grouping of the other languages', () => {
    expect(money('1.234', 'es')).toBe('1234');
    expect(money('1,234', 'zh')).toBe('1234');
    expect(money('1,234', 'zh-TW')).toBe('1234');
  });

  it('keeps every decimal without a scale and never groups coordinates', () => {
    expect(readTypedDecimal('0.21525', { language: 'de' }).value).toBe('0.21525');
    expect(readTypedDecimal('52.520', { language: 'de', grouping: false }).value).toBe('52.520');
    expect(
      readTypedDecimal('-74,006', { language: 'en', grouping: false, allowNegative: true }).value,
    ).toBe('-74.006');
  });

  it('reports a text nobody can take for an amount', () => {
    expect(Number(UNREADABLE_NUMBER)).toBeNaN();
    expect(parseMajorInputToCents(UNREADABLE_NUMBER)).toBeNull();
  });
});
