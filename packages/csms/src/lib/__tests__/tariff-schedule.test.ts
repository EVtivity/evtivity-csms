// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { tariffCostFormula } from '@/lib/tariff-schedule';

const t = ((key: string, opts?: { price?: string }) =>
  opts?.price != null
    ? `${opts.price}[${key.split('.').at(-1) ?? ''}]`
    : key) as unknown as TFunction;

const NOTHING = {
  pricePerKwh: null,
  pricePerMinute: null,
  pricePerSession: null,
  idleFeePricePerMinute: null,
  reservationFeePerMinute: null,
};

describe('tariffCostFormula', () => {
  it('is free only when nothing at all is charged', () => {
    expect(tariffCostFormula(NOTHING, t, 'USD')).toBe('pricing.free');
    expect(tariffCostFormula({ ...NOTHING, pricePerKwh: '0.00' }, t, 'USD')).toBe('pricing.free');
  });

  it.each([
    ['idleFeePricePerMinute', 'idle'],
    ['reservationFeePerMinute', 'reservation'],
  ])('a tariff with only %s is not free', (field, part) => {
    const text = tariffCostFormula({ ...NOTHING, [field]: '0.50' }, t, 'USD');
    expect(text).toContain(`[${part}]`);
    expect(text).toMatch(/^USD /);
  });

  it('names every price once, through the translations', () => {
    const text = tariffCostFormula(
      {
        pricePerKwh: '0.3',
        pricePerMinute: '0.1',
        pricePerSession: '1',
        idleFeePricePerMinute: '0.2',
        reservationFeePerMinute: '0.4',
      },
      t,
      undefined,
    );
    expect(text.split(' + ').map((part) => /\[(\w+)\]/.exec(part)?.[1])).toEqual([
      'energy',
      'time',
      'session',
      'idle',
      'reservation',
    ]);
  });
});
