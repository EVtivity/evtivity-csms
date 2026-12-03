// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { db, invoiceAssets, invoiceSnapshots } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import type { InvoiceDetail } from './invoice.service.js';
import { renderInvoicePdf } from './invoice-render.js';
import type { InvoiceAssetBytes } from './invoice-render.js';
import { ensureInvoiceSnapshot } from './invoice-snapshot.js';
import type { StoredInvoiceSnapshot } from './invoice-snapshot.js';
import { loadTemplateRevision, systemRevisionForStyle } from './invoice-template.service.js';
import type { ObjectStorage } from './storage/object-storage.js';

const logger = createLogger('invoice-pdf-store');

/** The largest stored PDF read back, in bytes. */
export const STORED_INVOICE_PDF_MAX_BYTES = 20 * 1024 * 1024;

export interface InvoicePdfDeps {
  /** The object storage, or null when none is configured. Errors count as none. */
  loadStorage?: (() => Promise<ObjectStorage | null>) | undefined;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function loadInvoiceAsset(sha: string | null): Promise<InvoiceAssetBytes | null> {
  if (sha == null) return null;
  const [row] = await db
    .select({ contentType: invoiceAssets.contentType, bytes: invoiceAssets.bytes })
    .from(invoiceAssets)
    .where(eq(invoiceAssets.sha256, sha));
  return row ?? null;
}

/** Renders the invoice from its snapshot, its template revision and its stored assets. */
export async function renderStoredInvoice(
  detail: InvoiceDetail,
  snapshot: StoredInvoiceSnapshot,
): Promise<Buffer> {
  const revision =
    (snapshot.templateRevisionId != null
      ? await loadTemplateRevision(snapshot.templateRevisionId)
      : null) ?? (await systemRevisionForStyle('classic'));
  const [logo, letterhead] = await Promise.all([
    loadInvoiceAsset(snapshot.branding.logoSha256),
    loadInvoiceAsset(revision.letterheadSha256),
  ]);
  return renderInvoicePdf({
    detail,
    snapshot,
    document: revision.document,
    logo,
    letterhead: letterhead?.bytes ?? null,
    templateRevisionId: revision.id,
  });
}

async function storage(deps: InvoicePdfDeps): Promise<ObjectStorage | null> {
  if (deps.loadStorage == null) return null;
  try {
    return await deps.loadStorage();
  } catch (err) {
    logger.warn({ err }, 'Object storage could not be loaded, the invoice PDF is not stored');
    return null;
  }
}

async function readStored(
  snapshot: StoredInvoiceSnapshot,
  deps: InvoicePdfDeps,
): Promise<Buffer | null> {
  if (snapshot.renderedPdfKey == null || snapshot.renderedPdfBucket == null) return null;
  const store = await storage(deps);
  if (store == null) return null;
  try {
    const read = await store.readObject(
      snapshot.renderedPdfBucket,
      snapshot.renderedPdfKey,
      STORED_INVOICE_PDF_MAX_BYTES,
    );
    if (read.status !== 'ok') {
      logger.warn(
        { invoiceId: snapshot.invoiceId, status: read.status },
        'Stored invoice PDF is missing or too large, rendering it again',
      );
      return null;
    }
    if (sha256(read.bytes) !== snapshot.renderedPdfSha256) {
      logger.warn(
        { invoiceId: snapshot.invoiceId },
        'Stored invoice PDF does not match its hash, rendering it again',
      );
      return null;
    }
    return read.bytes;
  } catch (err) {
    logger.warn(
      { err, invoiceId: snapshot.invoiceId },
      'Stored invoice PDF read failed, rendering it again',
    );
    return null;
  }
}

async function store(
  snapshot: StoredInvoiceSnapshot,
  pdf: Buffer,
  deps: InvoicePdfDeps,
): Promise<void> {
  const objectStorage = await storage(deps);
  if (objectStorage == null) return;
  const hash = sha256(pdf);
  const key = `invoices/${snapshot.invoiceId}/${hash}.pdf`;
  try {
    await objectStorage.putObject(objectStorage.bucket, key, pdf, 'application/pdf');
    // Set once: a stored PDF is never replaced.
    await db
      .update(invoiceSnapshots)
      .set({
        renderedPdfBucket: objectStorage.bucket,
        renderedPdfKey: key,
        renderedPdfSha256: hash,
      })
      .where(
        and(
          eq(invoiceSnapshots.invoiceId, snapshot.invoiceId),
          isNull(invoiceSnapshots.renderedPdfKey),
        ),
      );
  } catch (err) {
    logger.warn({ err, invoiceId: snapshot.invoiceId }, 'Invoice PDF could not be stored');
  }
}

/**
 * The PDF of an issued invoice or credit note: the stored copy when its hash
 * matches, else rendered from the snapshot (written on first render when the
 * invoice has none) and stored once when object storage is configured.
 * Storage failures never fail a download: the snapshot is the source of truth.
 */
export async function invoicePdfBytes(
  detail: InvoiceDetail,
  deps: InvoicePdfDeps = {},
): Promise<Buffer> {
  const snapshot = detail.snapshot ?? (await ensureInvoiceSnapshot(detail.invoice));
  const stored = await readStored(snapshot, deps);
  if (stored != null) return stored;
  const pdf = await renderStoredInvoice(detail, snapshot);
  if (snapshot.renderedPdfKey == null) await store(snapshot, pdf, deps);
  return pdf;
}
