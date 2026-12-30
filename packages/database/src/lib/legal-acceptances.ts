// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The only writer of driver_legal_acceptances, and the readers of what a
// driver accepted. Rows are evidence and never change: the trigger refuses
// every update but the erasure's, which clears the IP address and user agent
// and keeps the driver id, version, kind, channel and time. An answer is
// written only for the version that is current under the document's row lock
// (FOR SHARE: a publish takes FOR UPDATE, so it waits for the answer, and the
// answer never names a version a publish replaced a moment earlier).

import {
  and,
  asc,
  countDistinct,
  desc,
  eq,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import {
  legalAcceptanceKind,
  owedLegalDocuments,
  uncoveredLegalDocuments,
  type LegalAcceptanceFact,
  type LegalAcceptanceInput,
  type LegalAcceptanceKind,
  type LegalDocumentState,
  type OwedLegalDocument,
} from '@evtivity/lib/legal-acceptance';
import type {
  LegalDocumentKey,
  LegalDocumentNames,
  LegalRequirement,
} from '@evtivity/lib/legal-documents';
import { db } from '../config.js';
import {
  driverLegalAcceptances,
  legalDocuments,
  legalDocumentVersions,
} from '../schema/legal-documents.js';
import { drivers } from '../schema/drivers.js';
import { driverAuditLog } from '../schema/audit.js';
import { writeAudit } from './audit.js';
import { DEMO_DRIVER_EMAIL_SQL } from '../seed-demo-avatars.js';
import {
  getCurrentLegalVersions,
  legalDocumentsStamp,
  legalNamesOf,
  LegalDocumentNotFoundError,
  readLegalVersionsSnapshot,
  type LegalDocumentActor,
  type LegalVersionsSnapshot,
} from './legal-documents.js';

const logger = createLogger('legal-acceptances');

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Where an answer was given. */
export type LegalAcceptanceChannel = 'registration' | 'portal' | 'app';

/** The request an answer came with, kept as evidence. */
export interface LegalAcceptanceEvidence {
  channel: LegalAcceptanceChannel;
  ipAddress: string | null;
  userAgent: string | null;
}

/** The version the driver answered is no longer the current one (or never was). */
export class LegalDocumentVersionStaleError extends Error {
  constructor(readonly current: { id: string; number: number } | null) {
    super('The legal document version is not the current one');
    this.name = 'LegalDocumentVersionStaleError';
  }
}

/** The answer came with a session that a reset or sign-out everywhere has ended since. */
export class LegalAcceptanceSessionEndedError extends Error {
  constructor() {
    super('The session ended before the answer was recorded');
    this.name = 'LegalAcceptanceSessionEndedError';
  }
}

/** Registration or a guest checkout without an answer for every owed document. */
export class LegalAcceptanceRequiredError extends Error {
  constructor(readonly owed: OwedLegalDocument[]) {
    super('Accept or acknowledge the legal documents first');
    this.name = 'LegalAcceptanceRequiredError';
  }
}

const IP_MAX = 64;
const USER_AGENT_MAX = 255;

function evidenceColumns(evidence: LegalAcceptanceEvidence) {
  return {
    channel: evidence.channel,
    ipAddress: evidence.ipAddress?.slice(0, IP_MAX) ?? null,
    userAgent: evidence.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
  };
}

/** The active documents' state for `owedLegalDocuments`, as the cached reader returns it. */
export async function currentLegalDocumentStates(
  options: { fresh?: boolean } = {},
): Promise<LegalDocumentState[]> {
  return [...(await getCurrentLegalVersions(options)).values()];
}

/**
 * The answers that count: those of the driver's current round (a reclaimed
 * email address starts a new round). Every query that counts answers uses this
 * condition, with `drivers` joined.
 */
export function inCurrentAnswersRound(): SQL {
  return sql`${driverLegalAcceptances.answersRound} = ${drivers.legalAnswersRound}`;
}

/** Every version number the driver answered, per document, with the kind of each answer. */
export async function driverLegalAcceptanceFacts(driverId: string): Promise<LegalAcceptanceFact[]> {
  const rows = await db
    .select({
      documentKey: legalDocuments.key,
      versionNumber: legalDocumentVersions.number,
      kind: driverLegalAcceptances.kind,
    })
    .from(driverLegalAcceptances)
    .innerJoin(
      legalDocumentVersions,
      eq(legalDocumentVersions.id, driverLegalAcceptances.versionId),
    )
    .innerJoin(legalDocuments, eq(legalDocuments.id, driverLegalAcceptances.documentId))
    .innerJoin(drivers, eq(drivers.id, driverLegalAcceptances.driverId))
    .where(and(eq(driverLegalAcceptances.driverId, driverId), inCurrentAnswersRound()));
  return rows.map((r) => ({
    documentKey: r.documentKey,
    versionNumber: r.versionNumber,
    kind: r.kind as LegalAcceptanceKind,
  }));
}

/**
 * What the driver owes now: the current versions from the cached reader (60 s,
 * cleared on publish) and the driver's answers from the database. Each call
 * also reads the documents' stamp: when another process published or changed
 * a requirement since the cache was filled, the versions are read again, so a
 * stale cache never passes a driver who owes. The answer read is skipped when
 * no document can be owed. A read error is thrown: the caller fails closed.
 */
export async function owedLegalDocumentsForDriver(
  driverId: string,
  options: { fresh?: boolean } = {},
): Promise<OwedLegalDocument[]> {
  let snapshot = await readLegalVersionsSnapshot(options);
  const mayOwe = (s: LegalVersionsSnapshot): boolean =>
    owedLegalDocuments([...s.documents.values()], []).length > 0;
  const [stamp, facts] = await Promise.all([
    legalDocumentsStamp(),
    mayOwe(snapshot) ? driverLegalAcceptanceFacts(driverId) : Promise.resolve(null),
  ]);
  if (stamp !== snapshot.stamp) snapshot = await readLegalVersionsSnapshot({ fresh: true });
  if (!mayOwe(snapshot)) return [];
  return owedLegalDocuments(
    [...snapshot.documents.values()],
    facts ?? (await driverLegalAcceptanceFacts(driverId)),
  );
}

/** What a new account or a guest owes: every document with a requirement and a version. */
export async function owedLegalDocumentsForNewcomer(): Promise<OwedLegalDocument[]> {
  return owedLegalDocuments(await currentLegalDocumentStates({ fresh: true }), []);
}

/** A document's state with its id, as read under the row locks. */
interface LockedLegalDocumentState extends LegalDocumentState {
  documentId: string;
  archived: boolean;
}

/**
 * The state of every document (archived ones too, flagged) read in the
 * transaction, each document row locked FOR SHARE, so no publish, requirement
 * change, archive or bring-back runs until it commits. Locked in id order (no
 * deadlock between two lockers), returned in the display order. `key` narrows
 * the read to one document.
 */
async function lockedDocumentStates(
  tx: Tx,
  key?: LegalDocumentKey,
): Promise<LockedLegalDocumentState[]> {
  const docs = await tx
    .select({
      id: legalDocuments.id,
      key: legalDocuments.key,
      requirement: legalDocuments.requirement,
      archivedAt: legalDocuments.archivedAt,
      sortOrder: legalDocuments.sortOrder,
      createdAt: legalDocuments.createdAt,
    })
    .from(legalDocuments)
    .where(key == null ? undefined : eq(legalDocuments.key, key))
    .orderBy(asc(legalDocuments.id))
    .for('share');
  if (docs.length === 0) return [];
  const versions = await tx
    .select({
      documentId: legalDocumentVersions.documentId,
      id: legalDocumentVersions.id,
      number: legalDocumentVersions.number,
      requiresRenewal: legalDocumentVersions.requiresRenewal,
    })
    .from(legalDocumentVersions)
    .where(key == null ? undefined : eq(legalDocumentVersions.documentId, docs[0]?.id ?? ''));
  const ordered = [...docs].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
  return ordered.map((doc) => {
    const own = versions.filter((v) => v.documentId === doc.id);
    const latest = own.reduce<(typeof own)[number] | null>(
      (best, v) => (best == null || v.number > best.number ? v : best),
      null,
    );
    const floor = own.filter((v) => v.requiresRenewal).reduce((m, v) => Math.max(m, v.number), 1);
    return {
      documentId: doc.id,
      key: doc.key,
      archived: doc.archivedAt != null,
      requirement: doc.requirement as LegalRequirement,
      current:
        latest == null ? null : { id: latest.id, number: latest.number, renewalFloor: floor },
    };
  });
}

/** The active documents of a locked read: an archived document is never owed (L6). */
function activeStates(states: readonly LockedLegalDocumentState[]): LockedLegalDocumentState[] {
  return states.filter((s) => !s.archived);
}

interface AnswerToWrite {
  key: LegalDocumentKey;
  documentId: string;
  versionId: string;
  kind: LegalAcceptanceKind;
}

function answersFor(
  owed: readonly OwedLegalDocument[],
  states: readonly LockedLegalDocumentState[],
): AnswerToWrite[] {
  return owed.map((o) => ({
    key: o.key,
    documentId: states.find((s) => s.key === o.key)?.documentId ?? '',
    versionId: o.versionId,
    kind: legalAcceptanceKind(o.requirement),
  }));
}

async function insertAnswers(
  tx: Tx,
  driverId: string,
  answers: readonly AnswerToWrite[],
  evidence: LegalAcceptanceEvidence,
  sessionVersion?: number,
): Promise<AnswerToWrite[]> {
  if (answers.length === 0) return [];
  // An answer belongs to the round it was given in. The driver row is held
  // FOR SHARE, so a password reset (which ends the sessions and starts a new
  // round under FOR UPDATE) runs wholly before or after this write; a session
  // that reset ended is refused, whatever the timing of its request.
  const [driver] = await tx
    .select({ round: drivers.legalAnswersRound, sessionVersion: drivers.sessionVersion })
    .from(drivers)
    .where(eq(drivers.id, driverId))
    .for('share');
  if (sessionVersion != null && driver?.sessionVersion !== sessionVersion) {
    throw new LegalAcceptanceSessionEndedError();
  }
  const answersRound = driver?.round ?? 0;
  const rows = await tx
    .insert(driverLegalAcceptances)
    .values(
      answers.map((a) => ({
        driverId,
        documentId: a.documentId,
        versionId: a.versionId,
        kind: a.kind,
        answersRound,
        ...evidenceColumns(evidence),
      })),
    )
    .onConflictDoNothing({
      target: [
        driverLegalAcceptances.driverId,
        driverLegalAcceptances.versionId,
        driverLegalAcceptances.kind,
        driverLegalAcceptances.answersRound,
      ],
    })
    .returning({ versionId: driverLegalAcceptances.versionId });
  const written = new Set(rows.map((r) => r.versionId));
  return answers.filter((a) => written.has(a.versionId));
}

/**
 * The history row of answers, after their commit: the stored answers are the evidence, and the row
 * only repeats them. A problem with the audit table never keeps a driver out of the portal.
 */
async function auditAnswers(
  driverId: string,
  written: readonly AnswerToWrite[],
  versionNumbers: ReadonlyMap<string, number>,
  evidence: LegalAcceptanceEvidence,
  actor: LegalDocumentActor,
): Promise<void> {
  if (written.length === 0) return;
  await writeAudit(
    { table: driverAuditLog, idColumn: 'driver_id' },
    {
      entityId: driverId,
      entityIdSnapshot: driverId,
      action: 'legal_accepted',
      ...actor,
      before: null,
      after: {
        channel: evidence.channel,
        documents: written.map((w) => ({
          documentKey: w.key,
          versionId: w.versionId,
          versionNumber: versionNumbers.get(w.versionId) ?? null,
          kind: w.kind,
        })),
      },
    },
    db,
    logger,
  );
}

/**
 * Records a driver's answer to the current version of one document. Under the
 * document's row lock the version must still be the current one, else
 * `LegalDocumentVersionStaleError` names the current version. A second answer
 * to the same version writes nothing (unique driver and version). The kind
 * follows the document's requirement; `none` records an acknowledgment.
 */
export async function acceptLegalDocumentVersion(input: {
  driverId: string;
  documentKey: LegalDocumentKey;
  versionId: string;
  evidence: LegalAcceptanceEvidence;
  actor: LegalDocumentActor;
  /** The `sv` claim of the driver's access token: refused when the session has ended since. */
  sessionVersion?: number;
}): Promise<{ recorded: boolean; versionNumber: number; kind: LegalAcceptanceKind }> {
  const { written, versionNumber, kind } = await db.transaction(async (tx) => {
    const [state] = await lockedDocumentStates(tx, input.documentKey);
    // An archived document is never shown for acceptance (L6).
    if (state == null || state.archived) throw new LegalDocumentNotFoundError(input.documentKey);
    const current = state.current;
    if (current == null || current.id !== input.versionId) {
      throw new LegalDocumentVersionStaleError(
        current == null ? null : { id: current.id, number: current.number },
      );
    }
    const kind = legalAcceptanceKind(state.requirement);
    const stored = await insertAnswers(
      tx,
      input.driverId,
      [{ key: state.key, documentId: state.documentId, versionId: current.id, kind }],
      input.evidence,
      input.sessionVersion,
    );
    return { written: stored, versionNumber: current.number, kind };
  });
  await auditAnswers(
    input.driverId,
    written,
    new Map([[input.versionId, versionNumber]]),
    input.evidence,
    input.actor,
  );
  return { recorded: written.length > 0, versionNumber, kind };
}

/**
 * Writes the answers of a new account in its registration transaction. Under
 * the documents' row locks every owed document's current version must be in
 * `given`, else `LegalAcceptanceRequiredError` (the caller's transaction rolls
 * back, so no driver row stays). Answers to documents that are not owed are
 * not recorded. `audit` writes the history row: call it after the commit.
 */
export async function recordRegistrationLegalAcceptances(
  tx: Tx,
  driverId: string,
  given: readonly LegalAcceptanceInput[],
  evidence: LegalAcceptanceEvidence,
): Promise<{ owed: OwedLegalDocument[]; audit: () => Promise<void> }> {
  const states = activeStates(await lockedDocumentStates(tx));
  const owed = owedLegalDocuments(states, []);
  const uncovered = uncoveredLegalDocuments(owed, given);
  if (uncovered.length > 0) throw new LegalAcceptanceRequiredError(uncovered);
  const written = await insertAnswers(tx, driverId, answersFor(owed, states), evidence);
  const versionNumbers = new Map(owed.map((o) => [o.versionId, o.versionNumber]));
  const actor = { actor: 'driver', actorDriverId: driverId } as const;
  return {
    owed,
    audit: () => auditAnswers(driverId, written, versionNumbers, evidence, actor),
  };
}

/** One version a guest accepted, as stored on the guest session. */
export interface GuestLegalAcceptance {
  documentKey: LegalDocumentKey;
  versionId: string;
  versionNumber: number;
  kind: LegalAcceptanceKind;
}

/**
 * Checks a guest checkout's answers against the current versions and returns
 * what the guest session stores with its insert, or throws
 * `LegalAcceptanceRequiredError` when an owed document is not answered.
 * Without `tx` the versions are read fresh (the early check before any
 * station lookup or hold). With the insert's transaction every document row
 * is locked FOR SHARE, so no publish lands between this check and the guest
 * session insert (review LA-L3): the stored record names the versions current
 * when the row was written. Nothing owed stores an empty list.
 */
export async function guestLegalAcceptanceRecord(
  given: readonly LegalAcceptanceInput[],
  tx?: Tx,
): Promise<GuestLegalAcceptance[]> {
  const owed =
    tx == null
      ? await owedLegalDocumentsForNewcomer()
      : owedLegalDocuments(activeStates(await lockedDocumentStates(tx)), []);
  const uncovered = uncoveredLegalDocuments(owed, given);
  if (uncovered.length > 0) throw new LegalAcceptanceRequiredError(uncovered);
  return owed.map((o) => ({
    documentKey: o.key,
    versionId: o.versionId,
    versionNumber: o.versionNumber,
    kind: legalAcceptanceKind(o.requirement),
  }));
}

/** One answer of a driver as the CSMS driver page and the portal show it. */
export interface DriverLegalAcceptanceRow {
  id: number;
  documentKey: LegalDocumentKey;
  /** The document's names, for a history that lists archived documents too. */
  documentNames: LegalDocumentNames;
  documentArchived: boolean;
  versionId: string;
  versionNumber: number;
  kind: LegalAcceptanceKind;
  channel: LegalAcceptanceChannel;
  ipAddress: string | null;
  userAgent: string | null;
  acceptedAt: Date;
  /** Given in the driver's current round of answers, so it counts toward what the driver owes. */
  counts: boolean;
}

/** Every answer of a driver, newest first. */
export async function listDriverLegalAcceptances(
  driverId: string,
): Promise<DriverLegalAcceptanceRow[]> {
  const rows = await db
    .select({
      id: driverLegalAcceptances.id,
      documentKey: legalDocuments.key,
      documentNames: legalDocuments.names,
      documentArchivedAt: legalDocuments.archivedAt,
      versionId: driverLegalAcceptances.versionId,
      versionNumber: legalDocumentVersions.number,
      kind: driverLegalAcceptances.kind,
      channel: driverLegalAcceptances.channel,
      ipAddress: driverLegalAcceptances.ipAddress,
      userAgent: driverLegalAcceptances.userAgent,
      acceptedAt: driverLegalAcceptances.acceptedAt,
      counts: sql<boolean>`${inCurrentAnswersRound()}`,
    })
    .from(driverLegalAcceptances)
    .innerJoin(
      legalDocumentVersions,
      eq(legalDocumentVersions.id, driverLegalAcceptances.versionId),
    )
    .innerJoin(legalDocuments, eq(legalDocuments.id, driverLegalAcceptances.documentId))
    .innerJoin(drivers, eq(drivers.id, driverLegalAcceptances.driverId))
    .where(eq(driverLegalAcceptances.driverId, driverId))
    .orderBy(desc(driverLegalAcceptances.acceptedAt), desc(driverLegalAcceptances.id));
  return rows.map(({ documentArchivedAt, ...r }) => ({
    ...r,
    documentNames: legalNamesOf(r.documentNames),
    documentArchived: documentArchivedAt != null,
    kind: r.kind as LegalAcceptanceKind,
    channel: r.channel as LegalAcceptanceChannel,
  }));
}

/** How many drivers answered each version of a document, by version id. */
export async function legalVersionAcceptanceCounts(
  documentId: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      versionId: driverLegalAcceptances.versionId,
      drivers: countDistinct(driverLegalAcceptances.driverId),
    })
    .from(driverLegalAcceptances)
    .innerJoin(drivers, eq(drivers.id, driverLegalAcceptances.driverId))
    .where(and(eq(driverLegalAcceptances.documentId, documentId), inCurrentAnswersRound()))
    .groupBy(driverLegalAcceptances.versionId);
  return new Map(rows.map((r) => [r.versionId, r.drivers]));
}

