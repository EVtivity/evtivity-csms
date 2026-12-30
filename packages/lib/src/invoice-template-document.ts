// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { INVOICE_LABELS, INVOICE_LANGUAGES, SESSION_TABLE_COLUMNS } from './invoice-labels.js';
import type { InvoiceLabels, InvoiceLanguage, SessionTableColumn } from './invoice-labels.js';
import {
  DEFAULT_INVOICE_DESCRIPTION,
  INVOICE_DESCRIPTION_PARTS,
  INVOICE_DESCRIPTION_SEPARATOR_MAX_LENGTH,
} from './invoice-line-description.js';
import { DEFAULT_INVOICE_NUMBERING, invoiceNumberingSchema } from './invoice-number-pattern.js';
import { INVOICE_RICH_TEXT_MAX_CHARS, richTextSchema } from './invoice-rich-text.js';
import { INVOICE_RULES_CHOICES } from './invoice-rules/types.js';
import type { RichText } from './invoice-rich-text.js';
import {
  INVOICE_COLUMN_ALIGNS,
  INVOICE_COLUMN_MAX_WEIGHT,
  INVOICE_CUSTOM_COLUMN,
  INVOICE_CUSTOM_COLUMNS,
  defaultColumnAlign,
  isCustomColumnKey,
} from './invoice-table-layout.js';
import type { InvoiceCustomColumnKey } from './invoice-table-layout.js';

/**
 * The document of an invoice template revision: style, colors, font, number
 * format, the ordered body blocks, the line table columns, and labels and
 * texts per invoice language, the page number position and the order,
 * visibility and placement of the seller and recipient fields, and the invoice
 * and credit note number patterns, and the line table columns as objects
 * (width, alignment, format, up to five custom text columns) with the Description
 * parts. Typed data
 * only, no HTML or script. Header (logo, title, address window, meta rows) and
 * footer have fixed places per style. Version 1 documents read as version 2
 * with the defaults, which print what version 1 printed. Browser-safe
 * (`@evtivity/lib/invoice-template-document`).
 */

export const INVOICE_TEMPLATE_DOCUMENT_VERSION = 2;
export const INVOICE_STYLES = ['classic', 'modern'] as const;
export const INVOICE_FONTS = [
  'helvetica',
  'notoSans',
  'inter',
  'roboto',
  'openSans',
  'ibmPlexSans',
  'notoSerif',
  'sourceSerif4',
  'merriweather',
] as const;
/** The fonts with serifs; the font picker lists them apart from the sans-serif ones. */
export const INVOICE_SERIF_FONTS: readonly InvoiceFont[] = [
  'notoSerif',
  'sourceSerif4',
  'merriweather',
];
export const INVOICE_NUMBER_FORMATS = [
  'language',
  'dotComma',
  'commaDot',
  'spaceComma',
  'apostropheDot',
] as const;
export const INVOICE_ADDRESS_PRESETS = ['standard', 'din5008A', 'din5008B'] as const;
export const INVOICE_LOGO_POSITIONS = ['left', 'right'] as const;
export const INVOICE_PAGE_NUMBER_POSITIONS = [
  'topLeft',
  'topRight',
  'bottomLeft',
  'bottomRight',
] as const;
/** The seller details under the seller's name, in today's print order. */
export const INVOICE_SELLER_FIELDS = [
  'address',
  'vatId',
  'taxNumber',
  'registrationNumber',
  'email',
  'phone',
] as const;
export const INVOICE_SELLER_FIELD_PLACEMENTS = ['seller', 'footer'] as const;
/** The recipient details under the recipient's name, in today's print order. */
export const INVOICE_RECIPIENT_FIELDS = [
  'street',
  'postalCodeCity',
  'state',
  'country',
  'email',
  'taxId',
  'viaFleet',
] as const;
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

