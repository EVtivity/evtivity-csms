// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { formatCurrencyAmount, formatUnitPrice } from './currency.js';
import { formatNumber, resolveLocale } from './number.js';
import { formatTaxRatePercent } from './price-display.js';

/**
 * Template variables formatted in the recipient's language. Callers do not
 * know the recipient's language (the dispatcher looks the driver up), so they
 * pass one of these values instead of a string, and dispatchDriverNotification
 * and dispatchSystemNotification format every such value with the recipient's
 * language before rendering (formatLocalizedVariables). The template renderer
 * never calls toString() (template-safety renders plain values only), so a
 * value must go through formatLocalizedVariables before rendering.
 *
 * Templates keep the raw variables (amountCents, currency, ...) next to the
 * formatted ones, so operator templates written against them keep working.
 */
export abstract class LocalizedValue {
  abstract format(locale: string): string;

  toString(): string {
    return this.format('en-US');
  }
}

/** An amount in cents of a currency: formatCurrencyAmount ("12,50 €" in de). */
export class MoneyValue extends LocalizedValue {
  constructor(
    readonly cents: number,
    readonly currency: string,
  ) {
    super();
  }

  format(locale: string): string {
    return formatCurrencyAmount(this.cents, this.currency, locale);
  }
}

/** A unit price in major units (a rate per kWh or minute): formatUnitPrice, 2 to 4 digits. */
export class UnitPriceValue extends LocalizedValue {
  constructor(
    readonly amount: number,
    readonly currency: string,
  ) {
    super();
  }

  format(locale: string): string {
    return formatUnitPrice(this.amount, this.currency, locale);
  }
}

/** A tax rate fraction (0.19) as a percentage number ("19", "7,5" in de). */
export class TaxRateValue extends LocalizedValue {
  constructor(readonly taxRate: number) {
    super();
  }

  format(locale: string): string {
    return formatTaxRatePercent(this.taxRate, locale);
  }
}

/**
 * The tax of each rate of a session cost as one list ("7%: €0.70; 19%: €1.90";
 * "7 %: 0,70 €; 19 %: 1,90 €" in de). The templates allow no loops, so a
 * receipt with several tax rates gets them as one value.
 */
export class TaxLinesValue extends LocalizedValue {
  constructor(
    readonly lines: readonly { taxRate: number; taxCents: number }[],
    readonly currency: string,
  ) {
    super();
  }

  format(locale: string): string {
    const resolved = resolveLocale(locale);
    const percent = new Intl.NumberFormat(resolved, {
      style: 'percent',
      maximumFractionDigits: 2,
    });
    // A semicolon, since amounts can hold a decimal comma (de, es).
    return this.lines
      .map(
        (line) =>
          `${percent.format(line.taxRate)}: ${formatCurrencyAmount(line.taxCents, this.currency, locale)}`,
      )
      .join('; ');
  }
}

const ACTORS = {
  driver: { en: 'you', de: 'dir', es: 'usted', zh: '您', 'zh-TW': '您' },
  operator: {
    en: 'the operator',
    de: 'dem Betreiber',
    es: 'el operador',
    zh: '运营商',
    'zh-TW': '營運商',
  },
  system: { en: 'the system', de: 'dem System', es: 'el sistema', zh: '系统', 'zh-TW': '系統' },
} as const;

/** Who changed something, as in "added by you" ("hinzugefügt von dir" in de). */
export class ActorValue extends LocalizedValue {
  constructor(readonly actor: keyof typeof ACTORS) {
    super();
  }

  format(locale: string): string {
    const names: Record<string, string> = ACTORS[this.actor];
    return names[locale] ?? names[locale.split('-')[0] ?? 'en'] ?? ACTORS[this.actor].en;
  }
}

/** An amount in cents of a currency, formatted in the recipient's language. */
export function notificationMoney(cents: number, currency: string): MoneyValue {
  return new MoneyValue(cents, currency);
}

/** A unit price in major units, formatted in the recipient's language. */
export function notificationUnitPrice(amount: number, currency: string): UnitPriceValue {
  return new UnitPriceValue(amount, currency);
}

/** A tax rate fraction as a percentage number in the recipient's language. */
export function notificationTaxRate(taxRate: number): TaxRateValue {
  return new TaxRateValue(taxRate);
}

/**
 * Every LocalizedValue replaced by its text in `language`, and `energyFormatted` ("12.50 kWh")
 * beside an `energyDeliveredWh`. Other variables are unchanged.
 */
export function formatLocalizedVariables(
  variables: Record<string, unknown>,
  language: string,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  // Drivers count in kWh: every notice that carries the energy in Wh can name it so.
  const wh = Number(variables['energyDeliveredWh'] ?? Number.NaN);
  if (Number.isFinite(wh) && variables['energyFormatted'] == null) {
    result['energyFormatted'] = `${formatNumber(wh / 1000, language, 2)} kWh`;
  }
  for (const [key, value] of Object.entries(variables)) {
    result[key] = value instanceof LocalizedValue ? value.format(language) : value;
  }
  return result;
}
