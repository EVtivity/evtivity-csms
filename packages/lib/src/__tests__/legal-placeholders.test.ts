// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { defaultLegalTexts } from '../legal-default-content.js';
import {
  LEGAL_TEMPLATE_PLACEHOLDERS,
  legalTextPlaceholders,
  legalTextsPlaceholders,
} from '../legal-placeholders.js';

describe('legal template placeholders', () => {
  it('collects the bracketed tokens of the built-in templates in every language', () => {
    expect([...LEGAL_TEMPLATE_PLACEHOLDERS].sort()).toEqual(
      [
        '[Company Name]',
        '[Contact Email]',
        '[Correo de Contacto]',
        '[Nombre de la empresa]',
        '[公司名称]',
        '[公司名稱]',
        '[联系邮箱]',
        '[聯絡信箱]',
      ].sort(),
    );
  });

  it('finds each template token of a text once, in order', () => {
    expect(
      legalTextPlaceholders('<p>[Contact Email] and [Company Name], again [Contact Email]</p>'),
    ).toEqual(['[Contact Email]', '[Company Name]']);
  });

  it('ignores brackets that are not template tokens', () => {
    expect(legalTextPlaceholders('<p>See section [3] and [Acme GmbH].</p>')).toEqual([]);
    expect(legalTextPlaceholders('<p>Acme GmbH, legal@acme.example</p>')).toEqual([]);
  });

  it('lists the placeholders per language of the built-in template and leaves clean languages out', () => {
    const texts = defaultLegalTexts('terms_of_service');
    const found = legalTextsPlaceholders(texts);
    expect(found.map((f) => f.language)).toEqual(['en', 'de', 'es', 'zh', 'zh-TW']);
    expect(found[0]?.placeholders).toContain('[Company Name]');
    expect(legalTextsPlaceholders({ en: '<p>Acme</p>', de: '<p>[Company Name]</p>' })).toEqual([
      { language: 'de', placeholders: ['[Company Name]'] },
    ]);
  });
});
