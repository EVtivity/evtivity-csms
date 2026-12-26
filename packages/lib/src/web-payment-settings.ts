// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Company settings of dynamic QR code payments (OCPP 2.1 C25), edited in
 * Settings > Payment > Dynamic QR Codes: the EVSE hold after a valid scan
 * (NotifyWebPaymentStarted) and the defaults a station gets when an operator
 * enables or rotates its dynamic QR codes (WebPaymentsCtrlr).
 */

export const WEB_PAYMENT_HOLD_ENABLED_KEY = 'webPayments.holdEvse.enabled';
export const WEB_PAYMENT_HOLD_SECONDS_KEY = 'webPayments.holdEvse.seconds';
export const WEB_PAYMENT_QR_VALIDITY_KEY = 'webPayments.qr.validitySeconds';
export const WEB_PAYMENT_QR_LENGTH_KEY = 'webPayments.qr.length';
export const WEB_PAYMENT_QR_QUALITY_KEY = 'webPayments.qr.codeQuality';

export const WEB_PAYMENT_SETTING_KEYS = [
  WEB_PAYMENT_HOLD_ENABLED_KEY,
  WEB_PAYMENT_HOLD_SECONDS_KEY,
  WEB_PAYMENT_QR_VALIDITY_KEY,
  WEB_PAYMENT_QR_LENGTH_KEY,
  WEB_PAYMENT_QR_QUALITY_KEY,
] as const;

/** 30 to 300 seconds, inside the 600 s scan token life. */
export const WEB_PAYMENT_HOLD_SECONDS_RANGE = { min: 30, max: 300 } as const;
export const WEB_PAYMENT_HOLD_SECONDS_DEFAULT = 180;
/** WebPaymentsCtrlr.ValidityTime, 6 to 3600 seconds (OCPP 2.1 part 2, 2.4.2). */
export const WEB_PAYMENT_QR_VALIDITY_RANGE = { min: 6, max: 3600 } as const;
/** WebPaymentsCtrlr.Length, at least 6 characters. */
export const WEB_PAYMENT_QR_LENGTH_RANGE = { min: 6, max: 32 } as const;

/** WebPaymentsCtrlr.QRCodeQuality, the QR error correction level. */
export const QR_CODE_QUALITIES = ['Low', 'Medium', 'Quartile', 'High'] as const;
export type QrCodeQuality = (typeof QR_CODE_QUALITIES)[number];

export interface WebPaymentSettings {
  holdEnabled: boolean;
  holdSeconds: number;
  qrValiditySeconds: number;
  qrLength: number;
  /** null: the station keeps its own QR code quality. */
  qrCodeQuality: QrCodeQuality | null;
}

/**
 * The seeded values (hold on). A missing or broken
 * hold switch still reads as off (`resolveWebPaymentSettings`).
 */
export const WEB_PAYMENT_SETTING_DEFAULTS: Readonly<WebPaymentSettings> = Object.freeze({
  holdEnabled: true,
  holdSeconds: WEB_PAYMENT_HOLD_SECONDS_DEFAULT,
  qrValiditySeconds: 60,
  qrLength: 8,
  qrCodeQuality: null,
});

export function isWebPaymentSettingKey(key: string): boolean {
  return (WEB_PAYMENT_SETTING_KEYS as readonly string[]).includes(key);
}

export function isQrCodeQuality(value: unknown): value is QrCodeQuality {
  return typeof value === 'string' && (QR_CODE_QUALITIES as readonly string[]).includes(value);
}

function wholeNumberIn(value: unknown, range: { min: number; max: number }): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max
  );
}

const RANGES: Readonly<Record<string, { min: number; max: number }>> = {
  [WEB_PAYMENT_HOLD_SECONDS_KEY]: WEB_PAYMENT_HOLD_SECONDS_RANGE,
  [WEB_PAYMENT_QR_VALIDITY_KEY]: WEB_PAYMENT_QR_VALIDITY_RANGE,
  [WEB_PAYMENT_QR_LENGTH_KEY]: WEB_PAYMENT_QR_LENGTH_RANGE,
};

/** Whether a value may be stored for a web payment key (the settings PUT and PATCH). */
export function isValidWebPaymentSetting(key: string, value: unknown): boolean {
  if (key === WEB_PAYMENT_HOLD_ENABLED_KEY) return typeof value === 'boolean';
  if (key === WEB_PAYMENT_QR_QUALITY_KEY) return value === '' || isQrCodeQuality(value);
  const range = RANGES[key];
  return range != null && wholeNumberIn(value, range);
}

/** The 400 message for a refused web payment setting value. */
export function webPaymentSettingError(key: string): string {
  if (key === WEB_PAYMENT_HOLD_ENABLED_KEY) return `${key} must be true or false`;
  if (key === WEB_PAYMENT_QR_QUALITY_KEY) {
    return `${key} must be empty or one of: ${QR_CODE_QUALITIES.join(', ')}`;
  }
  const range = RANGES[key];
  if (range == null) return `${key} has an invalid value`;
  return `${key} must be a whole number from ${String(range.min)} to ${String(range.max)}`;
}

/**
 * The settings from stored rows (key to value). A missing or invalid value
 * reads as its default, except the hold switch: only the boolean true turns
 * the hold on, so a missing or broken row never holds an EVSE.
 */
export function resolveWebPaymentSettings(
  rows: Readonly<Record<string, unknown>>,
): WebPaymentSettings {
  const d = WEB_PAYMENT_SETTING_DEFAULTS;
  const hold = rows[WEB_PAYMENT_HOLD_SECONDS_KEY];
  const validity = rows[WEB_PAYMENT_QR_VALIDITY_KEY];
  const length = rows[WEB_PAYMENT_QR_LENGTH_KEY];
  const quality = rows[WEB_PAYMENT_QR_QUALITY_KEY];
  return {
    holdEnabled: rows[WEB_PAYMENT_HOLD_ENABLED_KEY] === true,
    holdSeconds: wholeNumberIn(hold, WEB_PAYMENT_HOLD_SECONDS_RANGE) ? hold : d.holdSeconds,
    qrValiditySeconds: wholeNumberIn(validity, WEB_PAYMENT_QR_VALIDITY_RANGE)
      ? validity
      : d.qrValiditySeconds,
    qrLength: wholeNumberIn(length, WEB_PAYMENT_QR_LENGTH_RANGE) ? length : d.qrLength,
    qrCodeQuality: isQrCodeQuality(quality) ? quality : null,
  };
}

/** The hold time sent to the station, always inside 30 to 300 seconds. */
export function clampHoldSeconds(seconds: number): number {
  const { min, max } = WEB_PAYMENT_HOLD_SECONDS_RANGE;
  if (!Number.isFinite(seconds)) return WEB_PAYMENT_HOLD_SECONDS_DEFAULT;
  return Math.min(max, Math.max(min, Math.round(seconds)));
}

/** The most stations one site batch of dynamic QR code changes takes. */
export const SITE_WEB_PAYMENT_BATCH_MAX = 500;
