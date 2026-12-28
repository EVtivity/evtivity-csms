// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { resolveLocale } from './number.js';

// How a tariff price is entered and shown, with or without tax. The part of `price-display.ts` the
// mobile app has too (a generated copy); everything else about tax is there.

export const TAX_BASES = ['net', 'gross'] as const;

/** How tariff prices are entered and stored: excluding ('net') or including ('gross') tax. */
export type TaxBasis = (typeof TAX_BASES)[number];

/** Used when the company setting company.taxBasis is not set. Today's behavior. */
export const DEFAULT_TAX_BASIS: TaxBasis = 'net';

export function isTaxBasis(value: unknown): value is TaxBasis {
  return typeof value === 'string' && (TAX_BASES as readonly string[]).includes(value);
}

/** A stored tax basis, or the default for a value that is not one (null on older rows). */
export function resolveTaxBasis(value: unknown): TaxBasis {
  return isTaxBasis(value) ? value : DEFAULT_TAX_BASIS;
}

export const PRICE_DISPLAYS = ['gross', 'net'] as const;

export type PriceDisplay = (typeof PRICE_DISPLAYS)[number];

/** Used when neither the driver nor the company setting company.priceDisplay is set. */
export const DEFAULT_PRICE_DISPLAY: PriceDisplay = 'net';

export function isPriceDisplay(value: unknown): value is PriceDisplay {
  return typeof value === 'string' && (PRICE_DISPLAYS as readonly string[]).includes(value);
}

/** The driver's choice, else the company setting, else the default. */
export function resolvePriceDisplay(driverValue: unknown, companyValue: unknown): PriceDisplay {
  if (isPriceDisplay(driverValue)) return driverValue;
  if (isPriceDisplay(companyValue)) return companyValue;
  return DEFAULT_PRICE_DISPLAY;
}

/**
 * A tariff unit price excluding tax. On the 'net' basis that is the stored
 * price; on the 'gross' basis the stored price includes the tax rate (a
 * decimal, 0.19), which is taken out. Not rounded: formatUnitPrice rounds
 * for display (2 to 4 fraction digits) and protocol encoders round as they
 * require.
 */
export function netUnitPrice(price: number, taxRate: number, basis: TaxBasis): number {
  return basis === 'gross' ? price / (1 + taxRate) : price;
}

/** A tariff unit price including tax: the stored price on the 'gross' basis, else with the rate added. */
export function grossUnitPrice(price: number, taxRate: number, basis: TaxBasis): number {
  return basis === 'gross' ? price : price * (1 + taxRate);
}

/**
 * A stored tariff price as shown: including tax for the 'gross' display,
 * excluding it for 'net', whichever basis the price was entered in.
 */
export function priceForDisplay(
  price: number,
  taxRate: number,
  priceDisplay: PriceDisplay,
  basis: TaxBasis,
): number {
  return priceDisplay === 'gross'
    ? grossUnitPrice(price, taxRate, basis)
    : netUnitPrice(price, taxRate, basis);
}

/**
 * A tax rate fraction as a percentage number (0.19 -> 19). Rounded to 4
 * decimals, so float noise (0.19 * 100 = 19.000000000000004) does not leak
 * into protocol payloads (OCPI `vat`, 2.3.0 TaxAmount `percentage`).
 */
export function vatPercentFromFraction(taxRate: number): number {
  return Math.round(taxRate * 100 * 10_000) / 10_000;
}

/**
 * The one tax rate formatter: a rate fraction (0.19) as a percentage number in
 * the locale, with at most 2 fraction digits and no trailing zeros: "19",
 * "7.5" (en), "7,5" (de). The percent sign belongs to the localized text
 * around it ("incl. {{rate}}% tax", "{rate} %"), so each language places it.
 */
export function formatTaxRatePercent(taxRate: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(resolveLocale(locale), { maximumFractionDigits: 2 }).format(
    vatPercentFromFraction(taxRate),
  );
}

/**
 * Whether a session cost contains tax, from the tax stored with it
 * (charging_sessions.tax_cents, written with every cost): an amount above 0
 * whose stored tax is above 0. Portal lists and the guest page gate their
 * "incl. tax" labels on it, so a session whose tariffs charged no tax (or a
 * free session) never reads "incl. tax".
 */
export function costContainsTax(
  costCents: number | null | undefined,
  taxCents: number | null | undefined,
): boolean {
  return costCents != null && costCents > 0 && taxCents != null && taxCents > 0;
}
