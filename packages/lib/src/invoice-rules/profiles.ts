// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { AU_RULE_ITEMS } from './au.js';
import { CA_RULE_ITEMS } from './ca.js';
import { DE_RULE_ITEMS } from './de.js';
import { EU_RULE_ITEMS } from './eu.js';
import { GB_RULE_ITEMS } from './gb.js';
import { GENERAL_RULE_ITEMS } from './general.js';
import type {
  InvoiceRuleItem,
  InvoiceRulesChoice,
  InvoiceRulesProfile,
  InvoiceRulesProfileId,
} from './types.js';

const ITEMS: Record<InvoiceRulesProfileId, readonly InvoiceRuleItem[]> = {
  eu: EU_RULE_ITEMS,
  de: DE_RULE_ITEMS,
  gb: GB_RULE_ITEMS,
  au: AU_RULE_ITEMS,
  ca: CA_RULE_ITEMS,
  general: GENERAL_RULE_ITEMS,
};

/** EU Member States (ISO 3166-1 alpha-2, Greece also as EL) and their national currency. */
const EU_MEMBER_CURRENCIES: Readonly<Record<string, string>> = {
  AT: 'EUR',
  BE: 'EUR',
  BG: 'EUR',
  CY: 'EUR',
  CZ: 'CZK',
  DE: 'EUR',
  DK: 'DKK',
  EE: 'EUR',
  EL: 'EUR',
  ES: 'EUR',
  FI: 'EUR',
  FR: 'EUR',
  GR: 'EUR',
  HR: 'EUR',
  HU: 'HUF',
  IE: 'EUR',
  IT: 'EUR',
  LT: 'EUR',
  LU: 'EUR',
  LV: 'EUR',
  MT: 'EUR',
  NL: 'EUR',
  PL: 'PLN',
  PT: 'EUR',
  RO: 'RON',
  SE: 'SEK',
  SI: 'EUR',
  SK: 'EUR',
};

/** Countries with a profile of their own; XI is Northern Ireland. */
const COUNTRY_PROFILES: Readonly<Record<string, InvoiceRulesProfileId>> = {
  DE: 'de',
  GB: 'gb',
  XI: 'gb',
  AU: 'au',
  CA: 'ca',
};

const NATIONAL_CURRENCIES: Record<Exclude<InvoiceRulesProfileId, 'eu'>, string | null> = {
  de: 'EUR',
  gb: 'GBP',
  au: 'AUD',
  ca: 'CAD',
  general: null,
};

/**
 * The profile a template checks against: its choice, or for `auto` the company
 * country's (EU members without their own profile take the EU base, every
 * other country General).
 */
export function resolveInvoiceRulesProfile(
  choice: InvoiceRulesChoice,
  companyCountry: string | null,
): InvoiceRulesProfile {
  const code = toIso3166Alpha2(companyCountry);
  let id: InvoiceRulesProfileId;
  if (choice !== 'auto') id = choice;
  else if (code != null && COUNTRY_PROFILES[code] != null) id = COUNTRY_PROFILES[code];
  else if (code != null && EU_MEMBER_CURRENCIES[code] != null) id = 'eu';
  else id = 'general';
  const nationalCurrency =
    id === 'eu'
      ? ((code != null ? EU_MEMBER_CURRENCIES[code] : undefined) ?? 'EUR')
      : NATIONAL_CURRENCIES[id];
  return { id, nationalCurrency, items: ITEMS[id] };
}
