// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, describe, expect, it } from 'vitest';
import i18next from 'i18next';
import en from '../../i18n/locales/en.json';
import de from '../../i18n/locales/de.json';
import {
  reservationFeeLabel,
  cancellationFeeWarning,
  formatWindow,
  noShowFeeNote,
} from '../reservation-fee';

beforeAll(async () => {
  await i18next.init({
    lng: 'en',
    resources: { en: { translation: en }, de: { translation: de } },
  });
});

describe('cancellationFeeWarning', () => {
  it('TC-T3-25 shows the gross fee the driver is charged with the tax it includes', async () => {
    await i18next.changeLanguage('en');
    // 300 net at 19 % is charged 357; the warning shows 357, not 300 plus tax.
    expect(cancellationFeeWarning(i18next.t, { grossCents: 357, taxRate: 0.19 }, 'EUR')).toBe(
      'A cancellation fee of €3.57 incl. 19% tax will be charged to your default payment method.',
    );
    expect(reservationFeeLabel(i18next.t, { grossCents: 300, taxRate: 0.19 }, 'EUR')).toBe(
      '€3.00 incl. 19% tax',
    );
  });

  it('shows the amount alone without tax', async () => {
    await i18next.changeLanguage('en');
    expect(reservationFeeLabel(i18next.t, { grossCents: 500, taxRate: 0 }, 'USD')).toBe('$5.00');
  });

  it('localizes the label', async () => {
    await i18next.changeLanguage('de');
    expect(reservationFeeLabel(i18next.t, { grossCents: 357, taxRate: 0.19 }, 'EUR')).toBe(
      '3,57 € inkl. 19 % Steuer',
    );
    await i18next.changeLanguage('en');
  });
});

describe('noShowFeeNote', () => {
  it('names what an unused reservation costs, tax included', async () => {
    await i18next.changeLanguage('en');
    expect(noShowFeeNote(i18next.t, { grossCents: 357, taxRate: 0.19 }, 'EUR')).toBe(
      'The reservation fee runs from the start of the reservation until you start charging. If you do not come before it expires, you pay €3.57 incl. 19% tax.',
    );
  });
});

describe('formatWindow', () => {
  it.each([
    [1440, '24 hours'],
    [60, '1 hour'],
    [90, '1.5 hours'],
    [45, '45 minutes'],
    [1, '1 minute'],
  ])('%d minutes: %s', async (minutes, text) => {
    await i18next.changeLanguage('en');
    expect(formatWindow(i18next.t, minutes)).toBe(text);
  });
});
