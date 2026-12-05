// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { UI_LANGUAGES, type UiLanguage } from './languages.js';

/**
 * The two documents every install has (system documents): they cannot be
 * archived, their key and name never change, and they keep their public pages
 * `/terms-of-service` and `/privacy-policy`. Operators add further documents
 * with their own key.
 */
export const SYSTEM_LEGAL_DOCUMENT_KEYS = ['terms_of_service', 'privacy_policy'] as const;
export type SystemLegalDocumentKey = (typeof SYSTEM_LEGAL_DOCUMENT_KEYS)[number];

/** The stable key of a legal document: a system key or one an operator chose. Never changes. */
export type LegalDocumentKey = string;

/** The fixed ids of the two system documents (the release migration inserts them). */
export const SYSTEM_LEGAL_DOCUMENT_IDS = {
  terms_of_service: 'ldc_000000000001',
  privacy_policy: 'ldc_000000000002',
} as const satisfies Record<SystemLegalDocumentKey, string>;

/** The URL segment of each system document (`/terms-of-service`, `/v1/portal/content/:key`). */
export const LEGAL_DOCUMENT_PATHS = {
  terms_of_service: 'terms-of-service',
  privacy_policy: 'privacy-policy',
} as const satisfies Record<SystemLegalDocumentKey, string>;
export type LegalDocumentPath = (typeof LEGAL_DOCUMENT_PATHS)[SystemLegalDocumentKey];

/** A document name per portal language; at least one language holds a name. */
export type LegalDocumentNames = Partial<Record<UiLanguage, string>>;

/** The names of the system documents in every portal language. */
export const SYSTEM_LEGAL_DOCUMENT_NAMES: Readonly<
  Record<SystemLegalDocumentKey, Required<LegalDocumentNames>>
> = {
  terms_of_service: {
    en: 'Terms of Service',
    de: 'Nutzungsbedingungen',
    es: 'Términos del servicio',
    zh: '服务条款',
    'zh-TW': '服務條款',
  },
  privacy_policy: {
    en: 'Privacy Policy',
    de: 'Datenschutzerklärung',
    es: 'Política de privacidad',
    zh: '隐私政策',
    'zh-TW': '隱私權政策',
  },
};

/**
 * A key operators may choose: lower-case letters and digits, words joined by
 * one hyphen or underscore, starting with a letter, 2 to 48 characters. It is
 * the URL segment of the public page `/legal/<key>`.
 */
export const LEGAL_DOCUMENT_KEY_PATTERN = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
export const LEGAL_DOCUMENT_KEY_MIN_LENGTH = 2;
export const LEGAL_DOCUMENT_KEY_MAX_LENGTH = 48;
/** Longest name of a document in one language. */
export const LEGAL_DOCUMENT_NAME_MAX_LENGTH = 100;
/** Most documents that may be active (not archived) at once, the two system documents included. */
export const LEGAL_DOCUMENT_ACTIVE_LIMIT = 20;

/**
 * What a driver does with a document: `none` shows it only, `acknowledge`
 * confirms having read it, `accept` agrees to it.
 */
export const LEGAL_REQUIREMENTS = ['none', 'acknowledge', 'accept'] as const;
export type LegalRequirement = (typeof LEGAL_REQUIREMENTS)[number];

/**
 * Every document starts as Show Only (owner decisions OD-11 and OD-12): the
 * two system documents and each document an operator adds. Nobody is asked
 * until an operator sets Acknowledge or Accept. The release migration inserts
 * the same value.
 */
export const DEFAULT_LEGAL_REQUIREMENT: LegalRequirement = 'none';

/** Longest HTML text of one language of one version. */
export const LEGAL_TEXT_MAX_LENGTH = 200_000;
/** Longest change note of a version. */
export const LEGAL_CHANGE_NOTE_MAX_LENGTH = 500;

/** The HTML text of a document per portal language; a missing language has none. */
export type LegalTexts = Partial<Record<UiLanguage, string>>;

