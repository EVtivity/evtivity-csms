// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The only writer of legal_documents, legal_document_versions and
// legal_document_audit_log. A version is numbered under the document's row
// lock, so two publishes at once get two numbers; it is never changed
// afterwards (a trigger refuses it). Creating, archiving, bringing back and
// reordering documents run under one advisory lock, so the active document
// limit holds under concurrency. A document's key never changes (trigger) and
// a document is archived, never deleted. Each write leaves its audit row in the
// same transaction and raises the document's revision when drivers can see it.

import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  LEGAL_DOCUMENT_ACTIVE_LIMIT,
  legalNamesProblems,
  normalizeLegalNames,
  normalizeLegalTexts,
  type LegalDocumentKey,
  type LegalDocumentNames,
  type LegalRequirement,
  type LegalTexts,
} from '@evtivity/lib/legal-documents';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import { sanitizeLegalTexts } from '@evtivity/lib/legal-html';
import { db } from '../config.js';
import { legalDocuments, legalDocumentVersions } from '../schema/legal-documents.js';
import { legalDocumentAuditLog } from '../schema/audit.js';
import { insertAudits, type WriteAuditArgs } from './audit.js';
import type { SameAuditFields } from './audit.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Serializes the document set changes (create, archive, bring back, reorder). */
const DOCUMENT_SET_LOCK = 'evtivity:legal-documents';

/** Who made the change, as the audit row records it. */
export type LegalDocumentActor = Pick<
  WriteAuditArgs,
  'actor' | 'actorUserId' | 'actorDriverId' | 'actorApiKeyId' | 'actorLabel'
>;

export type LegalDocumentVersionRow = typeof legalDocumentVersions.$inferSelect;
export type LegalDocumentRow = typeof legalDocuments.$inferSelect;

/** The current version of a document as every driver-facing reader sees it. */
export interface CurrentLegalVersion {
  id: string;
  number: number;
  texts: LegalTexts;
  requiresRenewal: boolean;
  publishedAt: Date;
  /**
   * The lowest version number an acceptance must have to count: the newest
   * version that required renewal, else 1.
   */
  renewalFloor: number;
}

/** An active document as the driver-facing readers see it. */
export interface CurrentLegalDocument {
  id: string;
  key: LegalDocumentKey;
  names: LegalDocumentNames;
  system: boolean;
  requirement: LegalRequirement;
  /** Null while nothing is published. */
  current: CurrentLegalVersion | null;
}

export class LegalDocumentNotFoundError extends Error {
  constructor(readonly key: string) {
    super(`Legal document ${key} not found`);
    this.name = 'LegalDocumentNotFoundError';
  }
}

/** Creating or bringing back a document would exceed the active document limit. */
export class LegalDocumentLimitError extends Error {
  constructor(readonly limit: number) {
    super(`At most ${String(limit)} legal documents can be active`);
    this.name = 'LegalDocumentLimitError';
  }
}

/** The change is not allowed on a system document (archive, rename). */
export class LegalDocumentSystemError extends Error {
  constructor(readonly key: string) {
    super(`Legal document ${key} is a system document`);
    this.name = 'LegalDocumentSystemError';
  }
}

/** Another document already uses the key (archived documents keep theirs). */
export class LegalDocumentKeyTakenError extends Error {
  constructor(readonly key: string) {
    super(`The legal document key ${key} is taken`);
    this.name = 'LegalDocumentKeyTakenError';
  }
}

/**
 * The document is archived: it is read only (no draft, publish, requirement
 * or name change) until it is brought back, so its versions stay as they were
 * when it was withdrawn.
 */
export class LegalDocumentArchivedError extends Error {
  constructor(readonly key: string) {
    super(`Legal document ${key} is archived`);
    this.name = 'LegalDocumentArchivedError';
  }
}

/** The names a change of single languages leaves cannot be stored (`legalNamesProblems`). */
export class LegalDocumentNamesError extends Error {
  constructor(readonly problems: string[]) {
    super(`The names cannot be stored: ${problems.join(', ')}`);
    this.name = 'LegalDocumentNamesError';
  }
}

/** A reorder that does not list every active document exactly once. */
export class LegalDocumentOrderError extends Error {
  constructor() {
    super('The order must list every active legal document once');
    this.name = 'LegalDocumentOrderError';
  }
}

const CACHE_TTL_MS = 60_000;

