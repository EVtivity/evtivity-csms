// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { compileAllowedTemplate, createLogger } from '@evtivity/lib';
import { DEFAULT_SELLER_FIELDS, applyInvoiceLabels } from '@evtivity/lib/invoice-template-document';
import type {
  InvoicePageNumberPosition,
  InvoiceSellerFieldPlacement,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { invoiceTableLayout, layoutInvoiceColumns } from '@evtivity/lib/invoice-table-layout';
import type {
  InvoiceColumnMeasure,
  InvoiceTableColumnBox,
} from '@evtivity/lib/invoice-table-layout';
import {
  formatInvoiceAmount,
  formatInvoiceNumber,
  formatInvoiceNumberUpTo,
} from '@evtivity/lib/invoice-number-format';
import { smallInvoiceApplies } from '@evtivity/lib/invoice-rules';
import { isRichTextEmpty } from '@evtivity/lib/invoice-rich-text';
import type { RichText, RichTextRun } from '@evtivity/lib/invoice-rich-text';
import { DIN5008_PRESETS, mmToPt } from '@evtivity/lib/invoice-din5008';
import { paymentQrFallbackPayload, sellerTaxIdLine, vatPercentFromFraction } from '@evtivity/lib';
import type { InvoiceDetail } from './invoice.service.js';
import { INVOICE_LABELS } from './invoice-labels.js';
import { createInvoiceCellText } from './invoice-table-cells.js';
import type { InvoiceLabels } from './invoice-labels.js';
import { invoicePaymentBlock } from './invoice-payment-block.js';
import type { InvoicePaymentBlock } from './invoice-payment-block.js';
import { registerInvoiceFonts, registerInvoiceTextFonts } from './invoice-fonts.js';
import type { InvoicePdfFonts } from './invoice-fonts.js';
import { groupLinesByDriver, prepareLineTable } from './invoice-line-table.js';
import { uniformTableRow } from './invoice-table-rows.js';
import type { InvoiceTableRow } from './invoice-table-rows.js';
import {
  defaultPdfLogoPng,
  drawPdfFooter,
  layoutPdfFooter,
  reservePdfFooterSpace,
} from './pdf-branding.js';
import type { InvoiceSnapshotData, InvoiceSnapshotSeller } from './invoice-snapshot.js';

const logger = createLogger('invoice-layout');

const MARGIN = 50;
const PAGE_WIDTH = 595.28; // A4 portrait width in points
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const LOGO_MAX_WIDTH = 160;
const LOGO_MAX_HEIGHT = 60;
/** DIN 5008 first page: the logo box starts 8 mm from the top and ends 3 mm above the address field. */
const DIN_LOGO_TOP_MM = 8;
const DIN_LOGO_GAP_MM = 3;
/** Lowest y of the page content with the default bottom margin. */
const PAGE_BOTTOM = 760;

const COLOR_TEXT = '#0f172a';
const COLOR_MUTED = '#64748b';
const COLOR_LINE = '#cbd5e1';
const COLOR_RULE_LIGHT = '#e2e8f0';

/** Line item rows alternate a light band, starting with the second row (classic style). */
export const INVOICE_ROW_BAND_COLOR = '#f5f7fa';

type LineItem = InvoiceDetail['lineItems'][number];

export { groupLinesByDriver };
export type { DriverLineGroup } from './invoice-line-table.js';

/** What the renderer reads of an invoice besides its snapshot. */
export type InvoiceRenderDetail = Pick<
  InvoiceDetail,
  'invoice' | 'lineItems' | 'fleet' | 'taxBreakdown' | 'creditedInvoice'
>;

export interface InvoiceLayoutInput {
  detail: InvoiceRenderDetail;
  snapshot: InvoiceSnapshotData;
  document: InvoiceTemplateDocument;
  /** PNG or JPEG bytes of the logo; null draws the default logo. */
  logo: Buffer | null;
  /** The template has a letterhead: its top and bottom space is kept free. */
  hasLetterhead: boolean;
  /**
   * A PDF/A-3b copy carrying a structured invoice (ZUGFeRD / Factur-X): every
   * font embedded (Noto Sans for Latin text), the XML attached with its XMP.
   */
  pdfA?: InvoicePdfAAttachment | undefined;
}

/** The structured invoice a PDF/A-3 copy embeds. */
export interface InvoicePdfAAttachment {
  xml: Buffer;
  fileName: 'factur-x.xml';
  /** Factur-X XMP conformance level, for example 'EN 16931'. */
  conformanceLevel: string;
  documentType: 'INVOICE';
  /** The XMP and file dates, so a copy states when it was made. */
  createdAt: Date;
}

/** PDF/A forbids fonts that are not embedded, so a copy without its font files is not made. */
export class InvoicePdfAFontsMissingError extends Error {
  constructor() {
    super('The fonts a PDF/A invoice embeds are missing; no ZUGFeRD copy is made');
    this.name = 'InvoicePdfAFontsMissingError';
  }
}

/** The Factur-X / ZUGFeRD XMP: the fx properties and their PDF/A extension schema. */
export function facturXXmp(attachment: InvoicePdfAAttachment): string {
  const fx = 'urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#';
  const property = (name: string, description: string): string => `
              <rdf:li rdf:parseType="Resource">
                <pdfaProperty:name>${name}</pdfaProperty:name>
                <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                <pdfaProperty:category>external</pdfaProperty:category>
                <pdfaProperty:description>${description}</pdfaProperty:description>
              </rdf:li>`;
  return `
        <rdf:Description xmlns:fx="${fx}" rdf:about="">
            <fx:DocumentType>${attachment.documentType}</fx:DocumentType>
            <fx:DocumentFileName>${attachment.fileName}</fx:DocumentFileName>
            <fx:Version>1.0</fx:Version>
            <fx:ConformanceLevel>${attachment.conformanceLevel}</fx:ConformanceLevel>
        </rdf:Description>
        <rdf:Description xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#" rdf:about="">
          <pdfaExtension:schemas>
            <rdf:Bag>
              <rdf:li rdf:parseType="Resource">
                <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
                <pdfaSchema:namespaceURI>${fx}</pdfaSchema:namespaceURI>
                <pdfaSchema:prefix>fx</pdfaSchema:prefix>
                <pdfaSchema:property>
                  <rdf:Seq>${property('DocumentFileName', 'The name of the embedded XML document')}${property('DocumentType', 'The type of the hybrid document in capital letters, e.g. INVOICE or ORDER')}${property('Version', 'The actual version of the standard applying to the embedded XML document')}${property('ConformanceLevel', 'The conformance level of the embedded XML document')}
                  </rdf:Seq>
                </pdfaSchema:property>
              </rdf:li>
            </rdf:Bag>
          </pdfaExtension:schemas>
        </rdf:Description>
        `;
}

/** A locked block cannot be drawn in the template's layout (the caller falls back). */
export class InvoiceLayoutDoesNotFitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvoiceLayoutDoesNotFitError';
  }
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

