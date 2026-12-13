// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { ISO3166_ALPHA2_TO_ALPHA3, toIso3166Alpha3 } from '@evtivity/lib';
import { IEC_CONTINUOUS_LOAD_COUNTRIES } from '@evtivity/load-rules/load-allocation';

// The 0492 continuous load block scales the stored capacity of sites in an IEC
// country. Its country keys must name exactly the countries of
// IEC_CONTINUOUS_LOAD_COUNTRIES, so the migration and the tree writer agree.

const release = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '0492_release_0_1_53.sql'),
  'utf8',
);

const block = release.slice(release.indexOf('-- v0.1.53 continuous load block'));
const lists = [...block.matchAll(/'\[\^A-Za-z\]', '', 'g'\)\) IN \(([^)]*)\)/g)].map((m) =>
  [...(m[1] ?? '').matchAll(/'([a-z]+)'/g)].map((k) => k[1] ?? ''),
);

const iecAlpha3 = new Set(
  IEC_CONTINUOUS_LOAD_COUNTRIES.map((a2) => ISO3166_ALPHA2_TO_ALPHA3.get(a2)),
);

describe('0492 continuous load country keys', () => {
  it('scales panels and circuits with the same key list', () => {
    expect(lists).toHaveLength(2);
    expect(lists[0]).toEqual(lists[1]);
  });

  it('maps every key to an IEC country', () => {
    for (const key of lists[0] ?? []) {
      const a3 = toIso3166Alpha3(key);
      expect(a3, key).not.toBeNull();
      expect(iecAlpha3.has(a3 ?? ''), key).toBe(true);
    }
  });

  it('holds every IEC country by its alpha-2 and alpha-3 code and its English name', () => {
    const keys = new Set(lists[0]);
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    for (const a2 of IEC_CONTINUOUS_LOAD_COUNTRIES) {
      expect(keys.has(a2.toLowerCase()), a2).toBe(true);
      expect(keys.has((ISO3166_ALPHA2_TO_ALPHA3.get(a2) ?? '').toLowerCase()), a2).toBe(true);
      const name = (names.of(a2) ?? '').replace(/[^A-Za-z]/g, '').toLowerCase();
      // A name with letters outside A to Z (Türkiye) loses them in SQL; its
      // aliases cover it, and a miss stays at 80 percent, the safe side.
      if (/^[A-Za-z ]+$/.test(names.of(a2) ?? '')) expect(keys.has(name), a2).toBe(true);
    }
  });

  it('never names a North American country', () => {
    for (const key of ['us', 'usa', 'ca', 'can', 'canada', 'mx', 'mex', 'mexico']) {
      expect(lists[0], key).not.toContain(key);
    }
  });
});
