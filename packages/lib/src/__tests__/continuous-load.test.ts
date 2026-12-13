// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  computeMaxContinuousKw,
  continuousLoad,
  continuousRating,
  countryContinuousLoadPercent,
  IEC_CONTINUOUS_LOAD_COUNTRIES,
  IEC_CONTINUOUS_LOAD_PERCENT,
  isContinuousLoadPercentAllowed,
  NEC_CONTINUOUS_LOAD_PERCENT,
} from '@evtivity/load-rules/load-allocation';
import { ISO3166_ALPHA2_TO_ALPHA3 } from '@evtivity/load-rules/country';

describe('Continuous Load (%) (R11)', () => {
  it('defaults to 80 for North America and an unknown or unset country', () => {
    for (const country of ['US', 'USA', 'United States', 'CA', 'Canada', 'MX', 'XX', '', null]) {
      expect(continuousLoad(null, country), String(country)).toEqual({
        percent: NEC_CONTINUOUS_LOAD_PERCENT,
        source: 'country',
      });
    }
    expect(NEC_CONTINUOUS_LOAD_PERCENT).toBe(80);
  });

  it('defaults to 100 for an IEC country, by code or English name', () => {
    for (const country of [
      'DE',
      'deu',
      'Germany',
      'NL',
      'UK',
      'GB',
      'United Kingdom',
      'AU',
      'nz',
    ]) {
      expect(countryContinuousLoadPercent(country), country).toBe(IEC_CONTINUOUS_LOAD_PERCENT);
    }
    expect(IEC_CONTINUOUS_LOAD_PERCENT).toBe(100);
  });

  it('lists only real ISO 3166-1 alpha-2 codes, each once, none of North America', () => {
    expect(new Set(IEC_CONTINUOUS_LOAD_COUNTRIES).size).toBe(IEC_CONTINUOUS_LOAD_COUNTRIES.length);
    for (const code of IEC_CONTINUOUS_LOAD_COUNTRIES) {
      expect(ISO3166_ALPHA2_TO_ALPHA3.has(code), code).toBe(true);
    }
    for (const code of ['US', 'CA', 'MX']) {
      expect(IEC_CONTINUOUS_LOAD_COUNTRIES).not.toContain(code);
    }
  });

  it('takes a set value over the country default', () => {
    expect(continuousLoad(100, 'US')).toEqual({ percent: 100, source: 'set' });
    expect(continuousLoad(70, 'DE')).toEqual({ percent: 70, source: 'set' });
    expect(continuousLoad(50, null)).toEqual({ percent: 50, source: 'set' });
  });

  it('allows whole numbers 50 to 100 only', () => {
    expect(isContinuousLoadPercentAllowed(50)).toBe(true);
    expect(isContinuousLoadPercentAllowed(100)).toBe(true);
    expect(isContinuousLoadPercentAllowed(49)).toBe(false);
    expect(isContinuousLoadPercentAllowed(101)).toBe(false);
    expect(isContinuousLoadPercentAllowed(80.5)).toBe(false);
    expect(isContinuousLoadPercentAllowed(Number.NaN)).toBe(false);
  });

  it('counts a stored value outside the range as not set (the country default)', () => {
    expect(continuousLoad(49, 'US')).toEqual({ percent: 80, source: 'country' });
    expect(continuousLoad(101, 'DE')).toEqual({ percent: 100, source: 'country' });
  });

  it('computes the capacity at the percent in force', () => {
    // Discussion 64: a 115 A three-phase circuit at 230 V is usable at 115 A in Europe.
    const eu = computeMaxContinuousKw(115, 230, 3, continuousLoad(null, 'DE').percent);
    const us = computeMaxContinuousKw(115, 230, 3, continuousLoad(null, 'US').percent);
    expect(eu).toBeCloseTo(79.35);
    expect(us).toBeCloseTo(63.48);
    expect(continuousRating(32, 80)).toBeCloseTo(25.6);
    expect(continuousRating(32, 100)).toBe(32);
  });
});
