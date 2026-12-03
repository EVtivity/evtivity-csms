// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import {
  db,
  drivers,
  fleets,
  invoiceAssets,
  invoiceTemplateAuditLog,
  invoiceTemplateRevisions,
  invoiceTemplates,
  isZeroTaxRateInUse,
  MODERN_INVOICE_TEMPLATE_ID,
  pgErrorCode,
  STANDARD_INVOICE_TEMPLATE_ID,
  STANDARD_INVOICE_TEMPLATE_REVISION_ID,
  writeAudit,
} from '@evtivity/database';
import type { WriteAuditArgs } from '@evtivity/database';
import { AppError, ValidationError } from '@evtivity/lib';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  parseInvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { templateSaveProblems, templateSaveWarnings } from '@evtivity/lib/invoice-template-rules';
import type { InvoiceTx } from './invoice.service.js';

/**
 * The only writer of `invoice_templates` and `invoice_template_revisions`.
 * A save appends a revision; revisions are never changed or deleted.
 */

export type InvoiceTemplateActor = Pick<
  WriteAuditArgs,
  'actor' | 'actorUserId' | 'actorDriverId' | 'actorApiKeyId' | 'actorLabel'
>;

export interface InvoiceTemplateSummary {
  id: string;
  name: string;
  isSystem: boolean;
  isDefault: boolean;
  archivedAt: Date | null;
  revision: number | null;
  style: string | null;
  updatedAt: Date;
}

export interface InvoiceTemplateRevision {
  id: string;
  templateId: string;
  revision: number;
  document: InvoiceTemplateDocument;
  letterheadSha256: string | null;
}

export interface InvoiceTemplateDetail extends InvoiceTemplateSummary {
  currentRevision: InvoiceTemplateRevision;
  /** What the current revision keeps but the operator should know. */
  warnings: string[];
  /** An active tariff bills at 0 % tax, so the template's exemption notes print. */
  zeroRateInUse: boolean;
  /** Fleets and drivers that use this template. */
  assignedFleets: number;
  assignedDrivers: number;
}

const PG_UNIQUE_VIOLATION = '23505';

export function templateNotFoundError(): AppError {
  return new AppError('Invoice template not found', 404, 'INVOICE_TEMPLATE_NOT_FOUND');
}

function archivedError(): AppError {
  return new AppError('The invoice template is archived', 409, 'INVOICE_TEMPLATE_ARCHIVED');
}

function nameTakenError(): ValidationError {
  return new ValidationError('An invoice template with this name exists', { field: 'name' });
}

/** A document the save rules refuse: `problems` holds the problem codes. */
export class InvoiceTemplateProblemsError extends ValidationError {
  readonly problems: string[];
  constructor(problems: string[]) {
    super('The invoice template document is not valid', { problems });
    this.name = 'InvoiceTemplateProblemsError';
    this.problems = problems;
  }
}

/**
 * A stored document as the renderer reads it. Revisions saved before a new
 * label or field existed fill it from the code defaults of their style.
 */
