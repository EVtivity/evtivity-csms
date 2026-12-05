// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createLogger } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { renderInvoiceLayout } from '../invoice-layout-renderer.js';
import type { InvoiceRenderDetail } from '../invoice-layout-renderer.js';
import { applyLetterheadPdfA, letterheadPdfAProblem } from '../invoice-letterhead.js';
import type { InvoiceSnapshotData } from '../invoice-snapshot.js';

const defaultLogger = createLogger('einvoice-zugferd');

export interface ZugferdPdfInput {
  detail: InvoiceRenderDetail;
  snapshot: InvoiceSnapshotData;
  document: InvoiceTemplateDocument;
  /** PNG or JPEG bytes of the snapshot logo; null draws the default logo. */
  logo: Buffer | null;
  /** The template revision's sanitized letterhead PDF, or null. */
  letterhead?: Buffer | null;
  /** The CII XML of the ZUGFeRD EN 16931 profile. */
  xml: Buffer;
  createdAt: Date;
}

/**
 * The ZUGFeRD 2.5 / Factur-X 1.09 hybrid invoice: the invoice layout as
 * PDF/A-3b with the CII XML attached as factur-x.xml, profile EN 16931, and
 * the template's letterhead under the pages (OD-19), so the email keeps one
 * attachment with the corporate design. A letterhead that would break PDF/A
 * (an unembedded font, CMYK colour, a transfer function, interpolated images)
 * is left out with a warn naming why; this copy then prints the seller
 * details itself.
 */
export async function renderZugferdPdf(
  input: ZugferdPdfInput,
  log: ServiceLogger = defaultLogger,
): Promise<Buffer> {
  const problem = input.letterhead != null ? await letterheadPdfAProblem(input.letterhead) : null;
  if (problem != null) {
    log.warn(
      { invoiceId: input.detail.invoice.id, problem },
      'Letterhead left out of the ZUGFeRD PDF: it cannot be made PDF/A-3b conformant',
    );
  }
  const letterhead = problem == null ? (input.letterhead ?? null) : null;
  const pdf = await renderInvoiceLayout({
    detail: input.detail,
    snapshot: input.snapshot,
    document:
      letterhead != null
        ? input.document
        : { ...input.document, letterheadCarriesSellerDetails: false },
    logo: input.logo,
    hasLetterhead: letterhead != null,
    pdfA: {
      xml: input.xml,
      fileName: 'factur-x.xml',
      conformanceLevel: 'EN 16931',
      documentType: 'INVOICE',
      createdAt: input.createdAt,
    },
  });
  return letterhead != null ? applyLetterheadPdfA(pdf, letterhead) : pdf;
}
