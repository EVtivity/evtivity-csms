// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { buildEInvoiceModel, einvoiceDate, einvoiceModelProblems } from '../einvoice/model.js';
import {
  REVERSE_CHARGE_NOTE,
  ZERO_RATE_NOTE,
  goldenCase,
  modelInput,
  reverseChargeCase,
  snapshotOf,
} from './fixtures/einvoice-cases.js';

describe('buildEInvoiceModel', () => {
  it('maps a driver invoice to the EN 16931 terms', () => {
    const c = goldenCase('driver-aggregated-en');
    const model = buildEInvoiceModel(modelInput(c));
    expect(model).toMatchObject({
      kind: 'invoice',
      typeCode: '380',
      number: 'INV-202606-0001',
      issueDate: '2026-06-04',
      dueDate: '2026-06-18',
      currency: 'EUR',
      buyerReference: 'drv_g',
      precedingInvoice: null,
      period: { start: '2026-05-03', end: '2026-05-28' },
      notes: [],
      seller: {
        name: 'Acme Charging GmbH',
        vatId: 'DE123456789',
        taxNumber: '12/345/67890',
        registrationId: 'HRB 12345',
        address: { street: 'Hauptstrasse 1', city: 'Berlin', zip: '10115', countryCode: 'DE' },
        email: 'billing@acme.example',
        phone: '+49 30 1234567',
      },
      buyer: {
        name: 'Jana Weber',
        vatId: null,
        address: { countryCode: 'DE', city: 'Potsdam', zip: '14467' },
        email: 'ap@northwind.example',
      },
      payment: {
        meansCode: '58',
        remittance: 'INV-202606-0001',
        iban: 'DE89370400440532013000',
        bic: 'COBADEFFXXX',
        accountName: 'Acme Charging GmbH',
        terms: null,
      },
      reverseCharge: false,
    });
    expect(model.lines).toHaveLength(5);
    expect(model.lines[0]).toMatchObject({
      id: '1',
      quantity: 1,
      unitCode: 'C62',
      priceCents: 1840,
      netCents: 1840,
      category: 'S',
      ratePercent: 19,
      taxCents: 350,
      allowance: null,
    });
    expect(model.vat).toEqual([
      expect.objectContaining({ category: 'S', ratePercent: 19, taxableCents: 4600 }),
      expect.objectContaining({ category: 'S', ratePercent: 7, taxableCents: 960 }),
    ]);
    const { invoice } = c.detail;
    expect(model.totals).toEqual({
      lineNetCents: invoice.subtotalCents,
      taxCents: invoice.taxCents,
      grossCents: invoice.totalCents,
      paidCents: 0,
      payableCents: invoice.totalCents,
    });
    expect(einvoiceModelProblems(model, c.detail, 'xrechnung_cii')).toEqual([]);
  });

  it('describes lines in the invoice language and keeps session facts', () => {
    const model = buildEInvoiceModel(modelInput(goldenCase('description-parts')));
    expect(model.lines[0]).toMatchObject({
      period: { start: '2026-05-04', end: '2026-05-04' },
      attributes: [{ name: 'kWh', value: '11.345' }],
    });
    const de = buildEInvoiceModel(modelInput(goldenCase('driver-aggregated-de')));
    const en = buildEInvoiceModel(modelInput(goldenCase('driver-aggregated-en')));
    expect(de.lines[0]?.name).not.toBe(en.lines[0]?.name);
  });

  it('states a fleet discount as a line allowance on the list price', () => {
    const c = goldenCase('fleet-discounted');
    const model = buildEInvoiceModel(modelInput(c));
    for (const [i, line] of model.lines.entries()) {
      const stored = c.detail.lineItems[i];
      expect(line.priceCents).toBe(stored?.listNetCents);
      expect(line.allowance).toEqual({
        amountCents: stored?.discountCents,
        percent: 12.5,
        baseCents: stored?.listNetCents,
        reason: 'Partner rate',
      });
      expect(line.netCents).toBe(line.priceCents - (line.allowance?.amountCents ?? 0));
    }
    expect(einvoiceModelProblems(model, c.detail, 'zugferd')).toEqual([]);
  });

  it('states a fixed discount by its amount only', () => {
    const c = goldenCase('fleet-discounted');
    const lines = c.detail.lineItems.map((l) => ({
      ...l,
      discountKind: 'fixed' as const,
      discountPercent: null,
      discountFixedCents: 50,
    }));
    const model = buildEInvoiceModel(
      modelInput({ ...c, detail: { ...c.detail, lineItems: lines } }),
    );
    expect(model.lines[0]?.allowance).toEqual({
      amountCents: lines[0]?.discountCents,
      percent: null,
      baseCents: null,
      reason: 'Partner rate',
    });
  });

  it('turns a credit note positive with the credited invoice and the reason', () => {
    const c = goldenCase('credit-note-of-paid');
    const model = buildEInvoiceModel(modelInput(c));
    expect(model.typeCode).toBe('381');
    expect(model.precedingInvoice).toEqual({ number: 'INV-202605-0099', issueDate: '2026-05-30' });
    expect(model.notes).toEqual(['Wrong tariff applied']);
    expect(model.lines.map((l) => l.netCents)).toEqual([1840, 250]);
    expect(model.totals.grossCents).toBe(-c.detail.invoice.totalCents);
    expect(model.totals.payableCents).toBe(model.totals.grossCents);
    expect(model.payment).toMatchObject({ meansCode: '1', iban: null });
    expect(einvoiceModelProblems(model, c.detail, 'zugferd')).toEqual([]);
  });

  it('marks a card-paid invoice paid without a card payment means', () => {
    const c = goldenCase('paid-by-card');
    const model = buildEInvoiceModel(
      modelInput(c, { snapshot: { ...snapshotOf(c), statusAtIssue: 'paid' } }),
    );
    expect(model.payment).toMatchObject({ meansCode: '1', iban: null });
    expect(model.totals.paidCents).toBe(c.detail.invoice.totalCents);
    expect(model.totals.payableCents).toBe(0);
  });

  it('states a 0 % line exempt with the template note, and needs the note', () => {
    const c = goldenCase('zero-rate-line');
    const model = buildEInvoiceModel(modelInput(c));
    expect(model.vat).toContainEqual({
      category: 'E',
      ratePercent: 0,
      taxableCents: 200,
      taxCents: 0,
      exemptionReason: ZERO_RATE_NOTE,
      exemptionReasonCode: null,
    });
    expect(einvoiceModelProblems(model, c.detail, 'zugferd')).toEqual([]);
    const withoutNote = buildEInvoiceModel(
      modelInput(c, { document: DEFAULT_INVOICE_DOCUMENTS.classic }),
    );
    expect(einvoiceModelProblems(withoutNote, c.detail, 'zugferd')).toEqual(['exemption_reason']);
  });

  it('states reverse charge as category AE with the note and both VAT ids', () => {
    const c = reverseChargeCase();
    const model = buildEInvoiceModel(modelInput(c, { reverseCharge: true }));
    expect(model.reverseCharge).toBe(true);
    expect(model.notes).toEqual([REVERSE_CHARGE_NOTE]);
    expect(model.buyer.vatId).toBe('FR40303265045');
    expect(model.vat).toEqual([
      {
        category: 'AE',
        ratePercent: 0,
        taxableCents: 3500,
        taxCents: 0,
        exemptionReason: REVERSE_CHARGE_NOTE,
        exemptionReasonCode: 'VATEX-EU-AE',
      },
    ]);
    expect(einvoiceModelProblems(model, c.detail, 'xrechnung_ubl')).toEqual([]);
    const noBuyerVat = buildEInvoiceModel(
      modelInput(c, {
        reverseCharge: true,
        snapshot: { ...snapshotOf(c), billTo: { ...c.billTo, taxId: '12345' } },
      }),
    );
    expect(noBuyerVat.buyer).toMatchObject({ vatId: null, legalId: '12345' });
    expect(einvoiceModelProblems(noBuyerVat, c.detail, 'zugferd')).toEqual(['buyer_vat_id']);
  });

  it('takes the customer reference and falls back to the customer id', () => {
    const c = goldenCase('fleet-by-driver');
    expect(buildEInvoiceModel(modelInput(c)).buyerReference).toBe('flt_g');
    expect(
      buildEInvoiceModel(modelInput(c, { buyer: { reference: '04011000-12345-34', email: null } }))
        .buyerReference,
    ).toBe('04011000-12345-34');
  });
});

