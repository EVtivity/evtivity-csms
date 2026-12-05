// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { UI_LANGUAGES, type UiLanguage } from './languages.js';
import { DEFAULT_CONTENT } from './legal-default-content.js';
import type { LegalTexts } from './legal-documents.js';

const BRACKETED = /\[[^[\]<>]{1,80}\]/g;

function collectTemplateTokens(): readonly string[] {
  const tokens = new Set<string>();
  for (const lang of UI_LANGUAGES) {
    for (const text of Object.values(DEFAULT_CONTENT[lang])) {
      for (const match of text.matchAll(BRACKETED)) tokens.add(match[0]);
    }
  }
  return [...tokens];
}

/**
 * The bracketed tokens of the built-in templates in every language, such as
 * `[Company Name]` or `[Contact Email]`, which an operator replaces before
 * drivers are asked to accept the text.
 */
export const LEGAL_TEMPLATE_PLACEHOLDERS: readonly string[] = collectTemplateTokens();

/** The template placeholders a text still holds, each once, in the order they first appear. */
export function legalTextPlaceholders(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(BRACKETED)) {
    const token = match[0];
    if (LEGAL_TEMPLATE_PLACEHOLDERS.includes(token) && !found.includes(token)) found.push(token);
  }
  return found;
}

/** The template placeholders of each language of a document's texts; languages without any are left out. */
export function legalTextsPlaceholders(
  texts: LegalTexts,
): { language: UiLanguage; placeholders: string[] }[] {
  const out: { language: UiLanguage; placeholders: string[] }[] = [];
  for (const lang of UI_LANGUAGES) {
    const text = texts[lang];
    if (typeof text !== 'string') continue;
    const placeholders = legalTextPlaceholders(text);
    if (placeholders.length > 0) out.push({ language: lang, placeholders });
  }
  return out;
}
