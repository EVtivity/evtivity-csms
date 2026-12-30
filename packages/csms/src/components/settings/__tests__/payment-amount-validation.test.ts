// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, describe, expect, it } from 'vitest';
import i18next, { type TFunction } from 'i18next';
import { preAuthAmountError } from '../payment-amount-validation';

const t = ((key: string, values?: object) =>
  `${key} ${Object.values(values ?? {}).join()}`.trim()) as unknown as TFunction;
const limits = { minCents: 50, maxCents: 1_000_000 };

describe('preAuthAmountError', () => {
  beforeAll(() => i18next.init({ lng: 'en', resources: {} }));

  it('names a limit in the number format of the page', async () => {
    expect(preAuthAmountError('10000.01', t, limits)).toBe('validation.max 10,000.00');
    expect(preAuthAmountError('0.49', t, limits)).toBe('validation.min 0.50');
    await i18next.changeLanguage('de');
    expect(preAuthAmountError('10000.01', t, limits)).toBe('validation.max 10.000,00');
    expect(preAuthAmountError('0.49', t, limits)).toBe('validation.min 0,50');
    await i18next.changeLanguage('en');
  });

  it('takes both limits themselves', () => {
    expect(preAuthAmountError('0.50', t, limits)).toBeUndefined();
    expect(preAuthAmountError('10000', t, limits)).toBeUndefined();
  });
});
