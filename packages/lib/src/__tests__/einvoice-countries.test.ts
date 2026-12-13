// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  EINVOICE_COUNTRY_ROWS,
  EINVOICE_FORMATS,
  EINVOICE_NETWORK_FORMATS,
  einvoiceCountryRows,
  einvoiceDefaultFormat,
  isEInvoiceFormat,
} from '../einvoice-countries.js';
import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import { resolveInvoiceRulesProfile } from '../invoice-rules/profiles.js';

describe('e-invoice country rows', () => {
  it('holds every row of the research table with its sources and review date', () => {
    const ids = EINVOICE_COUNTRY_ROWS.map((row) => row.id);
    // The 47 rows of the research table (section 7).
    expect(ids).toHaveLength(47);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of EINVOICE_COUNTRY_ROWS) {
      expect(row.sources.length, row.id).toBeGreaterThan(0);
      expect(row.reviewedAt, row.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row.modules.length, row.id).toBeGreaterThan(0);
    }
  });

  it('marks the version 1 support of the network and platform countries', () => {
    const support = (id: string) => EINVOICE_COUNTRY_ROWS.find((row) => row.id === id)?.v1Support;
    expect(support('DE')).toBe('yes');
    expect(support('DE-B2G')).toBe('file_only');
    expect(support('FR')).toBe('file_only');
    expect(support('FR-EREPORTING')).toBe('later');
    expect(support('BE')).toBe('file_only');
    expect(support('IT')).toBe('later');
    expect(support('PL')).toBe('later');
  });

  it('lists the rows of a country by code or English name, Greece also as EL', () => {
    expect(einvoiceCountryRows('de').map((row) => row.id)).toEqual(['DE', 'DE-B2G']);
    expect(einvoiceCountryRows('Germany').map((row) => row.id)).toEqual(['DE', 'DE-B2G']);
    expect(einvoiceCountryRows('EL').map((row) => row.id)).toEqual(['GR']);
    expect(einvoiceCountryRows('Deutschland').map((row) => row.id)).toEqual(['DE', 'DE-B2G']);
    expect(einvoiceCountryRows('Atlantis')).toEqual([]);
    expect(einvoiceCountryRows(null)).toEqual([]);
  });

  it('knows the version 1 formats', () => {
    expect(EINVOICE_FORMATS).toEqual([
      'zugferd',
      'xrechnung_cii',
      'xrechnung_ubl',
      'peppol_bis',
      'pint_anz',
      'pint_sg',
      'jp_pint',
    ]);
    expect(isEInvoiceFormat('xrechnung_ubl')).toBe(true);
    expect(isEInvoiceFormat('peppol_bis')).toBe(true);
    expect(isEInvoiceFormat('pint_ae')).toBe(false);
    expect([...EINVOICE_NETWORK_FORMATS].sort()).toEqual([
      'jp_pint',
      'peppol_bis',
      'pint_anz',
      'pint_sg',
    ]);
  });
});

describe('one country rule for the rules profile and the e-invoice country rows (M1)', () => {
  it.each(['Germany', 'Deutschland', 'de', 'DE', ' germany '])(
    'reads %j as Germany in both',
    (country) => {
      expect(resolveInvoiceRulesProfile('auto', country).id).toBe('de');
      expect(einvoiceCountryRows(country).map((row) => row.id)).toEqual(['DE', 'DE-B2G']);
    },
  );

  it('agrees for every e-invoice row country', () => {
    for (const row of EINVOICE_COUNTRY_ROWS) {
      for (const code of row.countries) {
        expect(einvoiceCountryRows(code).length).toBeGreaterThan(0);
        expect(resolveInvoiceRulesProfile('auto', code).id).toBe(
          resolveInvoiceRulesProfile('auto', toIso3166Alpha2(code)).id,
        );
      }
    }
  });
});

describe('einvoiceDefaultFormat (ED-1)', () => {
  it('reads every format EVtivity writes', () => {
    for (const format of EINVOICE_FORMATS) expect(einvoiceDefaultFormat(format)).toBe(format);
  });

  it('reads the empty value, a removed choice and anything else as none', () => {
    expect(einvoiceDefaultFormat('')).toBeNull();
    expect(einvoiceDefaultFormat('auto')).toBeNull();
    expect(einvoiceDefaultFormat('ZUGFERD')).toBeNull();
    expect(einvoiceDefaultFormat(null)).toBeNull();
    expect(einvoiceDefaultFormat(undefined)).toBeNull();
    expect(einvoiceDefaultFormat(1)).toBeNull();
  });
});
