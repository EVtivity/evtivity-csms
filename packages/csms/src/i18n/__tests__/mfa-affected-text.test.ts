// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import de from '../locales/de.json';
import en from '../locales/en.json';
import es from '../locales/es.json';
import zh from '../locales/zh.json';
import zhTW from '../locales/zh-TW.json';

/**
 * What happens to an account whose only method is switched off: it signs
 * in with an unused recovery code, or without one with the old method once more (integration
 * `02-users`, "enrolls after the code of a switched-off method that was the only factor").
 */
describe('the question before a two-factor method is switched off', () => {
  it.each([
    ['en', en, 'recovery code', 'old method'],
    ['de', de, 'Wiederherstellungscode', 'alte Methode'],
    ['es', es, 'recuperación', 'método antiguo'],
    ['zh', zh, '恢复码', '原方式'],
    ['zh-TW', zhTW, '復原碼', '原方式'],
  ])('names both ways in (%s)', (_language, texts, code, oldMethod) => {
    for (const text of [texts.settings.mfaAffected, texts.errors.MFA_METHOD_IN_USE]) {
      expect(text).toContain(code);
      expect(text).toContain(oldMethod);
    }
  });
});
