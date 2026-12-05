// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { INVOICE_LABELS, INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import { INVOICE_RULE_ITEM_KEYS } from '@evtivity/lib/invoice-rules';
import type { InvoiceRuleItemKey } from '@evtivity/lib/invoice-rules';
import {
  SESSION_TABLE_COLUMNS,
  flattenInvoiceLabels,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceStyle,
  InvoiceTemplateDocument,
  SessionTableColumn,
} from '@evtivity/lib/invoice-template-document';

/** An invoice template as GET /v1/invoice-templates lists it. */
export interface InvoiceTemplateSummary {
  id: string;
  name: string;
  isSystem: boolean;
  isDefault: boolean;
  archivedAt: string | null;
  revision: number | null;
  style: InvoiceStyle | null;
  updatedAt: string;
  /** Issues invoices, an active tariff bills at 0 % and an exemption note its rules need is empty (OD-17). */
  exemptionNoteMissing?: boolean;
}

/** An invoice template with its current revision (GET /v1/invoice-templates/:id). */
export interface InvoiceTemplateDetail extends InvoiceTemplateSummary {
  currentRevision: {
    id: string;
    revision: number;
    document: InvoiceTemplateDocument;
    letterheadSha256: string | null;
  };
  warnings: string[];
  /** An active tariff bills at 0 % tax, so the editor asks for the exemption notes. */
  zeroRateInUse: boolean;
  /** The company country, which picks the rules profile of a template on `auto`. */
  companyCountry: string | null;
  /** The company currency, which the currency item of the rules profile checks. */
  companyCurrency: string;
  assignedFleets: number;
  assignedDrivers: number;
}

export const INVOICE_TEMPLATES_KEY = ['invoice-templates'] as const;

/** The sample invoices the preview renders. */
export const PREVIEW_SAMPLES = [
  'driver',
  'fleet',
  'member',
  'creditNote',
  'small',
  'long',
] as const;
export type PreviewSample = (typeof PREVIEW_SAMPLES)[number];

/** Reads `details.problems` of a refused template save or preview, or null. */
export function templateProblems(body: unknown): string[] | null {
  if (body == null || typeof body !== 'object') return null;
  const details = (body as { details?: unknown }).details;
  if (details == null || typeof details !== 'object') return null;
  const problems = (details as { problems?: unknown }).problems;
  return Array.isArray(problems) && problems.every((p) => typeof p === 'string') ? problems : null;
}

/**
 * A problem or warning code of the template rules in words: the code before
 * the colon names the rule, the part after it the block, column or text.
 * An unknown code (a schema message) is shown as the server wrote it.
 */
export function describeTemplateCode(code: string, t: TFunction): string {
  const colon = code.indexOf(':');
  const rule = colon < 0 ? code : code.slice(0, colon);
  const subject = colon < 0 ? '' : code.slice(colon + 1);
  const key = `invoiceTemplates.codes.${rule}`;
  const text = t(key as never, { subject: subjectLabel(rule, subject, t) });
  return text === key ? code : text;
}

const TEXT_FIELDS = ['intro', 'closing', 'footer'] as const;
const TABLE_COLUMN_KEYS = [...SESSION_TABLE_COLUMNS, 'custom'] as const;
const NUMBERING_FIELDS = ['invoicePattern', 'creditNotePattern', 'startAt'] as const;
type NumberingField = (typeof NUMBERING_FIELDS)[number];
type TextField = (typeof TEXT_FIELDS)[number];

function subjectLabel(rule: string, subject: string, t: TFunction): string {
  if (subject === '') return '';
  if (rule.startsWith('numbering_') && (NUMBERING_FIELDS as readonly string[]).includes(subject)) {
    return t(`invoiceTemplates.numbering.${subject as NumberingField}`);
  }
  if (
    (rule === 'rules_missing' || rule === 'rules_warning') &&
    (INVOICE_RULE_ITEM_KEYS as readonly string[]).includes(subject)
  ) {
    return t(`invoiceTemplates.rules.items.${subject as InvoiceRuleItemKey}`);
  }
  if (rule === 'column_too_narrow' && (TABLE_COLUMN_KEYS as readonly string[]).includes(subject)) {
    return t(`invoiceTemplates.columns.${subject as SessionTableColumn | 'custom'}`);
  }
  if (subject === 'custom.text') return t('invoiceTemplates.customColumn.text');
  // The languages whose exemption note is empty: "en,de".
  if (rule === 'zero_rate_note_empty') {
    return subject
      .split(',')
      .map((language) =>
        (INVOICE_LANGUAGES as readonly string[]).includes(language)
          ? t(`invoiceTemplates.languages.${language as InvoiceLanguage}`)
          : language,
      )
      .join(', ');
  }
  // A label: "<language>.<label key>", named by its standard wording in that language.
  if (rule === 'label_empty') {
    const dot = subject.indexOf('.');
    const language = subject.slice(0, dot);
    if (subject.slice(dot + 1) === 'custom') {
      return `${t('invoiceTemplates.columns.custom')} (${language})`;
    }
    if (dot > 0 && (INVOICE_LANGUAGES as readonly string[]).includes(language)) {
      const flat: Partial<Record<string, string>> = flattenInvoiceLabels(
        INVOICE_LABELS[language as InvoiceLanguage],
      );
      const name = flat[subject.slice(dot + 1)];
      if (name != null) return `${name} (${language})`;
    }
    return subject;
  }
  // A text field: "<language>.<field>".
  const [language, field] = subject.split('.');
  if (language != null && field != null && (TEXT_FIELDS as readonly string[]).includes(field)) {
    const name = t(`invoiceTemplates.textFields.${field as TextField}`);
    return `${name} (${language})`;
  }
  return subject;
}

/** The two built-in templates new templates start from. */
export const STANDARD_TEMPLATE_ID = 'ivt_000000000001';
export const MODERN_TEMPLATE_ID = 'ivt_000000000002';

/** The badges of a template, in display order. */
export function templateBadges(
  template: Pick<InvoiceTemplateSummary, 'isDefault' | 'isSystem' | 'archivedAt'>,
): ('default' | 'system' | 'archived')[] {
  const out: ('default' | 'system' | 'archived')[] = [];
  if (template.isDefault) out.push('default');
  if (template.isSystem) out.push('system');
  if (template.archivedAt != null) out.push('archived');
  return out;
}
