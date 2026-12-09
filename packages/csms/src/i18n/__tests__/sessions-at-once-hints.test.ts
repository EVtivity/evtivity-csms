// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import de from '../locales/de.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

// An empty sessions-at-once value of an RFID card follows the company setting
// (rfid.sessionsAtOncePerCard), so no hint may call it "no limit". The fleet
// card editor's hint says what the token form's hint says, in every language.
const LOCALES = { en, de, es, zh, 'zh-TW': zhTW };

const COMPANY_SETTING: Record<keyof typeof LOCALES, string> = {
  en: 'company setting',
  de: 'Unternehmenseinstellung',
  es: 'configuración de la empresa',
  zh: '公司设置',
  'zh-TW': '公司設定',
};

const NO_LIMIT: Record<keyof typeof LOCALES, string> = {
  en: 'no limit',
  de: 'kein Limit',
  es: 'no tener límite',
  zh: '不限制',
  'zh-TW': '不限制',
};

describe('sessions at once hints', () => {
  it.each(Object.keys(LOCALES) as (keyof typeof LOCALES)[])(
    '%s: the fleet card hint says an empty field follows the company setting',
    (lang) => {
      const hint = LOCALES[lang].fleets.cards.usageLimits.concurrentHint;
      expect(hint).toContain(COMPANY_SETTING[lang]);
      expect(hint).not.toContain(NO_LIMIT[lang]);
      expect(LOCALES[lang].tokens.sessionsAtOnceHint).toContain(COMPANY_SETTING[lang]);
    },
  );
});
