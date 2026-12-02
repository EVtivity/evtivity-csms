// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station pane of the Load Management tab (Max Power, Allocated, the EVSE
// limit Reason column and every reason it shows) has its text in all five languages.

import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import de from '../locales/de.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

const LOCALES: Record<string, unknown> = { en, de, es, zh, 'zh-TW': zhTW };

// The reasons the API sends for a charging EVSE (load-management-site-view evseLimitItem).
const REASONS = [
  'tariff_limit',
  'connector_max',
  'station_share',
  'unit_budget',
  'depot_plan',
  'measured_draw',
  'ac_min_pause',
];

const KEYS = [
  'loadManagement.allocated',
  'loadManagement.stationMaxPower',
  'loadManagement.evseLimitReason',
  'loadManagement.evseLimitIdleReason',
  ...REASONS.map((r) => `loadManagement.reasons.${r}`),
];

function lookup(messages: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node != null && typeof node === 'object'
          ? (node as Record<string, unknown>)[part]
          : undefined,
      messages,
    );
}

describe('load management station pane texts', () => {
  for (const [locale, messages] of Object.entries(LOCALES)) {
    it(`has every key in ${locale}`, () => {
      for (const key of KEYS) {
        const text = lookup(messages, key);
        expect(typeof text, `${locale} ${key}`).toBe('string');
        expect((text as string).trim().length, `${locale} ${key}`).toBeGreaterThan(0);
      }
    });
  }

  it('translates the new labels in every other language', () => {
    for (const locale of ['de', 'es', 'zh', 'zh-TW']) {
      for (const key of KEYS.slice(0, 4)) {
        expect(lookup(LOCALES[locale], key), `${locale} ${key}`).not.toBe(lookup(en, key));
      }
    }
  });
});
