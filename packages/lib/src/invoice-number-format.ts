// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_LABELS } from './invoice-labels.js';
import type { InvoiceLanguage } from './invoice-labels.js';
import type { InvoiceNumberFormat } from './invoice-template-document.js';

/**
 * Amounts and numbers on an invoice: the invoice language decides the place
 * of the currency symbol and the minus sign, the template's number format the
 * group and decimal characters. Browser-safe (`@evtivity/lib/invoice-number-format`).
 */

const NARROW_NO_BREAK_SPACE = ' ';
const NO_BREAK_SPACE = ' ';

/** Group and decimal characters per format; null keeps the language's own. */
const PUNCTUATION: Record<InvoiceNumberFormat, { group: string; decimal: string } | null> = {
  language: null,
  dotComma: { group: '.', decimal: ',' },
  commaDot: { group: ',', decimal: '.' },
  // U+00A0: Helvetica's WinAnsi set has no U+202F.
  spaceComma: { group: NO_BREAK_SPACE, decimal: ',' },
  apostropheDot: { group: "'", decimal: '.' },
};

function joinParts(parts: Intl.NumberFormatPart[], format: InvoiceNumberFormat): string {
  const punctuation = PUNCTUATION[format];
  return parts
    .map((part) => {
      if (punctuation != null && part.type === 'group') return punctuation.group;
      if (punctuation != null && part.type === 'decimal') return punctuation.decimal;
      return part.value;
    })
    .join('')
    .replaceAll(NARROW_NO_BREAK_SPACE, NO_BREAK_SPACE);
}

/** An amount in the invoice language (currency symbol place, minus sign) with the chosen punctuation. */
export function formatInvoiceAmount(
  cents: number,
  currency: string,
  language: InvoiceLanguage,
  format: InvoiceNumberFormat,
): string {
  const locale = INVOICE_LABELS[language].locale;
  let formatter: Intl.NumberFormat;
  try {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
  } catch {
    // fail-open: Intl rejects a code that is not ISO 4217, print the plain code before the number
    const number = formatInvoiceNumber(cents / 100, 2, language, format);
    return `${currency.toUpperCase()} ${number}`;
  }
  return joinParts(formatter.formatToParts(cents / 100), format);
}

/** Decimal places of the currency's minor unit (2 for EUR, 0 for JPY), 2 when Intl does not know the code. */
export function currencyMinorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    // fail-open: a code that is not ISO 4217 is printed with two decimals, as amounts are
    return 2;
  }
}

export interface InvoiceMoneyOptions {
  /** Fixed decimal places; null keeps the currency's own. Never fewer than the minor unit. */
  fractionDigits: number | null;
  /** With `fractionDigits` null: print up to this many decimals (a unit price). */
  maxFractionDigits?: number;
  /** Print the currency symbol (in the language's place) or the number alone. */
  symbol: boolean;
}

/** An amount in major units (12.5 for 12,50 EUR) with the chosen decimals and symbol. */
export function formatInvoiceMoney(
  value: number,
  currency: string,
  language: InvoiceLanguage,
  format: InvoiceNumberFormat,
  options: InvoiceMoneyOptions,
): string {
  const minor = currencyMinorDigits(currency);
  const min = Math.max(options.fractionDigits ?? minor, minor);
  const max =
    options.fractionDigits == null ? Math.max(options.maxFractionDigits ?? minor, min) : min;
  const digits = { minimumFractionDigits: min, maximumFractionDigits: max };
  const locale = INVOICE_LABELS[language].locale;
  if (!options.symbol) {
    return joinParts(new Intl.NumberFormat(locale, digits).formatToParts(value), format);
  }
  let formatter: Intl.NumberFormat;
  try {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency, ...digits });
  } catch {
    // fail-open: Intl rejects a code that is not ISO 4217, print the plain code before the number
    const number = joinParts(new Intl.NumberFormat(locale, digits).formatToParts(value), format);
    return `${currency.toUpperCase()} ${number}`;
  }
  return joinParts(formatter.formatToParts(value), format);
}

/** The same punctuation for kWh, quantities and tax rates. */
export function formatInvoiceNumber(
  value: number,
  fractionDigits: number,
  language: InvoiceLanguage,
  format: InvoiceNumberFormat,
): string {
  const formatter = new Intl.NumberFormat(INVOICE_LABELS[language].locale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
  return joinParts(formatter.formatToParts(value), format);
}

/** A number with up to the given fraction digits (tax rates, quantities). */
export function formatInvoiceNumberUpTo(
  value: number,
  maxFractionDigits: number,
  language: InvoiceLanguage,
  format: InvoiceNumberFormat,
): string {
  const formatter = new Intl.NumberFormat(INVOICE_LABELS[language].locale, {
    maximumFractionDigits: maxFractionDigits,
  });
  return joinParts(formatter.formatToParts(value), format);
}
