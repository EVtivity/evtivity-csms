// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LETTERHEAD_REMOVED_KINDS } from '@evtivity/lib/invoice-template-document';
import type { LetterheadRemovedKind } from '@evtivity/lib/invoice-template-document';
import { LETTERHEAD_MAX_BYTES } from '@evtivity/lib/upload-limits';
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

export { LETTERHEAD_MAX_BYTES };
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
  | { ok: true; pdf: Buffer; removed: LetterheadRemovedKind[] }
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
    // One at a time: a spread of more than about 120,000 entries throws RangeError.
    if (object instanceof PDFArray) for (const item of object.asArray()) pending.push(item);
    else if (object instanceof PDFDict) for (const value of object.values()) pending.push(value);
    else if (object instanceof PDFRawStream) {
      for (const value of object.dict.values()) pending.push(value);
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

/** The kind of one PDF action, or null for a jump inside the document, which a page never shows. */
function actionKind(action: PDFObject | undefined): LetterheadRemovedKind | null {
  if (!(action instanceof PDFDict)) return null;
  switch (action.lookup(PDFName.of('S'))) {
    case undefined:
    case PDFName.of('GoTo'):
      return null;
    case PDFName.of('URI'):
    case PDFName.of('GoToR'):
    case PDFName.of('GoToE'):
    case PDFName.of('Named'):
      return 'links';
    case PDFName.of('SubmitForm'):
    case PDFName.of('ResetForm'):
    case PDFName.of('ImportData'):
      return 'forms';
    default:
      return 'scripts';
  }
}

/** Annotations and actions looked at to name what the clean copy loses; the copy never has them. */
const REMOVED_SCAN_LIMIT = 100_000;

/**
 * What the clean copy loses of a document, each kind once. Every dictionary is read once however
 * often the file names it, and at most `REMOVED_SCAN_LIMIT` entries in all, so a crafted file
 * cannot hold the process. Past the limit a kind may go unnamed: the copy is clean either way.
 */
class RemovedScan {
  readonly kinds = new Set<LetterheadRemovedKind>();
  private readonly seen = new Set<PDFDict>();
  private left = REMOVED_SCAN_LIMIT;

  /** Counts one entry; false once the limit is reached. */
  private take(): boolean {
    this.left -= 1;
    return this.left >= 0;
  }

  /** The actions of an `AA` dictionary, or of an owner's `A` or `OpenAction` entry. */
  private actions(owner: PDFDict, key: 'A' | 'OpenAction' | 'AA'): void {
    const value = owner.lookup(PDFName.of(key));
    if (!(value instanceof PDFDict) || this.seen.has(value)) return;
    this.seen.add(value);
    if (key !== 'AA') {
      this.action(value);
      return;
    }
    for (const event of value.keys()) {
      if (!this.take()) return;
      this.action(value.lookup(event));
    }
  }

  private action(action: PDFObject | undefined): void {
    const kind = actionKind(action);
    if (kind != null) this.kinds.add(kind);
  }

  /** Its form, scripts and attached files. */
  catalog(catalog: PDFDict): void {
    this.actions(catalog, 'OpenAction');
    this.actions(catalog, 'AA');
    const form = catalog.lookup(PDFName.of('AcroForm'));
    if (form instanceof PDFDict && (hasItems(form, 'Fields') || form.has(PDFName.of('XFA')))) {
      this.kinds.add('forms');
    }
    if (hasNames(catalog, 'JavaScript')) this.kinds.add('scripts');
    if (hasNames(catalog, 'EmbeddedFiles') || hasItems(catalog, 'AF')) {
      this.kinds.add('attachments');
    }
  }

  /** The links, form fields, files and other annotations of one page. */
  page(page: PDFDict): void {
    this.actions(page, 'AA');
    const annotations = page.lookup(PDFName.of('Annots'));
    if (!(annotations instanceof PDFArray)) return;
    for (let i = 0; i < annotations.size() && this.take(); i++) {
      const annotation = annotations.lookup(i);
      if (!(annotation instanceof PDFDict) || this.seen.has(annotation)) continue;
      this.seen.add(annotation);
      this.actions(annotation, 'A');
      this.actions(annotation, 'AA');
      const subtype = annotation.lookup(PDFName.of('Subtype'));
      if (subtype === PDFName.of('Link')) this.kinds.add('links');
      else if (subtype === PDFName.of('Widget')) this.kinds.add('forms');
      else if (subtype === PDFName.of('FileAttachment')) this.kinds.add('attachments');
      // The window of a note: the note itself counts.
      else if (subtype !== PDFName.of('Popup')) this.kinds.add('annotations');
    }
  }
}

/** A name tree of the catalog's `Names` with at least one entry. */
function hasNames(catalog: PDFDict, key: 'JavaScript' | 'EmbeddedFiles'): boolean {
  const names = catalog.lookup(PDFName.of('Names'));
  const tree = names instanceof PDFDict ? names.lookup(PDFName.of(key)) : undefined;
  return tree instanceof PDFDict && ['Names', 'Kids'].some((part) => hasItems(tree, part));
}

function hasItems(dict: PDFDict, key: string): boolean {
  const list = dict.lookup(PDFName.of(key));
  return list instanceof PDFArray && list.size() > 0;
}

/**
 * Checks an uploaded letterhead (1 or 2 A4 pages, at most 2 MB) and returns
 * one clean PDF with the same page drawings: the catalog and page keys that
 * carry actions, forms, links, outlines and embedded files are removed, every
 * page is redrawn into a new document, and the result is scanned again.
 * `removed` names what the file held of them, each kind once.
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
  const removed = new RemovedScan();
  removed.catalog(src.catalog);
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
    removed.page(page.node);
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
  return {
    ok: true,
    pdf: out,
    removed: LETTERHEAD_REMOVED_KINDS.filter((kind) => removed.kinds.has(kind)),
  };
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

/** Why a letterhead cannot be drawn into a PDF/A-3b e-invoice (OD-19). */
export type LetterheadPdfAProblem =
  | 'unreadable'
  | 'font_not_embedded'
  | 'cmyk_colour'
  | 'transfer_function'
  | 'image_interpolation';

// The sRGB output intent of the ZUGFeRD PDF allows gray and RGB colour only
// (ISO 19005-2, 6.2.4.3): a CMYK, Separation or DeviceN colour needs another
// intent. Transfer functions and image interpolation are refused outright
// (6.2.5, 6.2.8.1).
const PDFA_COLOUR_NAMES = /\/(DeviceCMYK|Separation|DeviceN)(?![A-Za-z0-9])/;
const PDFA_CMYK_OPERATOR = /(?:^|\s)(?:-?(?:\d+\.?\d*|\.\d+)\s+){4}[kK](?=\s|$)/;
const PDFA_TRANSFER = /\/TR2?\s*(?!\/Default)[^\s/]/;
const PDFA_INTERPOLATE = /\/Interpolate\s+true/;

function fontEmbedded(font: PDFDict): boolean {
  const subtype = font.lookup(PDFName.of('Subtype'));
  if (subtype === PDFName.of('Type3')) return true;
  if (subtype === PDFName.of('Type0')) {
    const descendants = font.lookup(PDFName.of('DescendantFonts'));
    const first = descendants instanceof PDFArray ? descendants.lookup(0) : null;
    return first instanceof PDFDict && fontEmbedded(first);
  }
  const descriptor = font.lookup(PDFName.of('FontDescriptor'));
  if (!(descriptor instanceof PDFDict)) return false;
  return ['FontFile', 'FontFile2', 'FontFile3'].some((key) => descriptor.has(PDFName.of(key)));
}

/**
 * What keeps a sanitized letterhead out of a PDF/A-3b file, or null: a font
 * that is not embedded, a colour the sRGB output intent does not cover, a
 * transfer function or interpolated images. A heuristic of the PDF/A rules a
 * letterhead can break; `npm run test:einvoice` proves a clean one with
 * veraPDF.
 */
export async function letterheadPdfAProblem(
  letterhead: Buffer,
): Promise<LetterheadPdfAProblem | null> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(letterhead, { updateMetadata: false });
  } catch {
    // fail-open: a letterhead pdf-lib cannot read is left out of the PDF/A copy
    return 'unreadable';
  }
  if (!loadedStreamsFit(doc)) return 'unreadable';
  const texts: string[] = [];
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    const dict =
      object instanceof PDFDict ? object : object instanceof PDFRawStream ? object.dict : null;
    if (dict == null) continue;
    if (dict.lookup(PDFName.of('Type')) === PDFName.of('Font') && !fontEmbedded(dict)) {
      return 'font_not_embedded';
    }
    texts.push(decodePdfNames(dict.toString()));
    if (object instanceof PDFRawStream && allowedFilter(object.dict) === 'flate') {
      const inflated = inflatePdfStream(object.contents, LETTERHEAD_INFLATE_BUDGET_BYTES);
      if (!inflated.ok) return 'unreadable';
      // A font program is binary: only drawing streams carry operators.
      if (dict.lookup(PDFName.of('Subtype')) !== PDFName.of('Image')) {
        texts.push(decodePdfNames(inflated.data.toString('latin1')));
      }
    } else if (object instanceof PDFRawStream && allowedFilter(object.dict) === 'none') {
      texts.push(decodePdfNames(Buffer.from(object.contents).toString('latin1')));
    }
  }
  for (const text of texts) {
    if (PDFA_COLOUR_NAMES.test(text) || PDFA_CMYK_OPERATOR.test(text)) return 'cmyk_colour';
    if (PDFA_TRANSFER.test(text)) return 'transfer_function';
    if (PDFA_INTERPOLATE.test(text)) return 'image_interpolation';
  }
  return null;
}

