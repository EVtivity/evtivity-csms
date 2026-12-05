// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { clearLegalVersionsCache } from '@evtivity/database';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import {
  LEGAL_DOCUMENT_KEY_MAX_LENGTH,
  LEGAL_DOCUMENT_NAME_MAX_LENGTH,
  type LegalDocumentNames,
} from '@evtivity/lib/legal-documents';
import { requireAllSiteAccess } from './site-access.js';

/** The document in the path, by its key. */
export const keyParams = z.object({
  key: z
    .string()
    .min(1)
    .max(LEGAL_DOCUMENT_KEY_MAX_LENGTH)
    .describe(
      'The key of the legal document: terms_of_service, privacy_policy or a key an operator chose',
    ),
});

/** A document name per portal language; at least one language holds a name. */
export const namesSchema = z
  .object(
    Object.fromEntries(
      UI_LANGUAGES.map((lang) => [
        lang,
        z
          .string()
          .max(LEGAL_DOCUMENT_NAME_MAX_LENGTH)
          .optional()
          .describe(`Name in ${lang}; leave out or empty to show another language's name`),
      ]),
    ),
  )
  .describe(
    'The document name per portal language (en, de, es, zh, zh-TW); at least one language is required',
  );

export const namesItem = z
  .record(z.string(), z.string())
  .describe('The document name per portal language');

export function namesInput(names: Record<string, string | undefined>): LegalDocumentNames {
  const out: LegalDocumentNames = {};
  for (const lang of UI_LANGUAGES) {
    const name = names[lang];
    if (typeof name === 'string') out[lang] = name;
  }
  return out;
}

export const SITE_NOT_FOUND = { error: 'Legal document not found', code: 'NOT_FOUND' } as const;
export const DOCUMENT_NOT_FOUND = {
  error: 'Legal document not found',
  code: 'LEGAL_DOCUMENT_NOT_FOUND',
} as const;

export const DOCUMENT_ARCHIVED = {
  error: 'The legal document is archived. Bring it back before changing it.',
  code: 'LEGAL_DOCUMENT_ARCHIVED',
} as const;

/** Legal documents are company-wide: a site-restricted user gets 404. */
export function allSites(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  return requireAllSiteAccess(request, reply, SITE_NOT_FOUND);
}

/**
 * Tells every API process to drop its cached documents. This process cleared
 * its own in the writer; a lost publish leaves the 60 s TTL, and the guard
 * rereads on a stamp mismatch.
 */
export function announceLegalDocumentsChange(log: FastifyBaseLogger): void {
  clearLegalVersionsCache();
  void getPubSub()
    .publish('cache_invalidate', JSON.stringify({ kind: 'legal_documents' }))
    .catch((err: unknown) => {
      log.warn({ err }, 'Legal documents change not published, peers refresh within 60s');
    });
}

export function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
