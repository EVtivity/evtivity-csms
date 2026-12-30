// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// How many active drivers a publish or a requirement change would ask to
// accept or acknowledge a document. It runs the change through
// owedLegalDocuments, the decision the enforcement uses, so the number the
// operator confirms is the number of drivers who will be asked.

import { sql } from 'drizzle-orm';
import {
  owedLegalDocuments,
  type LegalAcceptanceFact,
  type LegalDocumentState,
} from '@evtivity/lib/legal-acceptance';
import type { LegalDocumentKey, LegalRequirement } from '@evtivity/lib/legal-documents';
import { db } from '../config.js';
import { drivers } from '../schema/drivers.js';
import { driverLegalAcceptances } from '../schema/legal-documents.js';
import { inCurrentAnswersRound } from './legal-acceptances.js';
import { getLegalDocument } from './legal-documents.js';
import { currentLegalDocumentState } from './legal-document-state.js';

/** The change the operator is about to confirm. */
export type LegalPublishChange =
  | { kind: 'publish'; requiresRenewal: boolean }
  | { kind: 'requirement'; requirement: LegalRequirement }
  | { kind: 'unarchive' };

export interface LegalPublishImpact {
  /** Drivers that are active and not erased. */
  activeDrivers: number;
  /** Of them, the drivers who would owe this document after the change. */
  driversAsked: number;
  /** The version number a publish would get. */
  nextVersion: number;
}

/**
 * One group of active drivers with the same newest answered version of the
 * document, of any kind (`answered`) and of an agreement (`accepted`): an
 * Accept requirement counts only the agreements (OD-10).
 */
export interface AcceptanceGroup {
  answered: number | null;
  accepted: number | null;
  drivers: number;
}

/** The document state after the change. */
export function documentAfterChange(
  doc: LegalDocumentState,
  change: LegalPublishChange,
): LegalDocumentState {
  const current = doc.current;
  if (change.kind === 'unarchive') return doc;
  if (change.kind === 'requirement') {
    return { key: doc.key, requirement: change.requirement, current };
  }
  const number = (current?.number ?? 0) + 1;
  // A first version is owed from version 1 whatever the renewal choice (its floor is 1).
  const renewalFloor = change.requiresRenewal ? number : (current?.renewalFloor ?? 1);
  return {
    key: doc.key,
    requirement: doc.requirement,
    current: { id: 'next', number, renewalFloor },
  };
}

/** Counts the drivers of the groups who would owe the document under `state`. */
export function countDriversAsked(
  state: LegalDocumentState,
  groups: readonly AcceptanceGroup[],
): number {
  let asked = 0;
  for (const group of groups) {
    // The newest answer of any kind stands as an acknowledgment, the newest
    // agreement as an agreement: together they decide both requirements.
    const facts: LegalAcceptanceFact[] = [];
    if (group.answered != null) {
      facts.push({ documentKey: state.key, versionNumber: group.answered, kind: 'acknowledged' });
    }
    if (group.accepted != null) {
      facts.push({ documentKey: state.key, versionNumber: group.accepted, kind: 'accepted' });
    }
    if (owedLegalDocuments([state], facts).length > 0) asked += group.drivers;
  }
  return asked;
}

/**
 * The impact of a change of one document (an archived one too: bringing it
 * back asks what it would owe then). Reads the document state fresh (never
 * the cache) and groups the active drivers by their newest answered and newest
 * agreed version of this document in their current round of answers, so the
 * count costs one grouped query.
 */
export async function legalPublishImpact(
  key: LegalDocumentKey,
  change: LegalPublishChange,
): Promise<LegalPublishImpact | null> {
  const doc = await getLegalDocument(key);
  if (doc == null) return null;
  const state = await currentLegalDocumentState(
    doc.id,
    doc.key,
    doc.requirement as LegalRequirement,
  );
  const rows = await db.execute<{
    answered: number | null;
    accepted: number | null;
    drivers: number;
  }>(sql`
    SELECT a.answered, a.accepted, count(*)::int AS drivers
    FROM ${drivers}
    LEFT JOIN LATERAL (
      SELECT
        max(v.number)::int AS answered,
        max(v.number) FILTER (WHERE ${driverLegalAcceptances.kind} = 'accepted')::int AS accepted
      FROM ${driverLegalAcceptances}
      JOIN legal_document_versions v ON v.id = ${driverLegalAcceptances.versionId}
      WHERE ${driverLegalAcceptances.driverId} = ${drivers.id}
        AND ${driverLegalAcceptances.documentId} = ${doc.id}
        AND ${inCurrentAnswersRound()}
    ) a ON true
    WHERE ${drivers.isActive} AND ${drivers.erasedAt} IS NULL
    GROUP BY a.answered, a.accepted
  `);
  const groups: AcceptanceGroup[] = [...rows].map((r) => ({
    answered: r.answered,
    accepted: r.accepted,
    drivers: r.drivers,
  }));
  return {
    activeDrivers: groups.reduce((sum, g) => sum + g.drivers, 0),
    driversAsked: countDriversAsked(documentAfterChange(state, change), groups),
    nextVersion: (state.current?.number ?? 0) + 1,
  };
}
