// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { UI_LANGUAGES, initialUiLanguage, isUiLanguage, toUiLanguage } from '../languages.js';

describe('initialUiLanguage', () => {
  it('keeps a stored UI language over the browser languages', () => {
    expect(initialUiLanguage('de', ['es-ES'])).toBe('de');
    expect(initialUiLanguage('zh-TW', ['en-US'])).toBe('zh-TW');
  });

  it('falls back to the first browser language the UI has', () => {
    expect(initialUiLanguage(null, ['fr-FR', 'de-DE', 'es-ES'])).toBe('de');
    expect(initialUiLanguage(undefined, ['zh-Hant-TW'])).toBe('zh-TW');
    expect(initialUiLanguage(null, ['zh-CN'])).toBe('zh');
  });

  it('ignores a stored value that is no UI language', () => {
    expect(initialUiLanguage('fr', ['es-MX'])).toBe('es');
    expect(initialUiLanguage('ko', ['ko-KR'])).toBe('en');
    expect(initialUiLanguage('de-DE', [])).toBe('en');
  });

  it('falls back to English', () => {
    expect(initialUiLanguage(null, ['fr-FR', ''])).toBe('en');
    expect(initialUiLanguage(null)).toBe('en');
  });
});

describe('UI languages', () => {
  it('lists the five UI languages', () => {
    expect(UI_LANGUAGES).toEqual(['en', 'de', 'es', 'zh', 'zh-TW']);
  });

  it('recognizes only supported codes', () => {
    expect(isUiLanguage('zh')).toBe(true);
    expect(isUiLanguage('ko')).toBe(false);
    expect(isUiLanguage('zh-TW')).toBe(true);
    expect(isUiLanguage('fr')).toBe(false);
    expect(isUiLanguage('zh-tw')).toBe(false);
    expect(isUiLanguage(42)).toBe(false);
  });
});

describe('toUiLanguage', () => {
  it.each([
    ['en-US', 'en'],
    ['de-DE', 'de'],
    ['es-419', 'es'],
    ['zh', 'zh'],
    ['zh-CN', 'zh'],
    ['zh-Hans-CN', 'zh'],
    ['zh-SG', 'zh'],
    ['zh-TW', 'zh-TW'],
    ['zh-HK', 'zh-TW'],
    ['zh-MO', 'zh-TW'],
    ['zh-Hant', 'zh-TW'],
    ['zh-Hant-TW', 'zh-TW'],
  ])('maps %s to %s', (locale, expected) => {
    expect(toUiLanguage(locale)).toBe(expected);
  });

  it('falls back to English for unsupported or missing locales', () => {
    expect(toUiLanguage('fr-FR')).toBe('en');
    expect(toUiLanguage('ko-KR')).toBe('en');
    expect(toUiLanguage('')).toBe('en');
    expect(toUiLanguage(null)).toBe('en');
    expect(toUiLanguage(undefined)).toBe('en');
  });
});
