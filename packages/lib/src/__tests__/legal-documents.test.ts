// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  LEGAL_DOCUMENT_NAME_MAX_LENGTH,
  LEGAL_TEXT_MAX_LENGTH,
  isSystemLegalDocumentKey,
  isReservedLegalDocumentKey,
  isValidLegalDocumentKey,
  legalDocumentKeyFromPath,
  legalNameFor,
  legalNamesProblems,
  normalizeLegalNames,
  SYSTEM_LEGAL_DOCUMENT_NAMES,
  legalTextFor,
  legalTextsProblems,
  normalizeLegalTexts,
} from '../legal-documents.js';
import { DEFAULT_CONTENT, defaultLegalTexts, legalTemplateFor } from '../legal-default-content.js';

describe('legal documents', () => {
  it('maps a public URL segment to the document key', () => {
    expect(legalDocumentKeyFromPath('terms-of-service')).toBe('terms_of_service');
    expect(legalDocumentKeyFromPath('privacy-policy')).toBe('privacy_policy');
    expect(legalDocumentKeyFromPath('terms_of_service')).toBe('terms_of_service');
    expect(legalDocumentKeyFromPath('cookie-policy')).toBe('cookie-policy');
    expect(legalDocumentKeyFromPath('Cookie Policy')).toBeNull();
    expect(legalDocumentKeyFromPath('../etc')).toBeNull();
  });

  it('accepts only keys of lower-case words joined by one hyphen or underscore', () => {
    for (const key of ['ab', 'charging-rules', 'house_rules_2', 'a1']) {
      expect(isValidLegalDocumentKey(key)).toBe(true);
    }
    for (const key of ['a', '1abc', 'Abc', 'a--b', 'a-', '-a', 'a b', 'a.b', 'a'.repeat(49)]) {
      expect(isValidLegalDocumentKey(key)).toBe(false);
    }
    expect(isValidLegalDocumentKey('a'.repeat(48))).toBe(true);
  });

  it('reserves the public paths of the system documents (case 690)', () => {
    for (const key of ['terms-of-service', 'privacy-policy']) {
      expect(isReservedLegalDocumentKey(key)).toBe(true);
      expect(isValidLegalDocumentKey(key)).toBe(false);
    }
    expect(isReservedLegalDocumentKey('terms-of-service-2')).toBe(false);
    expect(isValidLegalDocumentKey('terms-of-service-2')).toBe(true);
    // The system paths keep naming the system documents.
    expect(legalDocumentKeyFromPath('terms-of-service')).toBe('terms_of_service');
  });

  it('knows the two system documents only', () => {
    expect(isSystemLegalDocumentKey('terms_of_service')).toBe(true);
    expect(isSystemLegalDocumentKey('privacy_policy')).toBe(true);
    expect(isSystemLegalDocumentKey('charging-rules')).toBe(false);
    expect(legalTemplateFor('charging-rules')).toBeNull();
    expect(legalTemplateFor('privacy_policy')).toEqual(defaultLegalTexts('privacy_policy'));
  });

  it('requires a name in any one language, trims names and refuses a name over the limit', () => {
    expect(normalizeLegalNames({ en: ' Rules ', de: '  ' })).toEqual({ en: 'Rules' });
    expect(legalNamesProblems({ en: 'Rules' })).toEqual([]);
    expect(legalNamesProblems({ de: 'Regeln' })).toEqual([]);
    expect(legalNamesProblems({ 'zh-TW': '規則' })).toEqual([]);
    expect(legalNamesProblems({})).toEqual(['name_required']);
    expect(legalNamesProblems({ en: '  ', de: '' })).toEqual(['name_required']);
    expect(
      legalNamesProblems({ en: 'Rules', es: 'x'.repeat(LEGAL_DOCUMENT_NAME_MAX_LENGTH + 1) }),
    ).toEqual(['name_too_long:es']);
  });

  it('shows the name in the reader language, else English, else the first, else the key', () => {
    expect(legalNameFor({ en: 'Rules', de: 'Regeln' }, 'de', 'rules')).toBe('Regeln');
    expect(legalNameFor({ en: 'Rules', de: 'Regeln' }, 'zh-TW', 'rules')).toBe('Rules');
    expect(legalNameFor({ en: 'Rules' }, 'zh-TW', 'rules')).toBe('Rules');
    // Without English: the first name in language order (en, de, es, zh, zh-TW).
    expect(legalNameFor({ zh: '规则', es: 'Reglas' }, 'de', 'rules')).toBe('Reglas');
    expect(legalNameFor({ 'zh-TW': '規則' }, 'en', 'rules')).toBe('規則');
    expect(legalNameFor({ en: '  ' }, 'en', 'rules')).toBe('rules');
    expect(legalNameFor({}, 'de', 'rules')).toBe('rules');
    expect(
      legalNameFor(SYSTEM_LEGAL_DOCUMENT_NAMES.privacy_policy, 'zh-TW', 'privacy_policy'),
    ).toBe('隱私權政策');
  });

  it('drops blank languages and keeps the language order', () => {
    expect(normalizeLegalTexts({ de: ' ', zh: '<p>Z</p>', en: '<p>E</p>' })).toEqual({
      en: '<p>E</p>',
      zh: '<p>Z</p>',
    });
  });

  it('requires an English text and refuses a text over the limit', () => {
    expect(legalTextsProblems({ en: '<p>E</p>' })).toEqual([]);
    expect(legalTextsProblems({ de: '<p>D</p>', en: '  ' })).toEqual(['english_required']);
    expect(
      legalTextsProblems({ en: '<p>E</p>', es: 'x'.repeat(LEGAL_TEXT_MAX_LENGTH + 1) }),
    ).toEqual(['too_long:es']);
  });

  it('falls back to English, then the first language, then nothing', () => {
    expect(legalTextFor({ en: 'E', de: 'D' }, 'de')).toBe('D');
    expect(legalTextFor({ en: 'E', de: ' ' }, 'de')).toBe('E');
    expect(legalTextFor({ es: 'S', zh: 'Z' }, 'de')).toBe('S');
    expect(legalTextFor({}, 'de')).toBe('');
  });

  it('builds the template of a document in every language', () => {
    const texts = defaultLegalTexts('terms_of_service');
    expect(Object.keys(texts)).toEqual(['en', 'de', 'es', 'zh', 'zh-TW']);
    expect(texts.de).toBe(DEFAULT_CONTENT.de['terms-of-service']);
  });
});
