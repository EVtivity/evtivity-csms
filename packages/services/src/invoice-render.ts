// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createLogger } from '@evtivity/lib';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { InvoiceLayoutDoesNotFitError, renderInvoiceLayout } from './invoice-layout-renderer.js';
import type { InvoiceRenderDetail } from './invoice-layout-renderer.js';
import { applyLetterhead } from './invoice-letterhead.js';
import type { InvoiceSnapshotData } from './invoice-snapshot.js';
import { logoDataUri } from './invoice-snapshot.js';
import { resolvePdfLogo } from './pdf-branding.js';

const logger = createLogger('invoice-render');

/** The bytes of a stored asset (logo or letterhead). */
export interface InvoiceAssetBytes {
  contentType: string;
  bytes: Buffer;
}

export interface RenderInvoiceInput {
  detail: InvoiceRenderDetail;
  snapshot: InvoiceSnapshotData;
  /** The template revision's document. */
  document: InvoiceTemplateDocument;
  /** The snapshot's logo asset; null prints the platform default logo. */
  logo: InvoiceAssetBytes | null;
  /** The revision's sanitized letterhead PDF, or null. */
  letterhead: Buffer | null;
  /** Used for logging only. */
  templateRevisionId?: string | null;
}

/**
 * Renders an invoice PDF from its snapshot, template document and stored
 * lines; reads nothing else. A locked block that cannot be drawn in the
 * template's layout (a recipient too long for a DIN address window) renders
 * with the system document of the same style instead, never a truncated
 * address or tax line.
 */
export async function renderInvoicePdf(input: RenderInvoiceInput): Promise<Buffer> {
  const logo = input.logo != null ? resolvePdfLogo(logoDataUri(input.logo)) : null;
  const hasLetterhead = input.letterhead != null;
  let pdf: Buffer;
  try {
    pdf = await renderInvoiceLayout({
      detail: input.detail,
      snapshot: input.snapshot,
      document: input.document,
      logo,
      hasLetterhead,
    });
  } catch (err) {
    if (!(err instanceof InvoiceLayoutDoesNotFitError)) throw err;
    logger.warn(
      {
        err,
        invoiceId: input.detail.invoice.id,
        templateRevisionId: input.templateRevisionId ?? null,
      },
      'Invoice did not fit the template layout, rendered with the system template of its style',
    );
    pdf = await renderInvoiceLayout({
      detail: input.detail,
      snapshot: input.snapshot,
      document: DEFAULT_INVOICE_DOCUMENTS[input.document.style],
      logo,
      hasLetterhead: false,
    });
    return pdf;
  }
  return input.letterhead != null ? applyLetterhead(pdf, input.letterhead) : pdf;
}