export function readStoredDocument(raw: unknown): InvoiceTemplateDocument {
  const parsed = parseInvoiceTemplateDocument(raw);
  if (parsed.ok) return parsed.document;
  const record = (raw != null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const base =
    record['style'] === 'modern'
      ? DEFAULT_INVOICE_DOCUMENTS.modern
      : DEFAULT_INVOICE_DOCUMENTS.classic;
  const merged: Record<string, unknown> = structuredClone(base);
  for (const [key, value] of Object.entries(record)) {
    if (key === 'labels' || key === 'texts') {
      const own = merged[key] as Record<string, Record<string, unknown>>;
      for (const [language, entries] of Object.entries((value ?? {}) as Record<string, unknown>)) {
        if (own[language] != null && entries != null && typeof entries === 'object') {
          own[language] = { ...own[language], ...(entries as Record<string, unknown>) };
        }
      }
    } else if (key in merged) {
      merged[key] = value;
    }
  }
  const second = parseInvoiceTemplateDocument(merged);
  return second.ok ? second.document : base;
}

type RevisionRow = typeof invoiceTemplateRevisions.$inferSelect;

function revisionFromRow(row: RevisionRow): InvoiceTemplateRevision {
  return {
    id: row.id,
    templateId: row.templateId,
    revision: row.revision,
    document: readStoredDocument(row.document),
    letterheadSha256: row.letterheadSha256,
  };
}

export async function loadTemplateRevision(
  revisionId: string,
  tx: InvoiceTx | typeof db = db,
): Promise<InvoiceTemplateRevision | null> {
  const [row] = await tx
    .select()
    .from(invoiceTemplateRevisions)
    .where(eq(invoiceTemplateRevisions.id, revisionId));
  return row != null ? revisionFromRow(row) : null;
}

/** The first revision of the system template of a style, the fallback of an unusable revision. */
export async function systemRevisionForStyle(
  style: 'classic' | 'modern',
): Promise<InvoiceTemplateRevision> {
  const id = style === 'modern' ? 'ivr_000000000002' : STANDARD_INVOICE_TEMPLATE_REVISION_ID;
  const revision = await loadTemplateRevision(id);
  return (
    revision ?? {
      id,
      templateId: style === 'modern' ? MODERN_INVOICE_TEMPLATE_ID : STANDARD_INVOICE_TEMPLATE_ID,
      revision: 1,
      document: DEFAULT_INVOICE_DOCUMENTS[style],
      letterheadSha256: null,
    }
  );
}

function summaryColumns() {
  return {
    id: invoiceTemplates.id,
    name: invoiceTemplates.name,
    isSystem: invoiceTemplates.isSystem,
    isDefault: invoiceTemplates.isDefault,
    archivedAt: invoiceTemplates.archivedAt,
    updatedAt: invoiceTemplates.updatedAt,
    revision: invoiceTemplateRevisions.revision,
    style: sql<string | null>`${invoiceTemplateRevisions.document} ->> 'style'`,
  };
}

export async function listTemplates(
  options: { includeArchived?: boolean } = {},
): Promise<InvoiceTemplateSummary[]> {
  return db
    .select(summaryColumns())
    .from(invoiceTemplates)
    .leftJoin(
      invoiceTemplateRevisions,
      eq(invoiceTemplateRevisions.id, invoiceTemplates.currentRevisionId),
    )
    .where(options.includeArchived === true ? undefined : isNull(invoiceTemplates.archivedAt))
    .orderBy(
      desc(invoiceTemplates.isDefault),
      asc(invoiceTemplates.isSystem),
      asc(invoiceTemplates.name),
    );
}

async function assignmentCounts(
  templateId: string,
  tx: InvoiceTx | typeof db = db,
): Promise<{ fleets: number; drivers: number }> {
  const [fleetRow] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(fleets)
    .where(eq(fleets.invoiceTemplateId, templateId));
  const [driverRow] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(drivers)
    .where(eq(drivers.invoiceTemplateId, templateId));
  return { fleets: fleetRow?.n ?? 0, drivers: driverRow?.n ?? 0 };
}

export async function getTemplate(templateId: string): Promise<InvoiceTemplateDetail | null> {
  const [row] = await db
    .select({ ...summaryColumns(), currentRevisionId: invoiceTemplates.currentRevisionId })
    .from(invoiceTemplates)
    .leftJoin(
      invoiceTemplateRevisions,
      eq(invoiceTemplateRevisions.id, invoiceTemplates.currentRevisionId),
    )
    .where(eq(invoiceTemplates.id, templateId));
  if (row?.currentRevisionId == null) return null;
  const currentRevision = await loadTemplateRevision(row.currentRevisionId);
  if (currentRevision == null) return null;
  const [counts, zeroRateInUse] = await Promise.all([
    assignmentCounts(templateId),
    isZeroTaxRateInUse(),
  ]);
  return {
    id: row.id,
    name: row.name,
    isSystem: row.isSystem,
    isDefault: row.isDefault,
    archivedAt: row.archivedAt,
    updatedAt: row.updatedAt,
    revision: row.revision,
    style: row.style,
    currentRevision,
    warnings: templateSaveWarnings(currentRevision.document, zeroRateInUse),
    zeroRateInUse,
    assignedFleets: counts.fleets,
    assignedDrivers: counts.drivers,
  };
}

async function audit(
  tx: InvoiceTx,
  templateId: string,
  action: 'created' | 'revision_created' | 'default_changed' | 'archived' | 'restored',
  actor: InvoiceTemplateActor,
  before: unknown,
  after: unknown,
): Promise<void> {
  await writeAudit(
    { table: invoiceTemplateAuditLog, idColumn: 'invoice_template_id' },
    { entityId: templateId, entityIdSnapshot: templateId, action, ...actor, before, after },
    tx,
  );
}

async function lockTemplate(tx: InvoiceTx, templateId: string) {
  const [row] = await tx
    .select()
    .from(invoiceTemplates)
    .where(eq(invoiceTemplates.id, templateId))
    .for('update');
  if (row == null) throw templateNotFoundError();
  return row;
}

async function assertLetterhead(tx: InvoiceTx, sha256: string | null): Promise<void> {
  if (sha256 == null) return;
  const [asset] = await tx
    .select({ kind: invoiceAssets.kind })
    .from(invoiceAssets)
    .where(eq(invoiceAssets.sha256, sha256));
  if (asset?.kind !== 'letterhead') {
    throw new ValidationError('The letterhead does not exist', { field: 'letterheadSha256' });
  }
}

/** The document after the save rules, or InvoiceTemplateProblemsError. */
export function checkTemplateDocument(
  input: unknown,
  hasLetterhead: boolean,
): { document: InvoiceTemplateDocument } {
  const parsed = parseInvoiceTemplateDocument(input);
  if (!parsed.ok) throw new InvoiceTemplateProblemsError(parsed.problems);
  const problems = templateSaveProblems(parsed.document, hasLetterhead);
  if (problems.length > 0) throw new InvoiceTemplateProblemsError(problems);
  return { document: parsed.document };
}

function uniqueName<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((err: unknown) => {
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) throw nameTakenError();
    throw err;
  });
}

