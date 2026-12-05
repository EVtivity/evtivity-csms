// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { decideReverseCharge } from '../invoice-reverse-charge.js';

// Security review PP-M1 and AZ-M1 (owner decision 2026-12-04): no domestic reverse charge.
describe('decideReverseCharge', () => {
  it('applies to a cross-border supply', () => {
    expect(
      decideReverseCharge({ requested: true, buyerCountry: 'FR', sellerCountry: 'DE' }),
    ).toEqual({ applies: true, refusal: null, buyerCountry: 'FR', sellerCountry: 'DE' });
    expect(
      decideReverseCharge({ requested: true, buyerCountry: 'France', sellerCountry: 'DEU' })
        .applies,
    ).toBe(true);
  });

  it('bills VAT when the bill-to country is the seller country, in any spelling', () => {
    for (const buyerCountry of ['DE', 'Germany', 'DEU', 'de']) {
      expect(
        decideReverseCharge({ requested: true, buyerCountry, sellerCountry: 'DE' }),
      ).toMatchObject({ applies: false, refusal: 'same_country' });
    }
    expect(
      decideReverseCharge({ requested: true, buyerCountry: 'XI', sellerCountry: 'GB' }),
    ).toMatchObject({ applies: false, refusal: 'same_country' });
  });

  it('bills VAT when either country is unknown', () => {
    expect(
      decideReverseCharge({ requested: true, buyerCountry: null, sellerCountry: 'DE' }),
    ).toMatchObject({ applies: false, refusal: 'buyer_country_unknown' });
    expect(
      decideReverseCharge({ requested: true, buyerCountry: 'Atlantis', sellerCountry: 'DE' }),
    ).toMatchObject({ applies: false, refusal: 'buyer_country_unknown' });
    expect(
      decideReverseCharge({ requested: true, buyerCountry: 'FR', sellerCountry: '' }),
    ).toMatchObject({ applies: false, refusal: 'seller_country_unknown' });
  });

  it('never applies and never refuses when the fleet has reverse charge off', () => {
    expect(
      decideReverseCharge({ requested: false, buyerCountry: 'FR', sellerCountry: 'DE' }),
    ).toMatchObject({ applies: false, refusal: null });
  });
});
