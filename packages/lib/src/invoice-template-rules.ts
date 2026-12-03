// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_LANGUAGES } from './invoice-labels.js';
import { richTextRuns } from './invoice-rich-text.js';
import type { RichText } from './invoice-rich-text.js';
import {
  INVOICE_TEMPLATE_LABEL_KEYS,
  LOCKED_INVOICE_BLOCKS,
  LOCKED_SESSION_TABLE_COLUMNS,
} from './invoice-template-document.js';
import type { InvoiceTemplateDocument } from './invoice-template-document.js';
import { flattenTemplate } from './template-safety.js';

/**
 * Save rules of an invoice template revision. Problems refuse the save,
 * warnings are shown without blocking it.
 */

/** The variables invoice texts may use. */
export const INVOICE_TEXT_VARIABLES = [
  'customerName',
  'invoiceNumber',
  'issueDate',
  'serviceDate',
  'periodLabel',
  'dueDate',
  'total',
  'companyName',
  'fleetName',
] as const;
export type InvoiceTextVariable = (typeof INVOICE_TEXT_VARIABLES)[number];

const TEXT_FIELDS = ['intro', 'closing', 'footer'] as const;

/** The problem codes of a text run, empty when the run is allowed. */
export function invoiceTextRunProblem(text: string): string | null {
  if (!text.includes('{{')) return null;
  let variables: ReadonlySet<string>;
  try {
    variables = flattenTemplate(text, () => '').variables;
  } catch {
    // fail-open: a helper, partial, raw block or syntax error is reported as a problem, not thrown
    return 'template_not_allowed';
  }
  if (/\{\{\{/.test(text) || /\{\{&/.test(text)) return 'raw_variable';
  for (const name of variables) {
    if (!(INVOICE_TEXT_VARIABLES as readonly string[]).includes(name)) return 'unknown_variable';
  }
  return null;
}

function textProblems(field: string, text: RichText): string[] {
  const problems = new Set<string>();
  for (const run of richTextRuns(text)) {
    const problem = invoiceTextRunProblem(run.text);
    if (problem != null) problems.add(`${problem}:${field}`);
  }
  return [...problems];
}

/**
 * Why a document cannot be saved: a locked block hidden, a locked column
 * removed, a blank label, an accent too light for the text drawn in it,
 * seller details left to a letterhead without a letterhead, or a text with a
 * variable or Handlebars feature outside the allowlist.
 */
export function templateSaveProblems(
  document: InvoiceTemplateDocument,
  hasLetterhead: boolean,
): string[] {
  const problems: string[] = [];
  for (const block of document.blocks) {
    if (!block.visible && LOCKED_INVOICE_BLOCKS.includes(block.type)) {
      problems.push(`locked_block_hidden:${block.type}`);
    }
  }
  for (const column of LOCKED_SESSION_TABLE_COLUMNS) {
    if (!document.columns.includes(column)) problems.push(`locked_column_missing:${column}`);
  }
  // Labels are the printed captions of blocks, columns and titles: none may be blank.
  for (const language of INVOICE_LANGUAGES) {
    const labels = document.labels[language];
    for (const key of INVOICE_TEMPLATE_LABEL_KEYS) {
      if (labels[key].trim() === '') problems.push(`label_empty:${language}.${key}`);
    }
  }
  if (accentHidesText(document)) problems.push('accent_low_contrast');
  if (document.letterheadCarriesSellerDetails && !hasLetterhead) {
    problems.push('seller_details_need_letterhead');
  }
  for (const language of INVOICE_LANGUAGES) {
    const texts = document.texts[language];
    for (const field of TEXT_FIELDS) {
      problems.push(...textProblems(`${language}.${field}`, texts[field]));
    }
  }
  return problems;
}

/** WCAG 2.2 relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Contrast of a `#rrggbb` color on white (1 to 21). */
export function contrastOnWhite(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05);
}

/** WCAG 2.2, 1.4.3: 4.5:1, since modern draws 9 pt captions in the accent (3:1 is for large text only). */
export const ACCENT_MIN_CONTRAST = 4.5;

/**
 * True when the accent is too light for the text drawn in it on the white
 * page. Only modern draws text in the accent (title, table header, section
 * captions, total); classic uses no accent at all.
 */
export function accentHidesText(document: InvoiceTemplateDocument): boolean {
  return document.style === 'modern' && contrastOnWhite(document.accentColor) < ACCENT_MIN_CONTRAST;
}

/**
 * What a save keeps but the operator should know. The empty exemption notes are one warning,
 * naming the languages, and only while a tariff bills at 0 % tax (`zeroRateInUse`).
 */
export function templateSaveWarnings(
  document: InvoiceTemplateDocument,
  zeroRateInUse: boolean,
): string[] {
  const warnings: string[] = [];
  const emptyNotes = INVOICE_LANGUAGES.filter(
    (language) => document.texts[language].zeroRateNote.trim() === '',
  );
  if (zeroRateInUse && emptyNotes.length > 0) {
    warnings.push(`zero_rate_note_empty:${emptyNotes.join(',')}`);
  }
  if (document.addressPreset !== 'standard') warnings.push('din_preset_unverified');
  if (document.letterheadCarriesSellerDetails) warnings.push('seller_details_on_letterhead');
  return warnings;
}
