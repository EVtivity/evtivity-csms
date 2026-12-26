// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { currentTimezone } from '@evtivity/lib/timezone-names';
import { eq, inArray } from 'drizzle-orm';
import {
  settingText,
  COMPANY_BANK_ACCOUNT_HOLDER_KEY,
  COMPANY_BANK_NAME_KEY,
  COMPANY_BIC_KEY,
  COMPANY_IBAN_KEY,
  INVOICE_EPC_QR_ENABLED_KEY,
  createLogger,
  DEFAULT_CURRENCY,
  DEFAULT_PRICE_DISPLAY,
  DEFAULT_DISTANCE_UNIT,
  DEFAULT_DRIVER_LANGUAGE,
  DEFAULT_TIMEZONE,
  DEFAULT_TAX_BASIS,
  readDriverDefaults,
  SYSTEM_DISTANCE_UNIT_KEY,
  SYSTEM_DRIVER_LANGUAGE_KEY,
  SYSTEM_TIMEZONE_KEY,
  type DriverDefaults,
  isPriceDisplay,
  isSupportedCurrency,
  isTaxBasis,
  normalizeInvoicePaymentSetting,
  type PriceDisplay,
  toIso3166Alpha2,
  type TaxBasis,
} from '@evtivity/lib';
import {
  COMPANY_WEEK_START_KEY,
  DEFAULT_WEEK_START,
  isWeekStart,
  type WeekStart,
} from '@evtivity/lib/report-period';
import { db } from '../config.js';
import { settings } from '../schema/settings.js';

const logger = createLogger('system-settings');

const TTL_MS = 60_000;

let cachedTimezone: string | undefined;
let cachedAt = 0;

let cachedCurrency: string | undefined;
let cachedCurrencyAt = 0;

let cachedPriceDisplay: PriceDisplay | undefined;
let cachedPriceDisplayAt = 0;

let cachedTaxBasis: TaxBasis | undefined;
let cachedTaxBasisAt = 0;
let cachedWeekStart: WeekStart | undefined;
let cachedWeekStartAt = 0;

let cachedCountry: string | null | undefined;
let cachedCountryAt = 0;

let cachedCompanyName: string | undefined;
let cachedCompanyNameAt = 0;

let cachedSupportPhone: string | undefined;
let cachedSupportPhoneAt = 0;

let cachedInvoicePayment: InvoicePaymentSettings | undefined;
let cachedInvoicePaymentAt = 0;

let cachedDriverDefaults: DriverDefaults | undefined;
let cachedDriverDefaultsAt = 0;

/**
 * Cached reader for the `system.timezone` setting. Used by dashboard
 * endpoints that aggregate sessions by day in the operator's local
 * time. Falls back to America/New_York when unset, unknown or on error.
 */
export async function getSystemTimezone(): Promise<string> {
  const now = Date.now();
  if (cachedTimezone !== undefined && now - cachedAt < TTL_MS) {
    return cachedTimezone;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'system.timezone'));

    cachedTimezone =
      (typeof row?.value === 'string' ? currentTimezone(row.value) : null) ?? DEFAULT_TIMEZONE;
    cachedAt = now;
    return cachedTimezone;
  } catch (err) {
    logger.warn(
      { err, key: 'system.timezone' },
      'getSystemTimezone failed, using the cached value or default',
    );
    return cachedTimezone ?? DEFAULT_TIMEZONE;
  }
}

/**
 * Cached reader for the `company.currency` setting: the one currency the
 * platform bills and reports in. Falls back to DEFAULT_CURRENCY when the
 * setting is unset or not a supported two-decimal currency, and on error.
 */
export async function getCompanyCurrency(): Promise<string> {
  const now = Date.now();
  if (cachedCurrency !== undefined && now - cachedCurrencyAt < TTL_MS) {
    return cachedCurrency;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.currency'));

    const code = typeof row?.value === 'string' ? row.value.toUpperCase() : null;
    cachedCurrency = isSupportedCurrency(code) ? code : DEFAULT_CURRENCY;
    cachedCurrencyAt = now;
    return cachedCurrency;
  } catch (err) {
    logger.warn(
      { err, key: 'company.currency' },
      'getCompanyCurrency failed, using the cached value or default',
    );
    return cachedCurrency ?? DEFAULT_CURRENCY;
  }
}

/**
 * Cached reader for the `company.priceDisplay` setting: whether drivers see
 * prices including ('gross') or excluding ('net') tax unless they choose
 * otherwise. Falls back to DEFAULT_PRICE_DISPLAY when unset or invalid, and on
 * error.
 */
export async function getCompanyPriceDisplay(): Promise<PriceDisplay> {
  const now = Date.now();
  if (cachedPriceDisplay !== undefined && now - cachedPriceDisplayAt < TTL_MS) {
    return cachedPriceDisplay;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.priceDisplay'));

    cachedPriceDisplay = isPriceDisplay(row?.value) ? row.value : DEFAULT_PRICE_DISPLAY;
    cachedPriceDisplayAt = now;
    return cachedPriceDisplay;
  } catch (err) {
    logger.warn(
      { err, key: 'company.priceDisplay' },
      'getCompanyPriceDisplay failed, using the cached value or default',
    );
    return cachedPriceDisplay ?? DEFAULT_PRICE_DISPLAY;
  }
}

