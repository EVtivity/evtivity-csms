// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { EInvoiceAddress, EInvoiceModel } from './model.js';
import { amount, el, percent, text, xmlDocument } from './xml.js';
import type { XmlNode } from './xml.js';

/**
 * UN/CEFACT Cross Industry Invoice (D16B) per EN 16931-3-3, the syntax of
 * ZUGFeRD / Factur-X and of XRechnung CII.
 */

/** BT-24 of ZUGFeRD 2.x and Factur-X 1.x, profile EN 16931 (COMFORT). */
export const CII_GUIDELINE_EN16931 = 'urn:cen.eu:en16931:2017';
/** BT-24 of XRechnung 3.0. */
export const XRECHNUNG_3_GUIDELINE =
  'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
/** BT-23 of XRechnung 3.0. */
export const XRECHNUNG_BUSINESS_PROCESS = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

export interface CiiProfile {
  guideline: string;
  businessProcess: string | null;
}

const NS = {
  'xmlns:rsm': 'urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100',
  'xmlns:ram': 'urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100',
  'xmlns:qdt': 'urn:un:unece:uncefact:data:standard:QualifiedDataType:100',
  'xmlns:udt': 'urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100',
};

function date102(value: string): string {
  return value.replace(/-/g, '');
}

function dateTime(name: string, value: string | null): XmlNode {
  if (value == null) return null;
  return el(name, text('udt:DateTimeString', date102(value), { format: '102' }));
}

function address(a: EInvoiceAddress): XmlNode {
  return el(
    'ram:PostalTradeAddress',
    text('ram:PostcodeCode', a.zip),
    text('ram:LineOne', a.street),
    text('ram:CityName', a.city),
    text('ram:CountryID', a.countryCode),
    text('ram:CountrySubDivisionName', a.state),
  );
}

function taxRegistration(id: string | null, scheme: 'VA' | 'FC'): XmlNode {
  return el('ram:SpecifiedTaxRegistration', text('ram:ID', id, { schemeID: scheme }));
}

function period(name: string, p: { start: string; end: string } | null): XmlNode {
  if (p == null) return null;
  return el(name, dateTime('ram:StartDateTime', p.start), dateTime('ram:EndDateTime', p.end));
}

function lineItems(model: EInvoiceModel): XmlNode[] {
  return model.lines.map((line) =>
    el(
      'ram:IncludedSupplyChainTradeLineItem',
      el('ram:AssociatedDocumentLineDocument', text('ram:LineID', line.id)),
      el(
        'ram:SpecifiedTradeProduct',
        text('ram:Name', line.name),
        ...line.attributes.map((a) =>
          el(
            'ram:ApplicableProductCharacteristic',
            text('ram:Description', a.name),
            text('ram:Value', a.value),
          ),
        ),
      ),
      el(
        'ram:SpecifiedLineTradeAgreement',
        el('ram:NetPriceProductTradePrice', text('ram:ChargeAmount', amount(line.priceCents))),
      ),
      el(
        'ram:SpecifiedLineTradeDelivery',
        text('ram:BilledQuantity', String(line.quantity), { unitCode: line.unitCode }),
      ),
      el(
        'ram:SpecifiedLineTradeSettlement',
        el(
          'ram:ApplicableTradeTax',
          text('ram:TypeCode', 'VAT'),
          text('ram:CategoryCode', line.category),
          text('ram:RateApplicablePercent', percent(line.ratePercent)),
        ),
        period('ram:BillingSpecifiedPeriod', line.period),
        line.allowance != null
          ? el(
              'ram:SpecifiedTradeAllowanceCharge',
              el('ram:ChargeIndicator', text('udt:Indicator', 'false')),
              text(
                'ram:CalculationPercent',
                line.allowance.percent != null ? percent(line.allowance.percent) : null,
              ),
              text(
                'ram:BasisAmount',
                line.allowance.baseCents != null ? amount(line.allowance.baseCents) : null,
              ),
              text('ram:ActualAmount', amount(line.allowance.amountCents)),
              text('ram:Reason', line.allowance.reason),
            )
          : null,
        el(
          'ram:SpecifiedTradeSettlementLineMonetarySummation',
          text('ram:LineTotalAmount', amount(line.netCents)),
        ),
      ),
    ),
  );
}

function sellerParty(model: EInvoiceModel): XmlNode {
  const s = model.seller;
  return el(
    'ram:SellerTradeParty',
    text('ram:Name', s.name),
    el('ram:SpecifiedLegalOrganization', text('ram:ID', s.registrationId)),
    el(
      'ram:DefinedTradeContact',
      text('ram:PersonName', s.name),
      el('ram:TelephoneUniversalCommunication', text('ram:CompleteNumber', s.phone)),
      el('ram:EmailURIUniversalCommunication', text('ram:URIID', s.email)),
    ),
    address(s.address),
    el('ram:URIUniversalCommunication', text('ram:URIID', s.email, { schemeID: 'EM' })),
    taxRegistration(s.vatId, 'VA'),
    taxRegistration(s.taxNumber, 'FC'),
  );
}

