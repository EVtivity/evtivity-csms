// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream } from '@cantoo/pdf-lib';
import type { PDFObject } from '@cantoo/pdf-lib';
import type { PdfInspectOptions } from './pdf-inspect.js';
import { decodePdfNames, inflatePdfStream, inspectPdf } from './pdf-inspect.js';

/**
 * The letterhead of an invoice template: one uploaded PDF of one or two A4
 * pages. The only module that imports `@cantoo/pdf-lib`. An upload is checked
 * and rebuilt as a clean PDF with only the page drawings (sanitizeLetterheadPdf);
 * applyLetterhead lays its page 1 under the first invoice page and its page 2,
 * else page 1, under every later page.
 */

export const LETTERHEAD_MAX_BYTES = 2 * 1024 * 1024;
export const LETTERHEAD_MAX_PAGES = 2;
/** Bytes all Flate streams of a letterhead may inflate to, summed. */
export const LETTERHEAD_INFLATE_BUDGET_BYTES = 32 * 1024 * 1024;
/** The upload inspection: the letterhead budget and only the filters pdf-lib may decode safely. */
export const LETTERHEAD_INSPECTION: PdfInspectOptions = {
  inflateBudgetBytes: LETTERHEAD_INFLATE_BUDGET_BYTES,
  strictFilters: true,
};
const A4 = { width: 595.28, height: 841.89 };
/** Size difference tolerated when checking for A4, in points. */
const A4_TOLERANCE = 1;

/** Names of active content and interaction a clean letterhead must not hold. */
const FORBIDDEN_TOKENS = [
  '/JavaScript',
  '/JS',
  '/AcroForm',
  '/OpenAction',
  '/AA',
  '/Launch',
  '/EmbeddedFile',
  '/XFA',
  '/RichMedia',
  '/SubmitForm',
  '/ImportData',
  '/ResetForm',
  '/GoTo',
  '/GoToR',
  '/GoToE',
  '/Named',
  '/Hide',
  '/SetOCGState',
  '/Rendition',
  '/Sound',
  '/Movie',
  '/3D',
  '/URI',
  '/Widget',
];
const FORBIDDEN_PATTERNS = FORBIDDEN_TOKENS.map(
  (token) => new RegExp(`${token.replace('/', '\\/')}(?![A-Za-z0-9])`),
);

export type LetterheadRejection =
  | 'too_large'
  | 'not_a_pdf'
  | 'encrypted'
  | 'too_many_pages'
  | 'unreadable'
  | 'not_a4'
  | 'active_content';

export type LetterheadResult =
  | { ok: true; pdf: Buffer }
  | { ok: false; reason: LetterheadRejection };

const ALLOWED_FILTERS = [PDFName.of('FlateDecode'), PDFName.of('DCTDecode')];

/** The filter of a parsed stream when it is none, one FlateDecode or one DCTDecode, else null. */
function allowedFilter(dict: PDFDict): 'none' | 'flate' | 'dct' | null {
  let filter = dict.lookup(PDFName.of('Filter'));
  if (filter instanceof PDFArray) {
    if (filter.size() !== 1) return null;
    filter = filter.lookup(0);
  }
  if (filter == null) return 'none';
  if (!(filter instanceof PDFName) || !ALLOWED_FILTERS.includes(filter)) return null;
  return filter === PDFName.of('FlateDecode') ? 'flate' : 'dct';
}

/**
 * Checks every stream pdf-lib parsed, direct or indirect, before any of them
 * is decoded: only allowed filters, and all Flate streams inflate within the
 * letterhead budget. Guards embedPdf, which inflates page contents unbounded.
 */
export function loadedStreamsFit(doc: PDFDocument): boolean {
  let budget = LETTERHEAD_INFLATE_BUDGET_BYTES;
  const seen = new Set<PDFObject>();
  const pending: PDFObject[] = doc.context.enumerateIndirectObjects().map(([, object]) => object);
  for (let object = pending.pop(); object != null; object = pending.pop()) {
    if (seen.has(object)) continue;
    seen.add(object);
    if (object instanceof PDFArray) pending.push(...object.asArray());
    else if (object instanceof PDFDict) pending.push(...object.values());
    else if (object instanceof PDFRawStream) {
      pending.push(...object.dict.values());
      const filter = allowedFilter(object.dict);
      if (filter == null) return false;
      if (filter !== 'flate') continue;
      const inflated = inflatePdfStream(object.contents, budget);
      if (!inflated.ok) return false;
      budget -= inflated.data.length;
    } else if (object instanceof PDFStream) {
      return false;
    }
  }
  return true;
}

