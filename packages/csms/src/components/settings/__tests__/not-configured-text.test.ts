// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createInstance } from 'i18next';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/locales/en.json';
import { notConfiguredText } from '../payment-provider-errors';

const i18n = createInstance({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});
await i18n.init();

describe('notConfiguredText', () => {
  it('names each field that is not stored', () => {
    expect(
      notConfiguredText(i18n.t, 'settings.adyenNotConfiguredForPayments', [
        en.settings.adyenMerchantAccount,
        en.settings.adyenClientKey,
      ]),
    ).toBe(
      'Adyen cannot be selected for payments until these are saved: Merchant Account, Client Key.',
    );
  });

  it('names no field when every one is stored', () => {
    expect(notConfiguredText(i18n.t, 'settings.stripeWebhookNotConfigured', [])).toBe(
      en.errors.PAYMENT_PROVIDER_NOT_CONFIGURED,
    );
  });
});