export const MIN_SESSION_TABLE_COLUMNS = 2;
/** Version 1 documents hold 4 to 10 columns. */
const MIN_VERSION_ONE_COLUMNS = 4;
export const INVOICE_COLUMN_WEIGHTS = ['regular', 'bold'] as const;
export const INVOICE_COLUMN_SIZES = ['normal', 'small'] as const;
export const INVOICE_COLUMN_MAX_DECIMALS = 4;
export const INVOICE_CUSTOM_TEXT_MAX_LENGTH = 500;
/** Amount columns: their decimals never go below the currency's minor unit. */
export const INVOICE_MONEY_COLUMNS: readonly SessionTableColumn[] = [
  'unitPrice',
  'energyFee',
  'timeFee',
  'sessionFee',
  'idleFee',
  'net',
  'tax',
  'gross',
];
/** Columns that print a number, so decimals apply. */
export const INVOICE_NUMBER_COLUMNS: readonly SessionTableColumn[] = [
  ...INVOICE_MONEY_COLUMNS,
  'quantity',
  'energyKwh',
  'pricePerKwh',
  'taxRate',
];
/** Number columns with a unit to show or hide: the currency, the percent, kWh. */
export const INVOICE_UNIT_COLUMNS: readonly SessionTableColumn[] = [
  ...INVOICE_MONEY_COLUMNS,
  'energyKwh',
  'pricePerKwh',
  'taxRate',
];
/** Version 1 shows the currency of amounts and the percent of the tax rate. */
const UNIT_SHOWN_BY_DEFAULT: readonly SessionTableColumn[] = [...INVOICE_MONEY_COLUMNS, 'taxRate'];
export const MAX_SESSION_TABLE_COLUMNS = 10;
/** The largest document, as JSON text. */
export const INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES = 64 * 1024;
/** The longest label, in characters. */
export const INVOICE_TEMPLATE_LABEL_MAX_LENGTH = 300;
export const INVOICE_ZERO_RATE_NOTE_MAX_LENGTH = 500;
/** Space kept free for a letterhead at the top and the bottom of a page, in mm. */
export const INVOICE_LETTERHEAD_MARGIN_MAX_MM = 100;
/** What the upload takes out of a letterhead PDF; the page says so after the upload. */
export const LETTERHEAD_REMOVED_KINDS = [
  'links',
  'forms',
  'scripts',
  'attachments',
  'annotations',
] as const;
export type LetterheadRemovedKind = (typeof LETTERHEAD_REMOVED_KINDS)[number];

export {
  SESSION_TABLE_COLUMNS,
  INVOICE_COLUMN_ALIGNS,
  INVOICE_CUSTOM_COLUMN,
  INVOICE_CUSTOM_COLUMNS,
  isCustomColumnKey,
};
export type { SessionTableColumn };
export type {
  InvoiceColumnAlign,
  InvoiceCustomColumnKey,
  InvoiceColumnWidth,
  InvoiceTableColumnKey,
} from './invoice-table-layout.js';
export { INVOICE_DESCRIPTION_PARTS };
export type { InvoiceDescriptionPart } from './invoice-line-description.js';
export type InvoiceStyle = (typeof INVOICE_STYLES)[number];
export type InvoiceFont = (typeof INVOICE_FONTS)[number];
export type InvoiceNumberFormat = (typeof INVOICE_NUMBER_FORMATS)[number];
export type InvoiceAddressPreset = (typeof INVOICE_ADDRESS_PRESETS)[number];
export type InvoiceBlock = (typeof INVOICE_BLOCKS)[number];
export type InvoicePageNumberPosition = (typeof INVOICE_PAGE_NUMBER_POSITIONS)[number];
export type InvoiceSellerField = (typeof INVOICE_SELLER_FIELDS)[number];
export type InvoiceSellerFieldPlacement = (typeof INVOICE_SELLER_FIELD_PLACEMENTS)[number];
export type InvoiceRecipientField = (typeof INVOICE_RECIPIENT_FIELDS)[number];

/**
 * Label keys an operator edits, nested labels as `group.key`. `locale` is not a
 * label, and the reverse charge note is legal wording the template cannot change.
 */
export type InvoiceTemplateLabelKey =
  | Exclude<keyof InvoiceLabels, 'locale' | 'reverseChargeNote' | 'statuses' | 'kinds' | 'columns'>
  | `statuses.${keyof InvoiceLabels['statuses']}`
  | `kinds.${keyof InvoiceLabels['kinds']}`
  | `columns.${keyof InvoiceLabels['columns']}`;

/** The labels of a language as a flat record of label key to text. */
export function flattenInvoiceLabels(
  labels: InvoiceLabels,
): Record<InvoiceTemplateLabelKey, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (key === 'locale' || key === 'reverseChargeNote') continue;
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