const NORTH_AMERICAN_COUNTRIES = new Set([
  'US',
  'USA',
  'UNITED STATES',
  'UNITED STATES OF AMERICA',
  'CA',
  'CANADA',
]);
const AUSTRALIAN_COUNTRIES = new Set(['AU', 'AUS', 'AUSTRALIA']);

/** How the country writes its city line: "City, ST ZIP", "City STATE ZIP" or "ZIP City". */
function cityLineStyle(country: string | null): 'northAmerica' | 'australia' | 'zipFirst' {
  const key = (country ?? '').toUpperCase().replace(/\./g, '').trim();
  if (NORTH_AMERICAN_COUNTRIES.has(key)) return 'northAmerica';
  if (AUSTRALIAN_COUNTRIES.has(key)) return 'australia';
  return 'zipFirst';
}

/**
 * Address lines from `street`, `zip`, `city`, `state` and `country` fields, in the
 * country's postal order: the street, the city line, then the country. The US and
 * Canada write "City, ST ZIP" and Australia "City STATE ZIP" on one line; elsewhere
 * "ZIP City", with a state on its own line. Empty parts are left out.
 */
export function addressLines(record: Record<string, unknown>): string[] {
  return ADDRESS_FIELDS.flatMap((field) => addressFieldLines(record, field, true));
}

const ADDRESS_FIELDS = ['street', 'postalCodeCity', 'state', 'country'] as const;
type AddressField = (typeof ADDRESS_FIELDS)[number];

/**
 * The lines of one address part. The US, Canada and Australia carry the state
 * on the city line, so their `state` part is empty and `withState` false
 * leaves it off the city line.
 */
function addressFieldLines(
  record: Record<string, unknown>,
  field: AddressField,
  withState: boolean,
): string[] {
  const zip = stringField(record, 'zip');
  const city = stringField(record, 'city');
  const state = withState ? stringField(record, 'state') : null;
  const country = stringField(record, 'country');
  const join = (parts: (string | null)[], separator = ' '): string =>
    parts.filter((part): part is string => part != null).join(separator);
  const style = cityLineStyle(country);
  const lines =
    field === 'street'
      ? [stringField(record, 'street')]
      : field === 'country'
        ? [country]
        : field === 'state'
          ? [style === 'zipFirst' ? state : null]
          : style === 'northAmerica'
            ? [join([city, join([state, zip]) || null], ', ')]
            : style === 'australia'
              ? [join([city, state, zip])]
              : [join([zip, city])];
  return lines.filter((line): line is string => line != null && line !== '');
}

/** The bill-to block of a stored invoice: name, address lines and email, and the tax ID. */
export interface BillToBlock {
  name: string;
  lines: string[];
  taxId: string | null;
}

/**
 * The bill-to block of a bill-to snapshot, or null without a name. The email
 * (a driver's or member's) prints after the address lines, so an invoice
 * without an address still names its recipient.
 */
export function readBillTo(billTo: unknown): BillToBlock | null {
  if (billTo == null || typeof billTo !== 'object') return null;
  const record = billTo as Record<string, unknown>;
  const name = stringField(record, 'name');
  if (name == null) return null;
  const email = stringField(record, 'email');
  return {
    name,
    lines: [...addressLines(record), ...(email != null ? [email] : [])],
    taxId: stringField(record, 'taxId'),
  };
}

/**
 * The recipient lines under the bill-to name, in the template's field order:
 * the address parts in the country's postal order, the email, the tax ID and,
 * on a member invoice (`fleetName` set), the fleet that pays.
 */
export function billToDetailLines(
  billTo: unknown,
  fields: InvoiceTemplateDocument['recipientFields'],
  labels: InvoiceLabels,
  fleetName: string | null,
): string[] {
  if (billTo == null || typeof billTo !== 'object') return [];
  const record = billTo as Record<string, unknown>;
  const withState = fields.some((f) => f.field === 'state' && f.visible);
  return fields.flatMap(({ field, visible }): string[] => {
    if (!visible) return [];
    switch (field) {
      case 'email': {
        const email = stringField(record, 'email');
        return email != null ? [email] : [];
      }
      case 'taxId': {
        const taxId = stringField(record, 'taxId');
        return taxId != null ? [labels.taxId.replace('{id}', taxId)] : [];
      }
      case 'viaFleet':
        return fleetName != null ? [labels.viaFleet.replace('{fleet}', fleetName)] : [];
      default:
        return addressFieldLines(record, field, withState);
    }
  });
}

/** The seller printed in the "From" block of an invoice or credit note. */
export interface InvoiceSeller {
  name: string;
  addressLines: string[];
  vatId: string | null;
  /** The company label of the VAT ID; null prints the template label. */
  vatIdLabel: string | null;
  taxNumber: string | null;
  /** The company label of the tax number; null prints the template label. */
  taxNumberLabel: string | null;
  registrationNumber: string | null;
  email: string | null;
  phone: string | null;
}

export function sellerFromSnapshot(seller: InvoiceSnapshotSeller): InvoiceSeller {
  return {
    name: seller.name,
    addressLines: addressLines(seller as unknown as Record<string, unknown>),
    vatId: seller.vatId,
    vatIdLabel: seller.vatIdLabel ?? null,
    taxNumber: seller.taxNumber,
    taxNumberLabel: seller.taxNumberLabel ?? null,
    registrationNumber: seller.registrationNumber,
    email: seller.email,
    phone: seller.phone,
  };
}

/**
 * The seller lines of one placement (`seller`: under the seller's name,
 * `footer`: on the footer line), in the template's field order: the address,
 * the VAT ID and the tax number on lines of their own, the registration
 * number, the invoice email and phone. A company tax label wins over the
 * template label (`sellerTaxIdLine`). Fields that are hidden or not set are
 * left out; `withTaxIds` false leaves out the VAT ID and tax number (§ 33 UStDV
 * small invoice).
 */