/** A new template whose first revision copies the source template's current document. */
export async function createTemplate(
  name: string,
  fromTemplateId: string,
  actor: InvoiceTemplateActor,
): Promise<InvoiceTemplateDetail> {
  const id = await uniqueName(() =>
    db.transaction(async (tx) => {
      const [source] = await tx
        .select({ revisionId: invoiceTemplates.currentRevisionId })
        .from(invoiceTemplates)
        .where(eq(invoiceTemplates.id, fromTemplateId));
      if (source?.revisionId == null) throw templateNotFoundError();
      const revision = await loadTemplateRevision(source.revisionId, tx);
      if (revision == null) throw templateNotFoundError();
      const [template] = await tx
        .insert(invoiceTemplates)
        .values({ name: name.trim() })
        .returning({ id: invoiceTemplates.id });
      if (template == null) throw new Error('Failed to create the invoice template');
      const [created] = await tx
        .insert(invoiceTemplateRevisions)
        .values({
          templateId: template.id,
          revision: 1,
          document: revision.document,
          letterheadSha256: revision.letterheadSha256,
          createdByUserId: actor.actorUserId ?? null,
        })
        .returning({ id: invoiceTemplateRevisions.id });
      if (created == null) throw new Error('Failed to create the invoice template revision');
      await tx
        .update(invoiceTemplates)
        .set({ currentRevisionId: created.id })
        .where(eq(invoiceTemplates.id, template.id));
      await audit(tx, template.id, 'created', actor, null, {
        name: name.trim(),
        fromTemplateId,
        revisionId: created.id,
        revision: 1,
      });
      return template.id;
    }),
  );
  const detail = await getTemplate(id);
  if (detail == null) throw templateNotFoundError();
  return detail;
}

