// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { toUiLanguage } from '@evtivity/lib/languages';
import {
  LEGAL_DOCUMENT_KEY_MAX_LENGTH,
  SYSTEM_LEGAL_DOCUMENT_NAMES,
  isReservedLegalDocumentKey,
  isSystemLegalDocumentKey,
  isValidLegalDocumentKey,
  legalNameFor,
  type LegalDocumentKey,
  type LegalDocumentNames,
  type LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { legalTextsPlaceholders } from '@evtivity/lib/legal-placeholders';
import { ApiError } from '@/lib/api';

/** Query key prefix of every legal document read; a write invalidates it. */
export const LEGAL_DOCUMENTS_KEY = ['legal-documents'] as const;

/**
 * The `sub` values of the Settings > Legal Documents page before documents had
 * keys (`?tab=content&sub=terms`). Old links and bookmarks still open the
 * system documents; a document whose key is one of these words wins.
 */
const LEGACY_SUBS: Record<string, LegalDocumentKey> = {
  terms: 'terms_of_service',
  privacy: 'privacy_policy',
};

/** The page of one document: its requirement, editor and versions. */
export function legalDocumentPath(key: LegalDocumentKey): string {
  return `/settings/legal-documents/${encodeURIComponent(key)}`;
}

export type LegalTextsView = Record<string, string>;

export interface LegalVersionSummary {
  id: string;
  number: number;
  requiresRenewal: boolean;
  changeNote: string | null;
  publishedAt: string;
  publishedByUserId: string | null;
  publishedByName: string | null;
  /** In the version list: how many drivers accepted or acknowledged this version. */
  acceptedDrivers?: number;
}

export interface LegalVersionDetail extends LegalVersionSummary {
  texts: LegalTextsView;
}

/** One row of `GET /v1/legal-documents`: the active documents in order, then the archived ones. */
export interface LegalDocumentSummary {
  id: string;
  key: LegalDocumentKey;
  names: LegalDocumentNames;
  system: boolean;
  sortOrder: number;
  archivedAt: string | null;
  requirement: LegalRequirement;
  currentVersion: number | null;
  currentPublishedAt: string | null;
  hasDraft: boolean;
}

export interface LegalDocumentDetail extends LegalDocumentSummary {
  draft: LegalTextsView | null;
  draftUpdatedAt: string | null;
  current: LegalVersionDetail | null;
  /** The built-in text of a system document; null for a document an operator added. */
  template: LegalTextsView | null;
}

export interface LegalPublishImpact {
  activeDrivers: number;
  driversAsked: number;
  nextVersion: number;
}

/**
 * The name of a document in the UI language, else English, else the first
 * name present, else its key (`legalNameFor`, the rule of every reader).
 */
export function legalDocumentName(
  names: LegalDocumentNames,
  language: string,
  key: string,
): string {
  return legalNameFor(names, toUiLanguage(language), key);
}

/**
 * The name of a document known only by its key (an audit row): the fixed name
 * of a system document, else the key itself.
 */
export function legalDocumentNameOfKey(
  key: string,
  language: string,
  names?: LegalDocumentNames | null,
): string {
  if (isSystemLegalDocumentKey(key)) {
    return legalDocumentName(SYSTEM_LEGAL_DOCUMENT_NAMES[key], language, key);
  }
  return legalDocumentName(names ?? {}, language, key);
}

/**
 * The document a `sub` query value opens: a document with that key, else the
 * system document an old `terms` or `privacy` link named, else none.
 */
export function legalDocumentForSub<T extends { key: string }>(
  sub: string,
  documents: readonly T[],
): T | null {
  if (sub === '') return null;
  const exact = documents.find((doc) => doc.key === sub);
  if (exact != null) return exact;
  const legacy = LEGACY_SUBS[sub];
  return legacy == null ? null : (documents.find((doc) => doc.key === legacy) ?? null);
}

/**
 * The key the Add Document dialog suggests for an English name: lower-case
 * letters and digits joined by single hyphens, starting with a letter, at most
 * the key length. A name that gives a reserved key (the public path of a
 * system document, such as "Terms of Service") gets `-2` added (case 690). The
 * operator can change it before saving.
 */
export function legalKeyFromName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, LEGAL_DOCUMENT_KEY_MAX_LENGTH)
    .replace(/-+$/, '');
  return isReservedLegalDocumentKey(slug) ? `${slug}-2` : slug;
}

