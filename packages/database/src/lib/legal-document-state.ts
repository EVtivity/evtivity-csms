// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc, eq } from 'drizzle-orm';
import type { LegalDocumentState } from '@evtivity/lib/legal-acceptance';
import type { LegalDocumentKey, LegalRequirement } from '@evtivity/lib/legal-documents';
import { db } from '../config.js';
import { legalDocumentVersions } from '../schema/legal-documents.js';

/**
 * The state of one document read from the database (never the cache), archived
 * or not: its requirement, current version and renewal floor.
 */
export async function currentLegalDocumentState(
  documentId: string,
  key: LegalDocumentKey,
  requirement: LegalRequirement,
): Promise<LegalDocumentState> {
  const versions = await db
    .select({
      id: legalDocumentVersions.id,
      number: legalDocumentVersions.number,
      requiresRenewal: legalDocumentVersions.requiresRenewal,
    })
    .from(legalDocumentVersions)
    .where(eq(legalDocumentVersions.documentId, documentId))
    .orderBy(desc(legalDocumentVersions.number));
  const latest = versions[0];
  const floor = versions.find((v) => v.requiresRenewal)?.number ?? 1;
  return {
    key,
    requirement,
    current:
      latest == null
        ? null
        : { id: latest.id, number: latest.number, renewalFloor: Math.max(1, floor) },
  };
}