/** The active documents in order with the stamp they were read at (the sum of every document's revision). */
export interface LegalVersionsSnapshot {
  stamp: number;
  documents: ReadonlyMap<LegalDocumentKey, CurrentLegalDocument>;
}

let cached: ({ at: number } & LegalVersionsSnapshot) | null = null;
// Raised by every clear: a read that started before a clear never stores its result.
let generation = 0;

/** Drop the cached current versions on this process (any change drivers can see). */
export function clearLegalVersionsCache(): void {
  cached = null;
  generation += 1;
}

function textsOf(value: unknown): LegalTexts {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [lang, text] of Object.entries(value as Record<string, unknown>)) {
    if (typeof text === 'string') out[lang] = text;
  }
  return normalizeLegalTexts(out);
}

/** The stored names of a document (the same shape as the texts). */
export function legalNamesOf(value: unknown): LegalDocumentNames {
  return normalizeLegalNames(textsOf(value));
}

/** Active documents first by their order, then by creation. */
const DOCUMENT_ORDER = [
  asc(legalDocuments.sortOrder),
  asc(legalDocuments.createdAt),
  asc(legalDocuments.id),
] as const;

// The reads run in one read-only REPEATABLE READ transaction, so a publish
// that commits between them never mixes two states (a new version with the
// old renewal floor). Archived documents are left out: they are never shown
// or owed.
async function readCurrentLegalDocuments(): Promise<LegalVersionsSnapshot> {
  const { docs, stamp, latest, floors } = await db.transaction(
    async (tx) => {
      const docRows = await tx
        .select({
          id: legalDocuments.id,
          key: legalDocuments.key,
          names: legalDocuments.names,
          system: legalDocuments.system,
          requirement: legalDocuments.requirement,
        })
        .from(legalDocuments)
        .where(isNull(legalDocuments.archivedAt))
        .orderBy(...DOCUMENT_ORDER);
      const [stampRow] = await tx
        .select({ stamp: sql<number>`coalesce(sum(${legalDocuments.revision}), 0)::int` })
        .from(legalDocuments);
      const latestRows = await tx
        .selectDistinctOn([legalDocumentVersions.documentId])
        .from(legalDocumentVersions)
        .orderBy(legalDocumentVersions.documentId, desc(legalDocumentVersions.number));
      const floorRows = await tx
        .select({
          documentId: legalDocumentVersions.documentId,
          floor: sql<number>`max(${legalDocumentVersions.number})::int`,
        })
        .from(legalDocumentVersions)
        .where(eq(legalDocumentVersions.requiresRenewal, true))
        .groupBy(legalDocumentVersions.documentId);
      return {
        docs: docRows,
        stamp: stampRow?.stamp ?? 0,
        latest: latestRows,
        floors: floorRows,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const map = new Map<LegalDocumentKey, CurrentLegalDocument>();
  for (const doc of docs) {
    const version = latest.find((v) => v.documentId === doc.id);
    const floor = floors.find((f) => f.documentId === doc.id)?.floor ?? 1;
    map.set(doc.key, {
      id: doc.id,
      key: doc.key,
      names: legalNamesOf(doc.names),
      system: doc.system,
      requirement: doc.requirement as LegalRequirement,
      current:
        version == null
          ? null
          : {
              id: version.id,
              number: version.number,
              // Versions published before the sanitizer may hold markup drivers must never see.
              texts: sanitizeLegalTexts(textsOf(version.texts)),
              requiresRenewal: version.requiresRenewal,
              publishedAt: version.publishedAt,
              renewalFloor: Math.max(1, floor),
            },
    });
  }
  return { stamp, documents: map };
}

/**
 * The active documents in order and their stamp, cached for 60 s and cleared
 * on every change; `fresh` reads the database (and refills the cache). A read
 * that a clear overtook is returned but not cached. A read error is thrown:
 * the caller decides whether it fails open (the public pages) or closed (an
 * acceptance check).
 */
export async function readLegalVersionsSnapshot(
  options: { fresh?: boolean } = {},
): Promise<LegalVersionsSnapshot> {
  const now = Date.now();
  if (options.fresh !== true && cached != null && now - cached.at < CACHE_TTL_MS) {
    return { stamp: cached.stamp, documents: cached.documents };
  }
  const startedAt = generation;
  const snapshot = await readCurrentLegalDocuments();
  if (generation === startedAt) cached = { at: now, ...snapshot };
  return snapshot;
}

/** The requirement and current version of every active document, in order (the cached snapshot). */
export async function getCurrentLegalVersions(
  options: { fresh?: boolean } = {},
): Promise<ReadonlyMap<LegalDocumentKey, CurrentLegalDocument>> {
  return (await readLegalVersionsSnapshot(options)).documents;
}

/**
 * The stamp of the stored documents: the sum of their revisions, raised by
 * every change drivers can see on any process. A cached snapshot with another
 * stamp is stale.
 */
export async function legalDocumentsStamp(): Promise<number> {
  const [row] = await db
    .select({ stamp: sql<number>`coalesce(sum(${legalDocuments.revision}), 0)::int` })
    .from(legalDocuments);
  return row?.stamp ?? 0;
}

async function lockDocument(tx: Tx, key: LegalDocumentKey): Promise<LegalDocumentRow> {
  const [row] = await tx
    .select()
    .from(legalDocuments)
    .where(eq(legalDocuments.key, key))
    .for('update');
  if (row == null) throw new LegalDocumentNotFoundError(key);
  return row;
}

/** The document row FOR UPDATE, refused when archived (every content change). */
async function lockActiveDocument(tx: Tx, key: LegalDocumentKey): Promise<LegalDocumentRow> {
  const doc = await lockDocument(tx, key);
  if (doc.archivedAt != null) throw new LegalDocumentArchivedError(key);
  return doc;
}

async function lockDocumentSet(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${DOCUMENT_SET_LOCK}))`);
}

async function activeDocumentCount(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(legalDocuments)
    .where(isNull(legalDocuments.archivedAt));
  return row?.n ?? 0;
}

async function nextSortOrder(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${legalDocuments.sortOrder}), -1)::int` })
    .from(legalDocuments)
    .where(isNull(legalDocuments.archivedAt));
  return (row?.n ?? -1) + 1;
}