describe('einvoiceModelProblems', () => {
  it('names the seller and buyer data a file cannot do without', () => {
    const c = goldenCase('driver-aggregated-en');
    const snapshot = snapshotOf(c, {
      'company.country': 'Atlantis',
      'company.invoicePhone': '',
      'company.invoiceEmail': '',
      'company.vatId': '',
      'company.taxNumber': '',
    });
    const model = buildEInvoiceModel(
      modelInput(c, {
        snapshot: { ...snapshot, billTo: { ...c.billTo, country: null, email: null } },
        buyer: { reference: null, email: null },
      }),
    );
    expect(einvoiceModelProblems(model, c.detail, 'zugferd')).toEqual([
      'seller_country_code',
      'seller_tax_id',
      'buyer_country_code',
    ]);
    expect(einvoiceModelProblems(model, c.detail, 'xrechnung_cii')).toEqual([
      'seller_country_code',
      'seller_tax_id',
      'buyer_country_code',
      'seller_email',
      'seller_phone',
      'buyer_email',
    ]);
  });

  it('refuses a model whose sums differ from the invoice', () => {
    const c = goldenCase('driver-aggregated-en');
    const model = buildEInvoiceModel(modelInput(c));
    const changed = {
      ...c.detail,
      invoice: { ...c.detail.invoice, totalCents: c.detail.invoice.totalCents + 1 },
    };
    expect(einvoiceModelProblems(model, changed, 'zugferd')).toEqual(['totals_mismatch']);
  });
});

