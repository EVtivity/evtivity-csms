// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { and, eq, isNotNull, notInArray, sql } from 'drizzle-orm';
import {
  db,
  invoiceEInvoiceFailures,
  invoiceEInvoices,
  invoiceSnapshots,
  invoices,
} from '@evtivity/database';
import { AppError, createLogger, processVersion } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { applyInvoiceLabels } from '@evtivity/lib/invoice-template-document';
import { buildEInvoiceModel, einvoiceModelProblems } from './einvoice/model.js';
import type { EInvoiceModelProblem } from './einvoice/model.js';
import { writeEInvoiceXml } from './einvoice/formats.js';
import { renderZugferdPdf } from './einvoice/zugferd.js';
import { getInvoice } from './invoice.service.js';
import type { InvoiceDetail } from './invoice.service.js';
import { INVOICE_LABELS } from './invoice-labels.js';
import { loadInvoiceAsset } from './invoice-pdf-store.js';
import { ensureInvoiceSnapshot, logoDataUri } from './invoice-snapshot.js';
import type { StoredInvoiceSnapshot } from './invoice-snapshot.js';
import { loadTemplateRevision, systemRevisionForStyle } from './invoice-template.service.js';
import { resolvePdfLogo } from './pdf-branding.js';

/**
 * The single writer of `invoice_einvoices` and `invoice_einvoice_failures`:
 * the e-invoice format decided at issue is generated once from the snapshot
 * and frozen lines and stored, so every download and email returns the same
 * bytes. No other format is ever stored, and a void invoice gets no new
 * stored file (review L2). A failure never touches
 * the issued invoice or its PDF: it is logged at error, its problems are
 * recorded, nothing is stored, and the daily retry tries again (a data
 * problem only once a new release runs, review L3).
 */

const logger = createLogger('einvoice-store');

export interface EInvoiceFile {
  format: EInvoiceFormat;
  fileName: string;
  contentType: string;
  bytes: Buffer;
}

const FILE_KIND: Record<EInvoiceFormat, { suffix: string; contentType: string }> = {
  zugferd: { suffix: '-zugferd.pdf', contentType: 'application/pdf' },
  xrechnung_cii: { suffix: '-xrechnung-cii.xml', contentType: 'application/xml' },
  xrechnung_ubl: { suffix: '-xrechnung-ubl.xml', contentType: 'application/xml' },
  peppol_bis: { suffix: '-peppol-bis.xml', contentType: 'application/xml' },
  pint_anz: { suffix: '-pint-anz.xml', contentType: 'application/xml' },
  pint_sg: { suffix: '-pint-sg.xml', contentType: 'application/xml' },
  jp_pint: { suffix: '-jp-pint.xml', contentType: 'application/xml' },
};

/** The invoice data an e-invoice needs is missing (EN 16931 mandatory terms). */
export class EInvoiceDataIncompleteError extends AppError {
  readonly problems: EInvoiceModelProblem[];

  constructor(problems: EInvoiceModelProblem[]) {
    super(
      `The e-invoice could not be created, required data is missing: ${problems.join(', ')}`,
      422,
      'EINVOICE_DATA_INCOMPLETE',
    );
    this.name = 'EInvoiceDataIncompleteError';
    this.problems = problems;
  }
}

/** The file name of an invoice's e-invoice in a format. */
/**
 * The invoice number as a download file name: every character outside
 * letters, digits, dot, underscore and hyphen becomes an underscore, so no
 * number can break the Content-Disposition header. Used by every invoice download.
 */
export function invoiceFileStem(invoiceNumber: string): string {
  return invoiceNumber.replace(/[^A-Za-z0-9._-]/g, '_');
}

export function einvoiceFileName(invoiceNumber: string, format: EInvoiceFormat): string {
  return `${invoiceFileStem(invoiceNumber)}${FILE_KIND[format].suffix}`;
}

