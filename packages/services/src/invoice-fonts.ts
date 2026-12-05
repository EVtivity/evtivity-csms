// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createLogger } from '@evtivity/lib';
import type { InvoiceFont } from '@evtivity/lib/invoice-template-document';
import {
  WIN_ANSI_TEXT,
  isCjkLanguage,
  registerCjkTextFonts,
  registerPdfFonts,
} from './cjk-fonts.js';
import { readInvoiceFontFile } from './invoice-font-bytes.js';
import { fontCoverage } from './invoice-font-coverage.js';

const logger = createLogger('pdf-fonts');

export const INVOICE_FONT_FACES = ['regular', 'bold', 'italic', 'boldItalic'] as const;
export type InvoiceFontFace = (typeof INVOICE_FONT_FACES)[number];
export type InvoiceFontFamily = Exclude<InvoiceFont, 'helvetica'>;

/** The font names registered on a document for each face, and the text they can draw. */
export interface InvoicePdfFonts {
  regular: string;
  bold: string;
  italic: string;
  boldItalic: string;
  /** True for text every character of which each of the four faces has a glyph for. */
  covers: (text: string) => boolean;
  /** Embedded font files (PDF/A needs them), not the PDF standard fonts. */
  embedded: boolean;
}

interface FamilyFiles {
  files: Record<InvoiceFontFace, string>;
}

function family(dir: string, prefix: string): FamilyFiles {
  return {
    files: {
      regular: `${dir}/${prefix}-Regular.ttf`,
      bold: `${dir}/${prefix}-Bold.ttf`,
      italic: `${dir}/${prefix}-Italic.ttf`,
      boldItalic: `${dir}/${prefix}-BoldItalic.ttf`,
    },
  };
}

/** Each embedded family: its four static files under assets/fonts. */
export const INVOICE_FONT_FAMILIES: Record<InvoiceFontFamily, FamilyFiles> = {
  notoSans: family('noto-sans', 'NotoSans'),
  inter: family('inter', 'Inter'),
  roboto: family('roboto', 'Roboto'),
  openSans: family('open-sans', 'OpenSans'),
  ibmPlexSans: family('ibm-plex-sans', 'IBMPlexSans'),
  notoSerif: family('noto-serif', 'NotoSerif'),
  sourceSerif4: family('source-serif-4', 'SourceSerif4'),
  merriweather: family('merriweather', 'Merriweather'),
};

/**
 * The families tried in order for a string the document fonts cannot draw:
 * Noto Sans for its wide script coverage, then Inter, which also has the baht
 * sign (U+0E3F) that Noto Sans lacks.
 */
export const INVOICE_FALLBACK_FAMILIES: readonly InvoiceFontFamily[] = ['notoSans', 'inter'];

/** The PDF standard fonts: WinAnsi text only, not embedded. */
export const HELVETICA_FONTS: InvoicePdfFonts = {
  regular: 'Helvetica',
  bold: 'Helvetica-Bold',
  italic: 'Helvetica-Oblique',
  boldItalic: 'Helvetica-BoldOblique',
  covers: (text) => WIN_ANSI_TEXT.test(text),
  embedded: false,
};

interface LoadedFamily {
  bytes: Record<InvoiceFontFace, Buffer>;
  /** From the cmap of the four files, read once per process. */
  covers: (text: string) => boolean;
}

/** Per family: undefined not read yet, null a file is missing (warned once). */
const cache = new Map<InvoiceFontFamily, LoadedFamily | null>();

function loadFamily(name: InvoiceFontFamily): LoadedFamily | null {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  const { files } = INVOICE_FONT_FAMILIES[name];
  let loaded: LoadedFamily | null;
  try {
    const bytes = {
      regular: readInvoiceFontFile(files.regular),
      bold: readInvoiceFontFile(files.bold),
      italic: readInvoiceFontFile(files.italic),
      boldItalic: readInvoiceFontFile(files.boldItalic),
    };
    loaded = { bytes, covers: fontCoverage(INVOICE_FONT_FACES.map((face) => bytes[face])) };
  } catch (err) {
    logger.warn(
      { err, font: name },
      'Invoice font files not found, the invoice uses a fallback font',
    );
    loaded = null;
  }
  cache.set(name, loaded);
  return loaded;
}

/** True when every character of the text has a glyph in each face of the family; false without its files. */
export function invoiceFamilyCovers(name: InvoiceFontFamily, text: string): boolean {
  return loadFamily(name)?.covers(text) === true;
}

/** Registers a loaded family on the document; null when its files are missing. */
function registerFamily(doc: PDFKit.PDFDocument, name: InvoiceFontFamily): InvoicePdfFonts | null {
  const loaded = loadFamily(name);
  if (loaded == null) return null;
  const names = {} as Record<InvoiceFontFace, string>;
  for (const face of INVOICE_FONT_FACES) {
    names[face] = `Invoice-${name}-${face}`;
    doc.registerFont(names[face], loaded.bytes[face]);
  }
  return { ...names, covers: loaded.covers, embedded: true };
}

/** Chinese fonts have no italic: italic text prints upright. */
function cjkFonts(regular: string, bold: string): InvoicePdfFonts {
  return { regular, bold, italic: regular, boldItalic: bold, covers: () => true, embedded: true };
}

/**
 * Registers the fonts of an invoice and returns their names. zh and zh-TW use
 * Noto Sans CJK whatever the template names (Helvetica without the CJK files).
 * A family with a missing file falls back to Noto Sans, then Helvetica. A
 * PDF/A copy embeds every font, so Helvetica becomes Noto Sans there.
 */
export function registerInvoiceFonts(
  doc: PDFKit.PDFDocument,
  font: InvoiceFont,
  language: string,
  pdfA: boolean,
): InvoicePdfFonts {
  if (isCjkLanguage(language)) {
    const cjk = registerPdfFonts(doc, language);
    return cjk.regular === HELVETICA_FONTS.regular
      ? HELVETICA_FONTS
      : cjkFonts(cjk.regular, cjk.bold);
  }
  const wanted: InvoiceFontFamily | null = font === 'helvetica' ? (pdfA ? 'notoSans' : null) : font;
  if (wanted == null) return HELVETICA_FONTS;
  return (
    registerFamily(doc, wanted) ??
    (wanted === 'notoSans' ? null : registerFamily(doc, 'notoSans')) ??
    HELVETICA_FONTS
  );
}

/**
 * The fonts for a string (operator text, amounts, line values) drawn in a
 * document that uses `fonts`: the document fonts when they have a glyph for
 * every character, else the first fallback family that has (Noto Sans, then
 * Inter), else the Simplified Chinese Noto Sans CJK faces, else Noto Sans or
 * the document fonts when those files are missing.
 */
export function registerInvoiceTextFonts(
  doc: PDFKit.PDFDocument,
  fonts: InvoicePdfFonts,
  text: string,
): InvoicePdfFonts {
  if (fonts.covers(text)) return fonts;
  for (const name of INVOICE_FALLBACK_FAMILIES) {
    if (invoiceFamilyCovers(name, text)) {
      const fallback = registerFamily(doc, name);
      if (fallback != null) return fallback;
    }
  }
  const cjk = registerCjkTextFonts(doc);
  if (cjk != null) return cjkFonts(cjk.regular, cjk.bold);
  return registerFamily(doc, 'notoSans') ?? fonts;
}

/** The face of a cell from its weight and italic switch. */
export function invoiceFontFace(bold: boolean, italic: boolean): InvoiceFontFace {
  if (bold) return italic ? 'boldItalic' : 'bold';
  return italic ? 'italic' : 'regular';
}
