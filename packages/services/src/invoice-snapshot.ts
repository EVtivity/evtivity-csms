// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  db,
  drivers,
  invoiceAssets,
  invoiceLineItems,
  invoiceSnapshots,
  invoices,
  readInvoicePaymentSettings,
  settings,
  toIsoOrNull,
} from '@evtivity/database';
import {
  settingText,
  COMPANY_BANK_ACCOUNT_HOLDER_KEY,
  COMPANY_BANK_NAME_KEY,
  COMPANY_BIC_KEY,
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_IBAN_KEY,
  COMPANY_INVOICE_EMAIL_KEY,
  COMPANY_INVOICE_PHONE_KEY,
  COMPANY_REGISTRATION_NUMBER_KEY,
  COMPANY_TAX_NUMBER_KEY,
  COMPANY_TAX_NUMBER_LABEL_KEY,
  COMPANY_VAT_ID_KEY,
  COMPANY_VAT_ID_LABEL_KEY,
  DEFAULT_PDF_FOOTER,
  DEFAULT_TIMEZONE,
  SYSTEM_TIMEZONE_KEY,
  isValidTimezone,
  INVOICE_EPC_QR_ENABLED_KEY,
  INVOICE_PAYMENT_QR_FALLBACK_KEY,
  PDF_FOOTER_KEY,
  PDF_LOGO_KEY,
  createLogger,
  normalizePaymentQrFallback,
  normalizePdfFooter,
} from '@evtivity/lib';
import {
  EINVOICE_NETWORK_FORMATS,
  INVOICE_EINVOICE_DEFAULT_FORMAT_KEY,
  einvoiceDefaultFormat,
} from '@evtivity/lib/einvoice-countries';
import { toIso3166Alpha2 } from '@evtivity/load-rules/country';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { INVOICE_TABLE_LAYOUT } from '@evtivity/lib/invoice-table-layout';
import type { InvoiceNumberFormat } from '@evtivity/lib/invoice-template-document';
import type { InvoiceLanguage } from './invoice-labels.js';
import { billToFromDriver } from './invoice-bill-to.js';
import type { FleetBillTo } from './invoice-bill-to.js';
import { isInvoiceLanguage } from './invoice-labels.js';
import { pdfCanRender } from './cjk-fonts.js';
import { resolveTemplateRevision } from './invoice-template.service.js';
import type { InvoiceTemplateRevision } from './invoice-template.service.js';
import type { InvoiceTx } from './invoice.service.js';

const logger = createLogger('invoice-snapshot');

export const INVOICE_SNAPSHOT_SCHEMA_VERSION = 1;

/** The seller as the invoice prints it. Empty values are null. */
export interface InvoiceSnapshotSeller {
  name: string;
  street: string | null;
  zip: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  vatId: string | null;
  /**
   * The company label of the VAT ID; null prints the template label. Absent
   * in snapshots issued before the label settings existed.
   */
  vatIdLabel?: string | null;
  taxNumber: string | null;
  /** The company label of the tax number; null prints the template label. */
  taxNumberLabel?: string | null;
  registrationNumber: string | null;
  email: string | null;
  phone: string | null;
  /**
   * The seller's registered e-invoice endpoint (EAS scheme and id), for Peppol
   * and PINT. Absent in snapshots issued before it existed.
   */
  einvoiceEndpointScheme?: string | null;
  einvoiceEndpointId?: string | null;
}

export interface InvoiceSnapshotPayment {
  accountHolder: string | null;
  iban: string | null;
  bic: string | null;
  bankName: string | null;
  epcQrEnabled: boolean;
  /** The QR text or URL template for invoices without an EPC QR code, '' for none. */
  qrFallback: string;
  paymentTermsDays: number;
}

export interface InvoiceSnapshotBranding {
  footer: string;
  /** Null prints the platform default logo. */
  logoSha256: string | null;
}

export interface InvoiceServicePeriod {
  /** ISO date-time of the first supply. */
  start: string;
  /** ISO date-time of the last supply. */
  end: string;
}