/**
 * The letterhead under every page of a PDF/A-3b invoice, kept PDF/A (OD-19):
 * the invoice document is changed in place, so its XMP metadata, output
 * intent and attached factur-x.xml stay. Each page gets the letterhead page as
 * a form XObject drawn first (page 1 under the first page, page 2, else 1,
 * under the later ones). Call it only for a letterhead letterheadPdfAProblem passes.
 */
export async function applyLetterheadPdfA(invoicePdf: Buffer, letterhead: Buffer): Promise<Buffer> {
  const invoice = await PDFDocument.load(invoicePdf, { updateMetadata: false });
  const head = await PDFDocument.load(letterhead, { updateMetadata: false });
  const headPages = await invoice.embedPdf(head, head.getPageIndices());
  const first = headPages[0];
  if (first == null) return invoicePdf;
  const following = headPages[1] ?? first;
  invoice.getPages().forEach((page, index) => {
    const embedded = index === 0 ? first : following;
    const name = page.node.newXObject('Letterhead', embedded.ref);
    const under = invoice.context.register(
      invoice.context.flateStream(`q 1 0 0 1 0 0 cm ${name.toString()} Do Q\n`),
    );
    const contents = page.node.Contents();
    const streams =
      contents instanceof PDFArray ? contents.asArray() : [page.node.get(PDFName.of('Contents'))];
    page.node.set(
      PDFName.of('Contents'),
      invoice.context.obj([under, ...streams.filter((s): s is NonNullable<typeof s> => s != null)]),
    );
  });
  return Buffer.from(
    await invoice.save({ useObjectStreams: false, updateFieldAppearances: false }),
  );
}