function eachOnce(fields: readonly { field: string }[]): boolean {
  return new Set(fields.map((f) => f.field)).size === fields.length;
}

const columnWidthSchema = z.union([
  z.literal('auto'),
  z.number().int().min(1).max(INVOICE_COLUMN_MAX_WEIGHT),
]);

const columnFormatSchema = z
  .object({
    weight: z.enum(INVOICE_COLUMN_WEIGHTS),
    size: z.enum(INVOICE_COLUMN_SIZES),
    decimals: z.number().int().min(0).max(INVOICE_COLUMN_MAX_DECIMALS).nullable(),
    showUnit: z.boolean(),
    // Default false: documents saved before italic and underline existed parse unchanged.
    italic: z.boolean().default(false),
    underline: z.boolean().default(false),
  })
  .strict();

const standardColumnSchema = z
  .object({
    key: z.enum(SESSION_TABLE_COLUMNS),
    width: columnWidthSchema,
    align: z.enum(INVOICE_COLUMN_ALIGNS),
    format: columnFormatSchema,
  })
  .strict();

/**
 * A column of operator text with the line's variables, captioned per language.
 * Its key (`custom`, `custom2` to `custom5`) identifies it, so a table holds up
 * to five, each once; documents with the one `custom` column parse unchanged.
 */
const customColumnSchema = z
  .object({
    key: z.enum(INVOICE_CUSTOM_COLUMNS),
    width: columnWidthSchema,
    align: z.enum(INVOICE_COLUMN_ALIGNS),
    format: columnFormatSchema,
    label: z.record(z.enum(INVOICE_LANGUAGES), z.string().max(INVOICE_TEMPLATE_LABEL_MAX_LENGTH)),
    text: z.string().max(INVOICE_CUSTOM_TEXT_MAX_LENGTH),
  })
  .strict();

const descriptionSchema = z
  .object({
    parts: z
      .array(z.enum(INVOICE_DESCRIPTION_PARTS))
      .min(1)
      .refine((parts) => new Set(parts).size === parts.length, {
        error: 'Each part appears once',
      }),
    separator: z.string().max(INVOICE_DESCRIPTION_SEPARATOR_MAX_LENGTH),
  })
  .strict();

const versionOneShape = {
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
      error: 'Each block appears once',
    }),
  columns: z
    .array(z.enum(SESSION_TABLE_COLUMNS))
    .min(MIN_VERSION_ONE_COLUMNS)
    .max(MAX_SESSION_TABLE_COLUMNS)
    .refine((columns) => new Set(columns).size === columns.length, {
      error: 'Each column appears once',
    }),
  labels: z.record(z.enum(INVOICE_LANGUAGES), labelsSchema),
  texts: z.record(z.enum(INVOICE_LANGUAGES), textsSchema),
  smallInvoiceProfile: z.boolean(),
  letterheadCarriesSellerDetails: z.boolean(),
  letterheadTopMm: letterheadMarginMm,
  letterheadBottomMm: letterheadMarginMm,
};

/** A stored revision written before version 2. */
const invoiceTemplateDocumentV1Schema = z
  .object({ version: z.literal(1), ...versionOneShape })
  .strict();

export const invoiceTemplateDocumentSchema = z
  .object({
    version: z.literal(INVOICE_TEMPLATE_DOCUMENT_VERSION),
    ...versionOneShape,
    pageNumber: z.object({ position: z.enum(INVOICE_PAGE_NUMBER_POSITIONS) }).strict(),
    sellerFields: z
      .array(
        z
          .object({
            field: z.enum(INVOICE_SELLER_FIELDS),
            visible: z.boolean(),
            placement: z.enum(INVOICE_SELLER_FIELD_PLACEMENTS),
          })
          .strict(),
      )
      .length(INVOICE_SELLER_FIELDS.length)
      .refine(eachOnce, { error: 'Each seller field appears once' }),
    recipientFields: z
      .array(z.object({ field: z.enum(INVOICE_RECIPIENT_FIELDS), visible: z.boolean() }).strict())
      .length(INVOICE_RECIPIENT_FIELDS.length)
      .refine(eachOnce, { error: 'Each recipient field appears once' }),
    numbering: invoiceNumberingSchema,
    columns: z
      .array(z.union([standardColumnSchema, customColumnSchema]))
      .min(MIN_SESSION_TABLE_COLUMNS)
      .max(MAX_SESSION_TABLE_COLUMNS)
      .refine((columns) => new Set(columns.map((c) => c.key)).size === columns.length, {
        error: 'Each column appears once',
      }),
    description: descriptionSchema,
    rulesProfile: z.enum(INVOICE_RULES_CHOICES),
    // Default false: documents saved before the fold marks option parse unchanged.
    printFoldMarks: z.boolean().default(false),
  })
  .strict();

