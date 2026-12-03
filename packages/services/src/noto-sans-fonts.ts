// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createLogger } from '@evtivity/lib';
import { isCjkLanguage, registerPdfFonts } from './cjk-fonts.js';
import type { PdfFonts } from './cjk-fonts.js';
import { getNotoSansFontBytes } from './noto-sans-font-bytes.js';

const logger = createLogger('pdf-fonts');

/** undefined: not read yet. null: the files are missing (warned once). */
let fontBytes: { regular: Buffer; bold: Buffer } | null | undefined;

function loadNotoSans(): { regular: Buffer; bold: Buffer } | null {
  if (fontBytes !== undefined) return fontBytes;
  try {
    fontBytes = getNotoSansFontBytes();
  } catch (err) {
    logger.warn({ err }, 'Noto Sans fonts not found, invoices use Helvetica');
    fontBytes = null;
  }
  return fontBytes;
}

/**
 * The fonts of an invoice template set to Noto Sans: the embedded Noto Sans
 * subsets for Latin languages (Latin Extended, Greek, Cyrillic), the Noto Sans
 * CJK face for Chinese as before. Without the files, Helvetica.
 */
export function registerNotoSansFonts(doc: PDFKit.PDFDocument, language: string): PdfFonts {
  if (isCjkLanguage(language)) return registerPdfFonts(doc, language);
  const data = loadNotoSans();
  if (data == null) return registerPdfFonts(doc, language);
  doc.registerFont('NotoSans', data.regular);
  doc.registerFont('NotoSans-Bold', data.bold);
  return { regular: 'NotoSans', bold: 'NotoSans-Bold' };
}
