// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_LANGUAGES } from './invoice-labels.js';
import type { InvoiceLanguage } from './invoice-labels.js';
import { INVOICE_LINE_TEXT_VARIABLES } from './invoice-line-description.js';
import { invoiceNumberingProblems } from './invoice-number-pattern.js';
import { richTextRuns } from './invoice-rich-text.js';
import type { RichText } from './invoice-rich-text.js';
import { invoiceRulesProblems, resolveInvoiceRulesProfile } from './invoice-rules/index.js';
import type { InvoiceRuleResult, InvoiceTemplateFacts } from './invoice-rules/index.js';
import {
  INVOICE_TEMPLATE_LABEL_KEYS,
  INVOICE_TEXT_TOO_LONG,
  isCustomInvoiceColumn,
  parseInvoiceTemplateDocument,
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
export function invoiceTextRunProblem(
  text: string,
  allowed: readonly string[] = INVOICE_TEXT_VARIABLES,
): string | null {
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
    if (!allowed.includes(name)) return 'unknown_variable';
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
 * The rules items the template misses for its profile (the company country's on `auto`),
 * with what the save knows: an active 0 % tariff and the billing currency.
 */
export function templateRulesProblems(
  document: InvoiceTemplateDocument,
  companyCountry: string | null,
  facts: InvoiceTemplateFacts,
): InvoiceRuleResult[] {
  return invoiceRulesProblems(
    document,
    resolveInvoiceRulesProfile(document.rulesProfile, companyCountry),
    undefined,
    facts,
  );
}

/**
 * Why a document cannot be saved: a refuse item of its invoice rules profile
 * missing, a custom column without caption or text or
 * with a text outside its variables, a text over its length limit, a blank label, an accent too light for the text drawn in it,
 * seller details left to a letterhead without a letterhead, a text with a
 * variable or Handlebars feature outside the allowlist, or a number pattern
 * with a problem. A weighted column too narrow needs the measured widths of a
 * rendered sample invoice, so the server checks it at save (`column_too_narrow`).
 */
export function templateSaveProblems(
  document: InvoiceTemplateDocument,
  hasLetterhead: boolean,
  companyCountry: string | null,
  facts: InvoiceTemplateFacts,
): string[] {
  const problems = templateRulesProblems(document, companyCountry, facts)
    .filter((item) => item.blocking)
    .map((item) => `rules_missing:${item.key}`);
  // Labels are the printed captions of blocks, columns and titles: none may be blank.
  for (const language of INVOICE_LANGUAGES) {
    const labels = document.labels[language];
    for (const key of INVOICE_TEMPLATE_LABEL_KEYS) {
      if (labels[key].trim() === '') problems.push(`label_empty:${language}.${key}`);
    }
  }
  problems.push(...customColumnProblems(document), ...tooLongTexts(document));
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
  problems.push(...invoiceNumberingProblems(document.numbering));
  return problems;
}

/** The texts over the limits of the document schema: `text_too_long:<field>`. */
function tooLongTexts(document: InvoiceTemplateDocument): string[] {
  const parsed = parseInvoiceTemplateDocument(document);
  return parsed.ok
    ? []
    : parsed.problems.filter((problem) => problem.startsWith(`${INVOICE_TEXT_TOO_LONG}:`));
}

/**
 * Each custom column's caption per language and its text with the line
 * variables, named by the column key: `label_empty:<language>.<key>`,
 * `custom_text_empty:<key>`, `<problem>:<key>.text`.
 */
function customColumnProblems(document: InvoiceTemplateDocument): string[] {
  const problems: string[] = [];
  for (const column of document.columns) {
    if (!isCustomInvoiceColumn(column)) continue;
    for (const language of INVOICE_LANGUAGES) {
      if (column.label[language].trim() === '') {
        problems.push(`label_empty:${language}.${column.key}`);
      }
    }
    if (column.text.trim() === '') {
      problems.push(`custom_text_empty:${column.key}`);
      continue;
    }
    const problem = invoiceTextRunProblem(column.text, INVOICE_LINE_TEXT_VARIABLES);
    if (problem != null) problems.push(`${problem}:${column.key}.text`);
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
 * What a save keeps but the operator should know: the missing warn items of the rules
 * profile, and the empty exemption notes as one warning naming the languages, only while
 * a tariff bills at 0 % tax (`facts.zeroRateTariffActive`).
 */
export function templateSaveWarnings(
  document: InvoiceTemplateDocument,
  companyCountry: string | null,
  facts: InvoiceTemplateFacts,
): string[] {
  const warnings = templateRulesProblems(document, companyCountry, facts)
    .filter((item) => !item.blocking)
    .map((item) => `rules_warning:${item.key}`);
  const emptyNotes = INVOICE_LANGUAGES.filter(
    (language) => document.texts[language].zeroRateNote.trim() === '',
  );
  if (facts.zeroRateTariffActive && emptyNotes.length > 0) {
    warnings.push(`zero_rate_note_empty:${emptyNotes.join(',')}`);
  }
  if (document.letterheadCarriesSellerDetails) warnings.push('seller_details_on_letterhead');
  return warnings;
}

/** Problem and warning codes split by the invoice language they concern. */
export interface TemplateCodesByLanguage {
  /** Codes that concern no single language: shown whatever language is picked. */
  general: string[];
  /** Codes of each invoice language, one entry per language. */
  byLanguage: Record<InvoiceLanguage, string[]>;
}

/** Rules items whose check reads the exemption note of every invoice language. */
const NOTE_RULE_ITEMS: ReadonlySet<string> = new Set(['exemptionNote', 'taxStatusPerLine']);

function isInvoiceLanguage(value: string): value is InvoiceLanguage {
  return (INVOICE_LANGUAGES as readonly string[]).includes(value);
}

/**
 * The invoice languages a code concerns, empty for a code of no language:
 * `label_empty:<language>.<key>`, a text problem `<problem>:<language>.<field>`,
 * `zero_rate_note_empty:<languages>`, a rules item that checks the exemption
 * notes (each language whose note is empty) and the Australian tax invoice
 * title (checked on the English title without an invoice).
 */
function codeLanguages(code: string, document: InvoiceTemplateDocument): InvoiceLanguage[] {
  const colon = code.indexOf(':');
  if (colon < 0) return [];
  const rule = code.slice(0, colon);
  const subject = code.slice(colon + 1);
  if (rule === 'zero_rate_note_empty') return subject.split(',').filter(isInvoiceLanguage);
  if (rule === 'rules_missing' || rule === 'rules_warning') {
    if (NOTE_RULE_ITEMS.has(subject)) {
      return INVOICE_LANGUAGES.filter(
        (language) => document.texts[language].zeroRateNote.trim() === '',
      );
    }
    return subject === 'taxInvoiceTitle' ? ['en'] : [];
  }
  const dot = subject.indexOf('.');
  const language = dot < 0 ? '' : subject.slice(0, dot);
  return isInvoiceLanguage(language) ? [language] : [];
}

/**
 * Splits save problems or warnings by invoice language, so an editor shows the
 * codes of the language it edits and counts the others. A code naming several
 * languages (`zero_rate_note_empty:en,de`) becomes one code per language.
 */
export function splitTemplateCodesByLanguage(
  codes: readonly string[],
  document: InvoiceTemplateDocument,
): TemplateCodesByLanguage {
  const byLanguage = Object.fromEntries(
    INVOICE_LANGUAGES.map((language) => [language, [] as string[]]),
  ) as Record<InvoiceLanguage, string[]>;
  const general: string[] = [];
  for (const code of codes) {
    const languages = codeLanguages(code, document);
    if (languages.length === 0) {
      general.push(code);
      continue;
    }
    const perLanguage = code.startsWith('zero_rate_note_empty:');
    for (const language of languages) {
      byLanguage[language].push(perLanguage ? `zero_rate_note_empty:${language}` : code);
    }
  }
  return { general, byLanguage };
}

/**
 * Response header of the live preview: the measured column width problems
 * (`column_too_narrow:<key>`) a save would refuse, comma separated, empty when none.
 */
export const INVOICE_PREVIEW_PROBLEMS_HEADER = 'x-invoice-template-problems';
