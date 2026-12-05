// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { australianBusinessNumber } from './model.js';
import type { EInvoiceAddress, EInvoiceModel, EInvoiceVatCategory } from './model.js';
import { XRECHNUNG_3_GUIDELINE, XRECHNUNG_BUSINESS_PROCESS } from './cii.js';
import { amount, el, percent, text, xmlDocument } from './xml.js';
import type { XmlNode } from './xml.js';

/**
 * OASIS UBL 2.1 Invoice and CreditNote per EN 16931-3-2, in the profiles of
 * XRechnung, Peppol BIS Billing 3.0 and Peppol PINT (A-NZ, SG, JP).
 */

export interface UblProfile {
  /** BT-24. */
  customization: string;
  /** BT-23. */
  profile: string;
  /** Peppol and PINT name both parties by a registered endpoint; XRechnung by the email (EM). */
  registeredEndpoints: boolean;
  /** The tax scheme id: VAT, or GST (PINT A-NZ and SG). */
  taxScheme: 'VAT' | 'GST';
  /** JP PINT has no credit note syntax: a credit note is an Invoice with negative amounts. */
  creditNoteAsInvoice: boolean;
  /**
   * PINT: the seller's national tax registration (ABN, GST number, JP registered
   * invoice issuer number) is its tax id under the profile's scheme when it has
   * no VAT ID; the EN 16931 profiles state it as a tax number (scheme FC).
   */
  nationalTaxIdAsTaxScheme: boolean;
  /** BT-30 and BT-47: the legal registration id of each party, with its scheme when the profile names one. */
  sellerLegalId: (seller: EInvoiceModel['seller']) => LegalId;
  buyerLegalId: (buyer: EInvoiceModel['buyer']) => LegalId;
  /** PINT SG: the universally unique invoice identifier (BT-SG-003). */
  documentUuid: boolean;
  /** The tax category code of the profile's jurisdiction for an EN 16931 category and rate. */
  categoryCode: (category: EInvoiceVatCategory, ratePercent: number) => string;
}

const EN16931_CATEGORY = (category: EInvoiceVatCategory): string => category;

interface LegalId {
  id: string | null;
  scheme: string | null;
}

const SELLER_REGISTRATION = (seller: EInvoiceModel['seller']): LegalId => ({
  id: seller.registrationId,
  scheme: null,
});
const BUYER_LEGAL_ID = (buyer: EInvoiceModel['buyer']): LegalId => ({
  id: buyer.legalId,
  scheme: null,
});

/** EAS 0151: the Australian Business Number. */
const ABN_SCHEME = '0151';

function legalId(value: LegalId): XmlNode {
  return text('cbc:CompanyID', value.id, value.scheme != null ? { schemeID: value.scheme } : {});
}

/**
 * A stable UUID of the invoice (the same file every time it is made): the
 * SHA-256 of the seller endpoint, the number and the issue date, shaped as a
 * version 4 UUID.
 */
