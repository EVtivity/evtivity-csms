// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq } from 'drizzle-orm';
import {
  SYSTEM_LEGAL_DOCUMENT_KEYS,
  type SystemLegalDocumentKey,
  type LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { defaultLegalTexts } from '@evtivity/lib/legal-default-content';
import { db } from './config.js';
import { legalDocumentAuditLog } from './schema/audit.js';
import {
  getCurrentLegalVersions,
  publishLegalDocumentVersion,
  setLegalDocumentRequirement,
} from './lib/legal-documents.js';

/**
 * What the demo asks drivers (owner decision OD-11): installs start at Show
 * Only, the demo shows the feature with the Terms to accept and the Privacy
 * Policy to acknowledge. The demo drivers answer version 1 (the acceptance step
 * of the seed), so no demo driver is blocked.
 */
export const DEMO_LEGAL_REQUIREMENTS: Readonly<Record<SystemLegalDocumentKey, LegalRequirement>> = {
  terms_of_service: 'accept',
  privacy_policy: 'acknowledge',
};

/**
 * Sets the demo requirement of each document nobody set a requirement for
 * yet (no `requirement_changed` audit row), through the one writer (audited,
 * actor system). Its own audit row makes a rerun skip it, and an operator's
 * choice stays. Returns the documents changed.
 */
export async function seedDemoLegalRequirements(): Promise<SystemLegalDocumentKey[]> {
  const changed: SystemLegalDocumentKey[] = [];
  for (const type of SYSTEM_LEGAL_DOCUMENT_KEYS) {
    const [set] = await db
      .select({ id: legalDocumentAuditLog.id })
      .from(legalDocumentAuditLog)
      .where(
        and(
          eq(legalDocumentAuditLog.legalDocumentIdSnapshot, type),
          eq(legalDocumentAuditLog.action, 'requirement_changed'),
        ),
      )
      .limit(1);
    if (set != null) continue;
    const result = await setLegalDocumentRequirement(type, DEMO_LEGAL_REQUIREMENTS[type], {
      actor: 'system',
      actorLabel: 'demo-seed',
    });
    if (result.changed) changed.push(type);
  }
  return changed;
}

/**
 * Publishes the built-in template as version 1 of each demo legal document
 * that has no version yet, through the one writer (audited, actor system). A
 * document an operator published stays as it is, so a rerun publishes nothing.
 * Returns the documents published.
 */
export async function seedDemoLegalDocuments(): Promise<SystemLegalDocumentKey[]> {
  const current = await getCurrentLegalVersions();
  const published: SystemLegalDocumentKey[] = [];
  for (const type of SYSTEM_LEGAL_DOCUMENT_KEYS) {
    if (current.get(type)?.current != null) continue;
    await publishLegalDocumentVersion({
      key: type,
      texts: defaultLegalTexts(type),
      requiresRenewal: false,
      changeNote: null,
      publishedByUserId: null,
      actor: { actor: 'system', actorLabel: 'demo-seed' },
    });
    published.push(type);
  }
  return published;
}