describe('Peppol and PINT model problems (Stage 5b)', () => {
  const c = goldenCase('fleet-by-driver');
  const withEndpoints = (overrides: Parameters<typeof modelInput>[1] = {}) =>
    buildEInvoiceModel(
      modelInput(c, {
        snapshot: snapshotOf(c, {
          'company.einvoiceEndpointScheme': '9930',
          'company.einvoiceEndpointId': 'DE123456789',
        }),
        buyer: {
          reference: null,
          email: 'ap@northwind.example',
          endpoint: { scheme: '0088', id: '4000001123452' },
        },
        ...overrides,
      }),
    );

  it('reads both registered endpoints into the model', () => {
    const model = withEndpoints();
    expect(model.seller.endpoint).toEqual({ scheme: '9930', id: 'DE123456789' });
    expect(model.buyer.endpoint).toEqual({ scheme: '0088', id: '4000001123452' });
    expect(einvoiceModelProblems(model, c.detail, 'peppol_bis')).toEqual([]);
  });

  it('refuses a Peppol or PINT file without the registered endpoints, never the others', () => {
    const model = buildEInvoiceModel(modelInput(c));
    for (const format of ['peppol_bis', 'pint_anz', 'pint_sg', 'jp_pint'] as const) {
      expect(einvoiceModelProblems(model, c.detail, format)).toEqual(
        expect.arrayContaining(['seller_endpoint', 'buyer_endpoint']),
      );
    }
    expect(einvoiceModelProblems(model, c.detail, 'zugferd')).not.toContain('seller_endpoint');
    expect(einvoiceModelProblems(model, c.detail, 'xrechnung_ubl')).not.toContain('buyer_endpoint');
  });

  it('refuses an endpoint scheme that is not an EAS code', () => {
    const model = buildEInvoiceModel(
      modelInput(c, {
        snapshot: snapshotOf(c, {
          'company.einvoiceEndpointScheme': 'EM',
          'company.einvoiceEndpointId': 'billing@acme.example',
        }),
      }),
    );
    expect(model.seller.endpoint).toBeNull();
  });

  it('refuses a PINT SG file with a category Singapore has no code for', () => {
    const zero = goldenCase('zero-rate-line');
    const model = buildEInvoiceModel(
      modelInput(zero, {
        snapshot: snapshotOf(zero, {
          'company.einvoiceEndpointScheme': '0195',
          'company.einvoiceEndpointId': 'SGUEN201912345A',
        }),
        buyer: { reference: null, email: null, endpoint: { scheme: '0195', id: 'SGUEN1' } },
      }),
    );
    expect(einvoiceModelProblems(model, zero.detail, 'pint_sg')).toEqual(['tax_category']);
    expect(einvoiceModelProblems(model, zero.detail, 'peppol_bis')).toEqual([]);
  });

  it('refuses a JP PINT file whose seller has no registered invoice issuer number', () => {
    const model = withEndpoints();
    expect(einvoiceModelProblems(model, c.detail, 'jp_pint')).toEqual(['seller_tax_id']);
    const registered = withEndpoints({
      snapshot: snapshotOf(c, {
        'company.vatId': '',
        'company.taxNumber': 'T1234567890123',
        'company.einvoiceEndpointScheme': '0188',
        'company.einvoiceEndpointId': '1234567890123',
      }),
    });
    expect(einvoiceModelProblems(registered, c.detail, 'jp_pint')).toEqual([]);
  });

  it('refuses a PINT A-NZ file to an Australian buyer without an ABN', () => {
    const au = { ...c, billTo: { ...c.billTo, country: 'AU', taxId: null } };
    const model = withEndpoints({
      snapshot: snapshotOf(au, {
        'company.country': 'AU',
        'company.vatId': '',
        'company.taxNumber': '51824753556',
        'company.einvoiceEndpointScheme': '0151',
        'company.einvoiceEndpointId': '51824753556',
      }),
    });
    expect(einvoiceModelProblems(model, c.detail, 'pint_anz')).toEqual(['buyer_legal_id']);
  });
});

describe('e-invoice dates follow the PDF date rule (review L1)', () => {
  it('writes the UTC date whatever the host time zone', () => {
    const before = process.env['TZ'];
    process.env['TZ'] = 'Europe/Berlin';
    try {
      expect(einvoiceDate('2026-12-31T23:30:00Z', null)).toBe('2026-12-31');
      expect(einvoiceDate(new Date('2027-01-01T00:30:00Z'), null)).toBe('2027-01-01');
    } finally {
      if (before == null) delete process.env['TZ'];
      else process.env['TZ'] = before;
    }
  });
});