export interface SaveTemplateInput {
  name?: string;
  document: unknown;
  letterheadSha256: string | null;
}

/** Appends the next revision (locks the template) and makes it current. */
export async function saveTemplate(
  templateId: string,
  input: SaveTemplateInput,
  actor: InvoiceTemplateActor,
): Promise<InvoiceTemplateDetail> {
  await uniqueName(() =>
    db.transaction(async (tx) => {
      const template = await lockTemplate(tx, templateId);
      if (template.archivedAt != null) throw archivedError();
      await assertLetterhead(tx, input.letterheadSha256);
      const { document } = checkTemplateDocument(input.document, input.letterheadSha256 != null);
      const [last] = await tx
        .select({
          revision: sql<number>`coalesce(max(${invoiceTemplateRevisions.revision}), 0)::int`,
        })
        .from(invoiceTemplateRevisions)
        .where(eq(invoiceTemplateRevisions.templateId, templateId));
      const next = (last?.revision ?? 0) + 1;
      const [created] = await tx
        .insert(invoiceTemplateRevisions)
        .values({
          templateId,
          revision: next,
          document,
          letterheadSha256: input.letterheadSha256,
          createdByUserId: actor.actorUserId ?? null,
        })
        .returning({ id: invoiceTemplateRevisions.id });
      if (created == null) throw new Error('Failed to save the invoice template revision');
      const name = input.name?.trim();
      const renamed = name != null && name !== '' && name !== template.name && !template.isSystem;
      await tx
        .update(invoiceTemplates)
        .set({
          currentRevisionId: created.id,
          updatedAt: new Date(),
          ...(renamed ? { name } : {}),
        })
        .where(eq(invoiceTemplates.id, templateId));
      await audit(
        tx,
        templateId,
        'revision_created',
        actor,
        { revisionId: template.currentRevisionId, ...(renamed ? { name: template.name } : {}) },
        { revisionId: created.id, revision: next, ...(renamed ? { name } : {}) },
      );
    }),
  );
  const detail = await getTemplate(templateId);
  if (detail == null) throw templateNotFoundError();
  return detail;
}