function buyerParty(model: EInvoiceModel): XmlNode {
  const b = model.buyer;
  return el(
    'ram:BuyerTradeParty',
    text('ram:Name', b.name),
    el('ram:SpecifiedLegalOrganization', text('ram:ID', b.legalId)),
    address(b.address),
    el('ram:URIUniversalCommunication', text('ram:URIID', b.email, { schemeID: 'EM' })),
    taxRegistration(b.vatId, 'VA'),
  );
}

function paymentMeans(model: EInvoiceModel): XmlNode {
  const p = model.payment;
  return el(
    'ram:SpecifiedTradeSettlementPaymentMeans',
    text('ram:TypeCode', p.meansCode),
    el(
      'ram:PayeePartyCreditorFinancialAccount',
      text('ram:IBANID', p.iban),
      text('ram:AccountName', p.accountName),
    ),
    el('ram:PayeeSpecifiedCreditorFinancialInstitution', text('ram:BICID', p.bic)),
  );
}

function headerSettlement(model: EInvoiceModel): XmlNode {
  const t = model.totals;
  return el(
    'ram:ApplicableHeaderTradeSettlement',
    text('ram:PaymentReference', model.payment.remittance),
    text('ram:InvoiceCurrencyCode', model.currency),
    paymentMeans(model),
    ...model.vat.map((v) =>
      el(
        'ram:ApplicableTradeTax',
        text('ram:CalculatedAmount', amount(v.taxCents)),
        text('ram:TypeCode', 'VAT'),
        text('ram:ExemptionReason', v.exemptionReason),
        text('ram:BasisAmount', amount(v.taxableCents)),
        text('ram:CategoryCode', v.category),
        text('ram:ExemptionReasonCode', v.exemptionReasonCode),
        text('ram:RateApplicablePercent', percent(v.ratePercent)),
      ),
    ),
    period('ram:BillingSpecifiedPeriod', model.period),
    el(
      'ram:SpecifiedTradePaymentTerms',
      text('ram:Description', model.payment.terms),
      dateTime('ram:DueDateDateTime', model.dueDate),
    ),
    el(
      'ram:SpecifiedTradeSettlementHeaderMonetarySummation',
      text('ram:LineTotalAmount', amount(t.lineNetCents)),
      text('ram:TaxBasisTotalAmount', amount(t.lineNetCents)),
      text('ram:TaxTotalAmount', amount(t.taxCents), { currencyID: model.currency }),
      text('ram:GrandTotalAmount', amount(t.grossCents)),
      text('ram:TotalPrepaidAmount', t.paidCents !== 0 ? amount(t.paidCents) : null),
      text('ram:DuePayableAmount', amount(t.payableCents)),
    ),
    model.precedingInvoice != null
      ? el(
          'ram:InvoiceReferencedDocument',
          text('ram:IssuerAssignedID', model.precedingInvoice.number),
          model.precedingInvoice.issueDate != null
            ? el(
                'ram:FormattedIssueDateTime',
                text('qdt:DateTimeString', date102(model.precedingInvoice.issueDate), {
                  format: '102',
                }),
              )
            : null,
        )
      : null,
  );
}

/** The CII XML of the model under the given profile. */
export function writeCii(model: EInvoiceModel, profile: CiiProfile): Buffer {
  return xmlDocument(
    el(
      'rsm:CrossIndustryInvoice',
      NS,
      el(
        'rsm:ExchangedDocumentContext',
        profile.businessProcess != null
          ? el(
              'ram:BusinessProcessSpecifiedDocumentContextParameter',
              text('ram:ID', profile.businessProcess),
            )
          : null,
        el('ram:GuidelineSpecifiedDocumentContextParameter', text('ram:ID', profile.guideline)),
      ),
      el(
        'rsm:ExchangedDocument',
        text('ram:ID', model.number),
        text('ram:TypeCode', model.typeCode),
        dateTime('ram:IssueDateTime', model.issueDate),
        ...model.notes.map((n) => el('ram:IncludedNote', text('ram:Content', n))),
      ),
      el(
        'rsm:SupplyChainTradeTransaction',
        ...lineItems(model),
        el(
          'ram:ApplicableHeaderTradeAgreement',
          text('ram:BuyerReference', model.buyerReference),
          sellerParty(model),
          buyerParty(model),
        ),
        // Mandatory in the schema even when it carries nothing.
        { name: 'ram:ApplicableHeaderTradeDelivery', attrs: {}, children: [], text: '' },
        headerSettlement(model),
      ),
    ),
  );
}