/**
 * The key the Add Document dialog suggests for a name: its slug, else (a name
 * with no Latin letters, for example a Chinese one) `document-<n>` with the
 * smallest n no document holds, archived ones included. Empty for no name.
 */
export function suggestLegalKey(name: string, takenKeys: readonly string[]): string {
  if (name.trim() === '') return '';
  const slug = legalKeyFromName(name);
  if (isValidLegalDocumentKey(slug)) return slug;
  const taken = new Set(takenKeys);
  let n = 1;
  while (taken.has(`document-${String(n)}`)) n += 1;
  return `document-${String(n)}`;
}

/** The active keys in their order with one key moved one place up or down. */
export function moveLegalDocumentKey(
  keys: readonly string[],
  key: string,
  by: -1 | 1,
): string[] | null {
  const index = keys.indexOf(key);
  const target = index + by;
  if (index < 0 || target < 0 || target >= keys.length) return null;
  const next = [...keys];
  next[index] = keys[target] ?? key;
  next[target] = key;
  return next;
}

/** The text the editor starts from: the draft, else the current version, else the template, else empty. */
export function editorStartTexts(doc: LegalDocumentDetail): LegalTextsView {
  return doc.draft ?? doc.current?.texts ?? doc.template ?? {};
}

/** True when two text sets hold the same text in every language (empty and missing alike). */
export function sameTexts(a: LegalTextsView, b: LegalTextsView): boolean {
  const langs = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const lang of langs) {
    if ((a[lang] ?? '').trim() !== (b[lang] ?? '').trim()) return false;
  }
  return true;
}

/** The audit row field the Settings History shows for a legal document action. */
export function legalAuditField(action: string): string {
  switch (action) {
    case 'requirement_changed':
      return 'requirement';
    case 'version_published':
      return 'number';
    case 'document_created':
      return 'key';
    case 'document_renamed':
      return 'names';
    case 'document_reordered':
    case 'document_unarchived':
      return 'sortOrder';
    case 'document_archived':
      return 'archivedAt';
    default:
      return 'languages';
  }
}

/**
 * The messages of a refused create or rename: each problem the API listed
 * (`details.problems`), else the translated error code.
 */
export function legalDocumentProblemMessages(err: unknown, t: TFunction): string[] {
  if (!(err instanceof ApiError)) return [];
  const body = err.body as { details?: { problems?: unknown } } | null;
  const problems = body?.details?.problems;
  if (!Array.isArray(problems)) return [];
  return problems
    .filter((p): p is string => typeof p === 'string')
    .map((problem) => {
      const [code, lang] = problem.split(':');
      switch (code) {
        case 'key_invalid':
          return t('legalDocuments.documents.keyInvalid');
        case 'key_reserved':
          return t('legalDocuments.documents.keyReserved');
        case 'key_taken':
          return t('legalDocuments.documents.keyTaken');
        case 'name_required':
          return t('legalDocuments.documents.nameRequired');
        case 'name_too_long':
          return t('legalDocuments.documents.nameTooLong', { language: lang ?? '' });
        default:
          return problem;
      }
    });
}

/** Why the Legal Documents page warns about a document, or none. */
export type LegalDocumentWarning =
  | { kind: 'template' }
  | { kind: 'unpublished' }
  | { kind: 'placeholders'; where: 'current' | 'draft'; placeholders: string[] };

/**
 * The warnings of a document (owner decision OD-5): no published version (the
 * public page of a system document shows the built-in template; a document an
 * operator added is not shown to drivers at all), and template placeholders
 * left in the current version or the draft.
 */
export function legalDocumentWarnings(doc: LegalDocumentDetail): LegalDocumentWarning[] {
  const warnings: LegalDocumentWarning[] = [];
  if (doc.current == null) warnings.push({ kind: doc.system ? 'template' : 'unpublished' });
  const inCurrent = doc.current == null ? [] : placeholdersOf(doc.current.texts);
  if (inCurrent.length > 0) {
    warnings.push({ kind: 'placeholders', where: 'current', placeholders: inCurrent });
  }
  const inDraft = doc.draft == null ? [] : placeholdersOf(doc.draft);
  if (inDraft.length > 0) {
    warnings.push({ kind: 'placeholders', where: 'draft', placeholders: inDraft });
  }
  return warnings;
}

/** Every template placeholder of a document's texts, each once. */
export function placeholdersOf(texts: LegalTextsView): string[] {
  const found = new Set<string>();
  for (const entry of legalTextsPlaceholders(texts)) {
    for (const token of entry.placeholders) found.add(token);
  }
  return [...found];
}
