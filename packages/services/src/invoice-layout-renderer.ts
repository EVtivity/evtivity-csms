// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { compileAllowedTemplate, createLogger } from '@evtivity/lib';
import { applyInvoiceLabels } from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceBlock,
  InvoiceTemplateDocument,
  SessionTableColumn,
} from '@evtivity/lib/invoice-template-document';
import {
  formatInvoiceAmount,
  formatInvoiceNumber,
  formatInvoiceNumberUpTo,
} from '@evtivity/lib/invoice-number-format';
import { isRichTextEmpty } from '@evtivity/lib/invoice-rich-text';
import type { RichText, RichTextRun } from '@evtivity/lib/invoice-rich-text';
import { DIN5008_PRESETS, mmToPt } from '@evtivity/lib/invoice-din5008';
import { paymentQrFallbackPayload, sellerTaxIdLine, vatPercentFromFraction } from '@evtivity/lib';
import type { InvoiceDetail } from './invoice.service.js';
import { INVOICE_LABELS, describeLineItem } from './invoice-labels.js';
import type { InvoiceLabels } from './invoice-labels.js';
import { invoicePaymentBlock } from './invoice-payment-block.js';
import type { InvoicePaymentBlock } from './invoice-payment-block.js';
import { LATIN_FONTS, registerPdfFonts, registerPdfTextFonts } from './cjk-fonts.js';
import type { PdfFonts } from './cjk-fonts.js';
import { registerNotoSansFonts } from './noto-sans-fonts.js';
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
/** Lowest y of the page content with the default bottom margin. */
const PAGE_BOTTOM = 760;
const COLUMN_GAP = 5;
const MIN_DESCRIPTION_WIDTH = 90;

const COLOR_TEXT = '#0f172a';
const COLOR_MUTED = '#64748b';
const COLOR_LINE = '#cbd5e1';
const COLOR_RULE_LIGHT = '#e2e8f0';

/** Line item rows alternate a light band, starting with the second row (classic style). */
export const INVOICE_ROW_BAND_COLOR = '#f5f7fa';

type LineItem = InvoiceDetail['lineItems'][number];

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
  const zip = stringField(record, 'zip');
  const city = stringField(record, 'city');
  const state = stringField(record, 'state');
  const country = stringField(record, 'country');
  const join = (parts: (string | null)[], separator = ' '): string =>
    parts.filter((part): part is string => part != null).join(separator);
  const style = cityLineStyle(country);
  const lines =
    style === 'northAmerica'
      ? [join([city, join([state, zip]) || null], ', ')]
      : style === 'australia'
        ? [join([city, state, zip])]
        : [join([zip, city]), state ?? ''];
  return [stringField(record, 'street'), ...lines, country].filter(
    (line): line is string => line != null && line !== '',
  );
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
 * The lines printed under the seller's name: the address, the VAT ID and the
 * tax number on lines of their own, the registration number, the invoice
 * email and phone. A company tax label wins over the template label
 * (`sellerTaxIdLine`). Fields that are not set are left out; `withTaxIds` false
 * leaves out the VAT ID and tax number (§ 33 UStDV small invoice).
 */