/** A fleet's e-invoice buyer details an issue reads. */
export interface FleetEInvoiceBuyer {
  buyerReference: string | null;
  buyerEmail: string | null;
  /** The fleet's registered e-invoice endpoint (Peppol participant id), or null. */
  buyerEndpoint?: { scheme: string; id: string } | null;
}

/**
 * Why the default format cannot apply to an invoice: a driver or member invoice
 * without a known buyer country (EN 16931 needs it), or a network format for a
 * buyer without a registered endpoint.
 */
export type EInvoiceNotApplicable = 'buyer_country' | 'buyer_endpoint';

/** Whether the default format can apply to an invoice; the cause when it cannot. */
export function einvoiceNotApplicable(
  format: EInvoiceFormat,
  buyer: {
    consumer: boolean;
    country: string | null;
    endpoint: { scheme: string; id: string } | null;
  },
): EInvoiceNotApplicable | null {
  if (buyer.consumer && toIso3166Alpha2(buyer.country) == null) return 'buyer_country';
  if (EINVOICE_NETWORK_FORMATS.has(format) && buyer.endpoint == null) return 'buyer_endpoint';
  return null;
}

/** The e-invoice an issue decided on, frozen with the snapshot. */
export interface InvoiceSnapshotEInvoice {
  format: EInvoiceFormat;
  /**
   * `default`: the default format of the invoice settings. `not_applicable`: the
   * default cannot apply to this invoice by its nature, so it gets no e-invoice.
   * `mandate` and `choice` name the decisions of earlier builds.
   */
  reason: 'default' | 'not_applicable' | 'mandate' | 'choice';
  /** Why the default did not apply (reason `not_applicable` only). */
  notApplicable?: EInvoiceNotApplicable;
  /** BT-10, the customer's reference (Leitweg-ID); null uses the customer id. */
  buyerReference: string | null;
  /** BT-49, the customer's electronic address (the first billing contact). */
  buyerEmail: string | null;
  /** BT-49 as a registered endpoint; absent on snapshots issued before it existed. */
  buyerEndpoint?: { scheme: string; id: string } | null;
}

/** Everything an issued invoice prints besides its own rows and lines. */
export interface InvoiceSnapshotData {
  schemaVersion: typeof INVOICE_SNAPSHOT_SCHEMA_VERSION;
  language: InvoiceLanguage;
  numberFormat: InvoiceNumberFormat;
  seller: InvoiceSnapshotSeller;
  billTo: FleetBillTo;
  payment: InvoiceSnapshotPayment;
  branding: InvoiceSnapshotBranding;
  servicePeriod: InvoiceServicePeriod | null;
  statusAtIssue: 'issued' | 'paid';
  templateRevisionId: string | null;
  /** Reverse charge: no VAT, the note and both VAT IDs print. */
  reverseCharge: boolean;
  /** The e-invoice decided at issue; null for none (and on snapshots written before it). */
  einvoice: InvoiceSnapshotEInvoice | null;
  /**
   * The company timezone at issue: the issue, due and service dates print in it.
   * Null on an invoice issued before v0.1.57, whose dates print in UTC.
   */
  timeZone: string | null;
  /**
   * How the widths of the line table are laid out (`InvoiceTableLayout`), fixed at issue.
   * Null on an invoice issued before v0.1.57: the first layout.
   */
  tableLayout: number | null;
}

/** A logo as stored in `pdf.logo`: the decoded file and its media type. */
export interface LogoSource {
  contentType: string;
  bytes: Buffer;
  sha256: string;
}

/** The settings an invoice is issued with, read in the issue transaction. */
export interface SnapshotSources {
  seller: InvoiceSnapshotSeller;
  payment: Omit<InvoiceSnapshotPayment, 'paymentTermsDays'>;
  footer: string;
  logo: LogoSource | null;
  /** The default e-invoice format (`invoice.einvoiceDefaultFormat`), null for none. */
  einvoiceDefaultFormat: EInvoiceFormat | null;
  /** The company timezone (`system.timezone`). */
  timeZone: string;
}

