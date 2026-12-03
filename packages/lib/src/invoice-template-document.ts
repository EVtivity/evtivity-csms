// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { INVOICE_LABELS, INVOICE_LANGUAGES, SESSION_TABLE_COLUMNS } from './invoice-labels.js';
import type { InvoiceLabels, InvoiceLanguage, SessionTableColumn } from './invoice-labels.js';
import { richTextSchema } from './invoice-rich-text.js';
import type { RichText } from './invoice-rich-text.js';

/**
 * The document of an invoice template revision: style, colors, font, number
 * format, the ordered body blocks, the line table columns, and labels and
 * texts per invoice language. Typed data only, no HTML or script. Header
 * (logo, title, seller, address window, meta rows) and footer have fixed
 * places per style. Browser-safe (`@evtivity/lib/invoice-template-document`).
 */

export const INVOICE_TEMPLATE_DOCUMENT_VERSION = 1;
export const INVOICE_STYLES = ['classic', 'modern'] as const;
export const INVOICE_FONTS = ['helvetica', 'notoSans'] as const;
export const INVOICE_NUMBER_FORMATS = [
  'language',
  'dotComma',
  'commaDot',
  'spaceComma',
  'apostropheDot',
] as const;
export const INVOICE_ADDRESS_PRESETS = ['standard', 'din5008A', 'din5008B'] as const;
export const INVOICE_LOGO_POSITIONS = ['left', 'right'] as const;
export const INVOICE_BLOCKS = [
  'introText',
  'sessionTable',
  'taxSummary',
  'totals',
  'paymentDetails',
  'paymentQr',
  'closingText',
  'creditNoteReference',
] as const;

/** Blocks the § 14 UStG content needs: they cannot be hidden. */
export const LOCKED_INVOICE_BLOCKS: readonly InvoiceBlock[] = [
  'sessionTable',
  'taxSummary',
  'totals',
  'paymentDetails',
  'creditNoteReference',
];
/** Columns that name the supply and its amounts: they cannot be removed. */
export const LOCKED_SESSION_TABLE_COLUMNS: readonly SessionTableColumn[] = [
  'description',
  'quantity',
  'net',
  'taxRate',
];
export const MIN_SESSION_TABLE_COLUMNS = 4;
export const MAX_SESSION_TABLE_COLUMNS = 10;
/** The largest document, as JSON text. */
export const INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES = 64 * 1024;
/** The longest label, in characters. */
export const INVOICE_TEMPLATE_LABEL_MAX_LENGTH = 300;
export const INVOICE_ZERO_RATE_NOTE_MAX_LENGTH = 500;
/** Space kept free for a letterhead at the top and the bottom of a page, in mm. */
export const INVOICE_LETTERHEAD_MARGIN_MAX_MM = 100;

export { SESSION_TABLE_COLUMNS };
export type { SessionTableColumn };
export type InvoiceStyle = (typeof INVOICE_STYLES)[number];
export type InvoiceFont = (typeof INVOICE_FONTS)[number];
export type InvoiceNumberFormat = (typeof INVOICE_NUMBER_FORMATS)[number];
export type InvoiceAddressPreset = (typeof INVOICE_ADDRESS_PRESETS)[number];
export type InvoiceBlock = (typeof INVOICE_BLOCKS)[number];

/** Label keys an operator edits, nested labels as `group.key`. `locale` is not a label. */
export type InvoiceTemplateLabelKey =
  | Exclude<keyof InvoiceLabels, 'locale' | 'statuses' | 'kinds' | 'columns'>
  | `statuses.${keyof InvoiceLabels['statuses']}`
  | `kinds.${keyof InvoiceLabels['kinds']}`
  | `columns.${keyof InvoiceLabels['columns']}`;

/** The labels of a language as a flat record of label key to text. */
export function flattenInvoiceLabels(
  labels: InvoiceLabels,
): Record<InvoiceTemplateLabelKey, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (key === 'locale') continue;
    if (typeof value === 'string') flat[key] = value;
    else
      for (const [sub, text] of Object.entries(value as Record<string, string>)) {
        flat[`${key}.${sub}`] = text;
      }
  }
  return flat;
}

/** Every editable label key, in the order the labels are declared. */
export const INVOICE_TEMPLATE_LABEL_KEYS = Object.keys(
  flattenInvoiceLabels(INVOICE_LABELS.en),
) as InvoiceTemplateLabelKey[];

/** Code labels of a language with a template's flat labels laid over them. */
export function applyInvoiceLabels(
  base: InvoiceLabels,
  flat: Partial<Record<string, string>> | undefined,
): InvoiceLabels {
  if (flat == null) return base;
  const out = structuredClone(base) as unknown as Record<string, unknown>;
  for (const key of INVOICE_TEMPLATE_LABEL_KEYS) {
    const text = flat[key];
    if (typeof text !== 'string') continue;
    const dot = key.indexOf('.');
    if (dot < 0) out[key] = text;
    else (out[key.slice(0, dot)] as Record<string, string>)[key.slice(dot + 1)] = text;
  }
  return out as unknown as InvoiceLabels;
}

const labelsSchema = z
  .object(
    Object.fromEntries(
      INVOICE_TEMPLATE_LABEL_KEYS.map((key) => [
        key,
        z.string().max(INVOICE_TEMPLATE_LABEL_MAX_LENGTH),
      ]),
    ) as Record<InvoiceTemplateLabelKey, z.ZodString>,
  )
  .strict();