/** Stored with the change, or the change is undone (`insertAudits`). */
async function audit<B, A>(
  tx: Tx,
  doc: Pick<LegalDocumentRow, 'id' | 'key'>,
  action: string,
  actor: LegalDocumentActor,
  before: B,
  after: A & SameAuditFields<B, A>,
  notes: string | null = null,
): Promise<void> {
  await insertAudits<unknown, unknown>(
    tx,
    { table: legalDocumentAuditLog, idColumn: 'legal_document_id' },
    [
      {
        entityId: doc.id,
        entityIdSnapshot: doc.key,
        action,
        ...actor,
        before: before,
        after: after,
        notes,
      },
    ],
  );
}

/**
 * Adds a document an operator names, as Show Only,
 * last in the order. Under the document set lock: at most
 * `LEGAL_DOCUMENT_ACTIVE_LIMIT` active documents, and a key no document
 * (archived ones included) holds. The caller validates the key and names.
 */
export async function createLegalDocument(input: {
  key: LegalDocumentKey;
  names: LegalDocumentNames;
  actor: LegalDocumentActor;
}): Promise<LegalDocumentRow> {
  const names = normalizeLegalNames(input.names);
  const row = await db.transaction(async (tx) => {
    await lockDocumentSet(tx);
    if ((await activeDocumentCount(tx)) >= LEGAL_DOCUMENT_ACTIVE_LIMIT) {
      throw new LegalDocumentLimitError(LEGAL_DOCUMENT_ACTIVE_LIMIT);
    }
    const [taken] = await tx
      .select({ id: legalDocuments.id })
      .from(legalDocuments)
      .where(eq(legalDocuments.key, input.key));
    if (taken != null) throw new LegalDocumentKeyTakenError(input.key);
    const [created] = await tx
      .insert(legalDocuments)
      .values({
        key: input.key,
        names,
        system: false,
        sortOrder: await nextSortOrder(tx),
        requirement: 'none',
        revision: 1,
      })
      .returning();
    if (created == null) throw new Error('Legal document insert returned no row');
    await audit(tx, created, 'document_created', input.actor, null, {
      key: created.key,
      names,
      requirement: created.requirement,
    });
    return created;
  });
  clearLegalVersionsCache();
  return row;
}