/** The per-invoice facts the issuing code knows. */
export interface SnapshotContext {
  language: InvoiceLanguage;
  numberFormat: InvoiceNumberFormat;
  billTo: FleetBillTo;
  servicePeriod: InvoiceServicePeriod | null;
  statusAtIssue: 'issued' | 'paid';
  paymentTermsDays: number;
  templateRevisionId: string | null;
  reverseCharge?: boolean;
  einvoice?: InvoiceSnapshotEInvoice | null;
}

const SELLER_KEYS = {
  name: 'company.name',
  street: 'company.street',
  zip: 'company.zip',
  city: 'company.city',
  state: 'company.state',
  country: 'company.country',
  vatId: COMPANY_VAT_ID_KEY,
  vatIdLabel: COMPANY_VAT_ID_LABEL_KEY,
  taxNumber: COMPANY_TAX_NUMBER_KEY,
  taxNumberLabel: COMPANY_TAX_NUMBER_LABEL_KEY,
  registrationNumber: COMPANY_REGISTRATION_NUMBER_KEY,
  email: COMPANY_INVOICE_EMAIL_KEY,
  phone: COMPANY_INVOICE_PHONE_KEY,
  einvoiceEndpointScheme: COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  einvoiceEndpointId: COMPANY_EINVOICE_ENDPOINT_ID_KEY,
} as const;

/** Every settings key a snapshot reads. */
export const SNAPSHOT_SETTING_KEYS: readonly string[] = [
  ...Object.values(SELLER_KEYS),
  COMPANY_BANK_ACCOUNT_HOLDER_KEY,
  COMPANY_IBAN_KEY,
  COMPANY_BIC_KEY,
  COMPANY_EINVOICE_ENDPOINT_ID_KEY,
  COMPANY_EINVOICE_ENDPOINT_SCHEME_KEY,
  COMPANY_BANK_NAME_KEY,
  INVOICE_EPC_QR_ENABLED_KEY,
  INVOICE_PAYMENT_QR_FALLBACK_KEY,
  INVOICE_EINVOICE_DEFAULT_FORMAT_KEY,
  PDF_LOGO_KEY,
  PDF_FOOTER_KEY,
  SYSTEM_TIMEZONE_KEY,
];

function text(values: Record<string, unknown>, key: string): string | null {
  const value = settingText(values[key])?.trim();
  return value != null && value !== '' ? value : null;
}

/**
 * The decoded `pdf.logo` data URI (base64 or percent-encoded), or null when it
 * is unset. A value that is not a data URI is logged and left out: the
 * invoice prints the default logo. The renderer checks the bytes again.
 */