function rejectionOfInspection(reason: string, tooManyPages: boolean): LetterheadRejection {
  if (tooManyPages) return 'too_many_pages';
  if (/encrypted/.test(reason)) return 'encrypted';
  if (/header/.test(reason)) return 'not_a_pdf';
  return 'unreadable';
}

/** True when the PDF text holds a name of active content or interaction, `#xx` escapes decoded. */
export function hasActiveContent(pdf: Buffer): boolean {
  const text = decodePdfNames(pdf.toString('latin1'));
  return FORBIDDEN_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Checks an uploaded letterhead (1 or 2 A4 pages, at most 2 MB) and returns
 * one clean PDF with the same page drawings: the catalog and page keys that
 * carry actions, forms, links, outlines and embedded files are removed, every
 * page is redrawn into a new document, and the result is scanned again.
 */
export async function sanitizeLetterheadPdf(bytes: Buffer): Promise<LetterheadResult> {
  if (bytes.length > LETTERHEAD_MAX_BYTES) return { ok: false, reason: 'too_large' };
  // Inspect the exact bytes pdf-lib loads: load inflates object streams unbounded.
  const inspected = inspectPdf(bytes, LETTERHEAD_MAX_PAGES, LETTERHEAD_INSPECTION);
  if (!inspected.ok) {
    return { ok: false, reason: rejectionOfInspection(inspected.reason, inspected.tooManyPages) };
  }
  let src: PDFDocument;
  try {
    src = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    // fail-open: a file pdf-lib cannot parse is refused as unreadable, never rendered
    return { ok: false, reason: 'unreadable' };
  }
  if (src.isEncrypted) return { ok: false, reason: 'encrypted' };
  if (!loadedStreamsFit(src)) return { ok: false, reason: 'unreadable' };
  for (const key of ['AcroForm', 'OpenAction', 'Names', 'AA', 'Outlines', 'URI']) {
    src.catalog.delete(PDFName.of(key));
  }
  const pages = src.getPages();
  if (pages.length < 1 || pages.length > LETTERHEAD_MAX_PAGES) {
    return { ok: false, reason: 'too_many_pages' };
  }
  for (const page of pages) {
    const { width, height } = page.getSize();
    if (Math.abs(width - A4.width) > A4_TOLERANCE || Math.abs(height - A4.height) > A4_TOLERANCE) {
      return { ok: false, reason: 'not_a4' };
    }
    for (const key of ['Annots', 'AA']) page.node.delete(PDFName.of(key));
  }
  const clean = await PDFDocument.create({ updateMetadata: false });
  for (let i = 0; i < pages.length; i++) {
    const [embedded] = await clean.embedPdf(src, [i]);
    if (embedded == null) return { ok: false, reason: 'unreadable' };
    clean.addPage([A4.width, A4.height]).drawPage(embedded);
  }
  const out = Buffer.from(await clean.save({ useObjectStreams: false }));
  if (hasActiveContent(out)) return { ok: false, reason: 'active_content' };
  return { ok: true, pdf: out };
}

/**
 * The invoice with the letterhead under every page: letterhead page 1 under
 * invoice page 1, its page 2 (else page 1) under the later pages. Each page of
 * the result draws the letterhead first and the invoice page over it.
 */
export async function applyLetterhead(invoicePdf: Buffer, letterhead: Buffer): Promise<Buffer> {
  const out = await PDFDocument.create({ updateMetadata: false });
  const invoice = await PDFDocument.load(invoicePdf, { updateMetadata: false });
  const head = await PDFDocument.load(letterhead, { updateMetadata: false });
  const headPages = await out.embedPdf(head, head.getPageIndices());
  const first = headPages[0];
  if (first == null) return invoicePdf;
  const following = headPages[1] ?? first;
  const invoicePages = await out.embedPdf(invoice, invoice.getPageIndices());
  invoicePages.forEach((page, index) => {
    const sheet = out.addPage([A4.width, A4.height]);
    sheet.drawPage(index === 0 ? first : following);
    sheet.drawPage(page);
  });
  out.setTitle(invoice.getTitle() ?? '');
  out.setProducer('EVtivity');
  out.setCreator('EVtivity');
  return Buffer.from(await out.save({ useObjectStreams: false }));
}
