// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import type { OwedLegalDocument } from '@evtivity/lib/legal-acceptance';

/** A legal document a driver, a new account or a guest must still accept or acknowledge. */
export const owedItem = z
  .object({
    key: z.string().describe('The key of the document owed'),
    type: z
      .string()
      .describe(
        'The same as key, kept for clients written before operators could add documents (terms_of_service, privacy_policy)',
      ),
    versionId: z.string().describe('Its current version, the one to accept or acknowledge'),
    versionNumber: z.number().int().describe('The current version number'),
    requirement: z
      .enum(['acknowledge', 'accept'])
      .describe('accept: agree to it; acknowledge: confirm having read it'),
  })
  .loose();

export type OwedItem = z.infer<typeof owedItem>;

/**
 * The owed documents as the API sends them: each with its key, and the key
 * again as `type`, which clients written before operators could add documents
 * read.
 */
export function owedForClients(owed: readonly OwedLegalDocument[]): OwedItem[] {
  return owed.map((o) => ({
    key: o.key,
    type: o.key,
    versionId: o.versionId,
    versionNumber: o.versionNumber,
    requirement: o.requirement,
  }));
}