export function logoSourceFromSetting(value: unknown): LogoSource | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const match = /^data:([a-z0-9.+/-]+)(;base64)?,(.*)$/is.exec(value.trim());
  let bytes: Buffer | null = null;
  if (match != null) {
    const data = match[3] ?? '';
    if (match[2] != null) {
      bytes = Buffer.from(data, 'base64');
    } else {
      try {
        bytes = Buffer.from(decodeURIComponent(data), 'utf8');
      } catch {
        // fail-open: a malformed percent-encoding is treated like any value that is not a logo
        bytes = null;
      }
    }
  }
  if (match == null || bytes == null || bytes.length === 0) {
    logger.warn('pdf.logo is not a valid PNG, JPEG or SVG data URI, using the default logo');
    return null;
  }
  return {
    contentType: (match[1] ?? '').toLowerCase(),
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

/** The data URI the logo renderer reads back from a stored asset. */
export function logoDataUri(asset: { contentType: string; bytes: Buffer }): string {
  return `data:${asset.contentType};base64,${asset.bytes.toString('base64')}`;
}

/** The snapshot sources from settings rows (key to value). */
function sellerEndpoint(
  values: Record<string, unknown>,
): Pick<InvoiceSnapshotSeller, 'einvoiceEndpointScheme' | 'einvoiceEndpointId'> {
  const scheme = text(values, SELLER_KEYS.einvoiceEndpointScheme);
  const id = text(values, SELLER_KEYS.einvoiceEndpointId);
  return scheme != null && id != null
    ? { einvoiceEndpointScheme: scheme, einvoiceEndpointId: id }
    : {};
}

function companyTimezone(value: unknown): string {
  return typeof value === 'string' && isValidTimezone(value) ? value : DEFAULT_TIMEZONE;
}

export function readSnapshotSourcesFromSettings(values: Record<string, unknown>): SnapshotSources {
  const bank = readInvoicePaymentSettings(values);
  const footer = Object.hasOwn(values, PDF_FOOTER_KEY)
    ? normalizePdfFooter(values[PDF_FOOTER_KEY])
    : DEFAULT_PDF_FOOTER;
  if (footer == null) logger.warn('pdf.footer is not a valid footer, leaving the footer out');
  return {
    seller: {
      name: text(values, SELLER_KEYS.name) ?? 'EVtivity',
      street: text(values, SELLER_KEYS.street),
      zip: text(values, SELLER_KEYS.zip),
      city: text(values, SELLER_KEYS.city),
      state: text(values, SELLER_KEYS.state),
      country: text(values, SELLER_KEYS.country),
      vatId: text(values, SELLER_KEYS.vatId),
      vatIdLabel: text(values, SELLER_KEYS.vatIdLabel),
      taxNumber: text(values, SELLER_KEYS.taxNumber),
      taxNumberLabel: text(values, SELLER_KEYS.taxNumberLabel),
      registrationNumber: text(values, SELLER_KEYS.registrationNumber),
      email: text(values, SELLER_KEYS.email),
      phone: text(values, SELLER_KEYS.phone),
      // Only when set, so a snapshot without an endpoint keeps its earlier shape.
      ...sellerEndpoint(values),
    },
    payment: {
      accountHolder: bank.accountHolder,
      iban: bank.iban,
      bic: bank.bic,
      bankName: bank.bankName,
      epcQrEnabled: bank.epcQrEnabled,
      qrFallback: normalizePaymentQrFallback(values[INVOICE_PAYMENT_QR_FALLBACK_KEY] ?? '') ?? '',
    },
    footer: footer ?? '',
    logo: logoSourceFromSetting(values[PDF_LOGO_KEY]),
    einvoiceDefaultFormat: einvoiceDefaultFormat(values[INVOICE_EINVOICE_DEFAULT_FORMAT_KEY]),
    timeZone: companyTimezone(values[SYSTEM_TIMEZONE_KEY]),
  };
}

/**
 * The seller, bank, payment QR and branding settings, read in the given
 * transaction and never from a cache, so the snapshot holds exactly what the
 * settings were when the invoice was issued.
 */
export async function readSnapshotSources(tx: InvoiceTx | typeof db): Promise<SnapshotSources> {
  const rows = await tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [...SNAPSHOT_SETTING_KEYS]));
  const values: Record<string, unknown> = {};
  for (const row of rows) values[row.key] = row.value;
  return readSnapshotSourcesFromSettings(values);
}

export function buildInvoiceSnapshot(
  sources: SnapshotSources,
  ctx: SnapshotContext,
): InvoiceSnapshotData {
  return {
    schemaVersion: INVOICE_SNAPSHOT_SCHEMA_VERSION,
    language: ctx.language,
    numberFormat: ctx.numberFormat,
    seller: { ...sources.seller },
    billTo: { ...ctx.billTo },
    payment: { ...sources.payment, paymentTermsDays: ctx.paymentTermsDays },
    branding: { footer: sources.footer, logoSha256: sources.logo?.sha256 ?? null },
    servicePeriod: ctx.servicePeriod,
    statusAtIssue: ctx.statusAtIssue,
    templateRevisionId: ctx.templateRevisionId,
    reverseCharge: ctx.reverseCharge ?? false,
    einvoice: ctx.einvoice ?? null,
    timeZone: sources.timeZone,
    tableLayout: INVOICE_TABLE_LAYOUT,
  };
}

