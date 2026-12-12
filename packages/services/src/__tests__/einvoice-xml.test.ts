// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { buildEInvoiceModel } from '../einvoice/model.js';
import { writeEInvoiceXml } from '../einvoice/formats.js';
import { amount, el, escapeXml, percent, text, xmlDocument } from '../einvoice/xml.js';
import { JP_PINT_PROFILE, PEPPOL_BIS_PROFILE, PINT_SG_PROFILE } from '../einvoice/ubl.js';
import {
  goldenCase,
  modelInput,
  peppolInput,
  reverseChargeCase,
} from './fixtures/einvoice-cases.js';
import type { PeppolFormat } from './fixtures/einvoice-cases.js';

describe('xml writer', () => {
  it('escapes markup and drops characters XML cannot hold', () => {
    expect(escapeXml(`a<b>&"c'\u0001`)).toBe('a&lt;b&gt;&amp;&quot;c&apos;');
  });

  it('keeps every character XML 1.0 allows at the edges of its ranges', () => {
    const kept = '\t\n\r \uD7FF\uE000\uFFFD\u{10000}\u{1F600}\u{10FFFF}';
    expect(escapeXml(kept)).toBe(kept);
  });

  it('drops the control, surrogate and non-character code points XML 1.0 forbids', () => {
    const lone = String.fromCharCode(0xd800);
    expect(escapeXml(`a\u0000\u0001\u0008\u000B\u000C\u001F${lone}\uFFFE\uFFFFb`)).toBe('ab');
  });

  it('drops empty optional elements', () => {
    expect(el('a', text('b', null), text('c', '  '))).toBeNull();
    const doc = xmlDocument(el('a', { x: '1&2' }, text('b', 'v'), el('c', text('d', null))));
    expect(doc.toString('utf8')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<a x="1&amp;2">\n  <b>v</b>\n</a>\n',
    );
  });

  it('writes amounts with two places and percentages without float noise', () => {
    expect(amount(0)).toBe('0.00');
    expect(amount(5)).toBe('0.05');
    expect(amount(-1234)).toBe('-12.34');
    expect(percent(19)).toBe('19');
    expect(percent(0.07 * 100)).toBe('7');
    expect(percent(7.5)).toBe('7.5');
  });
});

function xml(name: string, format: 'zugferd' | 'xrechnung_cii' | 'xrechnung_ubl'): string {
  const c = name === 'reverse-charge' ? reverseChargeCase() : goldenCase(name);
  const model = buildEInvoiceModel(modelInput(c, { reverseCharge: name === 'reverse-charge' }));
  return writeEInvoiceXml(model, format).toString('utf8');
}

describe('CII', () => {
  it('names the ZUGFeRD EN 16931 profile and no business process', () => {
    const doc = xml('driver-aggregated-en', 'zugferd');
    expect(doc).toContain('<ram:ID>urn:cen.eu:en16931:2017</ram:ID>');
    expect(doc).not.toContain('BusinessProcessSpecifiedDocumentContextParameter');
    expect(doc).toContain('<udt:DateTimeString format="102">20260604</udt:DateTimeString>');
    expect(doc).toContain('<ram:TaxTotalAmount currencyID="EUR">');
    expect(doc).toContain('<ram:IBANID>DE89370400440532013000</ram:IBANID>');
  });

  it('names the XRechnung 3.0 profile and business process', () => {
    const doc = xml('driver-aggregated-en', 'xrechnung_cii');
    expect(doc).toContain(
      '<ram:ID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</ram:ID>',
    );
    expect(doc).toContain('<ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID>');
  });

  it('states reverse charge as AE with its reason and code', () => {
    const doc = xml('reverse-charge', 'zugferd');
    expect(doc).toContain('<ram:CategoryCode>AE</ram:CategoryCode>');
    expect(doc).toContain('<ram:ExemptionReasonCode>VATEX-EU-AE</ram:ExemptionReasonCode>');
    expect(doc).toContain('<ram:ExemptionReason>Reverse charge</ram:ExemptionReason>');
  });
});

describe('UBL', () => {
  it('writes a credit note as a UBL CreditNote with its credited invoice and no due date', () => {
    const doc = xml('credit-note-of-paid', 'xrechnung_ubl');
    expect(doc).toContain(
      '<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"',
    );
    expect(doc).toContain('<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>');
    expect(doc).toContain('<cbc:CreditedQuantity unitCode="C62">1</cbc:CreditedQuantity>');
    expect(doc).toContain('<cbc:ID>INV-202605-0099</cbc:ID>');
    expect(doc).not.toContain('cbc:DueDate');
    expect(doc).not.toMatch(/currencyID="EUR">-/);
  });

  it('states a percent discount with its factor and base', () => {
    const doc = xml('fleet-discounted', 'xrechnung_ubl');
    expect(doc).toContain('<cbc:MultiplierFactorNumeric>12.5</cbc:MultiplierFactorNumeric>');
    expect(doc).toContain('<cbc:AllowanceChargeReason>Partner rate</cbc:AllowanceChargeReason>');
  });
});

