// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createInstance } from 'i18next';
import { expect, it } from 'vitest';
import { FIRMWARE_SIGNATURE_REASONS } from '@evtivity/lib/firmware-signature';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import { ApiError } from '../api';
import { getErrorMessage, serverFieldMessage } from '../error-message';

const i18n = createInstance({
  resources: { en: { translation: en }, de: { translation: de } },
});
await i18n.init({ lng: 'en' });

it.each(['en', 'de'])('names no field of the API in a refused signing field (%s)', (lng) => {
  const t = i18n.getFixedT(lng);
  for (const reason of Object.values(FIRMWARE_SIGNATURE_REASONS)) {
    const text = serverFieldMessage(reason, t);
    expect(text).not.toBe(reason);
    expect(text).not.toBe(t('validation.invalidValue'));
    expect(text).not.toContain('signingCertificate');
  }
});

it('says beside the buttons and at the field that the text is no certificate', () => {
  const t = i18n.getFixedT('en');
  const refused = new ApiError(400, {
    error: FIRMWARE_SIGNATURE_REASONS.invalidCertificate,
    code: 'VALIDATION_ERROR',
    details: { field: 'signingCertificate' },
  });
  const message = getErrorMessage(refused, t);
  expect(message).toContain(en.errors.CERTIFICATE_UNREADABLE);
  expect(message).not.toContain('signingCertificate');
});