export type InvoiceTemplateDocument = z.infer<typeof invoiceTemplateDocumentSchema>;
export type InvoiceTemplateTexts = InvoiceTemplateDocument['texts'][InvoiceLanguage];
export type InvoiceTableColumn = InvoiceTemplateDocument['columns'][number];
export type InvoiceStandardColumn = z.infer<typeof standardColumnSchema>;
export type InvoiceCustomColumn = z.infer<typeof customColumnSchema>;
export type InvoiceColumnFormat = InvoiceTableColumn['format'];

/** Whether a line table column is a custom text column. */
export function isCustomInvoiceColumn(column: InvoiceTableColumn): column is InvoiceCustomColumn {
  return isCustomColumnKey(column.key);
}

export type InvoiceTemplateDocumentParse =
  | { ok: true; document: InvoiceTemplateDocument }
  | { ok: false; problems: string[] };

/**
 * Parses a document: at most 64 KiB as JSON, then the schema of its version. A
 * version 1 document comes back as version 2 with the version 2 defaults.
 */
export function parseInvoiceTemplateDocument(input: unknown): InvoiceTemplateDocumentParse {
  const json = input === undefined ? '' : JSON.stringify(input);
  if (new TextEncoder().encode(json).length > INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES) {
    return { ok: false, problems: ['document_too_large'] };
  }
  const versionOne =
    input != null && typeof input === 'object' && (input as { version?: unknown }).version === 1;
  if (versionOne) {
    const parsed = invoiceTemplateDocumentV1Schema.safeParse(input);
    if (!parsed.success) return { ok: false, problems: issueProblems(parsed.error, input) };
    return {
      ok: true,
      document: {
        ...parsed.data,
        version: INVOICE_TEMPLATE_DOCUMENT_VERSION,
        ...versionTwoDefaults(),
        columns: parsed.data.columns.map(defaultInvoiceColumn),
      },
    };
  }
  const parsed = invoiceTemplateDocumentSchema.safeParse(input);
  if (parsed.success) return { ok: true, document: parsed.data };
  return { ok: false, problems: issueProblems(parsed.error, input) };
}

/** The rule of a text over its limit: `text_too_long:<subject>` names the field. */
export const INVOICE_TEXT_TOO_LONG = 'text_too_long';

function issueProblems(error: z.ZodError, input: unknown): string[] {
  const problems = error.issues.map((issue) => {
    const subject = tooLongTextSubject(issue, input);
    return subject != null
      ? `${INVOICE_TEXT_TOO_LONG}:${subject}`
      : `${issue.path.join('.')}: ${issue.message}`;
  });
  return [...new Set(problems)];
}

/**
 * The text field an issue finds too long, named like the other template codes:
 * `<language>.<label key>`, `<language>.<text field>`, `<language>.<custom column>`,
 * `<custom column>.text` or `description.separator`. Null for any other issue.
 */
function tooLongTextSubject(issue: z.core.$ZodIssue, input: unknown): string | null {
  const path = issue.path.map(String);
  const [area, first, second, third] = path;
  // The limit of a rich text counts all its runs, in a rule on the whole text.
  const wholeText = issue.code === 'custom' && area === 'texts' && path.length === 3;
  if (!wholeText && !(issue.code === 'too_big' && issue.origin === 'string')) return null;
  if (first == null) return null;
  if (area === 'description') return `description.${first}`;
  if (second == null) return null;
  if (area === 'labels' || area === 'texts') return `${first}.${second}`;
  if (area !== 'columns') return null;
  const columns = (input as { columns: { key: string }[] }).columns;
  const key = columns[Number(first)]?.key;
  if (key == null) return null;
  return second === 'label' && third != null ? `${third}.${key}` : `${key}.${second}`;
}