/**
 * Cached reader for the `company.taxBasis` setting: whether tariff prices are
 * entered excluding ('net') or including ('gross') tax. A session stamps it
 * with its tariff snapshot and is priced in it. Falls back to
 * DEFAULT_TAX_BASIS when unset or invalid, and on error.
 */
export async function getCompanyTaxBasis(): Promise<TaxBasis> {
  const now = Date.now();
  if (cachedTaxBasis !== undefined && now - cachedTaxBasisAt < TTL_MS) {
    return cachedTaxBasis;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.taxBasis'));

    cachedTaxBasis = isTaxBasis(row?.value) ? row.value : DEFAULT_TAX_BASIS;
    cachedTaxBasisAt = now;
    return cachedTaxBasis;
  } catch (err) {
    logger.warn(
      { err, key: 'company.taxBasis' },
      'getCompanyTaxBasis failed, using the cached value or default',
    );
    return cachedTaxBasis ?? DEFAULT_TAX_BASIS;
  }
}

/**
 * Cached reader for `company.weekStart` (Settings > Company), the first day of
 * a report week. Falls back to monday when unset or invalid, and on error.
 */
export async function getCompanyWeekStart(): Promise<WeekStart> {
  const now = Date.now();
  if (cachedWeekStart !== undefined && now - cachedWeekStartAt < TTL_MS) return cachedWeekStart;
  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, COMPANY_WEEK_START_KEY));
    cachedWeekStart = isWeekStart(row?.value) ? row.value : DEFAULT_WEEK_START;
    cachedWeekStartAt = now;
    return cachedWeekStart;
  } catch (err) {
    logger.warn(
      { err, key: COMPANY_WEEK_START_KEY },
      'getCompanyWeekStart failed, using the cached value or default',
    );
    return cachedWeekStart ?? DEFAULT_WEEK_START;
  }
}

/**
 * Cached reader for the `company.country` setting (ISO 3166-1 alpha-2, such
 * as `US`), the country payment providers use for the methods they offer.
 * Null when unset or not a two-letter code, and on error without a cached value.
 */
export async function getCompanyCountry(): Promise<string | null> {
  const now = Date.now();
  if (cachedCountry !== undefined && now - cachedCountryAt < TTL_MS) {
    return cachedCountry;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.country'));

    // Older installs hold free text ("Germany"): read it as its ISO code.
    cachedCountry = typeof row?.value === 'string' ? toIso3166Alpha2(row.value) : null;
    cachedCountryAt = now;
    return cachedCountry;
  } catch (err) {
    logger.warn(
      { err, key: 'company.country' },
      'getCompanyCountry failed, using the cached value or default',
    );
    return cachedCountry ?? null;
  }
}

/** The company name shown when nothing is stored. */
export const DEFAULT_COMPANY_NAME = 'EVtivity';

/**
 * Cached reader for the `company.name` setting (Settings > Company), the name
 * passkey prompts show. Falls back to DEFAULT_COMPANY_NAME when unset or empty,
 * and on error without a cached value.
 */
export async function getCompanyName(): Promise<string> {
  const now = Date.now();
  if (cachedCompanyName !== undefined && now - cachedCompanyNameAt < TTL_MS) {
    return cachedCompanyName;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.name'));

    const name = settingText(row?.value)?.trim() ?? '';
    cachedCompanyName = name !== '' ? name : DEFAULT_COMPANY_NAME;
    cachedCompanyNameAt = now;
    return cachedCompanyName;
  } catch (err) {
    logger.warn(
      { err, key: 'company.name' },
      'getCompanyName failed, using the cached value or default',
    );
    return cachedCompanyName ?? DEFAULT_COMPANY_NAME;
  }
}

/**
 * Cached reader for the `company.supportPhone` setting (the `{{supportPhone}}`
 * of station screens). Empty when unset, and on error without a cached value.
 */
export async function getCompanySupportPhone(): Promise<string> {
  const now = Date.now();
  if (cachedSupportPhone !== undefined && now - cachedSupportPhoneAt < TTL_MS) {
    return cachedSupportPhone;
  }

  try {
    const [row] = await db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, 'company.supportPhone'));

    cachedSupportPhone = settingText(row?.value)?.trim() ?? '';
    cachedSupportPhoneAt = now;
    return cachedSupportPhone;
  } catch (err) {
    logger.warn(
      { err, key: 'company.supportPhone' },
      'getCompanySupportPhone failed, using the cached value or default',
    );
    return cachedSupportPhone ?? '';
  }
}

/** The bank details printed in the invoice PDF payment block. Unset values are null. */
export interface InvoicePaymentSettings {
  accountHolder: string | null;
  iban: string | null;
  bic: string | null;
  bankName: string | null;
  /** Print the EPC QR code on open EUR invoices (`invoice.epcQrEnabled`, default true). */
  epcQrEnabled: boolean;
}