/** Renames a locked document an operator added. A system document keeps its names. */
async function renameLocked(
  tx: Tx,
  doc: LegalDocumentRow,
  names: LegalDocumentNames,
  actor: LegalDocumentActor,
): Promise<boolean> {
  if (doc.system) throw new LegalDocumentSystemError(doc.key);
  const normalized = normalizeLegalNames(names);
  const before = legalNamesOf(doc.names);
  if (JSON.stringify(before) === JSON.stringify(normalized)) return false;
  await tx
    .update(legalDocuments)
    .set({
      names: normalized,
      revision: sql`${legalDocuments.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(legalDocuments.id, doc.id));
  await audit(tx, doc, 'document_renamed', actor, { names: before }, { names: normalized });
  return true;
}

/**
 * Renames a document and sets its requirement in one transaction under one row
 * lock, so an archive or a refusal between the two never leaves half the
 * change stored (review INFO-1). Either part may be left out. With `baseNames`,
 * the names the caller loaded, only the ones that differ from it change.
 */
export async function updateLegalDocument(
  key: LegalDocumentKey,
  change: {
    names?: LegalDocumentNames;
    baseNames?: LegalDocumentNames;
    requirement?: LegalRequirement;
  },
  actor: LegalDocumentActor,
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    const doc = await lockActiveDocument(tx, key);
    const names =
      change.names == null || change.baseNames == null
        ? change.names
        : mergeEdits(change.names, change.baseNames, legalNamesOf(doc.names));
    if (names != null && change.baseNames != null) {
      const problems = legalNamesProblems(names);
      if (problems.length > 0) throw new LegalDocumentNamesError(problems);
    }
    const renamed = names == null ? false : await renameLocked(tx, doc, names, actor);
    const required =
      change.requirement == null
        ? false
        : await setRequirementLocked(tx, doc, change.requirement, actor);
    return renamed || required;
  });
  if (changed) clearLegalVersionsCache();
  return { changed };
}

/** One active document a place up (-1) or down (1). */
export interface LegalDocumentMove {
  move: { key: LegalDocumentKey; by: -1 | 1 };
}

function keysAfterMove(
  active: readonly LegalDocumentRow[],
  { key, by }: LegalDocumentMove['move'],
): LegalDocumentKey[] {
  const keys = [...active]
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
    .map((doc) => doc.key);
  const from = keys.indexOf(key);
  if (from === -1) throw new LegalDocumentOrderError();
  const other = keys[from + by];
  if (other !== undefined) {
    keys[from] = other;
    keys[from + by] = key;
  }
  return keys;
}

/**
 * Sets the order of the active documents: every active document once, first to
 * last, or one document moved a place up or down from the order stored now (at
 * the end already: no change). Documents whose place changed are audited. The rows are
 * locked in id order like every other locker (registration, guest checkout,
 * accept), never in display order, so a reorder cannot deadlock with them
 * (security case 685).
 */
export async function reorderLegalDocuments(
  order: readonly LegalDocumentKey[] | LegalDocumentMove,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    await lockDocumentSet(tx);
    const active = await tx
      .select()
      .from(legalDocuments)
      .where(isNull(legalDocuments.archivedAt))
      .orderBy(asc(legalDocuments.id))
      .for('update');
    const keys = 'move' in order ? keysAfterMove(active, order.move) : order;
    const wanted = new Set(keys);
    if (
      wanted.size !== keys.length ||
      wanted.size !== active.length ||
      active.some((d) => !wanted.has(d.key))
    ) {
      throw new LegalDocumentOrderError();
    }
    let any = false;
    for (const [index, key] of keys.entries()) {
      const doc = active.find((d) => d.key === key);
      if (doc == null || doc.sortOrder === index) continue;
      any = true;
      await tx
        .update(legalDocuments)
        .set({
          sortOrder: index,
          revision: sql`${legalDocuments.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(legalDocuments.id, doc.id));
      await audit(
        tx,
        doc,
        'document_reordered',
        actor,
        { sortOrder: doc.sortOrder },
        { sortOrder: index },
      );
    }
    return any;
  });
  if (changed) clearLegalVersionsCache();
  return { changed };
}

/**
 * Archives a document an operator added: it is no longer shown or owed, and
 * its versions and every acceptance stay (evidence). Under the document set
 * lock and the document row lock, so a registration or an accept that read
 * the document under its share lock finishes first.
 */
