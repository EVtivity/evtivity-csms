// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { cdrInVersion } from '../lib/cdr-version.js';
import type { OcpiCdr } from '../types/ocpi.js';

const CDR_221 = {
  country_code: 'DE',
  party_id: 'EVT',
  id: 'cdr-1',
  start_date_time: '2026-03-01T12:00:00.000Z',
  end_date_time: '2026-03-01T13:00:00.000Z',
  cdr_token: { country_code: 'NL', party_id: 'A', uid: 'U', type: 'RFID', contract_id: 'U' },
  auth_method: 'WHITELIST',
  cdr_location: { id: 'l', connector_standard: 'TESLA_S' },
  currency: 'EUR',
  tariffs: [
    { id: 'T', elements: [{ price_components: [{ type: 'ENERGY', price: 0.4, vat: 19 }] }] },
  ],
  charging_periods: [],
  total_cost: { excl_vat: 4, incl_vat: 4.76 },
  total_energy_cost: { excl_vat: 4, incl_vat: 4.76 },
  total_energy: 10,
  total_time: 1,
  last_updated: '2026-03-01T13:01:00.000Z',
} as unknown as OcpiCdr;

describe('cdrInVersion', () => {
  it('returns the stored CDR itself in its own version', () => {
    expect(cdrInVersion(CDR_221, '2.2.1')).toBe(CDR_221);
  });

  it('gives a 2.2.1 CDR 2.3.0 prices with the same id and amounts, and back', () => {
    const cdr = cdrInVersion(CDR_221, '2.3.0');
    const price = { before_taxes: 4, taxes: [{ name: 'VAT', percentage: 19, amount: 0.76 }] };
    expect(cdr).toMatchObject({
      id: 'cdr-1',
      total_cost: price,
      total_energy_cost: price,
      tariffs: [{ id: 'T', tax_included: 'NO' }],
      last_updated: CDR_221.last_updated,
    });
    expect(cdrInVersion(cdr, '2.2.1')).toEqual(CDR_221);
  });

  it('keeps the sign of a credit', () => {
    const credit = { ...CDR_221, credit: true, total_cost: { excl_vat: -4, incl_vat: -4.76 } };
    expect(cdrInVersion(credit, '2.3.0').total_cost).toEqual({
      before_taxes: -4,
      taxes: [{ name: 'VAT', percentage: 19, amount: -0.76 }],
    });
  });

  it('names no percentage it does not know, and no tax when there is none', () => {
    const plain: Partial<OcpiCdr> = { ...CDR_221 };
    delete plain.tariffs;
    expect(cdrInVersion(plain as OcpiCdr, '2.3.0').total_cost).toEqual({
      before_taxes: 4,
      taxes: [{ name: 'VAT', amount: 0.76 }],
    });
    const free = { ...CDR_221, total_cost: { excl_vat: 0, incl_vat: 0 } };
    expect(cdrInVersion(free, '2.3.0').total_cost).toEqual({ before_taxes: 0 });
  });

  it('uses values the older version has', () => {
    const cdr = {
      ...cdrInVersion(CDR_221, '2.3.0'),
      cdr_location: { ...CDR_221.cdr_location, connector_standard: 'SAE_J3400' as const },
      cdr_token: { ...CDR_221.cdr_token, type: 'EMAID' as const },
    };
    const older = cdrInVersion(cdr, '2.2.1');
    expect(older.cdr_location.connector_standard).toBe('TESLA_S');
    expect(older.cdr_token.type).toBe('OTHER');
  });
});
