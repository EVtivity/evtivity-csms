// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  LEGAL_DOCUMENT_PATHS,
  SYSTEM_LEGAL_DOCUMENT_NAMES,
  isSystemLegalDocumentKey,
  legalNameFor,
  type LegalDocumentKey,
  type LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { toUiLanguage, type UiLanguage } from '@evtivity/lib/languages';
import { api } from './api';

/** Query key prefix of the signed-in driver's legal documents; a 403 LEGAL_ACCEPTANCE_REQUIRED refreshes it. */
export const DRIVER_LEGAL_KEY = ['portal-legal'] as const;

/** Query key prefix of what a new account or a guest owes (public). */
export const CURRENT_LEGAL_KEY = ['portal-legal-current'] as const;

/** A document the driver, a new account or a guest must accept or acknowledge. */
export interface OwedLegalDocument {
  key: LegalDocumentKey;
  versionId: string;
  versionNumber: number;
  requirement: Exclude<LegalRequirement, 'none'>;
}

/** An owed document with its name in the UI language. */
export interface NamedOwedLegalDocument extends OwedLegalDocument {
  name: string;
}

export interface CurrentLegalVersions {
  /** The active documents in the operator's order. */
  documents: {
    key: LegalDocumentKey;
    name: string;
    system: boolean;
    requirement: LegalRequirement;
    current: { id: string; number: number; publishedAt: string } | null;
  }[];
  owed: OwedLegalDocument[];
}

export interface DriverLegalDocument {
  key: LegalDocumentKey;
  name: string;
  system: boolean;
  requirement: LegalRequirement;
  current: { id: string; number: number; publishedAt: string; html: string } | null;
  acceptance: {
    versionId: string;
    versionNumber: number;
    kind: 'accepted' | 'acknowledged';
    acceptedAt: string;
  } | null;
  owed: boolean;
}

export interface DriverLegal {
  /** The active documents in the operator's order. */
  documents: DriverLegalDocument[];
  owed: OwedLegalDocument[];
}

/**
 * The public page of a document: the system documents keep `/terms-of-service`
 * and `/privacy-policy`, every other document is `/legal/<key>`.
 */
export function legalDocumentHref(key: LegalDocumentKey): string {
  if (isSystemLegalDocumentKey(key)) return `/${LEGAL_DOCUMENT_PATHS[key]}`;
  return `/legal/${encodeURIComponent(key)}`;
}

/** The answers a registration or guest checkout sends for the owed documents. */
export function legalAcceptancesFor(
  owed: readonly OwedLegalDocument[],
): { documentKey: LegalDocumentKey; versionId: string }[] {
  return owed.map((o) => ({ documentKey: o.key, versionId: o.versionId }));
}

/**
 * The owed documents in the API order, each with the name the API sent in the
 * UI language. A system document the list does not carry falls back to its
 * built-in name, any other to its key.
 */
export function namedOwedLegalDocuments(
  data: CurrentLegalVersions | undefined,
  lang: UiLanguage,
): NamedOwedLegalDocument[] {
  const owed = data?.owed ?? [];
  if (owed.length === 0) return [];
  const names = new Map(data?.documents.map((d) => [d.key, d.name]));
  return owed.map((o) => {
    const name = names.get(o.key);
    if (name != null && name !== '') return { ...o, name };
    return {
      ...o,
      name: isSystemLegalDocumentKey(o.key)
        ? legalNameFor(SYSTEM_LEGAL_DOCUMENT_NAMES[o.key], lang, o.key)
        : o.key,
    };
  });
}

/** What a new account or a guest owes now (public), with the names in the UI language. */
export function useCurrentLegalVersions() {
  const { i18n } = useTranslation();
  const lang = toUiLanguage(i18n.language);
  const query = useQuery({
    queryKey: [...CURRENT_LEGAL_KEY, lang],
    queryFn: () => api.get<CurrentLegalVersions>(`/v1/portal/legal/current?lang=${lang}`),
    staleTime: 60_000,
  });
  return { query, owed: namedOwedLegalDocuments(query.data, lang) };
}

/** The signed-in driver's documents in a language, with what they owe. */
export function useDriverLegal(lang: UiLanguage, enabled = true) {
  return useQuery({
    queryKey: [...DRIVER_LEGAL_KEY, lang],
    queryFn: () => api.get<DriverLegal>(`/v1/portal/legal?lang=${lang}`),
    enabled,
  });
}
