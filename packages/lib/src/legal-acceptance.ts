// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { LegalDocumentKey, LegalRequirement } from './legal-documents.js';

/** What the system knows of a document when it decides what a driver owes. */
export interface LegalDocumentState {
  /** The document's stable key. */
  key: LegalDocumentKey;
  requirement: LegalRequirement;
  /** The current version, null while nothing is published. */
  current: {
    id: string;
    number: number;
    /** The lowest version number an acceptance must have to count. */
    renewalFloor: number;
  } | null;
}

/** What the record of an answer says the driver did: agreed to the document or confirmed reading it. */
export type LegalAcceptanceKind = 'accepted' | 'acknowledged';

/** One acceptance or acknowledgment of a driver. */
export interface LegalAcceptanceFact {
  documentKey: LegalDocumentKey;
  versionNumber: number;
  kind: LegalAcceptanceKind;
}

/**
 * Whether an answer of this kind meets the requirement (owner decision OD-10):
 * an Accept requirement needs an agreement, an acknowledgment never meets it;
 * an Acknowledge requirement takes either kind.
 */
export function answerMeetsRequirement(
  requirement: Exclude<LegalRequirement, 'none'>,
  kind: LegalAcceptanceKind,
): boolean {
  return requirement === 'accept' ? kind === 'accepted' : true;
}

/** A document the driver must accept or acknowledge before using the portal or app. */
export interface OwedLegalDocument {
  key: LegalDocumentKey;
  versionId: string;
  versionNumber: number;
  requirement: Exclude<LegalRequirement, 'none'>;
}

/**
 * The one decision of what a driver owes: every document the caller passes
 * (the active ones; an archived document is never passed, so never owed) whose requirement
 * is not `none`, that has a current version, and that the driver has not
 * answered at or after its renewal floor (the newest version that required
 * renewal, else version 1) with an answer that meets the requirement (an
 * Accept requirement needs an accepted answer, OD-10). Every caller (the
 * publish impact, sign-in, the API guard, the portal and the app) uses it.
 */
export function owedLegalDocuments(
  documents: readonly LegalDocumentState[],
  acceptances: readonly LegalAcceptanceFact[],
): OwedLegalDocument[] {
  const owed: OwedLegalDocument[] = [];
  for (const doc of documents) {
    if (doc.requirement === 'none' || doc.current == null) continue;
    const floor = Math.max(1, doc.current.renewalFloor);
    const requirement = doc.requirement;
    const covered = acceptances.some(
      (a) =>
        a.documentKey === doc.key &&
        a.versionNumber >= floor &&
        answerMeetsRequirement(requirement, a.kind),
    );
    if (covered) continue;
    owed.push({
      key: doc.key,
      versionId: doc.current.id,
      versionNumber: doc.current.number,
      requirement: doc.requirement,
    });
  }
  return owed;
}

export function legalAcceptanceKind(requirement: LegalRequirement): LegalAcceptanceKind {
  return requirement === 'accept' ? 'accepted' : 'acknowledged';
}

/** One document version a client says the person accepted or acknowledged. */
export interface LegalAcceptanceInput {
  documentKey: LegalDocumentKey;
  versionId: string;
}

/**
 * The owed documents a set of answers does not cover: an answer counts only
 * for the owed document's current version. Registration and guest checkout
 * refuse while this is not empty.
 */
export function uncoveredLegalDocuments(
  owed: readonly OwedLegalDocument[],
  given: readonly LegalAcceptanceInput[],
): OwedLegalDocument[] {
  return owed.filter(
    (doc) => !given.some((g) => g.documentKey === doc.key && g.versionId === doc.versionId),
  );
}