export async function archiveLegalDocument(
  key: LegalDocumentKey,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    await lockDocumentSet(tx);
    const doc = await lockDocument(tx, key);
    if (doc.system) throw new LegalDocumentSystemError(key);
    if (doc.archivedAt != null) return false;
    const now = new Date();
    await tx
      .update(legalDocuments)
      .set({ archivedAt: now, revision: sql`${legalDocuments.revision} + 1`, updatedAt: now })
      .where(eq(legalDocuments.id, doc.id));
    await audit(tx, doc, 'document_archived', actor, null, { archivedAt: now.toISOString() });
    return true;
  });
  if (changed) clearLegalVersionsCache();
  return { changed };
}

/**
 * Brings back an archived document with its versions, requirement and
 * acceptances, last in the order. Under the document set lock: refused with
 * `LegalDocumentLimitError` when the active documents are at the limit.
 */
export async function unarchiveLegalDocument(
  key: LegalDocumentKey,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    await lockDocumentSet(tx);
    const doc = await lockDocument(tx, key);
    if (doc.archivedAt == null) return false;
    if ((await activeDocumentCount(tx)) >= LEGAL_DOCUMENT_ACTIVE_LIMIT) {
      throw new LegalDocumentLimitError(LEGAL_DOCUMENT_ACTIVE_LIMIT);
    }
    const sortOrder = await nextSortOrder(tx);
    await tx
      .update(legalDocuments)
      .set({
        archivedAt: null,
        sortOrder,
        revision: sql`${legalDocuments.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(legalDocuments.id, doc.id));
    await audit(
      tx,
      doc,
      'document_unarchived',
      actor,
      { archivedAt: doc.archivedAt.toISOString(), sortOrder: doc.sortOrder },
      { archivedAt: null, sortOrder },
    );
    return true;
  });
  if (changed) clearLegalVersionsCache();
  return { changed };
}

export interface PublishLegalVersionInput {
  key: LegalDocumentKey;
  texts: LegalTexts;
  requiresRenewal: boolean;
  changeNote: string | null;
  /** Null for a version the system publishes (the demo seed). */
  publishedByUserId: string | null;
  actor: LegalDocumentActor;
  /**
   * What the operator's editor loaded: the draft time (null without a draft)
   * and the version number its dialog showed. Any other stored state refuses
   * the publish with `LegalDocumentDraftChangedError`, so a publish never
   * replaces a newer draft or a version another operator published. Left out
   * only by the system publishes (the demo seed), which have no editor.
   */
  expected?: { draftUpdatedAt: Date | null; number: number };
}

/**
 * Appends the next version of a document and clears its draft, in one
 * transaction under the document row lock. The caller validates the texts.
 */
export async function publishLegalDocumentVersion(
  input: PublishLegalVersionInput,
): Promise<LegalDocumentVersionRow> {
  const texts = normalizeLegalTexts(sanitizeLegalTexts(input.texts));
  const trimmedNote = input.changeNote?.trim() ?? '';
  const changeNote = trimmedNote === '' ? null : trimmedNote;
  const version = await db.transaction(async (tx) => {
    const doc = await lockActiveDocument(tx, input.key);
    const [last] = await tx
      .select({ number: sql<number>`coalesce(max(${legalDocumentVersions.number}), 0)::int` })
      .from(legalDocumentVersions)
      .where(eq(legalDocumentVersions.documentId, doc.id));
    const number = (last?.number ?? 0) + 1;
    if (input.expected != null) {
      const storedDraft = doc.draftText == null ? null : (doc.draftUpdatedAt?.getTime() ?? null);
      if (
        storedDraft !== (input.expected.draftUpdatedAt?.getTime() ?? null) ||
        number !== input.expected.number
      ) {
        throw new LegalDocumentDraftChangedError(doc.draftText == null ? null : doc.draftUpdatedAt);
      }
    }
    const [row] = await tx
      .insert(legalDocumentVersions)
      .values({
        documentId: doc.id,
        number,
        texts,
        requiresRenewal: input.requiresRenewal,
        changeNote,
        publishedByUserId: input.publishedByUserId,
      })
      .returning();
    if (row == null) throw new Error('Legal document version insert returned no row');
    await tx
      .update(legalDocuments)
      .set({
        draftText: null,
        draftUpdatedAt: null,
        draftUpdatedBy: null,
        revision: sql`${legalDocuments.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(legalDocuments.id, doc.id));
    await audit(
      tx,
      doc,
      'version_published',
      input.actor,
      null,
      {
        versionId: row.id,
        number: row.number,
        requiresRenewal: row.requiresRenewal,
        languages: Object.keys(texts),
      },
      changeNote,
    );
    return row;
  });
  clearLegalVersionsCache();
  return version;
}