/**
 * Demo installs only: every demo driver (the drivers the demo seed creates,
 * `DEMO_DRIVER_EMAIL_SQL`) that is not erased answers version 1 of each
 * document that has one, so the demo portal is not blocked. Other drivers
 * (a simulator-only driver such as the simulator test driver the dev seed
 * creates, a driver who registered or an operator created) never get an
 * answer they did not give, so a reseed adds no rows. A driver who already
 * answered a version keeps it; a rerun writes nothing. The rows name the seed
 * in the user agent. Returns the rows written.
 */
export async function seedDemoDriverLegalAcceptances(): Promise<number> {
  const firsts = await db
    .select({
      documentId: legalDocumentVersions.documentId,
      id: legalDocumentVersions.id,
      requirement: legalDocuments.requirement,
    })
    .from(legalDocumentVersions)
    .innerJoin(legalDocuments, eq(legalDocuments.id, legalDocumentVersions.documentId))
    .where(and(eq(legalDocumentVersions.number, 1), isNull(legalDocuments.archivedAt)));
  let written = 0;
  for (const first of firsts) {
    const kind = legalAcceptanceKind(first.requirement as LegalRequirement);
    // An earlier answer counts unless it is an acknowledgment of a document drivers must accept.
    const result = await db.execute(sql`
      INSERT INTO ${driverLegalAcceptances}
        ("driver_id", "document_id", "version_id", "kind", "channel", "user_agent", "answers_round")
      SELECT d."id", ${first.documentId}, ${first.id}, ${kind}, 'registration', 'demo-seed',
        d."legal_answers_round"
      FROM ${drivers} d
      WHERE d."erased_at" IS NULL
        AND d."simulator_only" = false
        AND d."email" IS NOT NULL
        AND ${sql.raw(DEMO_DRIVER_EMAIL_SQL.replaceAll('email', 'd."email"'))}
        AND NOT EXISTS (
          SELECT 1 FROM ${driverLegalAcceptances} a
          WHERE a."driver_id" = d."id" AND a."document_id" = ${first.documentId}
            AND a."answers_round" = d."legal_answers_round"
            AND (${kind} = 'acknowledged' OR a."kind" = 'accepted')
        )
      ON CONFLICT ("driver_id", "version_id", "kind", "answers_round") DO NOTHING
      RETURNING 1
    `);
    written += result.length;
  }
  return written;
}

/** Clears the personal data of a driver's acceptances, in the erasure transaction. Returns the rows changed. */
export async function scrubDriverLegalAcceptanceEvidence(
  tx: Tx,
  driverId: string,
): Promise<number> {
  const rows = await tx
    .update(driverLegalAcceptances)
    .set({ ipAddress: null, userAgent: null })
    .where(
      and(
        eq(driverLegalAcceptances.driverId, driverId),
        or(
          isNotNull(driverLegalAcceptances.ipAddress),
          isNotNull(driverLegalAcceptances.userAgent),
        ),
      ),
    )
    .returning({ id: driverLegalAcceptances.id });
  return rows.length;
}
