// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every load management formula tooltip (loadManagement.formula.*) has its text
// in all five languages, with the same placeholders as English.

import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import de from '../locales/de.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

const LOCALES: Record<string, { loadManagement: { formula?: Record<string, string> } }> = {
  de,
  es,
  zh,
  'zh-TW': zhTW,
};

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? '').sort();
}

describe('load management formula keys', () => {
  const english = en.loadManagement.formula as Record<string, string>;

  it('has formula texts in English', () => {
    expect(Object.keys(english).length).toBeGreaterThan(30);
  });

  for (const [lang, messages] of Object.entries(LOCALES)) {
    it(`has every formula text in ${lang} with the English placeholders`, () => {
      const formula = messages.loadManagement.formula ?? {};
      expect(Object.keys(formula).sort()).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(english)) {
        const translated = formula[key] ?? '';
        expect(translated, `${lang} ${key}`).not.toBe('');
        expect(placeholders(translated), `${lang} ${key}`).toEqual(placeholders(text));
      }
    });
  }
});