/** Makes the template the default of every invoice without an assigned template. */
export async function setDefaultTemplate(
  templateId: string,
  actor: InvoiceTemplateActor,
): Promise<InvoiceTemplateDetail> {
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('evtivity:invoice-template-default'))`,
    );
    const template = await lockTemplate(tx, templateId);
    if (template.archivedAt != null) throw archivedError();
    if (template.isDefault) return;
    const [previous] = await tx
      .update(invoiceTemplates)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(invoiceTemplates.isDefault, true))
      .returning({ id: invoiceTemplates.id });
    await tx
      .update(invoiceTemplates)
      .set({ isDefault: true, updatedAt: new Date() })
      .where(eq(invoiceTemplates.id, templateId));
    await audit(
      tx,
      templateId,
      'default_changed',
      actor,
      { defaultTemplateId: previous?.id ?? null },
      { defaultTemplateId: templateId },
    );
  });
  const detail = await getTemplate(templateId);
  if (detail == null) throw templateNotFoundError();
  return detail;
}

/**
 * Archives a template. Refused for a system template, the default and a
 * template a fleet or driver uses (409 INVOICE_TEMPLATE_IN_USE).
 */
export async function archiveTemplate(
  templateId: string,
  actor: InvoiceTemplateActor,
): Promise<InvoiceTemplateDetail> {
  await db.transaction(async (tx) => {
    const template = await lockTemplate(tx, templateId);
    if (template.archivedAt != null) return;
    if (template.isSystem || template.isDefault) {
      throw new AppError(
        'A system or default invoice template cannot be archived',
        409,
        'INVOICE_TEMPLATE_IN_USE',
      );
    }
    const counts = await assignmentCounts(templateId, tx);
    if (counts.fleets > 0 || counts.drivers > 0) {
      throw new AppError(
        'The invoice template is assigned to a fleet or driver',
        409,
        'INVOICE_TEMPLATE_IN_USE',
      );
    }
    const now = new Date();
    await tx
      .update(invoiceTemplates)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(invoiceTemplates.id, templateId));
    await audit(tx, templateId, 'archived', actor, { archivedAt: null }, { archivedAt: now });
  });
  const detail = await getTemplate(templateId);
  if (detail == null) throw templateNotFoundError();
  return detail;
}

export async function restoreTemplate(
  templateId: string,
  actor: InvoiceTemplateActor,
): Promise<InvoiceTemplateDetail> {
  await uniqueName(() =>
    db.transaction(async (tx) => {
      const template = await lockTemplate(tx, templateId);
      if (template.archivedAt == null) return;
      await tx
        .update(invoiceTemplates)
        .set({ archivedAt: null, updatedAt: new Date() })
        .where(eq(invoiceTemplates.id, templateId));
      await audit(
        tx,
        templateId,
        'restored',
        actor,
        { archivedAt: template.archivedAt },
        { archivedAt: null },
      );
    }),
  );
  const detail = await getTemplate(templateId);
  if (detail == null) throw templateNotFoundError();
  return detail;
}

/** A live template id an assignment may name, or INVOICE_TEMPLATE_NOT_FOUND (404). */
export async function assertAssignableTemplate(
  templateId: string,
  tx: InvoiceTx | typeof db = db,
): Promise<void> {
  const [row] = await tx
    .select({ id: invoiceTemplates.id })
    .from(invoiceTemplates)
    .where(and(eq(invoiceTemplates.id, templateId), isNull(invoiceTemplates.archivedAt)))
    // Holds off an archive (which locks the row for update) until the caller commits.
    .for('share');
  if (row == null) throw templateNotFoundError();
}

/** Whose template an invoice uses: a fleet and member invoice the fleet's, a driver invoice the driver's. */
export type TemplateResolutionContext =
  | { kind: 'fleet'; fleetId: string }
  | { kind: 'driver'; driverId: string | null };

/**
 * The revision an invoice is issued with: the assigned template (fleet, or
 * driver), else the default template, else Standard. An archived assigned
 * template still resolves. Read in the issue transaction.
 */
export async function resolveTemplateRevision(
  tx: InvoiceTx | typeof db,
  ctx: TemplateResolutionContext,
): Promise<InvoiceTemplateRevision> {
  let assigned: string | null = null;
  if (ctx.kind === 'fleet') {
    const [row] = await tx
      .select({ id: fleets.invoiceTemplateId })
      .from(fleets)
      .where(eq(fleets.id, ctx.fleetId));
    assigned = row?.id ?? null;
  } else if (ctx.driverId != null) {
    const [row] = await tx
      .select({ id: drivers.invoiceTemplateId })
      .from(drivers)
      .where(eq(drivers.id, ctx.driverId));
    assigned = row?.id ?? null;
  }
  const [row] = await tx
    .select({ revisionId: invoiceTemplates.currentRevisionId })
    .from(invoiceTemplates)
    .where(
      assigned != null
        ? eq(invoiceTemplates.id, assigned)
        : and(eq(invoiceTemplates.isDefault, true), isNull(invoiceTemplates.archivedAt)),
    );
  const revisionId = row?.revisionId ?? STANDARD_INVOICE_TEMPLATE_REVISION_ID;
  const revision = await loadTemplateRevision(revisionId, tx);
  if (revision != null) return revision;
  return {
    id: STANDARD_INVOICE_TEMPLATE_REVISION_ID,
    templateId: STANDARD_INVOICE_TEMPLATE_ID,
    revision: 1,
    document: DEFAULT_INVOICE_DOCUMENTS.classic,
    letterheadSha256: null,
  };
}
