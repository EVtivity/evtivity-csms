// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { toIso3166Alpha2, vatPercentFromFraction } from '@evtivity/lib';
import { EINVOICE_NETWORK_FORMATS } from '@evtivity/lib/einvoice-countries';
import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { applyInvoiceLabels } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { INVOICE_LABELS, describeLineItem } from '../invoice-labels.js';
import type { InvoiceRenderDetail } from '../invoice-layout-renderer.js';
import type { InvoiceSnapshotData } from '../invoice-snapshot.js';

/**
 * The EN 16931 business terms (BT) of an issued invoice, built only from its
 * snapshot, its row and its frozen lines. Amounts are integer cents with the
 * sign EN 16931 expects: a credit note (type 381) states its amounts positive.
 */

export type EInvoiceVatCategory = 'S' | 'E' | 'AE';

export interface EInvoiceAddress {
  street: string | null;
  city: string | null;
  zip: string | null;
  state: string | null;
  /** ISO 3166-1 alpha-2 (BT-40, BT-55); null when the stored country is unknown. */
  countryCode: string | null;
}

/** BT-34 / BT-49: a registered electronic address with its EAS scheme (Peppol participant id). */
export interface EInvoiceEndpoint {
  /** EAS code, four digits (for example 0088 GLN, 9930 German VAT, 0151 ABN). */
  scheme: string;
  id: string;
}

export interface EInvoiceSeller {
  name: string;
  vatId: string | null;
  /** BT-32, the national tax number (scheme FC). */
  taxNumber: string | null;
  /** BT-30, the trade register number. */
  registrationId: string | null;
  address: EInvoiceAddress;
  email: string | null;
  phone: string | null;
  /** The registered endpoint; Peppol and PINT need it, the others fall back to the email. */
  endpoint: EInvoiceEndpoint | null;
}

export interface EInvoiceBuyer {
  name: string;
  /** BT-48, a tax id that starts with a country prefix. */
  vatId: string | null;
  /** BT-47, another tax or registration id of the buyer. */
  legalId: string | null;
  address: EInvoiceAddress;
  email: string | null;
  endpoint: EInvoiceEndpoint | null;
}

export interface EInvoiceLine {
  id: string;
  /** BT-153, the line as the PDF describes it. */
  name: string;
  quantity: number;
  /** UN/ECE Rec 20: C62 (one). */
  unitCode: 'C62';
  /** BT-146, the net price before the line discount; never negative. */
  priceCents: number;
  /** BT-131. */
  netCents: number;
  /**
   * BT-136 to BT-139, the frozen fleet discount: a percent discount states its
   * percentage and base, a fixed one its amount only.
   */
  allowance: {
    amountCents: number;
    percent: number | null;
    baseCents: number | null;
    reason: string;
  } | null;
  category: EInvoiceVatCategory;
  /** BT-152 as a percentage (19 for 0.19). */
  ratePercent: number;
  /** The tax the issue stored for the line (summed per category into BT-117). */
  taxCents: number;
  /** BT-134, BT-135. */
  period: { start: string; end: string } | null;
  /** BT-160, BT-161. */
  attributes: Array<{ name: string; value: string }>;
}

export interface EInvoiceVatBreakdown {
  category: EInvoiceVatCategory;
  ratePercent: number;
  taxableCents: number;
  taxCents: number;
  /** BT-120. */
  exemptionReason: string | null;
  /** BT-121. */
  exemptionReasonCode: string | null;
}

export interface EInvoiceModel {
  kind: 'invoice' | 'credit_note';
  /** BT-3: 380 commercial invoice, 381 credit note. */
  typeCode: '380' | '381';
  number: string;
  /** YYYY-MM-DD, as the PDF prints it. */
  issueDate: string;
  dueDate: string | null;
  currency: string;
  /** BT-10: the customer's reference (Leitweg-ID for German public buyers). */
  buyerReference: string;
  /** BT-25, BT-26. */
  precedingInvoice: { number: string; issueDate: string | null } | null;
  /** BT-73, BT-74. */
  period: { start: string; end: string } | null;
  /** BT-22. */
  notes: string[];
  seller: EInvoiceSeller;
  buyer: EInvoiceBuyer;
  payment: {
    /**
     * BT-81, UNTDID 4461: 58 SEPA credit transfer, 30 credit transfer, 1 not
     * defined (credit notes, and invoices paid by card at issue, whose card
     * number EVtivity never holds).
     */
    meansCode: '58' | '30' | '1';
    /** BT-83. */
    remittance: string;
    iban: string | null;
    bic: string | null;
    accountName: string | null;
    /** BT-20. */
    terms: string | null;
  };
  lines: EInvoiceLine[];
  vat: EInvoiceVatBreakdown[];
  totals: {
    lineNetCents: number;
    taxCents: number;
    grossCents: number;
    paidCents: number;
    payableCents: number;
  };
  reverseCharge: boolean;
}

