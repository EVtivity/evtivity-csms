// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import de from '../locales/de.json';
import en from '../locales/en.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

// A card is an RFID card or a credit card: the word never stands alone (owner
// rule, `frontend/i18n.md`). The portal and the mobile app have the same test.
const LOCALES: Record<string, unknown> = { en, de, es, zh, 'zh-TW': zhTW };

const BARE: Record<string, RegExp> = {
  en: /(?<!RFID |credit |SIM )\bcards?\b/i,
  // Registerkarte is a tab, Standortkarte a map.
  de: /(?<!RFID-\p{L}*|Kredit|SIM-|Register|Standort)karten?/iu,
  es: /\btarjetas?\b(?! RFID| de crédito| SIM)/i,
  // 读卡器 is a card reader, 选项卡 a tab, 皮卡 and 卡车 a truck, 卡住 stuck.
  zh: /(?<!RFID |信用|信用卡读|SIM |选项|皮)卡(?!车|住)|银行卡/,
  'zh-TW': /(?<!RFID |信用|信用卡讀|SIM )卡(?!車|住)|銀行卡/,
};

// Versioned legal notices: their wording changes only with a new version.
const NOTICES = ['ai.dataNotice.', 'supportCases.ai.dataNotice.', 'supportCases.ai.notice.'];

function flatten(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]];
  if (node == null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([k, v]) => flatten(v, prefix === '' ? k : `${prefix}.${k}`));
}

const english = new Map(flatten(en));

function bareCards(lang: string): [string, string][] {
  return flatten(LOCALES[lang]).filter(([key, text]) => {
    if (NOTICES.some((notice) => key.startsWith(notice))) return false;
    // The German word for a map is Karte.
    if (lang === 'de' && /\bmaps?\b/i.test(english.get(key) ?? '')) return false;
    // The name of a value is not shown.
    return BARE[lang]?.test(text.replace(/\{\{\w+\}\}/g, '')) === true;
  });
}

describe('card words', () => {
  it.each(Object.keys(LOCALES))('names every card in full in %s', (lang) => {
    expect(bareCards(lang)).toEqual([]);
  });
});