/** The most characters of the text field a `text_too_long` code names. */
export function invoiceTextMaxLength(subject: string): number {
  if (subject === 'description.separator') return INVOICE_DESCRIPTION_SEPARATOR_MAX_LENGTH;
  if (subject.endsWith('.text')) return INVOICE_CUSTOM_TEXT_MAX_LENGTH;
  if (subject.endsWith('.zeroRateNote')) return INVOICE_ZERO_RATE_NOTE_MAX_LENGTH;
  return /\.(intro|closing|footer)$/.test(subject)
    ? INVOICE_RICH_TEXT_MAX_CHARS
    : INVOICE_TEMPLATE_LABEL_MAX_LENGTH;
}

/** Today's seller details: every field in the seller block, in the order version 1 printed. */
export const DEFAULT_SELLER_FIELDS: readonly InvoiceTemplateDocument['sellerFields'][number][] =
  INVOICE_SELLER_FIELDS.map((field) => ({ field, visible: true, placement: 'seller' }));

/** Today's recipient details: every field shown, in the order version 1 printed. */
export const DEFAULT_RECIPIENT_FIELDS: readonly InvoiceTemplateDocument['recipientFields'][number][] =
  INVOICE_RECIPIENT_FIELDS.map((field) => ({ field, visible: true }));

/** A column as version 1 printed it: Auto width, its alignment, weight, size, digits and unit. */
export function defaultInvoiceColumn(key: SessionTableColumn): InvoiceStandardColumn {
  return {
    key,
    width: 'auto',
    align: defaultColumnAlign(key),
    format: {
      weight: 'regular',
      size: 'normal',
      decimals: null,
      showUnit: UNIT_SHOWN_BY_DEFAULT.includes(key),
      italic: false,
      underline: false,
    },
  };
}

/** Caption of a new custom column per language. */
const CUSTOM_COLUMN_LABELS: Record<InvoiceLanguage, string> = {
  en: 'REFERENCE',
  de: 'REFERENZ',
  es: 'REFERENCIA',
  zh: '参考',
  'zh-TW': '參考',
};

/** A new custom text column under `key`: the transaction id, captioned Reference. */
export function newCustomInvoiceColumn(
  key: InvoiceCustomColumnKey = INVOICE_CUSTOM_COLUMN,
): InvoiceCustomColumn {
  return {
    key,
    width: 'auto',
    align: 'left',
    format: {
      weight: 'regular',
      size: 'normal',
      decimals: null,
      showUnit: false,
      italic: false,
      underline: false,
    },
    label: { ...CUSTOM_COLUMN_LABELS },
    text: '{{transactionId}}',
  };
}

/** The version 2 fields as version 1 printed them. */
function versionTwoDefaults(): Pick<
  InvoiceTemplateDocument,
  | 'pageNumber'
  | 'sellerFields'
  | 'recipientFields'
  | 'numbering'
  | 'description'
  | 'rulesProfile'
  | 'printFoldMarks'
> {
  return {
    description: {
      parts: [...DEFAULT_INVOICE_DESCRIPTION.parts],
      separator: DEFAULT_INVOICE_DESCRIPTION.separator,
    },
    pageNumber: { position: 'topRight' },
    numbering: { ...DEFAULT_INVOICE_NUMBERING },
    sellerFields: DEFAULT_SELLER_FIELDS.map((f) => ({ ...f })),
    recipientFields: DEFAULT_RECIPIENT_FIELDS.map((f) => ({ ...f })),
    rulesProfile: 'auto',
    printFoldMarks: false,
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
    columns: (['description', 'quantity', 'unitPrice', 'taxRate', 'net'] as const).map(
      defaultInvoiceColumn,
    ),
    labels: defaultLabels(),
    texts: defaultTexts(),
    smallInvoiceProfile: false,
    letterheadCarriesSellerDetails: false,
    letterheadTopMm: 0,
    letterheadBottomMm: 0,
    ...versionTwoDefaults(),
  };
}

/** The documents of the two system templates, Standard (classic) and Modern. */
export const DEFAULT_INVOICE_DOCUMENTS: Readonly<Record<InvoiceStyle, InvoiceTemplateDocument>> = {
  classic: defaultDocument('classic', '#0f172a'),
  modern: defaultDocument('modern', '#2563eb'),
};