/** The e-invoice facts frozen on the snapshot at issue. */
export interface EInvoiceBuyerFacts {
  /** BT-10; the buyer id when the customer gave none. */
  reference: string | null;
  /** BT-49, the buyer's electronic address. */
  email: string | null;
  /** BT-49 as a registered endpoint (the fleet billing profile). */
  endpoint?: EInvoiceEndpoint | null;
}

export interface EInvoiceModelInput {
  detail: InvoiceRenderDetail;
  snapshot: InvoiceSnapshotData;
  document: InvoiceTemplateDocument;
  buyer: EInvoiceBuyerFacts;
  reverseCharge: boolean;
  /** Printed text of the reverse charge note in the invoice language. */
  reverseChargeNote: string;
}

const VAT_PREFIX = /^[A-Z]{2}[A-Z0-9+*.]{2,13}$/;

/** A calendar date as the PDF prints it (the process time zone). */
export function einvoiceDate(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  // The PDF renderer prints every date in UTC: the file states the same day.
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(date);
}

function blank(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

function compactId(value: string | null | undefined): string | null {
  const v = blank(value);
  return v == null ? null : v.replace(/\s+/g, '').toUpperCase();
}

const EAS_SCHEME = /^\d{4}$/;

function endpointOf(
  scheme: string | null | undefined,
  id: string | null | undefined,
): EInvoiceEndpoint | null {
  const s = blank(scheme);
  const i = blank(id);
  return s != null && i != null && EAS_SCHEME.test(s) ? { scheme: s, id: i } : null;
}

function lineCategory(rate: number, reverseCharge: boolean): EInvoiceVatCategory {
  if (rate > 0) return 'S';
  return reverseCharge ? 'AE' : 'E';
}

function linePeriod(metadata: unknown): { start: string; end: string } | null {
  if (metadata == null || typeof metadata !== 'object') return null;
  const session = (metadata as { session?: unknown }).session;
  if (session == null || typeof session !== 'object') return null;
  const { startedAt, endedAt } = session as { startedAt?: unknown; endedAt?: unknown };
  if (typeof startedAt !== 'string' || typeof endedAt !== 'string') return null;
  return { start: einvoiceDate(startedAt), end: einvoiceDate(endedAt) };
}

function lineEnergyKwh(metadata: unknown): string | null {
  if (metadata == null || typeof metadata !== 'object') return null;
  const energyWh = (metadata as { energyWh?: unknown }).energyWh;
  return typeof energyWh === 'number' ? (energyWh / 1000).toFixed(3) : null;
}

/** Builds the EN 16931 model of an issued invoice or credit note. */
export function buildEInvoiceModel(input: EInvoiceModelInput): EInvoiceModel {
  const { detail, snapshot, document } = input;
  const { invoice } = detail;
  const isCredit = invoice.kind === 'credit_note';
  const sign = isCredit ? -1 : 1;
  const language = snapshot.language;
  const labels = applyInvoiceLabels(INVOICE_LABELS[language], document.labels[language]);
  const zeroRateNote = blank(document.texts[language].zeroRateNote);

  const lines: EInvoiceLine[] = detail.lineItems.map((line, index) => {
    const netCents = sign * line.totalCents;
    const rate = Number(line.taxRate);
    const discount = sign * line.discountCents;
    const listNet = line.listNetCents == null ? netCents : sign * line.listNetCents;
    const percent = line.discountKind === 'percent' ? Number(line.discountPercent) : null;
    const allowance =
      line.discountCents !== 0
        ? {
            amountCents: discount,
            percent,
            baseCents: percent != null ? listNet : null,
            reason: line.discountLabel ?? '',
          }
        : null;
    const kwh = lineEnergyKwh(line.metadata);
    return {
      id: String(index + 1),
      name: describeLineItem(labels, line.description, line.metadata),
      quantity: listNet < 0 ? -1 : 1,
      unitCode: 'C62',
      priceCents: Math.abs(listNet),
      netCents,
      allowance,
      category: lineCategory(rate, input.reverseCharge),
      ratePercent: vatPercentFromFraction(rate),
      taxCents: sign * line.taxCents,
      period: linePeriod(line.metadata),
      attributes: kwh != null ? [{ name: 'kWh', value: kwh }] : [],
    };
  });

  const vat = new Map<string, EInvoiceVatBreakdown>();
  for (const line of lines) {
    const key = `${line.category}:${String(line.ratePercent)}`;
    const entry = vat.get(key) ?? {
      category: line.category,
      ratePercent: line.ratePercent,
      taxableCents: 0,
      taxCents: 0,
      exemptionReason:
        line.category === 'AE'
          ? input.reverseChargeNote
          : line.category === 'E'
            ? zeroRateNote
            : null,
      exemptionReasonCode: line.category === 'AE' ? 'VATEX-EU-AE' : null,
    };
    entry.taxableCents += line.netCents;
    entry.taxCents += line.taxCents;
    vat.set(key, entry);
  }

  const lineNetCents = lines.reduce((sum, l) => sum + l.netCents, 0);
  const taxCents = [...vat.values()].reduce((sum, v) => sum + v.taxCents, 0);
  const grossCents = lineNetCents + taxCents;
  const paid = snapshot.statusAtIssue === 'paid' && !isCredit;
  const paidCents = paid ? grossCents : 0;
  const payableCents = grossCents - paidCents;
  const iban = compactId(snapshot.payment.iban);
  const sepa = iban != null && invoice.currency.toUpperCase() === 'EUR';
  const meansCode = paid || isCredit || iban == null ? '1' : sepa ? '58' : '30';

  const seller = snapshot.seller;
  const billTo = snapshot.billTo;
  const buyerTaxId = compactId(billTo.taxId);
  const buyerVat = buyerTaxId != null && VAT_PREFIX.test(buyerTaxId) ? buyerTaxId : null;
  const notes = [blank(invoice.creditReason), input.reverseCharge ? input.reverseChargeNote : null]
    .filter((n): n is string => n != null)
    .filter((n, i, all) => all.indexOf(n) === i);

  return {
    kind: isCredit ? 'credit_note' : 'invoice',
    typeCode: isCredit ? '381' : '380',
    number: invoice.invoiceNumber,
    issueDate: einvoiceDate(invoice.issuedAt ?? invoice.createdAt),
    dueDate: invoice.dueAt != null ? einvoiceDate(invoice.dueAt) : null,
    currency: invoice.currency.toUpperCase(),
    buyerReference:
      blank(input.buyer.reference) ?? invoice.fleetId ?? invoice.driverId ?? invoice.id,
    precedingInvoice:
      detail.creditedInvoice != null
        ? {
            number: detail.creditedInvoice.invoiceNumber,
            issueDate:
              detail.creditedInvoice.issuedAt != null
                ? einvoiceDate(detail.creditedInvoice.issuedAt)
                : null,
          }
        : null,
    period:
      snapshot.servicePeriod != null
        ? {
            start: einvoiceDate(snapshot.servicePeriod.start),
            end: einvoiceDate(snapshot.servicePeriod.end),
          }
        : null,
    notes,
    seller: {
      name: seller.name,
      vatId: compactId(seller.vatId),
      taxNumber: blank(seller.taxNumber),
      registrationId: blank(seller.registrationNumber),
      address: {
        street: blank(seller.street),
        city: blank(seller.city),
        zip: blank(seller.zip),
        state: blank(seller.state),
        countryCode: toIso3166Alpha2(seller.country),
      },
      email: blank(seller.email),
      phone: blank(seller.phone),
      endpoint: endpointOf(seller.einvoiceEndpointScheme, seller.einvoiceEndpointId),
    },
    buyer: {
      name: billTo.name,
      vatId: buyerVat,
      legalId: buyerVat == null ? blank(billTo.taxId) : null,
      address: {
        street: blank(billTo.street),
        city: blank(billTo.city),
        zip: blank(billTo.zip),
        state: blank(billTo.state),
        countryCode: toIso3166Alpha2(billTo.country),
      },
      email: blank(input.buyer.email) ?? blank(billTo.email),
      endpoint: endpointOf(input.buyer.endpoint?.scheme, input.buyer.endpoint?.id),
    },
    payment: {
      meansCode,
      remittance: invoice.invoiceNumber,
      iban: meansCode === '58' || meansCode === '30' ? iban : null,
      bic: meansCode === '58' || meansCode === '30' ? compactId(snapshot.payment.bic) : null,
      accountName:
        meansCode === '58' || meansCode === '30'
          ? (blank(snapshot.payment.accountHolder) ?? seller.name)
          : null,
      terms:
        payableCents > 0 && invoice.dueAt == null
          ? `${String(snapshot.payment.paymentTermsDays)} days net`
          : null,
    },
    lines,
    vat: [...vat.values()],
    totals: { lineNetCents, taxCents, grossCents, paidCents, payableCents },
    reverseCharge: input.reverseCharge,
  };
}

export type EInvoiceModelProblem =
  | 'seller_country_code'
  | 'seller_address'
  | 'seller_tax_id'
  | 'seller_email'
  | 'seller_phone'
  | 'buyer_country_code'
  | 'buyer_address'
  | 'buyer_email'
  | 'buyer_vat_id'
  | 'seller_endpoint'
  | 'buyer_endpoint'
  | 'buyer_legal_id'
  | 'tax_category'
  | 'exemption_reason'
  | 'no_lines'
  | 'totals_mismatch';

const XRECHNUNG: ReadonlySet<EInvoiceFormat> = new Set(['xrechnung_cii', 'xrechnung_ubl']);

/**
 * What the model misses for the format before any file is written: the
 * mandatory terms EN 16931 and XRechnung need from data the operator keeps,
 * and the sums against the invoice row (the e-invoice states what the PDF states).
 */
const ABN = /^\d{11}$/;
/** JP registered invoice issuer number (tekikaku seikyusho hakko jigyosha): T and 13 digits. */
const JP_REGISTRATION_NUMBER = /^T\d{13}$/;

function compactAbn(value: string | null): string {
  return value?.replace(/\s+/g, '') ?? '';
}

/** The seller's ABN (11 digits) among its registration and tax numbers, or null. */
export function australianBusinessNumber(
  seller: Pick<EInvoiceSeller, 'registrationId' | 'taxNumber'>,
): string | null {
  return [seller.registrationId, seller.taxNumber].map(compactAbn).find((v) => ABN.test(v)) ?? null;
}

/** The jurisdiction rules of the PINT specializations that need data the model may lack. */
function pintProblems(model: EInvoiceModel, format: EInvoiceFormat): EInvoiceModelProblem[] {
  const problems: EInvoiceModelProblem[] = [];
  const { seller, buyer } = model;
  const categories = new Set(model.vat.map((v) => v.category));
  if (format === 'pint_sg' && [...categories].some((c) => c !== 'S')) {
    // Singapore codes 0 % lines by their reason (ZR, ES33, ESN33, OS), which EVtivity does not know.
    problems.push('tax_category');
  }
  if ((format === 'pint_anz' || format === 'jp_pint') && categories.has('AE')) {
    problems.push('tax_category');
  }
  if (
    format === 'jp_pint' &&
    !JP_REGISTRATION_NUMBER.test(seller.vatId ?? seller.taxNumber ?? '')
  ) {
    problems.push('seller_tax_id');
  }
  if (format === 'pint_anz') {
    // aligned-ibr-001-aunz and -004-aunz: an Australian party states its ABN.
    if (seller.address.countryCode === 'AU' && australianBusinessNumber(seller) == null) {
      problems.push('seller_tax_id');
    }
    if (buyer.address.countryCode === 'AU' && !ABN.test(compactAbn(buyer.legalId))) {
      problems.push('buyer_legal_id');
    }
  }
  return problems;
}

export function einvoiceModelProblems(
  model: EInvoiceModel,
  detail: InvoiceRenderDetail,
  format: EInvoiceFormat,
): EInvoiceModelProblem[] {
  const problems: EInvoiceModelProblem[] = [];
  const add = (p: EInvoiceModelProblem): void => {
    if (!problems.includes(p)) problems.push(p);
  };
  const { seller, buyer } = model;
  if (seller.address.countryCode == null) add('seller_country_code');
  if (seller.address.city == null || seller.address.zip == null || seller.address.street == null) {
    add('seller_address');
  }
  if (seller.vatId == null && seller.taxNumber == null) add('seller_tax_id');
  if (buyer.address.countryCode == null) add('buyer_country_code');
  if (XRECHNUNG.has(format)) {
    if (seller.email == null) add('seller_email');
    if (seller.phone == null) add('seller_phone');
    if (buyer.email == null) add('buyer_email');
    if (buyer.address.city == null || buyer.address.zip == null) add('buyer_address');
  }
  if (EINVOICE_NETWORK_FORMATS.has(format)) {
    if (seller.endpoint == null) add('seller_endpoint');
    if (buyer.endpoint == null) add('buyer_endpoint');
    for (const p of pintProblems(model, format)) add(p);
  }
  if (model.lines.length === 0) add('no_lines');
  for (const v of model.vat) {
    if (v.category === 'E' && v.exemptionReason == null) add('exemption_reason');
    if (v.category === 'AE' && (seller.vatId == null || buyer.vatId == null)) add('buyer_vat_id');
  }
  const sign = model.kind === 'credit_note' ? -1 : 1;
  const { invoice } = detail;
  if (
    model.totals.lineNetCents !== sign * invoice.subtotalCents ||
    model.totals.taxCents !== sign * invoice.taxCents ||
    model.totals.grossCents !== sign * invoice.totalCents
  ) {
    add('totals_mismatch');
  }
  return problems;
}