export function isSystemLegalDocumentKey(value: unknown): value is SystemLegalDocumentKey {
  return (
    typeof value === 'string' && (SYSTEM_LEGAL_DOCUMENT_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Keys no operator may choose: the URL segments of the system documents
 * (`terms-of-service`, `privacy-policy`). The public content route maps them to
 * the system document first, so a document with such a key would link to the
 * system text instead of its own (security case 690).
 */
export const RESERVED_LEGAL_DOCUMENT_KEYS: readonly string[] = Object.values(LEGAL_DOCUMENT_PATHS);

/** Whether a key is reserved for a system document's public page. */
export function isReservedLegalDocumentKey(value: string): boolean {
  return RESERVED_LEGAL_DOCUMENT_KEYS.includes(value);
}

/** Whether a key has the shape an operator may choose and is not reserved. */
export function isValidLegalDocumentKey(value: string): boolean {
  return (
    !isReservedLegalDocumentKey(value) &&
    value.length >= LEGAL_DOCUMENT_KEY_MIN_LENGTH &&
    value.length <= LEGAL_DOCUMENT_KEY_MAX_LENGTH &&
    LEGAL_DOCUMENT_KEY_PATTERN.test(value)
  );
}

/**
 * The document key a public URL segment names: the path of a system document
 * (`terms-of-service`) or a key itself.
 */
export function legalDocumentKeyFromPath(path: string): LegalDocumentKey | null {
  for (const key of SYSTEM_LEGAL_DOCUMENT_KEYS) {
    if (LEGAL_DOCUMENT_PATHS[key] === path) return key;
  }
  return isValidLegalDocumentKey(path) ? path : null;
}

/** The names with blank languages left out and each name trimmed, in language order. */
export function normalizeLegalNames(names: LegalDocumentNames): LegalDocumentNames {
  const out: LegalDocumentNames = {};
  for (const lang of UI_LANGUAGES) {
    const name = names[lang];
    if (typeof name === 'string' && name.trim() !== '') out[lang] = name.trim();
  }
  return out;
}

/**
 * Why the names cannot be stored: `name_required` (no language holds a name),
 * `name_too_long:<lang>`. Any one language is enough (owner request 2026-12-05).
 */
export function legalNamesProblems(names: LegalDocumentNames): string[] {
  const problems: string[] = [];
  const normalized = normalizeLegalNames(names);
  if (Object.keys(normalized).length === 0) problems.push('name_required');
  for (const lang of UI_LANGUAGES) {
    const name = normalized[lang];
    if (name != null && name.length > LEGAL_DOCUMENT_NAME_MAX_LENGTH) {
      problems.push(`name_too_long:${lang}`);
    }
  }
  return problems;
}

/**
 * The name a reader of `lang` sees, the one rule of every reader: that
 * language, else English, else the first name present in language order,
 * else the document key.
 */
export function legalNameFor(names: LegalDocumentNames, lang: UiLanguage, key: string): string {
  const normalized = normalizeLegalNames(names);
  return normalized[lang] ?? normalized.en ?? Object.values(normalized)[0] ?? key;
}

/** The texts with every language that holds only whitespace left out, in language order. */
export function normalizeLegalTexts(texts: LegalTexts): LegalTexts {
  const out: LegalTexts = {};
  for (const lang of UI_LANGUAGES) {
    const text = texts[lang];
    if (typeof text === 'string' && text.trim() !== '') out[lang] = text;
  }
  return out;
}

/**
 * Why the texts cannot be published: English is the text every other
 * language falls back to, so it is required; no text may exceed the limit.
 */
export function legalTextsProblems(texts: LegalTexts): string[] {
  const problems: string[] = [];
  const normalized = normalizeLegalTexts(texts);
  if (normalized.en == null) problems.push('english_required');
  for (const lang of UI_LANGUAGES) {
    const text = texts[lang];
    if (typeof text === 'string' && text.length > LEGAL_TEXT_MAX_LENGTH) {
      problems.push(`too_long:${lang}`);
    }
  }
  return problems;
}

/**
 * The text a reader of `lang` sees: that language, else English, else the
 * first language the version holds, else an empty text.
 */
export function legalTextFor(texts: LegalTexts, lang: UiLanguage): string {
  const normalized = normalizeLegalTexts(texts);
  return normalized[lang] ?? normalized.en ?? Object.values(normalized)[0] ?? '';
}