/**
 * Writes the snapshot of an invoice and its logo asset (shared by hash).
 * Returns false when the invoice already had one (a first render that lost a
 * race keeps the snapshot that won).
 */
export async function writeInvoiceSnapshot(
  tx: InvoiceTx,
  invoiceId: string,
  data: InvoiceSnapshotData,
  logo: LogoSource | null,
  source: 'issue' | 'backfill' | 'first_render',
): Promise<boolean> {
  if (logo != null && data.branding.logoSha256 === logo.sha256) {
    await tx
      .insert(invoiceAssets)
      .values({
        sha256: logo.sha256,
        kind: 'logo',
        contentType: logo.contentType,
        byteSize: logo.bytes.length,
        bytes: logo.bytes,
      })
      .onConflictDoNothing();
  }
  const inserted = await tx
    .insert(invoiceSnapshots)
    .values({
      invoiceId,
      schemaVersion: data.schemaVersion,
      language: data.language,
      numberFormat: data.numberFormat,
      seller: data.seller,
      billTo: data.billTo,
      payment: data.payment,
      branding: data.branding,
      logoSha256: data.branding.logoSha256,
      servicePeriod: data.servicePeriod,
      statusAtIssue: data.statusAtIssue,
      templateRevisionId: data.templateRevisionId,
      reverseCharge: data.reverseCharge,
      einvoice: data.einvoice,
      timeZone: data.timeZone,
      tableLayout: data.tableLayout,
      source,
    })
    .onConflictDoNothing()
    .returning({ invoiceId: invoiceSnapshots.invoiceId });
  return inserted.length > 0;
}

/** The stored snapshot of an invoice as the renderer reads it. */
export interface StoredInvoiceSnapshot extends InvoiceSnapshotData {
  invoiceId: string;
  source: 'issue' | 'backfill' | 'first_render';
  renderedPdfBucket: string | null;
  renderedPdfKey: string | null;
  renderedPdfSha256: string | null;
}

type SnapshotRow = typeof invoiceSnapshots.$inferSelect;

export function storedSnapshotFromRow(row: SnapshotRow): StoredInvoiceSnapshot {
  return {
    invoiceId: row.invoiceId,
    schemaVersion: INVOICE_SNAPSHOT_SCHEMA_VERSION,
    language: row.language as InvoiceLanguage,
    numberFormat: row.numberFormat as InvoiceNumberFormat,
    seller: row.seller as InvoiceSnapshotSeller,
    billTo: row.billTo as FleetBillTo,
    payment: row.payment as InvoiceSnapshotPayment,
    branding: row.branding as InvoiceSnapshotBranding,
    servicePeriod: (row.servicePeriod as InvoiceServicePeriod | null) ?? null,
    statusAtIssue: row.statusAtIssue === 'paid' ? 'paid' : 'issued',
    templateRevisionId: row.templateRevisionId,
    reverseCharge: row.reverseCharge,
    einvoice: (row.einvoice as InvoiceSnapshotEInvoice | null) ?? null,
    timeZone: row.timeZone,
    tableLayout: row.tableLayout,
    source: row.source,
    renderedPdfBucket: row.renderedPdfBucket,
    renderedPdfKey: row.renderedPdfKey,
    renderedPdfSha256: row.renderedPdfSha256,
  };
}

export async function loadInvoiceSnapshot(
  invoiceId: string,
  tx: InvoiceTx | typeof db = db,
): Promise<StoredInvoiceSnapshot | null> {
  const [row] = await tx
    .select()
    .from(invoiceSnapshots)
    .where(eq(invoiceSnapshots.invoiceId, invoiceId));
  return row != null ? storedSnapshotFromRow(row) : null;
}