const textsSchema = z
  .object({
    intro: richTextSchema,
    closing: richTextSchema,
    footer: richTextSchema,
    zeroRateNote: z.string().max(INVOICE_ZERO_RATE_NOTE_MAX_LENGTH),
  })
  .strict();

const letterheadMarginMm = z.number().int().min(0).max(INVOICE_LETTERHEAD_MARGIN_MAX_MM);

export const invoiceTemplateDocumentSchema = z
  .object({
    version: z.literal(INVOICE_TEMPLATE_DOCUMENT_VERSION),
    style: z.enum(INVOICE_STYLES),
    accentColor: z.string().regex(/^#[0-9a-f]{6}$/),
    font: z.enum(INVOICE_FONTS),
    numberFormat: z.enum(INVOICE_NUMBER_FORMATS),
    logoPosition: z.enum(INVOICE_LOGO_POSITIONS),
    addressPreset: z.enum(INVOICE_ADDRESS_PRESETS),
    blocks: z
      .array(z.object({ type: z.enum(INVOICE_BLOCKS), visible: z.boolean() }).strict())
      .length(INVOICE_BLOCKS.length)
      .refine((blocks) => new Set(blocks.map((b) => b.type)).size === blocks.length, {
        message: 'Each block appears once',
      }),
    columns: z
      .array(z.enum(SESSION_TABLE_COLUMNS))
      .min(MIN_SESSION_TABLE_COLUMNS)
      .max(MAX_SESSION_TABLE_COLUMNS)
      .refine((columns) => new Set(columns).size === columns.length, {
        message: 'Each column appears once',
      }),
    labels: z.record(z.enum(INVOICE_LANGUAGES), labelsSchema),
    texts: z.record(z.enum(INVOICE_LANGUAGES), textsSchema),
    smallInvoiceProfile: z.boolean(),
    letterheadCarriesSellerDetails: z.boolean(),
    letterheadTopMm: letterheadMarginMm,
    letterheadBottomMm: letterheadMarginMm,
  })
  .strict();

export type InvoiceTemplateDocument = z.infer<typeof invoiceTemplateDocumentSchema>;
export type InvoiceTemplateTexts = InvoiceTemplateDocument['texts'][InvoiceLanguage];

export type InvoiceTemplateDocumentParse =
  | { ok: true; document: InvoiceTemplateDocument }
  | { ok: false; problems: string[] };

/** Parses a document: at most 64 KiB as JSON, then the schema. */
export function parseInvoiceTemplateDocument(input: unknown): InvoiceTemplateDocumentParse {
  const json = input === undefined ? '' : JSON.stringify(input);
  if (new TextEncoder().encode(json).length > INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES) {
    return { ok: false, problems: ['document_too_large'] };
  }
  const parsed = invoiceTemplateDocumentSchema.safeParse(input);
  if (parsed.success) return { ok: true, document: parsed.data };
  return {
    ok: false,
    problems: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
  };
}

const EMPTY_TEXT: RichText = [];

function defaultTexts(): Record<InvoiceLanguage, InvoiceTemplateTexts> {
  return Object.fromEntries(
    INVOICE_LANGUAGES.map((language) => [
      language,
      { intro: EMPTY_TEXT, closing: EMPTY_TEXT, footer: EMPTY_TEXT, zeroRateNote: '' },
    ]),
  ) as Record<InvoiceLanguage, InvoiceTemplateTexts>;
}

function defaultLabels(): Record<InvoiceLanguage, Record<InvoiceTemplateLabelKey, string>> {
  return Object.fromEntries(
    INVOICE_LANGUAGES.map((language) => [language, flattenInvoiceLabels(INVOICE_LABELS[language])]),
  ) as Record<InvoiceLanguage, Record<InvoiceTemplateLabelKey, string>>;
}

/** Today's body order: the QR code sits beside the payment details that precede it. */
const DEFAULT_BLOCK_ORDER: readonly InvoiceBlock[] = [
  'introText',
  'sessionTable',
  'taxSummary',
  'totals',
  'creditNoteReference',
  'paymentDetails',
  'paymentQr',
  'closingText',
];

function defaultDocument(style: InvoiceStyle, accentColor: string): InvoiceTemplateDocument {
  return {
    version: INVOICE_TEMPLATE_DOCUMENT_VERSION,
    style,
    accentColor,
    font: 'helvetica',
    numberFormat: 'language',
    logoPosition: 'left',
    addressPreset: 'standard',
    blocks: DEFAULT_BLOCK_ORDER.map((type) => ({ type, visible: true })),
    columns: ['description', 'quantity', 'unitPrice', 'taxRate', 'net'],
    labels: defaultLabels(),
    texts: defaultTexts(),
    smallInvoiceProfile: false,
    letterheadCarriesSellerDetails: false,
    letterheadTopMm: 0,
    letterheadBottomMm: 0,
  };
}

/** The documents of the two system templates, Standard (classic) and Modern. */
export const DEFAULT_INVOICE_DOCUMENTS: Readonly<Record<InvoiceStyle, InvoiceTemplateDocument>> = {
  classic: defaultDocument('classic', '#0f172a'),
  modern: defaultDocument('modern', '#2563eb'),
};
