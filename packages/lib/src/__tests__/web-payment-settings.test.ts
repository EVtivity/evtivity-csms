// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  WEB_PAYMENT_HOLD_ENABLED_KEY,
  WEB_PAYMENT_HOLD_SECONDS_KEY,
  WEB_PAYMENT_QR_LENGTH_KEY,
  WEB_PAYMENT_QR_QUALITY_KEY,
  WEB_PAYMENT_QR_VALIDITY_KEY,
  WEB_PAYMENT_SETTING_DEFAULTS,
  clampHoldSeconds,
  isValidWebPaymentSetting,
  isWebPaymentSettingKey,
  resolveWebPaymentSettings,
  webPaymentSettingError,
} from '../web-payment-settings.js';
import { matchTotpV1Interval, totpV1, verifyTotpV1 } from '../web-payment-totp.js';

describe('web payment settings', () => {
  it('seeds the hold on at 180 s, 60 s codes of 8 characters and no quality', () => {
    expect(WEB_PAYMENT_SETTING_DEFAULTS).toEqual({
      holdEnabled: true,
      holdSeconds: 180,
      qrValiditySeconds: 60,
      qrLength: 8,
      qrCodeQuality: null,
    });
  });

  it('reads a missing hold switch as off, never as the seeded on', () => {
    expect(resolveWebPaymentSettings({})).toEqual({
      ...WEB_PAYMENT_SETTING_DEFAULTS,
      holdEnabled: false,
    });
  });

  it('turns the hold on only for the boolean true', () => {
    for (const value of ['true', 1, 'yes', null, {}]) {
      expect(resolveWebPaymentSettings({ [WEB_PAYMENT_HOLD_ENABLED_KEY]: value }).holdEnabled).toBe(
        false,
      );
    }
    expect(resolveWebPaymentSettings({ [WEB_PAYMENT_HOLD_ENABLED_KEY]: true }).holdEnabled).toBe(
      true,
    );
  });

  it('reads an out-of-range or broken stored value as its default', () => {
    const resolved = resolveWebPaymentSettings({
      [WEB_PAYMENT_HOLD_SECONDS_KEY]: 301,
      [WEB_PAYMENT_QR_VALIDITY_KEY]: 5,
      [WEB_PAYMENT_QR_LENGTH_KEY]: 6.5,
      [WEB_PAYMENT_QR_QUALITY_KEY]: 'Best',
    });
    expect(resolved).toEqual({ ...WEB_PAYMENT_SETTING_DEFAULTS, holdEnabled: false });
    expect(
      resolveWebPaymentSettings({
        [WEB_PAYMENT_HOLD_SECONDS_KEY]: 30,
        [WEB_PAYMENT_QR_VALIDITY_KEY]: 3600,
        [WEB_PAYMENT_QR_LENGTH_KEY]: 32,
        [WEB_PAYMENT_QR_QUALITY_KEY]: 'Quartile',
      }),
    ).toMatchObject({
      holdSeconds: 30,
      qrValiditySeconds: 3600,
      qrLength: 32,
      qrCodeQuality: 'Quartile',
    });
  });

  it('accepts only values inside each range on write', () => {
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_ENABLED_KEY, false)).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_ENABLED_KEY, 'false')).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_SECONDS_KEY, 29)).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_SECONDS_KEY, 30)).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_SECONDS_KEY, 300)).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_HOLD_SECONDS_KEY, 301)).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_VALIDITY_KEY, 6)).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_VALIDITY_KEY, 3601)).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_LENGTH_KEY, 5)).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_LENGTH_KEY, 33)).toBe(false);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_QUALITY_KEY, '')).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_QUALITY_KEY, 'High')).toBe(true);
    expect(isValidWebPaymentSetting(WEB_PAYMENT_QR_QUALITY_KEY, 'high')).toBe(false);
    expect(isValidWebPaymentSetting('webPayments.other', 1)).toBe(false);
    expect(isWebPaymentSettingKey(WEB_PAYMENT_QR_LENGTH_KEY)).toBe(true);
    expect(isWebPaymentSettingKey('payments.provider')).toBe(false);
    expect(webPaymentSettingError(WEB_PAYMENT_HOLD_SECONDS_KEY)).toBe(
      'webPayments.holdEvse.seconds must be a whole number from 30 to 300',
    );
  });

  it('keeps the hold seconds sent to a station inside 30 to 300', () => {
    expect(clampHoldSeconds(10)).toBe(30);
    expect(clampHoldSeconds(250)).toBe(250);
    expect(clampHoldSeconds(9999)).toBe(300);
    expect(clampHoldSeconds(Number.NaN)).toBe(180);
  });
});

describe('matchTotpV1Interval', () => {
  const params = { sharedSecret: 'qr-shared-secret-1', validitySeconds: 30, length: 8 };
  const NOW = 1_790_000_000_000;
  const current = BigInt(Math.floor(NOW / 1000 / 30));

  it('returns the interval of the current, previous or next code, else null', () => {
    expect(matchTotpV1Interval(totpV1(params, NOW), params, NOW)).toBe(current);
    expect(matchTotpV1Interval(totpV1(params, NOW - 30_000), params, NOW)).toBe(current - 1n);
    expect(matchTotpV1Interval(totpV1(params, NOW + 30_000), params, NOW)).toBe(current + 1n);
    expect(matchTotpV1Interval(totpV1(params, NOW - 60_000), params, NOW)).toBeNull();
    expect(verifyTotpV1(totpV1(params, NOW - 60_000), params, NOW)).toBe(false);
  });
});