export function sellerDetailLines(
  seller: InvoiceSeller,
  labels: InvoiceLabels,
  withTaxIds = true,
  fields: InvoiceTemplateDocument['sellerFields'] = [...DEFAULT_SELLER_FIELDS],
  placement: InvoiceSellerFieldPlacement = 'seller',
): string[] {
  return fields.flatMap(({ field, visible, placement: at }): string[] => {
    if (!visible || at !== placement) return [];
    switch (field) {
      case 'address':
        return [...seller.addressLines];
      case 'vatId':
        return withTaxIds && seller.vatId != null
          ? [sellerTaxIdLine(seller.vatId, seller.vatIdLabel, labels.sellerVatId)]
          : [];
      case 'taxNumber':
        return withTaxIds && seller.taxNumber != null
          ? [sellerTaxIdLine(seller.taxNumber, seller.taxNumberLabel, labels.sellerTaxNumber)]
          : [];
      case 'registrationNumber':
        return seller.registrationNumber != null
          ? [labels.registrationNumber.replace('{id}', seller.registrationNumber)]
          : [];
      case 'email':
        return seller.email != null ? [seller.email] : [];
      case 'phone':
        return seller.phone != null ? [seller.phone] : [];
    }
  });
}

/** The billed month of a fleet invoice (period_start YYYY-MM-DD), e.g. "October 2026". */
export function formatPeriod(periodStart: string | null, locale: string): string | null {
  if (periodStart == null) return null;
  const parsed = new Date(`${periodStart.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return periodStart;
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(parsed);
}

/** A date in the invoice's timezone; an invoice issued before v0.1.57 has none (UTC). */
function formatDate(value: Date | string | null, locale: string, timeZone: string | null): string {
  if (value == null) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: timeZone ?? 'UTC',
  }).format(date);
}

function formatTime(value: string | null, locale: string, timeZone: string | null): string {
  if (value == null) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timeZone ?? 'UTC',
  }).format(date);
}

/** The service period, one date when it starts and ends on the same day. */
export function formatServicePeriod(
  period: { start: string; end: string } | null,
  locale: string,
  timeZone: string | null,
): string | null {
  if (period == null) return null;
  const start = formatDate(period.start, locale, timeZone);
  const end = formatDate(period.end, locale, timeZone);
  return start === end ? start : `${start} – ${end}`;
}

/** A table column: x offset from the margin, width, and alignment. */
type Column = InvoiceTableColumnBox;

const QR_SIZE = 96;
const QR_GAP = 16;

/** Draws a QR code of the payload as vector modules (error correction M, EPC069-12). */
export function drawQrCode(doc: PDFKit.PDFDocument, payload: string, x: number, y: number): void {
  const { modules } = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const quiet = 2;
  const cell = QR_SIZE / (modules.size + quiet * 2);
  doc.save();
  doc.rect(x, y, QR_SIZE, QR_SIZE).fill('#ffffff');
  doc.fillColor('#000000');
  for (let row = 0; row < modules.size; row++) {
    let col = 0;
    while (col < modules.size) {
      if (!modules.get(row, col)) {
        col++;
        continue;
      }
      const start = col;
      while (col < modules.size && modules.get(row, col)) col++;
      doc
        .rect(x + (start + quiet) * cell, y + (row + quiet) * cell, (col - start) * cell, cell)
        .fill();
    }
  }
  doc.restore();
}

/** Whether § 33 UStDV applies: the one decision the renderer and the invoice rules share. */
export { smallInvoiceApplies };

function richTextPlain(text: RichText): string {
  return text
    .map((block) =>
      block.type === 'paragraph'
        ? block.children.map((r) => r.text).join('')
        : block.items
            .map(
              (item, i) =>
                `${block.type === 'bulletList' ? '•' : `${String(i + 1)}.`} ${item.children.map((r) => r.text).join('')}`,
            )
            .join('\n'),
    )
    .join('\n');
}

/** The text of each line table cell in the invoice language and number format. */
function invoiceCellText(
  input: InvoiceLayoutInput,
  labels: InvoiceLabels,
): ReturnType<typeof createInvoiceCellText> {
  const { invoice } = input.detail;
  const { language, numberFormat: format, timeZone } = input.snapshot;
  return createInvoiceCellText({
    invoiceId: invoice.id,
    currency: invoice.currency,
    language,
    format,
    labels,
    document: input.document,
    formatters: {
      date: (iso) => formatDate(iso, labels.locale, timeZone),
      time: (iso) => formatTime(iso, labels.locale, timeZone),
      kwh: (wh) => `${formatInvoiceNumber(wh / 1000, 2, language, format)} kWh`,
      number: (value, digits) => formatInvoiceNumber(value, digits, language, format),
    },
  });
}

/**
 * The widths of each line table column of an invoice, as the renderer
 * measures them over its header and every value it prints, in the fonts of the PDF/A copy when `pdfA` is true (Noto Sans for Helvetica).
 */
export function measureInvoiceTableColumns(
  input: InvoiceLayoutInput,
  pdfA = input.pdfA != null,
): InvoiceColumnMeasure[] {
  const { detail, snapshot, document } = input;
  const language = snapshot.language;
  const labels = applyInvoiceLabels(INVOICE_LABELS[language], document.labels[language]);
  const doc = new PDFDocument({ size: 'A4' });
  const fonts = registerInvoiceFonts(doc, document.font, language, pdfA);
  return prepareLineTable({
    doc,
    textFonts: (text) => registerInvoiceTextFonts(doc, fonts, text),
    document,
    language,
    labels,
    money: (cents) =>
      formatInvoiceAmount(cents, detail.invoice.currency, language, snapshot.numberFormat),
    cellText: invoiceCellText(input, labels),
    lineItems: detail.lineItems,
    isFleetInvoice: detail.invoice.fleetId != null && !detail.invoice.memberBilled,
  }).measures;
}

/**
 * Renders an invoice or credit note from its snapshot, the template document
 * and the stored lines. Reads nothing else: no settings, no live state.
 */
export async function renderInvoiceLayout(input: InvoiceLayoutInput): Promise<Buffer> {
  const { detail, snapshot, document } = input;
  const { invoice, lineItems, fleet, taxBreakdown, creditedInvoice } = detail;
  const style = document.style;
  const accent = document.accentColor;
  const isCreditNote = invoice.kind === 'credit_note';
  const isMemberInvoice = invoice.fleetId != null && invoice.memberBilled;
  const isFleetInvoice = invoice.fleetId != null && !invoice.memberBilled;
  const language = snapshot.language;
  const labels = applyInvoiceLabels(INVOICE_LABELS[language], document.labels[language]);
  const texts = document.texts[language];
  const format = snapshot.numberFormat;
  const money = (cents: number): string =>
    formatInvoiceAmount(cents, invoice.currency, language, format);
  const rate = (taxRate: number | string): string =>
    labels.taxRateValue.replace(
      '{rate}',
      formatInvoiceNumberUpTo(vatPercentFromFraction(Number(taxRate)), 2, language, format),
    );
  const date = (value: Date | string | null): string =>
    formatDate(value, labels.locale, snapshot.timeZone);
  const reverseCharge = snapshot.reverseCharge;
  const small = smallInvoiceApplies(document, { ...invoice, reverseCharge });
  // A reverse charge invoice prints both VAT IDs even when the template hides them.
  const sellerFields = reverseCharge
    ? document.sellerFields.map((f) => (f.field === 'vatId' ? { ...f, visible: true } : f))
    : document.sellerFields;
  const recipientFields = reverseCharge
    ? document.recipientFields.map((f) => (f.field === 'taxId' ? { ...f, visible: true } : f))
    : document.recipientFields;
  const seller = sellerFromSnapshot(snapshot.seller);
  const din =
    document.addressPreset === 'standard' ? null : DIN5008_PRESETS[document.addressPreset];

  const pdfA = input.pdfA;
  const doc = new PDFDocument({
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: MARGIN },
    size: 'A4',
    layout: 'portrait',
    bufferPages: true,
    info: {
      Title: invoice.invoiceNumber,
      Producer: 'EVtivity',
      Creator: 'EVtivity',
      ...(pdfA != null ? { CreationDate: pdfA.createdAt } : {}),
    },
    ...(pdfA != null ? { pdfVersion: '1.7' as const, subset: 'PDF/A-3b' as const } : {}),
  });
  const fonts = registerInvoiceFonts(doc, document.font, language, pdfA != null);
  if (pdfA != null && !fonts.embedded) throw new InvoicePdfAFontsMissingError();
  const textFonts = (text: string): InvoicePdfFonts => registerInvoiceTextFonts(doc, fonts, text);

  const showSeller = !document.letterheadCarriesSellerDetails;
  const footerSellerLine = showSeller
    ? sellerDetailLines(seller, labels, !small, sellerFields, 'footer').join(' · ')
    : '';
  const footerText = [
    isRichTextEmpty(texts.footer) ? snapshot.branding.footer : richTextPlain(texts.footer),
    footerSellerLine,
  ]
    .filter((part) => part !== '')
    .join('\n');
  const footer = layoutPdfFooter(
    doc,
    footerText,
    CONTENT_WIDTH,
    pdfA != null ? textFonts(footerText).regular : undefined,
  );
  const letterheadTop = input.hasLetterhead ? mmToPt(document.letterheadTopMm) : 0;
  const letterheadBottom = input.hasLetterhead ? mmToPt(document.letterheadBottomMm) : 0;
  const pageTop = Math.max(MARGIN, letterheadTop);
  // A footer taller than the bottom margin moves the content limit up.
  const footerReserve = reservePdfFooterSpace(doc, footer, MARGIN) - MARGIN;
  const pageBottom =
    PAGE_BOTTOM -
    Math.max(footerReserve, letterheadBottom > MARGIN ? letterheadBottom - MARGIN : 0);
  doc.page.margins.top = pageTop;
  if (doc.options.margins != null) doc.options.margins.top = pageTop;
  const ensure = (y: number, needed: number): number => {
    if (y + needed > pageBottom) {
      doc.addPage();
      return pageTop;
    }
    return y;
  };
  const drawRule = (y: number, fromX = MARGIN, color = COLOR_LINE): void => {
    doc
      .moveTo(fromX, y)
      .lineTo(MARGIN + CONTENT_WIDTH, y)
      .stroke(color);
  };

  const chunks: Buffer[] = [];
  const built = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    doc.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', reject);
  });

  const variables: Record<string, string> = {
    customerName: snapshot.billTo.name,
    invoiceNumber: invoice.invoiceNumber,
    issueDate: date(invoice.issuedAt),
    serviceDate:
      formatServicePeriod(snapshot.servicePeriod, labels.locale, snapshot.timeZone) ?? '',
    periodLabel: formatPeriod(invoice.periodStart, labels.locale) ?? '',
    dueDate: invoice.dueAt != null ? date(invoice.dueAt) : '',
    total: money(invoice.totalCents),
    companyName: seller.name,
    fleetName: fleet?.name ?? '',
  };
  const fill = (run: RichTextRun): string => {
    if (!run.text.includes('{{')) return run.text;
    try {
      return compileAllowedTemplate(run.text, { noEscape: true })(variables);
    } catch (err) {
      logger.warn({ err, invoiceId: invoice.id }, 'Invoice text not allowed, printed as written');
      return run.text;
    }
  };

  // Header.
  const logo = input.logo ?? defaultPdfLogoPng();
  const logoX =
    style === 'modern' && document.logoPosition === 'right'
      ? MARGIN + CONTENT_WIDTH - LOGO_MAX_WIDTH
      : MARGIN;
  if (style === 'modern') {
    doc.rect(0, 0, PAGE_WIDTH, mmToPt(3)).fill(accent);
  }
  // DIN 5008 fits the logo into the letterhead above the address field.
  const logoTop = din == null ? pageTop : mmToPt(DIN_LOGO_TOP_MM);
  const logoHeight =
    din == null
      ? LOGO_MAX_HEIGHT
      : Math.min(LOGO_MAX_HEIGHT, mmToPt(din.letterheadHeightMm - DIN_LOGO_GAP_MM) - logoTop);
  try {
    doc.image(logo, logoX, logoTop, { fit: [LOGO_MAX_WIDTH, logoHeight] });
  } catch (err) {
    logger.warn({ err }, 'pdfkit rejected the PDF logo, using the default logo');
    doc.image(defaultPdfLogoPng(), logoX, logoTop, { fit: [LOGO_MAX_WIDTH, logoHeight] });
  }
  const headerBottom = pageTop + LOGO_MAX_HEIGHT;
  const titleText = isCreditNote ? labels.creditNoteTitle : labels.title;
  const titleColor = style === 'modern' ? accent : COLOR_TEXT;
  if (din == null) {
    const titleAlign = style === 'modern' && document.logoPosition === 'right' ? 'left' : 'right';
    doc
      .fontSize(20)
      .font(fonts.bold)
      .fillColor(titleColor)
      .text(titleText, MARGIN, pageTop, { width: CONTENT_WIDTH, align: titleAlign });
    doc
      .fontSize(11)
      .font(fonts.regular)
      .fillColor(COLOR_MUTED)
      .text(invoice.invoiceNumber, MARGIN, pageTop + 26, {
        width: CONTENT_WIDTH,
        align: titleAlign,
      });
  }

  // Bill-to block (the snapshot's recipient) and the seller block.
  const billTo = readBillTo(snapshot.billTo);
  const billedToName = billTo?.name ?? '—';
  const billedToDetails =
    billTo != null
      ? billToDetailLines(
          snapshot.billTo,
          recipientFields,
          labels,
          isMemberInvoice && fleet != null ? fleet.name : null,
        )
      : [];
  const sellerLines = sellerDetailLines(seller, labels, !small, sellerFields);
  const sellerFonts = textFonts([seller.name, ...sellerLines].join('\n'));
  const recipientFonts = textFonts([billedToName, ...billedToDetails].join('\n'));

  const metaRows: Array<[string, string]> = [
    [labels.status, labels.statuses[snapshot.statusAtIssue]],
    [labels.issued, date(invoice.issuedAt)],
  ];
  const servicePeriod = formatServicePeriod(
    snapshot.servicePeriod,
    labels.locale,
    snapshot.timeZone,
  );
  if (servicePeriod != null) metaRows.push([labels.servicePeriod, servicePeriod]);
  const period = formatPeriod(invoice.periodStart, labels.locale);
  if (period != null) metaRows.push([labels.period, period]);
  if (isCreditNote) {
    metaRows.push([labels.creditsInvoice, creditedInvoice?.invoiceNumber ?? '—']);
    if (invoice.creditReason != null) metaRows.push([labels.reason, invoice.creditReason]);
  } else {
    metaRows.push([labels.due, date(invoice.dueAt)]);
  }
  const metaFonts = textFonts(metaRows.map(([, v]) => v).join('\n'));

  const drawRecipient = (x: number, y: number, width: number): number => {
    if (small) return y;
    doc.fontSize(9).font(fonts.bold).fillColor(COLOR_MUTED).text(labels.billedTo, x, y);
    doc
      .fontSize(11)
      .font(recipientFonts.regular)
      .fillColor(COLOR_TEXT)
      .text(billedToName, x, y + 12, { width });
    let detailY = y + 12 + Math.max(15, doc.heightOfString(billedToName, { width }));
    for (const detailLine of billedToDetails) {
      doc.fontSize(10).fillColor(COLOR_MUTED).text(detailLine, x, detailY, { width });
      detailY += Math.max(14, doc.heightOfString(detailLine, { width }));
    }
    return detailY;
  };
  const drawSeller = (x: number, y: number, width: number): number => {
    if (!showSeller) return y;
    doc.fontSize(9).font(fonts.bold).fillColor(COLOR_MUTED).text(labels.from, x, y);
    doc
      .fontSize(11)
      .font(sellerFonts.regular)
      .fillColor(COLOR_TEXT)
      .text(seller.name, x, y + 12, { width });
    let sellerY = y + 12 + Math.max(15, doc.heightOfString(seller.name, { width }));
    doc.fontSize(10).fillColor(COLOR_MUTED);
    for (const sellerLine of sellerLines) {
      doc.text(sellerLine, x, sellerY, { width });
      sellerY += Math.max(14, doc.heightOfString(sellerLine, { width }));
    }
    return sellerY;
  };
  const drawMeta = (x: number, y: number, width: number, labelWidth: number): number => {
    let rowY = y;
    if (style === 'modern') {
      // Two columns of label above value.
      const cellWidth = width / 2 - 10;
      for (let i = 0; i < metaRows.length; i += 2) {
        let rowHeight = 0;
        for (let k = 0; k < 2; k++) {
          const row = metaRows[i + k];
          if (row == null) continue;
          const cellX = x + k * (width / 2);
          doc.fontSize(8).font(fonts.regular).fillColor(COLOR_MUTED).text(row[0], cellX, rowY, {
            width: cellWidth,
          });
          doc
            .fontSize(10)
            .font(metaFonts.bold)
            .fillColor(COLOR_TEXT)
            .text(row[1], cellX, rowY + 11, { width: cellWidth });
          rowHeight = Math.max(
            rowHeight,
            11 + doc.heightOfString(row[1], { width: cellWidth }) + 6,
          );
        }
        rowY += rowHeight;
      }
      return rowY;
    }
    for (const [label, value] of metaRows) {
      doc.fontSize(10).font(fonts.regular).fillColor(COLOR_MUTED).text(label, x, rowY, {
        width: labelWidth,
      });
      doc
        .fontSize(10)
        .font(metaFonts.bold)
        .fillColor(COLOR_TEXT)
        .text(value, x + labelWidth, rowY, { width: width - labelWidth });
      rowY += Math.max(16, doc.heightOfString(value, { width: width - labelWidth }) + 4);
    }
    return rowY;
  };

  let y: number;
  if (din == null) {
    y = Math.max(headerBottom, pageTop + 50) + 20;
    drawRule(y, MARGIN, style === 'modern' ? COLOR_RULE_LIGHT : COLOR_LINE);
    y += 20;
    const rightX = MARGIN + CONTENT_WIDTH / 2;
    const detailY = drawRecipient(MARGIN, y, CONTENT_WIDTH / 2 - 10);
    const sellerY = drawSeller(rightX, y, CONTENT_WIDTH / 2);
    y = Math.max(y + 50, detailY + 10, sellerY + 10);
    y = drawMeta(MARGIN, y, CONTENT_WIDTH, 120);
    y += 14;
  } else {
    // DIN 5008: the sender line and the address window at the preset place,
    // the seller and meta rows in the information block on the right.
    const windowX = mmToPt(din.addressLeftMm);
    const windowTop = mmToPt(din.addressTopMm);
    const windowWidth = mmToPt(din.addressWidthMm);
    const windowBottom = windowTop + mmToPt(din.addressHeightMm);
    const senderLine = [seller.name, ...seller.addressLines].join(' · ');
    doc
      .fontSize(7)
      .font(sellerFonts.regular)
      .fillColor(COLOR_MUTED)
      .text(senderLine, windowX, windowTop + mmToPt(din.senderLineOffsetMm), {
        width: windowWidth,
        lineBreak: false,
        ellipsis: true,
      });
    const recipientTop = windowTop + mmToPt(din.addressZoneOffsetMm);
    if (!small) {
      doc.fontSize(10).font(recipientFonts.regular).fillColor(COLOR_TEXT);
      let lineY = recipientTop;
      for (const text of [billedToName, ...billedToDetails]) {
        lineY += doc.heightOfString(text, { width: windowWidth });
        if (lineY > windowBottom) {
          throw new InvoiceLayoutDoesNotFitError('The recipient does not fit the address window');
        }
      }
      lineY = recipientTop;
      for (const text of [billedToName, ...billedToDetails]) {
        doc.text(text, windowX, lineY, { width: windowWidth });
        lineY += doc.heightOfString(text, { width: windowWidth });
      }
    }
    const infoX = mmToPt(din.infoLeftMm);
    const infoWidth = mmToPt(din.infoWidthMm);
    let infoY = mmToPt(din.infoTopMm);
    if (showSeller) {
      doc.fontSize(9).font(sellerFonts.bold).fillColor(COLOR_TEXT);
      if (doc.heightOfString(seller.name, { width: infoWidth }) > 40) {
        throw new InvoiceLayoutDoesNotFitError(
          'The seller name does not fit the information block',
        );
      }
      doc.text(seller.name, infoX, infoY, { width: infoWidth });
      infoY += doc.heightOfString(seller.name, { width: infoWidth }) + 2;
      doc.fontSize(8).font(sellerFonts.regular).fillColor(COLOR_MUTED);
      for (const sellerLine of sellerLines) {
        doc.text(sellerLine, infoX, infoY, { width: infoWidth });
        infoY += doc.heightOfString(sellerLine, { width: infoWidth }) + 1;
      }
      infoY += 6;
    }
    const infoRows: Array<[string, string]> = [
      [labels.documentNumber, invoice.invoiceNumber],
      ...metaRows,
    ];
    const infoFonts = textFonts(infoRows.map(([, v]) => v).join('\n'));
    for (const [label, value] of infoRows) {
      doc.fontSize(8).font(fonts.regular).fillColor(COLOR_MUTED).text(label, infoX, infoY, {
        width: 70,
      });
      doc
        .fontSize(8)
        .font(infoFonts.bold)
        .fillColor(COLOR_TEXT)
        .text(value, infoX + 70, infoY, { width: infoWidth - 70 });
      infoY += Math.max(11, doc.heightOfString(value, { width: infoWidth - 70 }) + 2);
    }
    if (document.printFoldMarks) {
      // Fold marks and the longer hole mark on the left edge.
      for (const mark of [...din.foldMarksMm, din.holeMarkMm]) {
        const markY = mmToPt(mark);
        doc
          .moveTo(mmToPt(3), markY)
          .lineTo(mmToPt(mark === din.holeMarkMm ? 10 : 7), markY)
          .stroke(COLOR_LINE);
      }
    }
    // The body starts below the address field and the information block, title first.
    y = Math.max(windowBottom, infoY) + 20;
    doc
      .fontSize(20)
      .font(textFonts(titleText).bold)
      .fillColor(titleColor)
      .text(titleText, MARGIN, y, { width: CONTENT_WIDTH });
    y += doc.heightOfString(titleText, { width: CONTENT_WIDTH }) + 14;
  }

  // Body blocks in document order; the invoice rules profile decides at save and issue what must show.
  const blocks = document.blocks.filter((block) => block.visible);
  const taxSummaryShown = blocks.some((block) => block.type === 'taxSummary');

  const drawRichText = (text: RichText): void => {
    if (isRichTextEmpty(text)) return;
    const runs = text.flatMap((block) =>
      block.type === 'paragraph' ? block.children : block.items.flatMap((i) => i.children),
    );
    const blockFonts = textFonts(runs.map(fill).join('\n'));
    const writeRuns = (prefix: string, children: RichTextRun[]): void => {
      y = ensure(y, 16);
      const indent = prefix === '' ? 0 : 14;
      const runs = children.filter((run) => run.text !== '');
      if (runs.length === 0) {
        y += 14;
        return;
      }
      if (prefix !== '') {
        doc
          .font(blockFonts.regular)
          .fillColor(COLOR_TEXT)
          .text(prefix, MARGIN, y, { width: indent });
      }
      doc.x = MARGIN + indent;
      doc.y = y;
      runs.forEach((run, i) => {
        const font =
          run.bold === true && run.italic === true
            ? blockFonts.boldItalic
            : run.bold === true
              ? blockFonts.bold
              : run.italic === true
                ? blockFonts.italic
                : blockFonts.regular;
        doc
          .font(font)
          .fontSize(10)
          .fillColor(COLOR_TEXT)
          // pdfkit keeps the first call's width for the continued runs.
          .text(
            fill(run),
            i === 0 ? MARGIN + indent : undefined,
            i === 0 ? y : undefined,
            i === 0
              ? { width: CONTENT_WIDTH - indent, continued: runs.length > 1 }
              : { continued: i < runs.length - 1 },
          );
      });
      y = Math.max(y + 14, doc.y + 2);
    };
    for (const block of text) {
      if (block.type === 'paragraph') writeRuns('', block.children);
      else
        block.items.forEach((item, i) => {
          writeRuns(block.type === 'bulletList' ? '•' : `${String(i + 1)}.`, item.children);
        });
      y += 4;
    }
    y += 6;
  };

  const table = prepareLineTable({
    doc,
    textFonts,
    document,
    language,
    labels,
    money,
    cellText: invoiceCellText(input, labels),
    lineItems,
    isFleetInvoice,
  });
  const itemColumns = layoutInvoiceColumns(
    document.columns,
    table.measures,
    CONTENT_WIDTH,
    invoiceTableLayout(snapshot.tableLayout),
  );

  const rowHeight = (cols: Column[], row: InvoiceTableRow): number => {
    let height = 0;
    cols.forEach((col, i) => {
      const style = row.styles[i];
      if (style != null) doc.font(style.font).fontSize(style.size);
      height = Math.max(height, doc.heightOfString(row.values[i] ?? '', { width: col.width }));
    });
    return Math.max(16, height + 4);
  };
  const drawRow = (cols: Column[], row: InvoiceTableRow, rowY: number): number => {
    cols.forEach((col, i) => {
      const style = row.styles[i];
      if (style != null) doc.font(style.font).fontSize(style.size);
      doc.text(row.values[i] ?? '', MARGIN + col.x, rowY, {
        width: col.width,
        align: col.align,
        underline: style?.underline === true,
      });
    });
    return rowHeight(cols, row);
  };
  const drawTableHeader = (): void => {
    doc.fillColor(style === 'modern' ? accent : COLOR_MUTED);
    y += drawRow(itemColumns, table.header, y);
    drawRule(y - 4, MARGIN, style === 'modern' ? accent : COLOR_LINE);
  };

  const drawItem = (item: LineItem, index: number): void => {
    y = ensure(y, 30);
    if (y === pageTop && index > 0) drawTableHeader();
    const line = table.lines.get(item);
    if (line == null) return;
    const height = rowHeight(itemColumns, line.row);
    if (style === 'classic' && index % 2 === 1) {
      // The band spans the row's text plus half the row gap above and below.
      doc.rect(MARGIN - 4, y - 2, CONTENT_WIDTH + 8, height).fill(INVOICE_ROW_BAND_COLOR);
    }
    doc.fillColor(COLOR_TEXT);
    y += drawRow(itemColumns, line.row, y);
    if (line.discount != null) {
      y = ensure(y, 16);
      doc.fillColor(COLOR_MUTED);
      y += drawRow(itemColumns, line.discount, y);
    }
    if (style === 'modern') drawRule(y - 2, MARGIN, COLOR_RULE_LIGHT);
  };

  const drawSessionTable = (): void => {
    drawTableHeader();
    if (table.groups != null) {
      // A fleet invoice lists each driver's sessions under the driver, with a
      // net subtotal per driver; the tax summary below covers the whole invoice.
      for (const { group, name, subtotal } of table.groups) {
        y = ensure(y, 50);
        if (y === pageTop) drawTableHeader();
        doc
          .font(textFonts(name).bold)
          .fontSize(10)
          .fillColor(COLOR_TEXT)
          .text(name, MARGIN, y, { width: CONTENT_WIDTH });
        y += 16;
        group.items.forEach((item, i) => {
          drawItem(item, i);
        });
        y = ensure(y, 20);
        drawRule(y - 2, MARGIN + CONTENT_WIDTH / 2);
        doc.fillColor(COLOR_TEXT);
        y += drawRow(itemColumns, subtotal, y);
        y += 6;
      }
    } else {
      lineItems.forEach((item, i) => {
        drawItem(item, i);
      });
    }
    y += 10;
  };

  // The exemption note prints on every invoice with a 0 % line, also when the tax summary is
  // hidden; a reverse charge invoice prints the reverse charge note instead.
  const drawZeroRateNote = (): void => {
    const zeroRate = taxBreakdown.some((line) => line.taxRate === 0);
    const note = reverseCharge ? labels.reverseChargeNote : zeroRate ? texts.zeroRateNote : '';
    if (note.trim() === '') return;
    const noteFonts = textFonts(note);
    y = ensure(y, 20);
    doc
      .fontSize(8)
      .font(reverseCharge ? noteFonts.bold : noteFonts.regular)
      .fillColor(reverseCharge ? COLOR_TEXT : COLOR_MUTED)
      .text(note, MARGIN, y + 2, { width: CONTENT_WIDTH });
    y += 4 + doc.heightOfString(note, { width: CONTENT_WIDTH });
  };

  const drawTaxSummary = (): void => {
    const summaryColumns: Column[] = [
      { x: 0, width: 120, align: 'left' },
      { x: 125, width: 120, align: 'right' },
      { x: 250, width: 120, align: 'right' },
      { x: 375, width: CONTENT_WIDTH - 375, align: 'right' },
    ];
    y = ensure(y, 30 + taxBreakdown.length * 16);
    doc
      .fontSize(9)
      .font(fonts.bold)
      .fillColor(style === 'modern' ? accent : COLOR_MUTED)
      .text(labels.taxSummary, MARGIN, y);
    y += 16;
    doc.fillColor(COLOR_MUTED);
    y += drawRow(
      summaryColumns,
      uniformTableRow(
        [labels.taxRate, labels.netAmount, labels.tax, labels.grossAmount],
        fonts.bold,
        9,
      ),
      y,
    );
    drawRule(y - 4);
    doc.font(fonts.regular).fontSize(10).fillColor(COLOR_TEXT);
    for (const line of taxBreakdown) {
      const values = [
        rate(line.taxRate),
        money(line.netCents),
        money(line.taxCents),
        money(line.grossCents),
      ];
      y += drawRow(
        summaryColumns,
        uniformTableRow(values, textFonts(values.join('\n')).regular, 10),
        y,
      );
    }
    drawZeroRateNote();
    y += 10;
  };

  const drawTotals = (): void => {
    const discountTotal = lineItems.reduce((sum, item) => sum + item.discountCents, 0);
    const listSubtotal = lineItems.reduce(
      (sum, item) =>
        sum +
        (item.discountKind != null ? (item.listNetCents ?? item.totalCents) : item.totalCents),
      0,
    );
    const totalRows: Array<[string, string, boolean]> = [];
    if (discountTotal !== 0) {
      totalRows.push([labels.listSubtotal, money(listSubtotal), false]);
      totalRows.push([labels.discountsTotal, money(-discountTotal), false]);
    }
    totalRows.push(
      [labels.subtotal, money(invoice.subtotalCents), false],
      [labels.totalTax, money(invoice.taxCents), false],
      [labels.total, money(invoice.totalCents), true],
    );
    // Totals block (divider + rows) must not split across pages.
    y = ensure(y, 10 + (totalRows.length - 1) * 16 + 20 + 20);
    drawRule(y, MARGIN + CONTENT_WIDTH / 2);
    y += 10;
    const totalsX = MARGIN + CONTENT_WIDTH / 2;
    const amountWidth = CONTENT_WIDTH - 400;
    const amountX = 400;
    const totalsLabelWidth = CONTENT_WIDTH / 2 - amountWidth;
    for (const [label, value, bold] of totalRows) {
      const valueFonts = textFonts(value);
      doc
        .fontSize(bold ? 12 : 10)
        .font(bold ? fonts.bold : fonts.regular)
        .fillColor(bold ? (style === 'modern' ? accent : COLOR_TEXT) : COLOR_MUTED)
        .text(label, totalsX, y, { width: totalsLabelWidth });
      doc
        .fontSize(bold ? 12 : 10)
        .font(bold ? valueFonts.bold : valueFonts.regular)
        .fillColor(COLOR_TEXT)
        .text(value, MARGIN + amountX, y, { width: amountWidth, align: 'right' });
      y += bold ? 20 : 16;
    }
    doc
      .fontSize(8)
      .font(fonts.regular)
      .fillColor(COLOR_MUTED)
      .text(labels.amountsNote, MARGIN, y + 4, { width: CONTENT_WIDTH });
    y += 16;
  };

  const drawCreditNoteReference = (): void => {
    if (isCreditNote && creditedInvoice?.paidAt != null) {
      y = ensure(y, 24);
      doc
        .fontSize(8)
        .font(fonts.regular)
        .fillColor(COLOR_MUTED)
        .text(labels.creditNotePaidNote, MARGIN, y, { width: CONTENT_WIDTH });
      y += Math.max(12, doc.heightOfString(labels.creditNotePaidNote, { width: CONTENT_WIDTH }));
    }
  };

  // The payment block reads the status at issue: an issued PDF never changes.
  const paymentInvoice = {
    ...invoice,
    status: snapshot.statusAtIssue,
  };
  const paymentBlock = invoicePaymentBlock({
    invoice: paymentInvoice,
    labels,
    payment: snapshot.payment,
    sellerName: seller.name,
    formatDate: (value) => date(value),
    formatAmount: money,
  });
  const fallbackQr =
    paymentBlock?.qrPayload == null && !isCreditNote && snapshot.statusAtIssue === 'issued'
      ? paymentQrFallbackPayload(snapshot.payment.qrFallback, invoice)
      : null;
  const qrPayload = paymentBlock?.qrPayload ?? fallbackQr;
  const qrHint =
    paymentBlock?.qrPayload != null ? labels.paymentQrHint : labels.paymentQrFallbackHint;
  const order = blocks.map((b) => b.type);
  const qrIndex = order.indexOf('paymentQr');
  const qrBesideDetails =
    paymentBlock != null && qrIndex > 0 && order[qrIndex - 1] === 'paymentDetails';

  const drawPaymentDetails = (block: InvoicePaymentBlock, withQr: boolean): void => {
    const blockFonts = textFonts([block.text, ...block.rows.map(([, value]) => value)].join('\n'));
    const qr = withQr ? qrPayload : null;
    const textWidth = qr != null ? CONTENT_WIDTH - QR_SIZE - QR_GAP : CONTENT_WIDTH;
    const labelWidth = 110;
    doc.fontSize(10).font(blockFonts.regular);
    const textHeight = doc.heightOfString(block.text, { width: textWidth });
    const rowsHeight = block.rows.reduce(
      (sum, [, value]) =>
        sum + Math.max(14, doc.heightOfString(value, { width: textWidth - labelWidth }) + 2),
      0,
    );
    const qrHeight = qr != null ? QR_SIZE + 24 : 0;
    const needed = 16 + Math.max(textHeight + 6 + rowsHeight, qrHeight);
    y = ensure(y + 14, needed);
    const top = y;
    drawRule(y - 6);
    doc
      .fontSize(9)
      .font(blockFonts.bold)
      .fillColor(style === 'modern' ? accent : COLOR_MUTED)
      .text(labels.paymentInformation, MARGIN, y, { width: textWidth });
    y += 16;
    doc
      .fontSize(10)
      .font(blockFonts.regular)
      .fillColor(COLOR_TEXT)
      .text(block.text, MARGIN, y, { width: textWidth });
    y += textHeight + 6;
    for (const [label, value] of block.rows) {
      doc
        .fontSize(10)
        .font(blockFonts.regular)
        .fillColor(COLOR_MUTED)
        .text(label, MARGIN, y, { width: labelWidth });
      doc
        .font(blockFonts.bold)
        .fillColor(COLOR_TEXT)
        .text(value, MARGIN + labelWidth, y, { width: textWidth - labelWidth });
      y += Math.max(14, doc.heightOfString(value, { width: textWidth - labelWidth }) + 2);
    }
    if (qr != null) {
      const qrX = MARGIN + CONTENT_WIDTH - QR_SIZE;
      drawQrCode(doc, qr, qrX, top);
      doc
        .fontSize(7)
        .font(fonts.regular)
        .fillColor(COLOR_MUTED)
        .text(qrHint, qrX, top + QR_SIZE + 4, { width: QR_SIZE, align: 'center' });
      y = Math.max(y, top + QR_SIZE + 24);
    }
  };

  const drawStandaloneQr = (): void => {
    if (qrPayload == null) return;
    y = ensure(y + 10, QR_SIZE + 24);
    drawQrCode(doc, qrPayload, MARGIN, y);
    doc
      .fontSize(7)
      .font(fonts.regular)
      .fillColor(COLOR_MUTED)
      .text(qrHint, MARGIN, y + QR_SIZE + 4, { width: QR_SIZE, align: 'center' });
    y += QR_SIZE + 24;
  };

  for (const block of blocks) {
    switch (block.type) {
      case 'introText':
        drawRichText(texts.intro);
        break;
      case 'sessionTable':
        drawSessionTable();
        if (!taxSummaryShown) {
          drawZeroRateNote();
          y += 10;
        }
        break;
      case 'taxSummary':
        drawTaxSummary();
        break;
      case 'totals':
        drawTotals();
        break;
      case 'creditNoteReference':
        drawCreditNoteReference();
        break;
      case 'paymentDetails':
        if (paymentBlock != null) drawPaymentDetails(paymentBlock, qrBesideDetails);
        break;
      case 'paymentQr':
        if (!qrBesideDetails) drawStandaloneQr();
        break;
      case 'closingText':
        y += 10;
        drawRichText(texts.closing);
        break;
    }
  }

  drawPdfFooter(doc, footer, MARGIN, CONTENT_WIDTH);
  drawPageNumbers(doc, labels, fonts.regular, document.pageNumber.position);
  if (pdfA != null) {
    // AFRelationship /Alternative: the XML is the invoice the PDF shows (Factur-X, ZUGFeRD 2.x).
    const attachment: PDFKit.Mixins.PDFAttachmentOptions & { relationship: string } = {
      name: pdfA.fileName,
      type: 'text/xml',
      relationship: 'Alternative',
      description: 'Factur-X/ZUGFeRD invoice',
      creationDate: pdfA.createdAt,
      modifiedDate: pdfA.createdAt,
    };
    doc.file(pdfA.xml, attachment);
    doc.appendXML(facturXXmp(pdfA));
  }
  doc.end();
  return built;
}

/** Top of a page number in the top margin. */
const PAGE_NUMBER_TOP_Y = 22;
/** Space from the page bottom to a page number in the bottom margin, below the footer. */
const PAGE_NUMBER_BOTTOM_OFFSET = 18;

/**
 * "Page n of m" on every page, in the top or bottom margin, left or right
 * aligned. A bottom page number sits below the footer.
 */
function drawPageNumbers(
  doc: PDFKit.PDFDocument,
  labels: InvoiceLabels,
  font: string,
  position: InvoicePageNumberPosition,
): void {
  const range = doc.bufferedPageRange();
  const bottom = position === 'bottomLeft' || position === 'bottomRight';
  const align = position === 'topLeft' || position === 'bottomLeft' ? 'left' : 'right';
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const text = labels.pageNumber
      .replace('{page}', String(i - range.start + 1))
      .replace('{pages}', String(range.count));
    const { margins } = doc.page;
    const bottomMargin = margins.bottom;
    // Text below the bottom margin would make pdfkit open a new page.
    if (bottom) margins.bottom = 0;
    doc
      .font(font)
      .fontSize(7)
      .fillColor(COLOR_MUTED)
      .text(
        text,
        MARGIN,
        bottom ? doc.page.height - PAGE_NUMBER_BOTTOM_OFFSET : PAGE_NUMBER_TOP_Y,
        {
          width: CONTENT_WIDTH,
          align,
          lineBreak: false,
        },
      );
    margins.bottom = bottomMargin;
  }
}
