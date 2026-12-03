// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { addressLines } from '../invoice-layout-renderer.js';

const SF = { street: '100 Market Street', city: 'San Francisco', state: 'CA', zip: '94105' };

describe('invoice address lines', () => {
  it('writes a US address as "City, ST ZIP" on one line', () => {
    expect(addressLines({ ...SF, country: 'US' })).toEqual([
      '100 Market Street',
      'San Francisco, CA 94105',
      'US',
    ]);
    expect(addressLines({ ...SF, country: 'United States' })[1]).toBe('San Francisco, CA 94105');
    expect(addressLines({ ...SF, country: 'u.s.a.' })[1]).toBe('San Francisco, CA 94105');
  });

  it('writes a Canadian address the same way', () => {
    expect(
      addressLines({
        street: '1 Rideau St',
        city: 'Ottawa',
        state: 'ON',
        zip: 'K1N 8S7',
        country: 'CA',
      }),
    ).toEqual(['1 Rideau St', 'Ottawa, ON K1N 8S7', 'CA']);
  });

  it('writes an Australian address as "City STATE ZIP"', () => {
    expect(
      addressLines({
        street: '1 George St',
        city: 'Sydney',
        state: 'NSW',
        zip: '2000',
        country: 'AU',
      }),
    ).toEqual(['1 George St', 'Sydney NSW 2000', 'AU']);
  });

  it('keeps "ZIP City" elsewhere, with a state on its own line', () => {
    expect(
      addressLines({
        street: 'Hauptstr. 1',
        city: 'Berlin',
        zip: '10115',
        state: '',
        country: 'DE',
      }),
    ).toEqual(['Hauptstr. 1', '10115 Berlin', 'DE']);
    expect(
      addressLines({
        street: 'Via Roma 1',
        city: 'Milano',
        zip: '20121',
        state: 'MI',
        country: 'IT',
      }),
    ).toEqual(['Via Roma 1', '20121 Milano', 'MI', 'IT']);
  });

  it('leaves out empty parts without stray commas', () => {
    expect(addressLines({ state: 'CA', zip: '94105', country: 'US' })).toEqual(['CA 94105', 'US']);
    expect(addressLines({ city: 'San Francisco', country: 'US' })).toEqual(['San Francisco', 'US']);
    expect(addressLines({ country: 'US' })).toEqual(['US']);
  });
});