describe('Peppol BIS and PINT UBL (Stage 5b)', () => {
  const fleet = goldenCase('fleet-by-driver');
  const xmlOf = (format: PeppolFormat, c = fleet): string =>
    writeEInvoiceXml(buildEInvoiceModel(peppolInput(c, format)), format).toString('utf8');

  it.each([
    [
      'peppol_bis',
      'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
      'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
    ],
    ['pint_anz', 'urn:peppol:pint:billing-1@aunz-1', 'urn:peppol:bis:billing'],
    ['pint_sg', 'urn:peppol:pint:billing-1@sg-1', 'urn:peppol:bis:billing'],
    ['jp_pint', 'urn:peppol:pint:billing-1@jp-1', 'urn:peppol:bis:billing'],
  ] satisfies Array<[PeppolFormat, string, string]>)(
    '%s states its customization and profile',
    (format, customization, profile) => {
      const xml = xmlOf(format);
      expect(xml).toContain(`<cbc:CustomizationID>${customization}</cbc:CustomizationID>`);
      expect(xml).toContain(`<cbc:ProfileID>${profile}</cbc:ProfileID>`);
    },
  );

  it('names both parties by their registered endpoint, never by email', () => {
    const xml = xmlOf('peppol_bis');
    expect(xml).toContain('<cbc:EndpointID schemeID="9930">DE123456789</cbc:EndpointID>');
    expect(xml).toContain('<cbc:EndpointID schemeID="0088">4000001123452</cbc:EndpointID>');
    expect(xml).not.toContain('schemeID="EM"');
    // XRechnung keeps the email address.
    const xr = writeEInvoiceXml(buildEInvoiceModel(modelInput(fleet)), 'xrechnung_ubl');
    expect(xr.toString('utf8')).toContain('schemeID="EM"');
  });

  it('uses the GST scheme and the ABN for an Australian seller and buyer (PINT A-NZ)', () => {
    const xml = xmlOf('pint_anz');
    expect(xml).toContain('<cbc:CompanyID schemeID="0151">51824753556</cbc:CompanyID>');
    expect(xml).toContain('<cbc:CompanyID schemeID="0151">47555222000</cbc:CompanyID>');
    expect(xml).toContain('<cbc:ID>GST</cbc:ID>');
    expect(xml).not.toContain('<cbc:ID>VAT</cbc:ID>');
  });

  it('codes the standard rate SR and adds a stable UUID (PINT SG)', () => {
    const xml = xmlOf('pint_sg');
    expect(xml).toMatch(/<cbc:ID>SR<\/cbc:ID>/);
    const uuid = /<cbc:UUID>([0-9a-f-]{36})<\/cbc:UUID>/.exec(xml)?.[1];
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(xmlOf('pint_sg')).toContain(`<cbc:UUID>${uuid ?? ''}</cbc:UUID>`);
    expect(xmlOf('peppol_bis')).not.toContain('<cbc:UUID>');
  });

  it('writes a JP credit note as an invoice with negative amounts and the credited invoice', () => {
    const note = goldenCase('credit-note-of-paid');
    const xml = xmlOf('jp_pint', note);
    expect(xml).toContain('<Invoice xmlns=');
    expect(xml).not.toContain('<CreditNote');
    expect(xml).toContain('<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>');
    expect(xml).toContain('<cac:BillingReference>');
    expect(xml).toMatch(/<cbc:InvoicedQuantity unitCode="C62">-1<\/cbc:InvoicedQuantity>/);
    expect(xml).toMatch(/<cbc:PayableAmount currencyID="JPY">-[0-9.]+<\/cbc:PayableAmount>/);
    // Peppol BIS keeps the CreditNote syntax.
    expect(xmlOf('peppol_bis', note)).toContain('<CreditNote');
  });

  it('codes a JP 8 % line AA and a 10 % line S', () => {
    expect(JP_PINT_PROFILE.categoryCode('S', 8)).toBe('AA');
    expect(JP_PINT_PROFILE.categoryCode('S', 10)).toBe('S');
    expect(PINT_SG_PROFILE.categoryCode('S', 9)).toBe('SR');
    expect(PEPPOL_BIS_PROFILE.categoryCode('AE', 0)).toBe('AE');
  });
});