function documentUuid(model: EInvoiceModel): string {
  const key = `${model.seller.endpoint?.scheme ?? ''}:${model.seller.endpoint?.id ?? model.seller.name}|${model.number}|${model.issueDate}`;
  const hex = createHash('sha256').update(key).digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const XRECHNUNG_UBL_PROFILE: UblProfile = {
  customization: XRECHNUNG_3_GUIDELINE,
  profile: XRECHNUNG_BUSINESS_PROCESS,
  registeredEndpoints: false,
  taxScheme: 'VAT',
  nationalTaxIdAsTaxScheme: false,
  creditNoteAsInvoice: false,
  categoryCode: EN16931_CATEGORY,
  sellerLegalId: SELLER_REGISTRATION,
  buyerLegalId: BUYER_LEGAL_ID,
  documentUuid: false,
};

/** Peppol BIS Billing 3.0 (3.0.22). */
export const PEPPOL_BIS_PROFILE: UblProfile = {
  customization: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
  profile: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  registeredEndpoints: true,
  taxScheme: 'VAT',
  nationalTaxIdAsTaxScheme: false,
  creditNoteAsInvoice: false,
  categoryCode: EN16931_CATEGORY,
  sellerLegalId: SELLER_REGISTRATION,
  buyerLegalId: BUYER_LEGAL_ID,
  documentUuid: false,
};

const PINT_PROFILE = 'urn:peppol:bis:billing';

/** PINT A-NZ Billing 1.1.3. */
export const PINT_ANZ_PROFILE: UblProfile = {
  customization: 'urn:peppol:pint:billing-1@aunz-1',
  profile: PINT_PROFILE,
  registeredEndpoints: true,
  taxScheme: 'GST',
  nationalTaxIdAsTaxScheme: true,
  creditNoteAsInvoice: false,
  categoryCode: EN16931_CATEGORY,
  // aligned-ibr-001-aunz and -004-aunz: an Australian party is named by its ABN.
  sellerLegalId: (seller) =>
    seller.address.countryCode === 'AU'
      ? { id: australianBusinessNumber(seller), scheme: ABN_SCHEME }
      : SELLER_REGISTRATION(seller),
  buyerLegalId: (buyer) =>
    buyer.address.countryCode === 'AU' && buyer.legalId != null
      ? { id: buyer.legalId.replace(/\s+/g, ''), scheme: ABN_SCHEME }
      : BUYER_LEGAL_ID(buyer),
  documentUuid: false,
};

/** PINT SG Billing 1.4.1. */
export const PINT_SG_PROFILE: UblProfile = {
  customization: 'urn:peppol:pint:billing-1@sg-1',
  profile: PINT_PROFILE,
  registeredEndpoints: true,
  taxScheme: 'GST',
  nationalTaxIdAsTaxScheme: true,
  creditNoteAsInvoice: false,
  // Singapore codes: SR standard-rated; the model refuses other categories for PINT SG.
  categoryCode: (category) => (category === 'S' ? 'SR' : category),
  sellerLegalId: SELLER_REGISTRATION,
  buyerLegalId: BUYER_LEGAL_ID,
  documentUuid: true,
};

/** JP PINT 1.1.3. */
export const JP_PINT_PROFILE: UblProfile = {
  customization: 'urn:peppol:pint:billing-1@jp-1',
  profile: PINT_PROFILE,
  registeredEndpoints: true,
  taxScheme: 'VAT',
  nationalTaxIdAsTaxScheme: true,
  creditNoteAsInvoice: true,
  // Japan: AA is the reduced 8 % rate, S the standard 10 % rate.
  categoryCode: (category, ratePercent) =>
    category === 'S' && ratePercent === 8 ? 'AA' : category,
  sellerLegalId: SELLER_REGISTRATION,
  buyerLegalId: BUYER_LEGAL_ID,
  documentUuid: false,
};

const NS_CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
const NS_CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';

function address(a: EInvoiceAddress): XmlNode {
  return el(
    'cac:PostalAddress',
    text('cbc:StreetName', a.street),
    text('cbc:CityName', a.city),
    text('cbc:PostalZone', a.zip),
    text('cbc:CountrySubentity', a.state),
    el('cac:Country', text('cbc:IdentificationCode', a.countryCode)),
  );
}

function taxScheme(companyId: string | null, scheme: string): XmlNode {
  if (companyId == null) return null;
  return el(
    'cac:PartyTaxScheme',
    text('cbc:CompanyID', companyId),
    el('cac:TaxScheme', text('cbc:ID', scheme)),
  );
}

function endpoint(
  party: { email: string | null; endpoint: { scheme: string; id: string } | null },
  profile: UblProfile,
): XmlNode {
  if (profile.registeredEndpoints) {
    return party.endpoint != null
      ? text('cbc:EndpointID', party.endpoint.id, { schemeID: party.endpoint.scheme })
      : null;
  }
  return text('cbc:EndpointID', party.email, { schemeID: 'EM' });
}

function sellerTaxSchemes(s: EInvoiceModel['seller'], profile: UblProfile): XmlNode[] {
  if (profile.nationalTaxIdAsTaxScheme) {
    return [taxScheme(s.vatId ?? s.taxNumber, profile.taxScheme)];
  }
  return [taxScheme(s.vatId, profile.taxScheme), taxScheme(s.taxNumber, 'FC')];
}

function seller(model: EInvoiceModel, profile: UblProfile): XmlNode {
  const s = model.seller;
  return el(
    'cac:AccountingSupplierParty',
    el(
      'cac:Party',
      endpoint(s, profile),
      address(s.address),
      ...sellerTaxSchemes(s, profile),
      el(
        'cac:PartyLegalEntity',
        text('cbc:RegistrationName', s.name),
        legalId(profile.sellerLegalId(s)),
      ),
      el(
        'cac:Contact',
        text('cbc:Name', s.name),
        text('cbc:Telephone', s.phone),
        text('cbc:ElectronicMail', s.email),
      ),
    ),
  );
}

function buyer(model: EInvoiceModel, profile: UblProfile): XmlNode {
  const b = model.buyer;
  return el(
    'cac:AccountingCustomerParty',
    el(
      'cac:Party',
      endpoint(b, profile),
      address(b.address),
      taxScheme(b.vatId, profile.taxScheme),
      el(
        'cac:PartyLegalEntity',
        text('cbc:RegistrationName', b.name),
        legalId(profile.buyerLegalId(b)),
      ),
    ),
  );
}

function taxCategory(
  name: 'cac:TaxCategory' | 'cac:ClassifiedTaxCategory',
  category: string,
  rate: number,
  reasonCode: string | null,
  reason: string | null,
  scheme: UblProfile['taxScheme'],
): XmlNode {
  return el(
    name,
    text('cbc:ID', category),
    text('cbc:Percent', percent(rate)),
    text('cbc:TaxExemptionReasonCode', reasonCode),
    text('cbc:TaxExemptionReason', reason),
    el('cac:TaxScheme', text('cbc:ID', scheme)),
  );
}

function period(name: string, p: { start: string; end: string } | null): XmlNode {
  if (p == null) return null;
  return el(name, text('cbc:StartDate', p.start), text('cbc:EndDate', p.end));
}

/**
 * The UBL XML of the model in a profile. A credit note is a CreditNote (type
 * 381, positive amounts), or for JP PINT an Invoice (380) whose amounts are
 * negative, with the credited invoice as BT-25.
 */
export function writeUbl(
  model: EInvoiceModel,
  profile: UblProfile = XRECHNUNG_UBL_PROFILE,
): Buffer {
  const asInvoice = model.kind === 'credit_note' && profile.creditNoteAsInvoice;
  const credit = model.kind === 'credit_note' && !asInvoice;
  const root = credit ? 'CreditNote' : 'Invoice';
  const cur = { currencyID: model.currency };
  // A credit note written as an invoice states its amounts negative.
  const sign = asInvoice ? -1 : 1;
  const money = (cents: number): string => amount(sign * cents);
  const t = model.totals;
  const scheme = profile.taxScheme;
  const lines = model.lines.map((line) =>
    el(
      credit ? 'cac:CreditNoteLine' : 'cac:InvoiceLine',
      text('cbc:ID', line.id),
      text(credit ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity', String(sign * line.quantity), {
        unitCode: line.unitCode,
      }),
      text('cbc:LineExtensionAmount', money(line.netCents), cur),
      period('cac:InvoicePeriod', line.period),
      line.allowance != null
        ? el(
            'cac:AllowanceCharge',
            text('cbc:ChargeIndicator', 'false'),
            text('cbc:AllowanceChargeReason', line.allowance.reason),
            text(
              'cbc:MultiplierFactorNumeric',
              line.allowance.percent != null ? percent(line.allowance.percent) : null,
            ),
            text('cbc:Amount', money(line.allowance.amountCents), cur),
            text(
              'cbc:BaseAmount',
              line.allowance.baseCents != null ? money(line.allowance.baseCents) : null,
              cur,
            ),
          )
        : null,
      el(
        'cac:Item',
        text('cbc:Name', line.name),
        taxCategory(
          'cac:ClassifiedTaxCategory',
          profile.categoryCode(line.category, line.ratePercent),
          line.ratePercent,
          null,
          null,
          scheme,
        ),
        ...line.attributes.map((a) =>
          el('cac:AdditionalItemProperty', text('cbc:Name', a.name), text('cbc:Value', a.value)),
        ),
      ),
      el('cac:Price', text('cbc:PriceAmount', amount(line.priceCents), cur)),
    ),
  );
  const p = model.payment;
  return xmlDocument(
    el(
      root,
      {
        xmlns: `urn:oasis:names:specification:ubl:schema:xsd:${root}-2`,
        'xmlns:cac': NS_CAC,
        'xmlns:cbc': NS_CBC,
      },
      text('cbc:CustomizationID', profile.customization),
      text('cbc:ProfileID', profile.profile),
      text('cbc:ID', model.number),
      profile.documentUuid ? text('cbc:UUID', documentUuid(model)) : null,
      text('cbc:IssueDate', model.issueDate),
      credit ? null : text('cbc:DueDate', model.dueDate),
      text(
        credit ? 'cbc:CreditNoteTypeCode' : 'cbc:InvoiceTypeCode',
        asInvoice ? '380' : model.typeCode,
      ),
      ...model.notes.map((n) => text('cbc:Note', n)),
      text('cbc:DocumentCurrencyCode', model.currency),
      text('cbc:BuyerReference', model.buyerReference),
      period('cac:InvoicePeriod', model.period),
      model.precedingInvoice != null
        ? el(
            'cac:BillingReference',
            el(
              'cac:InvoiceDocumentReference',
              text('cbc:ID', model.precedingInvoice.number),
              text('cbc:IssueDate', model.precedingInvoice.issueDate),
            ),
          )
        : null,
      seller(model, profile),
      buyer(model, profile),
      el(
        'cac:PaymentMeans',
        text('cbc:PaymentMeansCode', p.meansCode),
        text('cbc:PaymentID', p.remittance),
        el(
          'cac:PayeeFinancialAccount',
          text('cbc:ID', p.iban),
          text('cbc:Name', p.accountName),
          el('cac:FinancialInstitutionBranch', text('cbc:ID', p.bic)),
        ),
      ),
      el('cac:PaymentTerms', text('cbc:Note', p.terms)),
      el(
        'cac:TaxTotal',
        text('cbc:TaxAmount', money(t.taxCents), cur),
        ...model.vat.map((v) =>
          el(
            'cac:TaxSubtotal',
            text('cbc:TaxableAmount', money(v.taxableCents), cur),
            text('cbc:TaxAmount', money(v.taxCents), cur),
            taxCategory(
              'cac:TaxCategory',
              profile.categoryCode(v.category, v.ratePercent),
              v.ratePercent,
              v.exemptionReasonCode,
              v.exemptionReason,
              scheme,
            ),
          ),
        ),
      ),
      el(
        'cac:LegalMonetaryTotal',
        text('cbc:LineExtensionAmount', money(t.lineNetCents), cur),
        text('cbc:TaxExclusiveAmount', money(t.lineNetCents), cur),
        text('cbc:TaxInclusiveAmount', money(t.grossCents), cur),
        text('cbc:PrepaidAmount', t.paidCents !== 0 ? money(t.paidCents) : null, cur),
        text('cbc:PayableAmount', money(t.payableCents), cur),
      ),
      ...lines,
    ),
  );
}