/** Builds the e-invoice file of an issued invoice from its snapshot; never stores. */
export async function generateEInvoice(
  detail: InvoiceDetail,
  snapshot: StoredInvoiceSnapshot,
  format: EInvoiceFormat,
  now: Date = new Date(),
): Promise<Buffer> {
  const revision =
    (snapshot.templateRevisionId != null
      ? await loadTemplateRevision(snapshot.templateRevisionId)
      : null) ?? (await systemRevisionForStyle('classic'));
  const labels = applyInvoiceLabels(
    INVOICE_LABELS[snapshot.language],
    revision.document.labels[snapshot.language],
  );
  const input = {
    detail,
    snapshot,
    document: revision.document,
    buyer: {
      reference: snapshot.einvoice?.buyerReference ?? null,
      email: snapshot.einvoice?.buyerEmail ?? null,
      endpoint: snapshot.einvoice?.buyerEndpoint ?? null,
    },
    reverseCharge: snapshot.reverseCharge,
    reverseChargeNote: labels.reverseChargeNote,
  };
  const model = buildEInvoiceModel(input);
  const problems = einvoiceModelProblems(model, detail, format);
  if (problems.length > 0) throw new EInvoiceDataIncompleteError(problems);
  const xml = writeEInvoiceXml(model, format);
  if (format !== 'zugferd') return xml;
  const [asset, letterhead] = await Promise.all([
    loadInvoiceAsset(snapshot.branding.logoSha256),
    loadInvoiceAsset(revision.letterheadSha256),
  ]);
  return renderZugferdPdf({
    detail,
    snapshot,
    document: revision.document,
    logo: asset != null ? resolvePdfLogo(logoDataUri(asset)) : null,
    letterhead: letterhead?.bytes ?? null,
    xml,
    createdAt: now,
  });
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readStored(invoiceId: string, format: EInvoiceFormat): Promise<EInvoiceFile | null> {
  const [row] = await db
    .select({
      fileName: invoiceEInvoices.fileName,
      contentType: invoiceEInvoices.contentType,
      sha256: invoiceEInvoices.sha256,
      bytes: invoiceEInvoices.bytes,
    })
    .from(invoiceEInvoices)
    .where(and(eq(invoiceEInvoices.invoiceId, invoiceId), eq(invoiceEInvoices.format, format)));
  if (row == null) return null;
  if (sha256(row.bytes) !== row.sha256) {
    throw new Error(`Stored e-invoice ${format} of invoice ${invoiceId} does not match its hash`);
  }
  return { format, fileName: row.fileName, contentType: row.contentType, bytes: row.bytes };
}

/**
 * The e-invoice of an issued invoice in a format. The format decided at issue
 * is read from storage, else generated from the snapshot (written on first
 * render when the invoice has none) and stored; two concurrent first
 * generations store one file and both return it. A format that was not
 * decided, and every format of a void invoice, is returned without storing.
 */
export async function einvoiceFile(
  detail: InvoiceDetail,
  format: EInvoiceFormat,
): Promise<EInvoiceFile> {
  const { invoice } = detail;
  const stored = await readStored(invoice.id, format);
  if (stored != null) return stored;
  const snapshot = detail.snapshot ?? (await ensureInvoiceSnapshot(invoice));
  const bytes = await generateEInvoice(detail, snapshot, format);
  const fileName = einvoiceFileName(invoice.invoiceNumber, format);
  const contentType = FILE_KIND[format].contentType;
  if (decidedEInvoiceFormat(snapshot) !== format || invoice.status === 'void') {
    return { format, fileName, contentType, bytes };
  }
  await db
    .insert(invoiceEInvoices)
    .values({
      invoiceId: invoice.id,
      format,
      fileName,
      contentType,
      byteSize: bytes.length,
      sha256: sha256(bytes),
      bytes,
    })
    .onConflictDoNothing();
  await db.delete(invoiceEInvoiceFailures).where(eq(invoiceEInvoiceFailures.invoiceId, invoice.id));
  const winner = await readStored(invoice.id, format);
  if (winner == null)
    throw new Error(`E-invoice ${format} of invoice ${invoice.id} was not stored`);
  return winner;
}

/**
 * Records why the decided e-invoice of an invoice failed: the missing terms
 * (empty for an error that may pass on a retry) and this release. Fail-open:
 * the error log stays when the record cannot be written.
 */
async function recordEInvoiceFailure(
  invoiceId: string,
  format: EInvoiceFormat,
  problems: readonly string[],
  log: ServiceLogger,
): Promise<void> {
  try {
    await db
      .insert(invoiceEInvoiceFailures)
      .values({ invoiceId, format, problems: [...problems], release: processVersion() })
      .onConflictDoUpdate({
        target: invoiceEInvoiceFailures.invoiceId,
        set: {
          format,
          problems: [...problems],
          release: processVersion(),
          attempts: sql`${invoiceEInvoiceFailures.attempts} + 1`,
          lastFailedAt: sql`now()`,
        },
      });
  } catch (err: unknown) {
    log.warn(
      { err, invoiceId, format },
      'E-invoice failure not recorded, the retry tries it again',
    );
  }
}

/** The e-invoice the issue decided on, or null. */
export function decidedEInvoiceFormat(
  snapshot: Pick<StoredInvoiceSnapshot, 'einvoice'> | null,
): EInvoiceFormat | null {
  const einvoice = snapshot?.einvoice;
  // A default that cannot apply to the invoice by its nature gives no file (no failure).
  if (einvoice == null || einvoice.reason === 'not_applicable') return null;
  return einvoice.format;
}

/**
 * Generates the e-invoice an issue decided on, after the issue committed.
 * Never throws: a failure is logged at error and left to the retry.
 */
export async function generateIssuedEInvoice(
  invoiceId: string,
  log: ServiceLogger = logger,
): Promise<'stored' | 'none' | 'failed'> {
  let format: EInvoiceFormat | null = null;
  try {
    const detail = await getInvoice(invoiceId);
    format = decidedEInvoiceFormat(detail?.snapshot ?? null);
    if (detail == null || format == null) return 'none';
    await einvoiceFile(detail, format);
    return 'stored';
  } catch (err: unknown) {
    const problems = err instanceof EInvoiceDataIncompleteError ? err.problems : undefined;
    log.error(
      { err, invoiceId, format, problems },
      'E-invoice not generated; the invoice stays issued and the e-invoice shows as missing',
    );
    if (format != null) await recordEInvoiceFailure(invoiceId, format, problems ?? [], log);
    return 'failed';
  }
}

export interface EmailFileAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

function asAttachment(file: EInvoiceFile): EmailFileAttachment {
  return { filename: file.fileName, content: file.bytes, contentType: file.contentType };
}

/** The stored file of an invoice in a format, or null; never generates. */
export async function storedEInvoice(
  invoiceId: string,
  format: EInvoiceFormat,
): Promise<EInvoiceFile | null> {
  return readStored(invoiceId, format);
}

/**
 * The files an invoice email carries (OD-15, review L2): the decided ZUGFeRD
 * PDF in place of the plain PDF, else the plain PDF and the decided XML file.
 * A format made on request is never attached. A file that cannot be made or
 * read is left out with an error log, so the email still goes out with the
 * plain PDF.
 */
export async function invoiceEmailAttachments(
  detail: InvoiceDetail,
  plainPdf: EmailFileAttachment,
  log: ServiceLogger = logger,
  files: {
    make: (detail: InvoiceDetail, format: EInvoiceFormat) => Promise<EInvoiceFile | null>;
  } = { make: einvoiceFile },
): Promise<EmailFileAttachment[]> {
  const invoiceId = detail.invoice.id;
  const decided = decidedEInvoiceFormat(detail.snapshot);
  if (decided == null) return [plainPdf];
  let made: EInvoiceFile | null = null;
  try {
    made = await files.make(detail, decided);
  } catch (err: unknown) {
    log.error(
      {
        err,
        invoiceId,
        format: decided,
        problems: err instanceof EInvoiceDataIncompleteError ? err.problems : undefined,
      },
      'E-invoice not attached; the invoice email goes out with the plain PDF',
    );
  }
  if (made == null) return [plainPdf];
  return made.format === 'zugferd' ? [asAttachment(made)] : [plainPdf, asAttachment(made)];
}

/** The status of an invoice's decided e-invoice for the invoice pages. */
export async function einvoiceStatus(
  invoiceId: string,
  snapshot: Pick<StoredInvoiceSnapshot, 'einvoice'> | null,
): Promise<{ format: EInvoiceFormat; status: 'ready' | 'missing' } | null> {
  const format = decidedEInvoiceFormat(snapshot);
  if (format == null) return null;
  const [row] = await db
    .select({ format: invoiceEInvoices.format })
    .from(invoiceEInvoices)
    .where(and(eq(invoiceEInvoices.invoiceId, invoiceId), eq(invoiceEInvoices.format, format)));
  return { format, status: row != null ? 'ready' : 'missing' };
}

/**
 * The daily retry (cron `einvoice-retry`): issued invoices, not void, whose
 * decided e-invoice is not stored yet, up to `limit` per run, the never
 * tried and longest waiting first. An invoice whose last failure named
 * missing data under this release is skipped: its snapshot and lines never
 * change, so only a new release can make it (review L3). Errors without
 * named data (a database or font failure) are tried every run.
 */
export async function retryMissingEInvoices(
  limit = 500,
  log: ServiceLogger = logger,
): Promise<{ stored: number; failed: number; skipped: number }> {
  const release = processVersion();
  const missing = and(
    isNotNull(invoiceSnapshots.einvoice),
    sql`${invoiceSnapshots.einvoice}->>'reason' IS DISTINCT FROM 'not_applicable'`,
    notInArray(invoices.status, ['draft', 'void']),
    sql`NOT EXISTS (SELECT 1 FROM invoice_einvoices e WHERE e.invoice_id = ${invoiceSnapshots.invoiceId} AND e.format = ${invoiceSnapshots.einvoice}->>'format')`,
  );
  const cannotSucceed = sql`(${invoiceEInvoiceFailures.invoiceId} IS NOT NULL
    AND cardinality(${invoiceEInvoiceFailures.problems}) > 0
    AND ${invoiceEInvoiceFailures.release} = ${release})`;
  const rows = await db
    .select({ invoiceId: invoiceSnapshots.invoiceId })
    .from(invoiceSnapshots)
    .innerJoin(invoices, eq(invoices.id, invoiceSnapshots.invoiceId))
    .leftJoin(invoiceEInvoiceFailures, eq(invoiceEInvoiceFailures.invoiceId, invoices.id))
    .where(and(missing, sql`NOT ${cannotSucceed}`))
    .orderBy(sql`${invoiceEInvoiceFailures.lastFailedAt} ASC NULLS FIRST`, invoices.issuedAt)
    .limit(limit);
  const [skippedRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(invoiceSnapshots)
    .innerJoin(invoices, eq(invoices.id, invoiceSnapshots.invoiceId))
    .leftJoin(invoiceEInvoiceFailures, eq(invoiceEInvoiceFailures.invoiceId, invoices.id))
    .where(and(missing, cannotSucceed));
  const skipped = skippedRow?.n ?? 0;
  let stored = 0;
  let failed = 0;
  for (const { invoiceId } of rows) {
    const result = await generateIssuedEInvoice(invoiceId, log);
    if (result === 'stored') stored += 1;
    if (result === 'failed') failed += 1;
  }
  if (rows.length > 0 || skipped > 0) {
    log.info({ stored, failed, skipped }, 'Missing e-invoices retried');
  }
  return { stored, failed, skipped };
}