const INVOICE_PAYMENT_KEYS = [
  COMPANY_BANK_ACCOUNT_HOLDER_KEY,
  COMPANY_IBAN_KEY,
  COMPANY_BIC_KEY,
  COMPANY_BANK_NAME_KEY,
  INVOICE_EPC_QR_ENABLED_KEY,
];

/** The bank details from the settings rows (key to value); invalid or empty values are null. */
export function readInvoicePaymentSettings(
  values: Record<string, unknown>,
): InvoicePaymentSettings {
  const text = (
    key:
      | typeof COMPANY_BANK_ACCOUNT_HOLDER_KEY
      | typeof COMPANY_IBAN_KEY
      | typeof COMPANY_BIC_KEY
      | typeof COMPANY_BANK_NAME_KEY,
  ): string | null => {
    const value = normalizeInvoicePaymentSetting(key, values[key] ?? '');
    return value != null && value !== '' ? value : null;
  };
  return {
    accountHolder: text(COMPANY_BANK_ACCOUNT_HOLDER_KEY),
    iban: text(COMPANY_IBAN_KEY),
    bic: text(COMPANY_BIC_KEY),
    bankName: text(COMPANY_BANK_NAME_KEY),
    epcQrEnabled: values[INVOICE_EPC_QR_ENABLED_KEY] !== false,
  };
}

const NO_INVOICE_PAYMENT: InvoicePaymentSettings = {
  accountHolder: null,
  iban: null,
  bic: null,
  bankName: null,
  epcQrEnabled: true,
};

/**
 * Cached reader (60 s) for the invoice payment settings: `company.bankAccountHolder`,
 * `company.iban`, `company.bic`, `company.bankName` and `invoice.epcQrEnabled`.
 * On error: the cached value, else no bank details (the PDF leaves the block out).
 */
export async function getInvoicePaymentSettings(): Promise<InvoicePaymentSettings> {
  const now = Date.now();
  if (cachedInvoicePayment !== undefined && now - cachedInvoicePaymentAt < TTL_MS) {
    return cachedInvoicePayment;
  }

  try {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(inArray(settings.key, INVOICE_PAYMENT_KEYS));
    const values: Record<string, unknown> = {};
    for (const row of rows) values[row.key] = row.value;
    cachedInvoicePayment = readInvoicePaymentSettings(values);
    cachedInvoicePaymentAt = now;
    return cachedInvoicePayment;
  } catch (err) {
    logger.warn(
      { err, keys: INVOICE_PAYMENT_KEYS },
      'getInvoicePaymentSettings failed, using the cached value or none',
    );
    return cachedInvoicePayment ?? NO_INVOICE_PAYMENT;
  }
}

const DRIVER_DEFAULT_KEYS = [
  SYSTEM_TIMEZONE_KEY,
  SYSTEM_DISTANCE_UNIT_KEY,
  SYSTEM_DRIVER_LANGUAGE_KEY,
];

const FALLBACK_DRIVER_DEFAULTS: DriverDefaults = {
  timezone: DEFAULT_TIMEZONE,
  distanceUnit: DEFAULT_DISTANCE_UNIT,
  language: DEFAULT_DRIVER_LANGUAGE,
};

/**
 * Cached reader (60 s) for the preferences a new driver starts with:
 * `system.timezone`, `system.distanceUnit` and `system.driverLanguage`. An
 * unset or invalid value falls back to America/New_York, miles and en; on
 * error the cached value, else those fallbacks.
 */
export async function getDriverDefaults(): Promise<DriverDefaults> {
  const now = Date.now();
  if (cachedDriverDefaults !== undefined && now - cachedDriverDefaultsAt < TTL_MS) {
    return cachedDriverDefaults;
  }

  try {
    const rows = await db
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(inArray(settings.key, DRIVER_DEFAULT_KEYS));
    const values: Record<string, unknown> = {};
    for (const row of rows) values[row.key] = row.value;
    cachedDriverDefaults = readDriverDefaults(values);
    cachedDriverDefaultsAt = now;
    return cachedDriverDefaults;
  } catch (err) {
    logger.warn(
      { err, keys: DRIVER_DEFAULT_KEYS },
      'getDriverDefaults failed, using the cached value or defaults',
    );
    return cachedDriverDefaults ?? FALLBACK_DRIVER_DEFAULTS;
  }
}

export function clearSystemSettingsCache(): void {
  cachedDriverDefaults = undefined;
  cachedDriverDefaultsAt = 0;
  cachedInvoicePayment = undefined;
  cachedInvoicePaymentAt = 0;
  cachedTimezone = undefined;
  cachedAt = 0;
  cachedCurrency = undefined;
  cachedCurrencyAt = 0;
  cachedPriceDisplay = undefined;
  cachedPriceDisplayAt = 0;
  cachedTaxBasis = undefined;
  cachedTaxBasisAt = 0;
  cachedWeekStart = undefined;
  cachedWeekStartAt = 0;
  cachedCountry = undefined;
  cachedCountryAt = 0;
  cachedCompanyName = undefined;
  cachedCompanyNameAt = 0;
  cachedSupportPhone = undefined;
  cachedSupportPhoneAt = 0;
}
