// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  EINVOICE_COUNTRY_ROWS,
  EINVOICE_FORMATS,
  EINVOICE_NETWORK_FORMATS,
  einvoiceCountryRows,
  einvoiceOptInFormat,
  einvoiceRequirement,
  isEInvoiceFormat,
} from '../einvoice-countries.js';
import type { EInvoiceRequirementFacts } from '../einvoice-countries.js';
import { toIso3166Alpha2 } from '../country.js';
import { resolveInvoiceRulesProfile } from '../invoice-rules/profiles.js';

const GERMAN_B2B: EInvoiceRequirementFacts = {
  sellerCountry: 'DE',
  buyer: 'business',
  buyerCountry: 'DE',
  issuedAt: new Date('2027-01-15T10:00:00Z'),
  currency: 'EUR',
  grossCents: 30_000,
  choice: 'auto',
};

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

describe('one country rule for the rules profile and the e-invoice mandate (M1)', () => {
  it.each(['Germany', 'Deutschland', 'de', 'DE', ' germany '])(
    'reads %j as Germany in both',
    (country) => {
      expect(resolveInvoiceRulesProfile('auto', country).id).toBe('de');
      expect(einvoiceRequirement({ ...GERMAN_B2B, sellerCountry: country }).format).toBe('zugferd');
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

describe('einvoiceRequirement', () => {
  it('requires ZUGFeRD for a German business buyer from 2027-01-01', () => {
    expect(einvoiceRequirement(GERMAN_B2B)).toEqual({
      format: 'zugferd',
      reason: 'mandate',
      rowId: 'DE',
    });
  });

  it('requires nothing before the German start date', () => {
    expect(
      einvoiceRequirement({ ...GERMAN_B2B, issuedAt: new Date('2026-12-31T22:59:00Z') }),
    ).toEqual({ format: null, reason: 'none', rowId: null });
  });

  it('counts the start date in Berlin time', () => {
    // 2027-01-01 00:30 in Berlin is still 2026-12-31 in UTC.
    expect(
      einvoiceRequirement({ ...GERMAN_B2B, issuedAt: new Date('2026-12-31T23:30:00Z') }).format,
    ).toBe('zugferd');
  });

  it('leaves out consumers, foreign buyers and small invoices up to EUR 250', () => {
    expect(einvoiceRequirement({ ...GERMAN_B2B, buyer: 'consumer' }).format).toBeNull();
    expect(einvoiceRequirement({ ...GERMAN_B2B, buyerCountry: 'AT' }).format).toBeNull();
    expect(einvoiceRequirement({ ...GERMAN_B2B, grossCents: 25_000 }).format).toBeNull();
    expect(einvoiceRequirement({ ...GERMAN_B2B, grossCents: 25_001 }).format).toBe('zugferd');
    // A credit note compares by its absolute gross.
    expect(einvoiceRequirement({ ...GERMAN_B2B, grossCents: -25_001 }).format).toBe('zugferd');
  });

  it('counts a total in another currency as above the small invoice limit', () => {
    expect(einvoiceRequirement({ ...GERMAN_B2B, currency: 'USD', grossCents: 100 }).format).toBe(
      'zugferd',
    );
  });

  it('reads country names and treats an unknown buyer country as domestic', () => {
    expect(
      einvoiceRequirement({ ...GERMAN_B2B, sellerCountry: 'Germany', buyerCountry: 'germany' })
        .format,
    ).toBe('zugferd');
    expect(einvoiceRequirement({ ...GERMAN_B2B, buyerCountry: 'Deutschland' }).format).toBe(
      'zugferd',
    );
    expect(einvoiceRequirement({ ...GERMAN_B2B, buyerCountry: null }).format).toBe('zugferd');
  });

  it('requires Factur-X in France as a file only, from 2026-09-01', () => {
    const fr = { ...GERMAN_B2B, sellerCountry: 'FR', buyerCountry: 'FR' };
    expect(einvoiceRequirement(fr)).toEqual({ format: 'zugferd', reason: 'mandate', rowId: 'FR' });
    expect(einvoiceRequirement({ ...fr, issuedAt: new Date('2026-08-31T12:00:00Z') }).format).toBe(
      null,
    );
  });

  it('never picks a module for a mandate version 1 cannot produce', () => {
    for (const country of ['PL', 'IT', 'RO', 'MX', 'AE']) {
      expect(
        einvoiceRequirement({ ...GERMAN_B2B, sellerCountry: country, buyerCountry: country }),
        country,
      ).toEqual({ format: null, reason: 'none', rowId: null });
    }
  });

  it('requires Peppol BIS where a Peppol network mandate is in force (Stage 5b)', () => {
    const b2b = (country: string, at: string) =>
      einvoiceRequirement({
        ...GERMAN_B2B,
        sellerCountry: country,
        buyerCountry: country,
        issuedAt: new Date(at),
      });
    expect(b2b('BE', '2026-06-01T10:00:00Z')).toEqual({
      format: 'peppol_bis',
      reason: 'mandate',
      rowId: 'BE',
    });
    expect(b2b('SK', '2026-12-15T10:00:00Z').format).toBeNull();
    expect(b2b('SK', '2027-01-02T10:00:00Z').format).toBe('peppol_bis');
    expect(b2b('NO', '2027-01-02T10:00:00Z').format).toBe('peppol_bis');
    // No mandate: PINT only by the customer's choice.
    expect(b2b('AU', '2027-01-02T10:00:00Z').format).toBeNull();
    expect(b2b('SG', '2027-01-02T10:00:00Z').format).toBeNull();
    expect(b2b('JP', '2027-01-02T10:00:00Z').format).toBeNull();
    expect(
      einvoiceRequirement({ ...GERMAN_B2B, sellerCountry: 'AU', choice: 'pint_anz' }).format,
    ).toBe('pint_anz');
  });

  it('never gives a driver opt-in a format that needs a network endpoint', () => {
    for (const country of ['BE', 'AU', 'SG', 'JP', 'NO', 'AT']) {
      expect(EINVOICE_NETWORK_FORMATS.has(einvoiceOptInFormat(country)), country).toBe(false);
    }
    expect(einvoiceOptInFormat('AT')).toBe('zugferd');
  });

  it('takes the customer choice when no mandate applies', () => {
    expect(
      einvoiceRequirement({ ...GERMAN_B2B, buyer: 'consumer', choice: 'xrechnung_ubl' }),
    ).toEqual({ format: 'xrechnung_ubl', reason: 'choice', rowId: null });
    expect(
      einvoiceRequirement({
        ...GERMAN_B2B,
        sellerCountry: 'US',
        buyerCountry: 'US',
        choice: 'zugferd',
      }),
    ).toEqual({ format: 'zugferd', reason: 'choice', rowId: null });
  });

  it('keeps the customer format under a mandate', () => {
    expect(einvoiceRequirement({ ...GERMAN_B2B, choice: 'xrechnung_cii' })).toEqual({
      format: 'xrechnung_cii',
      reason: 'mandate',
      rowId: 'DE',
    });
  });

  it('gives no file without a mandate or a choice', () => {
    expect(einvoiceRequirement({ ...GERMAN_B2B, choice: null, buyer: 'consumer' })).toEqual({
      format: null,
      reason: 'none',
      rowId: null,
    });
  });
});

describe('einvoiceOptInFormat (OD-16)', () => {
  it('gives an opted-in driver the first format the seller country names', () => {
    expect(einvoiceOptInFormat('DE')).toBe('zugferd');
    expect(einvoiceOptInFormat('Germany')).toBe('zugferd');
    expect(einvoiceOptInFormat('FR')).toBe('zugferd');
  });

  it('falls back to ZUGFeRD for a country without a format and an unknown country', () => {
    expect(einvoiceOptInFormat('US')).toBe('zugferd');
    expect(einvoiceOptInFormat(null)).toBe('zugferd');
    expect(einvoiceOptInFormat('Atlantis')).toBe('zugferd');
  });

  it('decides a consumer invoice by the opt-in choice only', () => {
    const facts: EInvoiceRequirementFacts = {
      sellerCountry: 'DE',
      buyer: 'consumer',
      buyerCountry: 'DE',
      issuedAt: new Date('2027-03-01T10:00:00Z'),
      currency: 'EUR',
      grossCents: 119_00,
      choice: einvoiceOptInFormat('DE'),
    };
    expect(einvoiceRequirement(facts)).toEqual({
      format: 'zugferd',
      reason: 'choice',
      rowId: null,
    });
    expect(einvoiceRequirement({ ...facts, choice: null }).format).toBeNull();
  });
});