/** Sets the requirement of a locked document. A value that did not change writes nothing. */
async function setRequirementLocked(
  tx: Tx,
  doc: LegalDocumentRow,
  requirement: LegalRequirement,
  actor: LegalDocumentActor,
): Promise<boolean> {
  if (doc.requirement === requirement) return false;
  await tx
    .update(legalDocuments)
    .set({ requirement, revision: sql`${legalDocuments.revision} + 1`, updatedAt: new Date() })
    .where(eq(legalDocuments.id, doc.id));
  await audit(
    tx,
    doc,
    'requirement_changed',
    actor,
    { requirement: doc.requirement },
    { requirement },
  );
  return true;
}

/** Sets what drivers must do with a document. A value that did not change writes nothing. */
export async function setLegalDocumentRequirement(
  key: LegalDocumentKey,
  requirement: LegalRequirement,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean; requirement: LegalRequirement }> {
  const changed = await db.transaction(async (tx) => {
    const doc = await lockActiveDocument(tx, key);
    return setRequirementLocked(tx, doc, requirement, actor);
  });
  if (changed) clearLegalVersionsCache();
  return { changed, requirement };
}

/**
 * Another operator saved, discarded or published the draft after the caller
 * loaded it: the save is refused so neither overwrites the other silently.
 */
export class LegalDocumentDraftChangedError extends Error {
  constructor(readonly draftUpdatedAt: Date | null) {
    super('The draft changed since it was loaded');
    this.name = 'LegalDocumentDraftChangedError';
  }
}

/**
 * Stores the operator's unpublished texts. `baseUpdatedAt` is the draft time
 * the editor started from (null for no draft); any other stored time refuses
 * the save with `LegalDocumentDraftChangedError`. Texts equal to the stored
 * draft write nothing.
 */
export async function saveLegalDocumentDraft(
  key: LegalDocumentKey,
  texts: LegalTexts,
  baseUpdatedAt: Date | null,
  userId: string | null,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean; draftUpdatedAt: Date | null }> {
  const draft = normalizeLegalTexts(sanitizeLegalTexts(texts));
  return db.transaction(async (tx) => {
    const doc = await lockActiveDocument(tx, key);
    assertDraftUnchanged(doc, baseUpdatedAt);
    if (doc.draftText != null && JSON.stringify(textsOf(doc.draftText)) === JSON.stringify(draft)) {
      return { changed: false, draftUpdatedAt: doc.draftUpdatedAt };
    }
    const now = new Date();
    await tx
      .update(legalDocuments)
      .set({ draftText: draft, draftUpdatedAt: now, draftUpdatedBy: userId, updatedAt: now })
      .where(eq(legalDocuments.id, doc.id));
    await audit(
      tx,
      doc,
      'draft_saved',
      actor,
      doc.draftText == null ? null : { languages: Object.keys(textsOf(doc.draftText)) },
      { languages: Object.keys(draft) },
    );
    return { changed: true, draftUpdatedAt: now };
  });
}

/**
 * Refuses a change of the draft when the stored draft time is not the one the
 * caller loaded (null for no draft).
 */
function assertDraftUnchanged(doc: LegalDocumentRow, baseUpdatedAt: Date | null): void {
  const stored = doc.draftText == null ? null : (doc.draftUpdatedAt?.getTime() ?? null);
  if (stored !== (baseUpdatedAt?.getTime() ?? null)) {
    throw new LegalDocumentDraftChangedError(doc.draftText == null ? null : doc.draftUpdatedAt);
  }
}

/**
 * Removes the draft the caller loaded. `baseUpdatedAt` is its time (null for
 * no draft); any other stored time refuses the discard with
 * `LegalDocumentDraftChangedError`, so nobody removes a draft they never saw.
 * Without a draft nothing is written.
 */
