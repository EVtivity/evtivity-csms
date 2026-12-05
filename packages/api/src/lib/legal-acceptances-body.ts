// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import type { LegalAcceptanceInput } from '@evtivity/lib/legal-acceptance';
import { LEGAL_DOCUMENT_ACTIVE_LIMIT } from '@evtivity/lib/legal-documents';
import { owedItem } from './legal-owed-item.js';

/** One answer: the document by its key (or, from older clients, its type) and the version. */
export const legalAnswerItem = z.object({
  documentKey: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe('The key of the document answered (GET /v1/portal/legal/current, owed[].key)'),
  documentType: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe(
      'The key under its earlier name, sent by clients written before operators could add documents (terms_of_service or privacy_policy); documentKey wins when both are sent',
    ),
  versionId: z.string().min(1).max(64).describe('The current version id the person answered'),
});

/** The legal document versions a new account or a guest accepted or acknowledged. */
export const legalAcceptancesBody = z
  .array(legalAnswerItem)
  .max(LEGAL_DOCUMENT_ACTIVE_LIMIT * 2)
  .optional()
  .describe(
    'The current version of every owed legal document (GET /v1/portal/legal/current, owed), after the person checked its box. Without one of them the request answers 400 LEGAL_ACCEPTANCE_REQUIRED with details.owed',
  );

/**
 * The answers with each document named by its key: `documentKey`, else the
 * `documentType` an older client sends. An answer naming neither covers no
 * document, so the owed document stays unanswered.
 */
export function legalAnswersInput(
  answers: readonly z.infer<typeof legalAnswerItem>[] | undefined,
): LegalAcceptanceInput[] {
  return (answers ?? []).flatMap((a) => {
    const documentKey = a.documentKey ?? a.documentType;
    return documentKey == null ? [] : [{ documentKey, versionId: a.versionId }];
  });
}

/** The 400 of a request without an answer for every owed legal document. */
export const legalAcceptanceRequiredFields = {
  details: z
    .object({ owed: z.array(owedItem).describe('The documents still to accept or acknowledge') })
    .loose()
    .optional(),
};