/** The service period of the given sessions: first start to last end. Null without sessions. */
export async function sessionServicePeriod(
  tx: InvoiceTx | typeof db,
  sessionIds: readonly string[],
): Promise<InvoiceServicePeriod | null> {
  if (sessionIds.length === 0) return null;
  const rows = await tx.execute<{ start: string | Date | null; end: string | Date | null }>(sql`
    SELECT min(coalesce(started_at, ended_at)) AS start, max(coalesce(ended_at, started_at)) AS "end"
    FROM charging_sessions WHERE id IN (${sql.join(
      sessionIds.map((id) => sql`${id}`),
      sql`, `,
    )})
  `);
  const start = toIsoOrNull(rows[0]?.start ?? null);
  const end = toIsoOrNull(rows[0]?.end ?? null);
  if (start == null || end == null) return null;
  return { start, end };
}

/** Widens a period by the given dates (fee charge dates). */
export function widenServicePeriod(
  period: InvoiceServicePeriod | null,
  dates: readonly Date[],
): InvoiceServicePeriod | null {
  let start = period != null ? new Date(period.start).getTime() : Infinity;
  let end = period != null ? new Date(period.end).getTime() : -Infinity;
  for (const date of dates) {
    const time = date.getTime();
    if (Number.isNaN(time)) continue;
    start = Math.min(start, time);
    end = Math.max(end, time);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

/**
 * The language an invoice prints in: the given language when the PDF can
 * render it (Chinese needs the Noto Sans CJK fonts), else English.
 */
export function invoiceLanguageAtIssue(language: string | null | undefined): InvoiceLanguage {
  if (!isInvoiceLanguage(language)) return 'en';
  return pdfCanRender(language) ? language : 'en';
}

export interface IssueSnapshotInput {
  invoiceId: string;
  driverId: string | null;
  /** A fleet or member invoice: its fleet, stored bill-to and language. */
  fleet?:
    | {
        fleetId: string;
        billTo: Record<string, unknown>;
        language: string;
        /** A fleet invoice addressed to the fleet (a business); false for a member invoice. */
        business: boolean;
        reverseCharge: boolean;
        /** The fleet's e-invoice buyer details; null for a member invoice. */
        einvoice: FleetEInvoiceBuyer | null;
      }
    | undefined;
  status: 'issued' | 'paid';
  paymentTermsDays: number;
  sessionIds: readonly string[];
  /** When the fees of the fee lines were charged. */
  feeDates: readonly Date[];
  /** The template revision the issue resolved once, before it took the number. */
  revision: InvoiceTemplateRevision;
}

/**
 * Writes the snapshot of a new invoice in its issue transaction: the settings
 * read in the transaction, the template revision of the fleet or driver, the
 * language, bill-to and service period. A failure fails the invoice.
 */
export async function writeIssueSnapshot(
  tx: InvoiceTx,
  input: IssueSnapshotInput,
): Promise<InvoiceSnapshotData> {
  const sources = await readSnapshotSources(tx);
  const revision = input.revision;
  let language: InvoiceLanguage;
  let billTo: FleetBillTo;
  // A driver or member invoice: the driver's email is the e-invoice buyer address.
  let driverEmail: string | null = null;
  if (input.fleet != null) {
    language = invoiceLanguageAtIssue(input.fleet.language);
    billTo = input.fleet.billTo as unknown as FleetBillTo;
    if (!input.fleet.business && input.driverId != null) {
      const [member] = await tx
        .select({ email: drivers.email })
        .from(drivers)
        .where(eq(drivers.id, input.driverId));
      driverEmail = member?.email ?? null;
    }
  } else {
    const [driver] =
      input.driverId != null
        ? await tx
            .select({
              id: drivers.id,
              firstName: drivers.firstName,
              lastName: drivers.lastName,
              email: drivers.email,
              language: drivers.language,
              billingName: drivers.billingName,
              billingStreet: drivers.billingStreet,
              billingCity: drivers.billingCity,
              billingState: drivers.billingState,
              billingZip: drivers.billingZip,
              billingCountry: drivers.billingCountry,
            })
            .from(drivers)
            .where(eq(drivers.id, input.driverId))
        : [];
    language = invoiceLanguageAtIssue(driver?.language);
    driverEmail = driver?.email ?? null;
    billTo =
      driver != null
        ? billToFromDriver(driver)
        : {
            name: '',
            street: null,
            city: null,
            state: null,
            zip: null,
            country: null,
            taxId: null,
          };
  }
  const servicePeriod = widenServicePeriod(
    await sessionServicePeriod(tx, input.sessionIds),
    input.feeDates,
  );
  const fleet = input.fleet;
  // The fleet's own invoice names the fleet as buyer; a member or driver invoice the driver.
  const buyer = fleet?.business === true ? fleet.einvoice : null;
  const format = sources.einvoiceDefaultFormat;
  const notApplicable =
    format != null
      ? einvoiceNotApplicable(format, {
          consumer: fleet?.business !== true,
          country: billTo.country,
          endpoint: buyer?.buyerEndpoint ?? null,
        })
      : null;
  if (format != null && notApplicable != null) {
    logger.info(
      { invoiceId: input.invoiceId, format, notApplicable },
      'Default e-invoice format does not apply to this invoice, issuing it without one',
    );
  }
  const data = buildInvoiceSnapshot(sources, {
    language,
    numberFormat: revision.document.numberFormat,
    billTo,
    servicePeriod,
    statusAtIssue: input.status,
    paymentTermsDays: input.paymentTermsDays,
    templateRevisionId: revision.id,
    reverseCharge: fleet?.business === true && fleet.reverseCharge,
    einvoice:
      format != null
        ? {
            format,
            reason: notApplicable != null ? 'not_applicable' : 'default',
            ...(notApplicable != null ? { notApplicable } : {}),
            buyerReference: buyer?.buyerReference ?? null,
            buyerEmail: buyer != null ? buyer.buyerEmail : driverEmail,
            // Only when set, so a decision without an endpoint keeps its earlier shape.
            ...(buyer?.buyerEndpoint != null ? { buyerEndpoint: buyer.buyerEndpoint } : {}),
          }
        : null,
  });
  await writeInvoiceSnapshot(tx, input.invoiceId, data, sources.logo, 'issue');
  return data;
}

/**
 * The snapshot of a credit note at its issue: the current seller, bank and
 * branding settings, the credited invoice's recipient, language and service
 * period, and the template revision the credit note resolved before its number.
 */
export async function writeCreditNoteSnapshot(
  tx: InvoiceTx,
  creditNote: { id: string },
  credited: StoredInvoiceSnapshot | null,
  revision: InvoiceTemplateRevision,
): Promise<InvoiceSnapshotData> {
  const sources = await readSnapshotSources(tx);
  const data = buildInvoiceSnapshot(sources, {
    language: credited?.language ?? 'en',
    numberFormat: revision.document.numberFormat,
    billTo: credited?.billTo ?? {
      name: '',
      street: null,
      city: null,
      state: null,
      zip: null,
      country: null,
      taxId: null,
    },
    servicePeriod: credited?.servicePeriod ?? null,
    statusAtIssue: 'issued',
    paymentTermsDays: 0,
    templateRevisionId: revision.id,
    // A credit note corrects its invoice in the same way: same tax treatment, same e-invoice.
    reverseCharge: credited?.reverseCharge ?? false,
    einvoice: credited?.einvoice ?? null,
  });
  // Its dates and those of its invoice are read together: the same time zone, null (UTC) too.
  if (credited != null) data.timeZone = credited.timeZone;
  await writeInvoiceSnapshot(tx, creditNote.id, data, sources.logo, 'issue');
  return data;
}

type InvoiceRow = typeof invoices.$inferSelect;

/**
 * The snapshot of an invoice, written on first render when it has none (a
 * row a pod of the previous release inserted during a rolling upgrade, or a
 * raw insert): built from the current settings with source 'first_render'.
 * A concurrent first render keeps the snapshot that won. This is the
 * permanent rule for an invoice without a snapshot, not a second read path.
 */
/**
 * The snapshot an invoice without one gets from the current settings, built
 * in memory: the template of its fleet or driver, its stored or the driver's
 * bill-to and language, and the period of its sessions.
 */
export async function buildFirstRenderSnapshot(
  t: InvoiceTx | typeof db,
  invoice: InvoiceRow,
): Promise<{ data: InvoiceSnapshotData; logo: LogoSource | null }> {
  const lines = await t
    .select({ sessionId: invoiceLineItems.sessionId })
    .from(invoiceLineItems)
    .where(eq(invoiceLineItems.invoiceId, invoice.id));
  const sessionIds = [
    ...new Set(lines.map((l) => l.sessionId).filter((id): id is string => id != null)),
  ];
  const termsDays =
    invoice.dueAt != null && invoice.issuedAt != null
      ? Math.max(0, Math.round((invoice.dueAt.getTime() - invoice.issuedAt.getTime()) / 86_400_000))
      : 0;
  const status: 'issued' | 'paid' =
    invoice.kind === 'invoice' &&
    invoice.paidAt != null &&
    invoice.issuedAt != null &&
    invoice.paidAt.getTime() === invoice.issuedAt.getTime()
      ? 'paid'
      : 'issued';
  const sources = await readSnapshotSources(t);
  const revision = await resolveTemplateRevision(
    t,
    invoice.fleetId != null
      ? { kind: 'fleet', fleetId: invoice.fleetId }
      : { kind: 'driver', driverId: invoice.driverId },
  );
  let billTo = invoice.billTo as FleetBillTo | null;
  let driverLanguage: string | null = null;
  if (invoice.driverId != null) {
    const [driver] = await t
      .select({
        id: drivers.id,
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        email: drivers.email,
        language: drivers.language,
        billingName: drivers.billingName,
        billingStreet: drivers.billingStreet,
        billingCity: drivers.billingCity,
        billingState: drivers.billingState,
        billingZip: drivers.billingZip,
        billingCountry: drivers.billingCountry,
      })
      .from(drivers)
      .where(eq(drivers.id, invoice.driverId));
    if (driver != null) {
      driverLanguage = driver.language;
      billTo ??= billToFromDriver(driver);
    }
  }
  const data = buildInvoiceSnapshot(sources, {
    language: invoiceLanguageAtIssue(invoice.language ?? driverLanguage),
    numberFormat: revision.document.numberFormat,
    billTo: billTo ?? {
      name: '',
      street: null,
      city: null,
      state: null,
      zip: null,
      country: null,
      taxId: null,
    },
    servicePeriod: await sessionServicePeriod(t, sessionIds),
    statusAtIssue: status,
    paymentTermsDays: termsDays,
    templateRevisionId: revision.id,
  });
  // Issued by a release that wrote its dates in UTC and had the first table layout.
  return { data: { ...data, timeZone: null, tableLayout: null }, logo: sources.logo };
}

/**
 * The snapshot of an invoice, written on first render when it has none (a
 * row a pod of the previous release inserted during a rolling upgrade, or a
 * raw insert): built from the current settings with source 'first_render'.
 * A concurrent first render keeps the snapshot that won. This is the
 * permanent rule for an invoice without a snapshot, not a second read path.
 */
export async function ensureInvoiceSnapshot(
  invoice: InvoiceRow,
  tx?: InvoiceTx,
): Promise<StoredInvoiceSnapshot> {
  const existing = await loadInvoiceSnapshot(invoice.id, tx ?? db);
  if (existing != null) return existing;
  const write = async (t: InvoiceTx): Promise<void> => {
    const { data, logo } = await buildFirstRenderSnapshot(t, invoice);
    const inserted = await writeInvoiceSnapshot(t, invoice.id, data, logo, 'first_render');
    if (inserted) {
      logger.warn(
        { invoiceId: invoice.id },
        'Invoice had no snapshot, recorded one from the current settings',
      );
    }
  };
  if (tx != null) await write(tx);
  else await db.transaction(write);
  const stored = await loadInvoiceSnapshot(invoice.id, tx ?? db);
  if (stored == null)
    throw new Error(`Invoice ${invoice.id} has no snapshot after the first render`);
  return stored;
}
