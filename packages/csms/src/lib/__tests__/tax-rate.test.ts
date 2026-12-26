// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { percentOfRate, rateOfPercent } from '../tax-rate';

describe('tax rate in percent', () => {
  it.each([
    ['0.19', '19'],
    ['0.07', '7'],
    ['0.055', '5.5'],
    ['0.08875', '8.875'],
    ['0', '0'],
    ['1', '100'],
    ['0.1', '10'],
    ['', ''],
  ])('%s is %s percent, exactly, and back', (rate, percent) => {
    expect(percentOfRate(rate)).toBe(percent);
    expect(rateOfPercent(percent)).toBe(rate);
  });

  it('keeps text that is no number for the check of the form', () => {
    expect(rateOfPercent('abc')).toBe('abc');
    expect(rateOfPercent('19.')).toBe('0.19');
  });
});
