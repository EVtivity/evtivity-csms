// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { toIso3166Alpha2 } from '@evtivity/load-rules/country';

// The VAT ID shapes the EU VIES service, HMRC and the Australian Business
// Register publish, per country prefix. A format check only: no online check.
const VAT_ID_FORMATS: Readonly<Record<string, RegExp>> = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  EL: /^EL\d{9}$/,
  ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[A-HJ-NP-Z0-9]{2}\d{9}$/,
  HR: /^HR\d{11}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE(\d{7}[A-W][A-IW]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{10}01$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/,
  GB: /^GB(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
  XI: /^XI(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
};

const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;

/** An Australian Business Number: 11 digits whose weighted sum (first digit less 1) divides by 89. */
export function isValidAbn(value: string): boolean {
  const digits = value.replace(/[\s-]/g, '').replace(/^AU/i, '');
  if (!/^\d{11}$/.test(digits)) return false;
  const sum = ABN_WEIGHTS.reduce(
    (total, weight, i) => total + (Number(digits.charAt(i)) - (i === 0 ? 1 : 0)) * weight,
    0,
  );
  return sum % 89 === 0;
}

/** A VAT ID as the format check reads it: spaces, dots and hyphens removed, upper case. */
export function normalizeVatId(value: string): string {
  return value.replace(/[\s.-]/g, '').toUpperCase();
}

/**
 * Why a buyer VAT ID breaks the format of its country, or null: the shape of
 * its country prefix (the EU member states with EL, GB and XI), else an ABN
 * when the billing country is Australia. Any other prefix or country passes.
 * A prefixed VAT ID must belong to a known billing country (EL is Greece, XI
 * the United Kingdom); `billingCountry` in the result names the mismatch.
 */
export function vatIdFormatProblem(
  value: string,
  billingCountry: string | null,
): { country: string; billingCountry?: string } | null {
  const id = normalizeVatId(value);
  const prefix = id.slice(0, 2);
  const format = VAT_ID_FORMATS[prefix];
  if (format != null) {
    if (!format.test(id)) return { country: prefix };
    const billing = toIso3166Alpha2(billingCountry);
    if (billing != null && toIso3166Alpha2(prefix) !== billing) {
      return { country: prefix, billingCountry: billing };
    }
    return null;
  }
  if (toIso3166Alpha2(billingCountry) === 'AU') return isValidAbn(id) ? null : { country: 'AU' };
  return null;
}