export async function discardLegalDocumentDraft(
  key: LegalDocumentKey,
  baseUpdatedAt: Date | null,
  actor: LegalDocumentActor,
): Promise<{ changed: boolean }> {
  const changed = await db.transaction(async (tx) => {
    const doc = await lockActiveDocument(tx, key);
    assertDraftUnchanged(doc, baseUpdatedAt);
    if (doc.draftText == null) return false;
    await tx
      .update(legalDocuments)
      .set({ draftText: null, draftUpdatedAt: null, draftUpdatedBy: null, updatedAt: new Date() })
      .where(eq(legalDocuments.id, doc.id));
    await audit(
      tx,
      doc,
      'draft_discarded',
      actor,
      { languages: Object.keys(textsOf(doc.draftText)) },
      null,
    );
    return true;
  });
  return { changed };
}

/** The document row (archived too) with its names and draft texts, or null when no document has the key. */
export async function getLegalDocument(
  key: LegalDocumentKey,
): Promise<
  (LegalDocumentRow & { draft: LegalTexts | null; nameTexts: LegalDocumentNames }) | null
> {
  const [row] = await db.select().from(legalDocuments).where(eq(legalDocuments.key, key));
  if (row == null) return null;
  return {
    ...row,
    draft: row.draftText == null ? null : textsOf(row.draftText),
    nameTexts: legalNamesOf(row.names),
  };
}

/** One document of the operator list. */
export interface LegalDocumentListRow {
  id: string;
  key: LegalDocumentKey;
  names: LegalDocumentNames;
  system: boolean;
  sortOrder: number;
  archivedAt: Date | null;
  requirement: LegalRequirement;
  hasDraft: boolean;
  currentVersion: number | null;
  currentPublishedAt: Date | null;
}

/** Every document for the operator list: the active ones in order, then the archived ones. */
export async function listLegalDocuments(): Promise<LegalDocumentListRow[]> {
  const rows = await db
    .select({
      id: legalDocuments.id,
      key: legalDocuments.key,
      names: legalDocuments.names,
      system: legalDocuments.system,
      sortOrder: legalDocuments.sortOrder,
      archivedAt: legalDocuments.archivedAt,
      requirement: legalDocuments.requirement,
      hasDraft: sql<boolean>`${legalDocuments.draftText} IS NOT NULL`,
      // The outer column is written out: inside the subquery an unqualified "id" means v.id.
      currentVersion: sql<number | null>`(
        SELECT max(v.number)::int FROM ${legalDocumentVersions} v
        WHERE v.document_id = "legal_documents"."id"
      )`,
      currentPublishedAt: sql<Date | string | null>`(
        SELECT max(v.published_at) FROM ${legalDocumentVersions} v
        WHERE v.document_id = "legal_documents"."id"
      )`,
    })
    .from(legalDocuments)
    .orderBy(sql`${legalDocuments.archivedAt} IS NOT NULL`, ...DOCUMENT_ORDER);
  return rows.map((r) => ({
    ...r,
    names: legalNamesOf(r.names),
    requirement: r.requirement as LegalRequirement,
    currentPublishedAt:
      r.currentPublishedAt == null
        ? null
        : r.currentPublishedAt instanceof Date
          ? r.currentPublishedAt
          : new Date(r.currentPublishedAt),
  }));
}

/** Every version of a document, newest first, without the texts. */
export async function listLegalDocumentVersions(documentId: string) {
  return db
    .select({
      id: legalDocumentVersions.id,
      number: legalDocumentVersions.number,
      requiresRenewal: legalDocumentVersions.requiresRenewal,
      changeNote: legalDocumentVersions.changeNote,
      publishedByUserId: legalDocumentVersions.publishedByUserId,
      publishedAt: legalDocumentVersions.publishedAt,
    })
    .from(legalDocumentVersions)
    .where(eq(legalDocumentVersions.documentId, documentId))
    .orderBy(desc(legalDocumentVersions.number));
}

/** One version of a document (by its key) with its texts, or null. */
export async function getLegalDocumentVersion(
  key: LegalDocumentKey,
  number: number,
): Promise<(Omit<LegalDocumentVersionRow, 'texts'> & { texts: LegalTexts }) | null> {
  const [row] = await db
    .select({ version: legalDocumentVersions })
    .from(legalDocumentVersions)
    .innerJoin(legalDocuments, eq(legalDocuments.id, legalDocumentVersions.documentId))
    .where(and(eq(legalDocuments.key, key), eq(legalDocumentVersions.number, number)));
  if (row == null) return null;
  return { ...row.version, texts: textsOf(row.version.texts) };
}