export function sellerDetailLines(
  seller: InvoiceSeller,
  labels: InvoiceLabels,
  withTaxIds = true,
): string[] {
  const lines = [...seller.addressLines];
  if (withTaxIds && seller.vatId != null) {
    lines.push(sellerTaxIdLine(seller.vatId, seller.vatIdLabel, labels.sellerVatId));
  }
  if (withTaxIds && seller.taxNumber != null) {
    lines.push(sellerTaxIdLine(seller.taxNumber, seller.taxNumberLabel, labels.sellerTaxNumber));
  }
  if (seller.registrationNumber != null) {
    lines.push(labels.registrationNumber.replace('{id}', seller.registrationNumber));
  }
  if (seller.email != null) lines.push(seller.email);
  if (seller.phone != null) lines.push(seller.phone);
  return lines;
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

/** A driver's lines on a fleet invoice. */
export interface DriverLineGroup {
  driverId: string | null;
  driverName: string;
  /** The sessions of the fleet's RFID cards no member held. */
  fleetCards: boolean;
  items: LineItem[];
  /** Sum of the lines' net amounts. */
  netCents: number;
}

/**
 * The lines of a fleet invoice grouped by the driver in their metadata, in
 * the order the invoice lists them (the invoice is issued grouped by driver).
 */
export function groupLinesByDriver(lineItems: LineItem[]): DriverLineGroup[] {
  const groups: DriverLineGroup[] = [];
  const byKey = new Map<string, DriverLineGroup>();
  for (const item of lineItems) {
    const meta =
      item.metadata != null && typeof item.metadata === 'object'
        ? (item.metadata as Record<string, unknown>)
        : {};
    const driverId = typeof meta['driverId'] === 'string' ? meta['driverId'] : null;
    const driverName = typeof meta['driverName'] === 'string' ? meta['driverName'] : '';
    const fleetCards = driverId == null && meta['fleetCard'] === true;
    const key = driverId ?? (fleetCards ? 'fleet-cards' : '');
    let group = byKey.get(key);
    if (group == null) {
      group = { driverId, driverName, fleetCards, items: [], netCents: 0 };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
    group.netCents += item.totalCents;
  }
  return groups;
}

function formatDate(value: Date | string | null, locale: string): string {
  if (value == null) return '—';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function formatTime(value: string | null, locale: string): string {
  if (value == null) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
}

/** The service period, one date when it starts and ends on the same day. */
export function formatServicePeriod(
  period: { start: string; end: string } | null,
  locale: string,
): string | null {
  if (period == null) return null;
  const start = formatDate(period.start, locale);
  const end = formatDate(period.end, locale);
  return start === end ? start : `${start} – ${end}`;
}

/** A table column: x offset from the margin, width, and alignment. */
interface Column {
  x: number;
  width: number;
  align: 'left' | 'right';
}

/** Width of each column type; the description takes the rest. */
const COLUMN_WIDTHS: Record<Exclude<SessionTableColumn, 'description'>, number> = {
  date: 55,
  startTime: 38,
  endTime: 38,
  duration: 45,
  site: 70,
  station: 70,
  unit: 45,
  evse: 30,
  connector: 35,
  token: 55,
  driver: 70,
  energyKwh: 45,
  pricePerKwh: 55,
  quantity: 35,
  unitPrice: 80,
  energyFee: 55,
  timeFee: 55,
  sessionFee: 55,
  idleFee: 55,
  net: CONTENT_WIDTH - 400,
  taxRate: 60,
  tax: 55,
  gross: 60,
  transactionId: 60,
  tariff: 60,
};

const RIGHT_ALIGNED = new Set<SessionTableColumn>([
  'duration',
  'evse',
  'connector',
  'energyKwh',
  'pricePerKwh',
  'quantity',
  'unitPrice',
  'energyFee',
  'timeFee',
  'sessionFee',
  'idleFee',
  'net',
  'taxRate',
  'tax',
  'gross',
]);

/**
 * Column positions of the line table: fixed widths per column type with a
 * gap between them, the description taking the rest. When the fixed columns
 * leave the description less than its minimum they shrink in proportion.
 */
export function layoutColumns(columns: readonly SessionTableColumn[]): Column[] {
  const fixed = columns.filter((c) => c !== 'description');
  const gaps = COLUMN_GAP * (columns.length - 1);
  let fixedTotal = fixed.reduce((sum, c) => sum + COLUMN_WIDTHS[c], 0);
  const hasDescription = columns.includes('description');
  const room = CONTENT_WIDTH - gaps - (hasDescription ? MIN_DESCRIPTION_WIDTH : 0);
  const scale = fixedTotal > room ? room / fixedTotal : 1;
  fixedTotal *= scale;
  const descriptionWidth = hasDescription ? CONTENT_WIDTH - gaps - fixedTotal : 0;
  let x = 0;
  return columns.map((column) => {
    const width = column === 'description' ? descriptionWidth : COLUMN_WIDTHS[column] * scale;
    const laid: Column = { x, width, align: RIGHT_ALIGNED.has(column) ? 'right' : 'left' };
    x += width + COLUMN_GAP;
    return laid;
  });
}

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

/** The session details copied onto a line at issue (never read live). */
interface SessionDetails {
  siteName?: string | null;
  stationName?: string | null;
  unitName?: string | null;
  evseId?: number | null;
  connectorId?: number | null;
  tokenLabel?: string | null;
  driverName?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  durationSeconds?: number | null;
  energyWh?: number | null;
  pricePerKwh?: string | null;
  transactionId?: string | null;
  tariffName?: string | null;
  components?: Partial<Record<'energy' | 'time' | 'sessionFee' | 'idleFee', number>>;
}

function lineSession(item: LineItem): SessionDetails {
  const meta =
    item.metadata != null && typeof item.metadata === 'object'
      ? (item.metadata as Record<string, unknown>)
      : {};
  const session = meta['session'];
  return session != null && typeof session === 'object' ? session : {};
}

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${String(hours)}h ${String(minutes % 60)}m` : `${String(minutes)}m`;
}

/** Whether § 33 UStDV applies: the profile is on, an EUR invoice of at most 250 EUR gross. */
export function smallInvoiceApplies(
  document: InvoiceTemplateDocument,
  invoice: { kind: string; currency: string; totalCents: number },
): boolean {
  return (
    document.smallInvoiceProfile &&
    invoice.kind === 'invoice' &&
    invoice.currency.toUpperCase() === 'EUR' &&
    invoice.totalCents >= 0 &&
    invoice.totalCents <= 25_000
  );
}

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
  const date = (value: Date | string | null): string => formatDate(value, labels.locale);
  const small = smallInvoiceApplies(document, invoice);
  const seller = sellerFromSnapshot(snapshot.seller);
  const din =
    document.addressPreset === 'standard' ? null : DIN5008_PRESETS[document.addressPreset];

  const doc = new PDFDocument({
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: MARGIN },
    size: 'A4',
    layout: 'portrait',
    bufferPages: true,
    info: { Title: invoice.invoiceNumber, Producer: 'EVtivity', Creator: 'EVtivity' },
  });
  const baseFonts: PdfFonts =
    document.font === 'notoSans'
      ? registerNotoSansFonts(doc, language)
      : registerPdfFonts(doc, language);
  const fonts = baseFonts;
  const textFonts = (text: string): PdfFonts => registerPdfTextFonts(doc, fonts, text);

  const footerText = isRichTextEmpty(texts.footer)
    ? snapshot.branding.footer
    : richTextPlain(texts.footer);
  const footer = layoutPdfFooter(doc, footerText, CONTENT_WIDTH);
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
    serviceDate: formatServicePeriod(snapshot.servicePeriod, labels.locale) ?? '',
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
  try {
    doc.image(logo, logoX, pageTop, { fit: [LOGO_MAX_WIDTH, LOGO_MAX_HEIGHT] });
  } catch (err) {
    logger.warn({ err }, 'pdfkit rejected the PDF logo, using the default logo');
    doc.image(defaultPdfLogoPng(), logoX, pageTop, { fit: [LOGO_MAX_WIDTH, LOGO_MAX_HEIGHT] });
  }
  const headerBottom = pageTop + LOGO_MAX_HEIGHT;
  const titleAlign = style === 'modern' && document.logoPosition === 'right' ? 'left' : 'right';
  doc
    .fontSize(20)
    .font(fonts.bold)
    .fillColor(style === 'modern' ? accent : COLOR_TEXT)
    .text(isCreditNote ? labels.creditNoteTitle : labels.title, MARGIN, pageTop, {
      width: CONTENT_WIDTH,
      align: titleAlign,
    });
  doc
    .fontSize(11)
    .font(fonts.regular)
    .fillColor(COLOR_MUTED)
    .text(invoice.invoiceNumber, MARGIN, pageTop + 26, { width: CONTENT_WIDTH, align: titleAlign });

  // Bill-to block (the snapshot's recipient) and the seller block.
  const billTo = readBillTo(snapshot.billTo);
  const billedToName = billTo?.name ?? '—';
  const billedToDetails = billTo != null ? [...billTo.lines] : [];
  if (billTo?.taxId != null) billedToDetails.push(labels.taxId.replace('{id}', billTo.taxId));
  if (isMemberInvoice && fleet != null) {
    billedToDetails.push(labels.viaFleet.replace('{fleet}', fleet.name));
  }
  const showSeller = !document.letterheadCarriesSellerDetails;
  const sellerLines = sellerDetailLines(seller, labels, !small);
  const sellerFonts = textFonts([seller.name, ...sellerLines].join('\n'));
  const recipientFonts = textFonts([billedToName, ...billedToDetails].join('\n'));

  const metaRows: Array<[string, string]> = [
    [labels.status, labels.statuses[snapshot.statusAtIssue]],
    [labels.issued, date(invoice.issuedAt)],
  ];
  const servicePeriod = formatServicePeriod(snapshot.servicePeriod, labels.locale);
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
    let infoY = Math.max(mmToPt(din.infoTopMm), headerBottom + 6);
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
    for (const [label, value] of metaRows) {
      doc.fontSize(8).font(fonts.regular).fillColor(COLOR_MUTED).text(label, infoX, infoY, {
        width: 70,
      });
      doc
        .fontSize(8)
        .font(metaFonts.bold)
        .fillColor(COLOR_TEXT)
        .text(value, infoX + 70, infoY, { width: infoWidth - 70 });
      infoY += Math.max(11, doc.heightOfString(value, { width: infoWidth - 70 }) + 2);
    }
    // Fold and hole marks on the left edge.
    for (const mark of [...din.foldMarksMm, din.holeMarkMm]) {
      const markY = mmToPt(mark);
      doc
        .moveTo(mmToPt(3), markY)
        .lineTo(mmToPt(mark === din.holeMarkMm ? 10 : 7), markY)
        .stroke(COLOR_LINE);
    }
    y = Math.max(windowBottom, infoY) + 20;
  }

  // Body blocks in document order. A locked block is always drawn.
  const LOCKED: ReadonlySet<InvoiceBlock> = new Set([
    'sessionTable',
    'taxSummary',
    'totals',
    'paymentDetails',
    'creditNoteReference',
  ]);
  const blocks = document.blocks.filter((block) => block.visible || LOCKED.has(block.type));

  const drawRichText = (text: RichText): void => {
    if (isRichTextEmpty(text)) return;
    const runs = text.flatMap((block) =>
      block.type === 'paragraph' ? block.children : block.items.flatMap((i) => i.children),
    );
    const blockFonts = textFonts(runs.map(fill).join('\n'));
    const italic = blockFonts === LATIN_FONTS ? 'Helvetica-Oblique' : blockFonts.regular;
    const boldItalic = blockFonts === LATIN_FONTS ? 'Helvetica-BoldOblique' : blockFonts.bold;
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
            ? boldItalic
            : run.bold === true
              ? blockFonts.bold
              : run.italic === true
                ? italic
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

  const columns = document.columns;
  const itemColumns = layoutColumns(columns);
  const headerLabels = columns.map((c) => labels.columns[c]);
  const netIndex = columns.indexOf('net');

  const rowHeight = (cols: Column[], values: string[]): number => {
    let height = 0;
    cols.forEach((col, i) => {
      height = Math.max(height, doc.heightOfString(values[i] ?? '', { width: col.width }));
    });
    return Math.max(16, height + 4);
  };
  const drawRow = (cols: Column[], values: string[], rowY: number): number => {
    cols.forEach((col, i) => {
      doc.text(values[i] ?? '', MARGIN + col.x, rowY, { width: col.width, align: col.align });
    });
    return rowHeight(cols, values);
  };
  const drawTableHeader = (): void => {
    doc
      .fontSize(9)
      .font(fonts.bold)
      .fillColor(style === 'modern' ? accent : COLOR_MUTED);
    y += drawRow(itemColumns, headerLabels, y);
    drawRule(y - 4, MARGIN, style === 'modern' ? accent : COLOR_LINE);
  };

  const cellValue = (item: LineItem, column: SessionTableColumn): string => {
    const session = lineSession(item);
    const discounted = item.discountKind != null && item.listNetCents != null;
    const net = discounted ? (item.listNetCents ?? item.totalCents) : item.totalCents;
    switch (column) {
      case 'description':
        return describeLineItem(labels, item.description, item.metadata);
      case 'quantity': {
        const qty = Number(item.quantity);
        return Number.isNaN(qty)
          ? item.quantity
          : formatInvoiceNumberUpTo(qty, 3, language, format);
      }
      case 'unitPrice':
        return money(discounted ? net : item.unitPriceCents);
      case 'net':
        return money(net);
      case 'taxRate':
        return rate(item.taxRate);
      case 'tax':
        return money(item.taxCents);
      case 'gross':
        return money(item.totalCents + item.taxCents);
      case 'date':
        return session.startedAt != null ? date(session.startedAt) : '';
      case 'startTime':
        return formatTime(session.startedAt ?? null, labels.locale);
      case 'endTime':
        return formatTime(session.endedAt ?? null, labels.locale);
      case 'duration':
        return formatDuration(session.durationSeconds);
      case 'site':
        return session.siteName ?? '';
      case 'station':
        return session.stationName ?? '';
      case 'unit':
        return session.unitName ?? '';
      case 'evse':
        return session.evseId != null ? String(session.evseId) : '';
      case 'connector':
        return session.connectorId != null ? String(session.connectorId) : '';
      case 'token':
        return session.tokenLabel ?? '';
      case 'driver':
        return session.driverName ?? '';
      case 'energyKwh':
        return session.energyWh != null
          ? formatInvoiceNumber(session.energyWh / 1000, 2, language, format)
          : '';
      case 'pricePerKwh':
        return session.pricePerKwh != null
          ? formatInvoiceNumberUpTo(Number(session.pricePerKwh), 4, language, format)
          : '';
      case 'energyFee':
      case 'timeFee':
      case 'sessionFee':
      case 'idleFee': {
        const key = (
          {
            energyFee: 'energy',
            timeFee: 'time',
            sessionFee: 'sessionFee',
            idleFee: 'idleFee',
          } as const
        )[column];
        const value = session.components?.[key];
        return value != null ? money(value) : '';
      }
      case 'transactionId':
        return session.transactionId ?? '';
      case 'tariff':
        return session.tariffName ?? '';
    }
  };

  const drawItem = (item: LineItem, index: number): void => {
    y = ensure(y, 30);
    if (y === pageTop && index > 0) drawTableHeader();
    const values = columns.map((c) => cellValue(item, c));
    const rowFonts = textFonts(values.join('\n'));
    doc.font(rowFonts.regular).fontSize(10);
    const height = rowHeight(itemColumns, values);
    if (style === 'classic' && index % 2 === 1) {
      // The band spans the row's text plus half the row gap above and below.
      doc.rect(MARGIN - 4, y - 2, CONTENT_WIDTH + 8, height).fill(INVOICE_ROW_BAND_COLOR);
    }
    doc.fillColor(COLOR_TEXT);
    y += drawRow(itemColumns, values, y);
    if (item.discountKind != null && item.discountCents !== 0 && item.discountLabel != null) {
      y = ensure(y, 16);
      const discountValues = columns.map((c, i) =>
        c === 'description'
          ? labels.discountRow.replace('{label}', item.discountLabel ?? '')
          : i === netIndex
            ? money(-item.discountCents)
            : '',
      );
      doc
        .font(textFonts(discountValues.join('\n')).regular)
        .fontSize(9)
        .fillColor(COLOR_MUTED);
      y += drawRow(itemColumns, discountValues, y);
    }
    if (style === 'modern') drawRule(y - 2, MARGIN, COLOR_RULE_LIGHT);
  };

  const drawSessionTable = (): void => {
    drawTableHeader();
    if (isFleetInvoice) {
      // A fleet invoice lists each driver's sessions under the driver, with a
      // net subtotal per driver; the tax summary below covers the whole invoice.
      for (const group of groupLinesByDriver(lineItems)) {
        y = ensure(y, 50);
        if (y === pageTop) drawTableHeader();
        const name = group.fleetCards
          ? labels.fleetCards
          : group.driverName !== ''
            ? group.driverName
            : labels.unknownDriver;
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
        const subtotal = labels.driverSubtotal.replace('{driver}', name);
        doc.font(textFonts(subtotal).bold).fontSize(10).fillColor(COLOR_TEXT);
        y += drawRow(
          itemColumns,
          columns.map((c, i) =>
            c === 'description' || (i === 0 && netIndex !== 0)
              ? subtotal
              : i === netIndex
                ? money(group.netCents)
                : '',
          ),
          y,
        );
        y += 6;
      }
    } else {
      lineItems.forEach((item, i) => {
        drawItem(item, i);
      });
    }
    y += 10;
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
      [labels.taxRate, labels.netAmount, labels.tax, labels.grossAmount],
      y,
    );
    drawRule(y - 4);
    doc.font(fonts.regular).fontSize(10).fillColor(COLOR_TEXT);
    for (const line of taxBreakdown) {
      y += drawRow(
        summaryColumns,
        [rate(line.taxRate), money(line.netCents), money(line.taxCents), money(line.grossCents)],
        y,
      );
    }
    const zeroRate = taxBreakdown.some((line) => line.taxRate === 0);
    if (zeroRate && texts.zeroRateNote.trim() !== '') {
      const noteFonts = textFonts(texts.zeroRateNote);
      y = ensure(y, 20);
      doc
        .fontSize(8)
        .font(noteFonts.regular)
        .fillColor(COLOR_MUTED)
        .text(texts.zeroRateNote, MARGIN, y + 2, { width: CONTENT_WIDTH });
      y += 4 + doc.heightOfString(texts.zeroRateNote, { width: CONTENT_WIDTH });
    }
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
      doc
        .fontSize(bold ? 12 : 10)
        .font(bold ? fonts.bold : fonts.regular)
        .fillColor(bold ? (style === 'modern' ? accent : COLOR_TEXT) : COLOR_MUTED)
        .text(label, totalsX, y, { width: totalsLabelWidth });
      doc
        .fontSize(bold ? 12 : 10)
        .font(bold ? fonts.bold : fonts.regular)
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
  drawPageNumbers(doc, labels, fonts.regular);
  doc.end();
  return built;
}

/** "Page n of m" in the top margin of every page, right aligned; the footer stays the lowest text. */
function drawPageNumbers(doc: PDFKit.PDFDocument, labels: InvoiceLabels, font: string): void {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const text = labels.pageNumber
      .replace('{page}', String(i - range.start + 1))
      .replace('{pages}', String(range.count));
    doc
      .font(font)
      .fontSize(7)
      .fillColor(COLOR_MUTED)
      .text(text, MARGIN, 22, { width: CONTENT_WIDTH, align: 'right', lineBreak: false });
  }
}
