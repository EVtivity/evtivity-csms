// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A stored CDR of ours in the version it is sent in. A CDR is stored once, in
// the version its partner had when it was issued, and never changes (OCPI
// 10.1); a partner that moved to another version since gets the same CDR (id,
// amounts, times) in the shape of its version now.

import { connectorStandardIn } from './ocpi-connector.js';
import { OCPI_TAX_NAME } from './ocpi-price.js';
import type { OcpiCdr, OcpiVersion } from '../types/ocpi.js';

interface Price221 {
  excl_vat: number;
  incl_vat?: number;
}
interface Price230 {
  before_taxes: number;
  taxes?: Array<{ name: string; percentage?: number; amount: number }>;
}

const PRICE_FIELDS = [
  'total_cost',
  'total_fixed_cost',
  'total_energy_cost',
  'total_time_cost',
  'total_parking_cost',
  'total_reservation_cost',
] as const;

const cents = (amount: number): number => Math.round(amount * 100) / 100;

/** The one VAT percentage of the CDR's tariffs, or null when they name none or several. */
function onlyVat(cdr: OcpiCdr): number | null {
  const rates = new Set(
    (cdr.tariffs ?? []).flatMap((t) =>
      t.elements.flatMap((e) => e.price_components.map((c) => c.vat ?? 0)),
    ),
  );
  const [rate] = rates;
  return rates.size === 1 && rate != null && rate > 0 ? rate : null;
}

function toPrice230(price: Price221, vat: number | null): Price230 {
  const tax = cents((price.incl_vat ?? price.excl_vat) - price.excl_vat);
  if (tax === 0) return { before_taxes: price.excl_vat };
  return {
    before_taxes: price.excl_vat,
    taxes: [{ name: OCPI_TAX_NAME, ...(vat != null ? { percentage: vat } : {}), amount: tax }],
  };
}

function toPrice221(price: Price230): Price221 {
  const tax = (price.taxes ?? []).reduce((sum, t) => sum + t.amount, 0);
  return { excl_vat: price.before_taxes, incl_vat: cents(price.before_taxes + tax) };
}

export function cdrInVersion(cdr: OcpiCdr, version: OcpiVersion): OcpiCdr {
  // A row of an old release without a Price object goes out as stored.
  if (typeof cdr.total_cost !== 'object') return cdr;
  const stored: OcpiVersion = 'before_taxes' in cdr.total_cost ? '2.3.0' : '2.2.1';
  if (stored === version) return cdr;

  const result: OcpiCdr = { ...cdr };
  const vat = onlyVat(cdr);
  for (const field of PRICE_FIELDS) {
    const price = cdr[field];
    if (price == null) continue;
    result[field] =
      version === '2.3.0'
        ? toPrice230(price as Price221, vat)
        : toPrice221(price as unknown as Price230);
  }
  result.cdr_location = {
    ...cdr.cdr_location,
    connector_standard: connectorStandardIn(cdr.cdr_location.connector_standard, version),
  };
  if (version === '2.2.1' && cdr.cdr_token.type === 'EMAID') {
    result.cdr_token = { ...cdr.cdr_token, type: 'OTHER' };
  }
  if (cdr.tariffs != null) {
    result.tariffs = cdr.tariffs.map((tariff) => {
      const taxed = tariff.elements.some((e) => e.price_components.some((c) => (c.vat ?? 0) > 0));
      const { tax_included, ...rest } = { ...tariff, tax_included: taxed ? 'NO' : 'N/A' };
      return version === '2.2.1' ? rest : { ...rest, tax_included };
    });
  }
  return result;
}
