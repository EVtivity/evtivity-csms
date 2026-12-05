// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// E-invoice inputs built from the golden renderer cases: the same invoices,
// snapshots and documents the PDF golden test renders. Fictional data.

import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { buildInvoiceSnapshot, readSnapshotSourcesFromSettings } from '../../invoice-snapshot.js';
import type { InvoiceSnapshotData } from '../../invoice-snapshot.js';
import type { EInvoiceModelInput } from '../../einvoice/model.js';
import { GOLDEN_SETTINGS, golLine, goldenCases } from './invoice-golden/cases.js';
import type { GoldenCase } from './invoice-golden/cases.js';

export const ZERO_RATE_NOTE = 'VAT exempt under § 4 Nr. 8 UStG';
export const REVERSE_CHARGE_NOTE = 'Reverse charge';

export function goldenCase(name: string): GoldenCase {
  const found = goldenCases().find((c) => c.name === name);
  if (found == null) throw new Error(`No golden case ${name}`);
  return found;
}

export function snapshotOf(
  c: GoldenCase,
  settings: Record<string, unknown> = {},
): InvoiceSnapshotData {
  return buildInvoiceSnapshot(
    readSnapshotSourcesFromSettings({ ...GOLDEN_SETTINGS, ...c.settings, ...settings }),
    {
      language: c.language,
      numberFormat: 'language',
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      statusAtIssue: c.statusAtIssue,
      paymentTermsDays: 14,
      templateRevisionId: null,
    },
  );
}

/** The classic document with an exemption note in every language. */
export function documentWithNote(): InvoiceTemplateDocument {
  const document = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
  for (const texts of Object.values(document.texts)) texts.zeroRateNote = ZERO_RATE_NOTE;
  return document;
}

export function modelInput(
  c: GoldenCase,
  overrides: Partial<EInvoiceModelInput> = {},
): EInvoiceModelInput {
  return {
    detail: c.detail,
    snapshot: snapshotOf(c),
    document: documentWithNote(),
    buyer: { reference: null, email: 'ap@northwind.example' },
    reverseCharge: false,
    reverseChargeNote: REVERSE_CHARGE_NOTE,
    ...overrides,
  };
}

/** A fleet invoice to a French business under reverse charge: every line at 0 %. */
export function reverseChargeCase(): GoldenCase {
  const base = goldenCase('fleet-by-driver');
  const lines = [
    golLine('session', 1000, 0, { sessionDate: '2026-05-04', energyWh: 11_234 }, 'ses_r1'),
    golLine('session', 2500, 0, { sessionDate: '2026-05-05', energyWh: 21_001 }, 'ses_r2'),
  ];
  const subtotal = lines.reduce((s, l) => s + l.totalCents, 0);
  const billTo = { ...base.billTo, country: 'FR', taxId: 'FR40303265045', city: 'Paris' };
  return {
    ...base,
    name: 'reverse-charge',
    billTo,
    detail: {
      ...base.detail,
      invoice: {
        ...base.detail.invoice,
        invoiceNumber: 'INV-202606-0020',
        billTo,
        subtotalCents: subtotal,
        taxCents: 0,
        totalCents: subtotal,
      },
      lineItems: lines,
      taxBreakdown: [{ taxRate: 0, netCents: subtotal, taxCents: 0, grossCents: subtotal }],
    },
  };
}

/** The golden cases each e-invoice format is validated with. */
export const EINVOICE_CASE_NAMES = [
  'driver-aggregated-en',
  'driver-aggregated-de',
  'single-session-components',
  'fleet-by-driver',
  'fleet-discounted',
  'member-invoice',
  'credit-note-of-paid',
  'zero-rate-line',
  'paid-by-card',
  'zh-tw',
] as const;

export const ALL_FORMATS: readonly EInvoiceFormat[] = ['zugferd', 'xrechnung_cii', 'xrechnung_ubl'];

/** The Peppol and PINT formats, validated with the Peppol scenarios. */
export const PEPPOL_FORMATS = ['peppol_bis', 'pint_anz', 'pint_sg', 'jp_pint'] as const;
export type PeppolFormat = (typeof PEPPOL_FORMATS)[number];

/**
 * The seller and buyer each Peppol format is validated with: a seller of the
 * format's jurisdiction with its registered endpoint and tax registration (ABN,
 * GST number, JP registered invoice issuer number). Fictional identifiers.
 */
const PEPPOL_PARTIES: Record<
  PeppolFormat,
  {
    country: string | null;
    currency: string | null;
    settings: Record<string, string>;
    buyerTaxId: string | null;
    buyer: { scheme: string; id: string };
  }
> = {
  peppol_bis: {
    country: null,
    currency: null,
    settings: {
      'company.einvoiceEndpointScheme': '9930',
      'company.einvoiceEndpointId': 'DE123456789',
    },
    buyerTaxId: null,
    buyer: { scheme: '0088', id: '4000001123452' },
  },
  pint_anz: {
    country: 'AU',
    currency: 'AUD',
    settings: {
      'company.country': 'AU',
      'company.vatId': '',
      'company.taxNumber': '51824753556',
      'company.einvoiceEndpointScheme': '0151',
      'company.einvoiceEndpointId': '51824753556',
    },
    buyerTaxId: '47 555 222 000',
    buyer: { scheme: '0151', id: '47555222000' },
  },
  pint_sg: {
    country: 'SG',
    currency: 'SGD',
    settings: {
      'company.country': 'SG',
      'company.vatId': '',
      'company.taxNumber': 'M2-1234567-K',
      'company.einvoiceEndpointScheme': '0195',
      'company.einvoiceEndpointId': 'SGUEN201912345A',
    },
    buyerTaxId: null,
    buyer: { scheme: '0195', id: 'SGUEN201812345B' },
  },
  jp_pint: {
    country: 'JP',
    currency: 'JPY',
    settings: {
      'company.country': 'JP',
      'company.vatId': '',
      'company.taxNumber': 'T1234567890123',
      'company.einvoiceEndpointScheme': '0188',
      'company.einvoiceEndpointId': '1234567890123',
    },
    buyerTaxId: null,
    buyer: { scheme: '0188', id: '3210987654321' },
  },
};

/** The model input of a golden case for a Peppol format, with parties of its jurisdiction. */
export function peppolInput(
  c: GoldenCase,
  format: PeppolFormat,
  overrides: Partial<EInvoiceModelInput> = {},
): EInvoiceModelInput {
  const parties = PEPPOL_PARTIES[format];
  const billTo =
    parties.country != null
      ? { ...c.billTo, country: parties.country, taxId: parties.buyerTaxId ?? c.billTo.taxId }
      : c.billTo;
  const detail =
    parties.currency != null
      ? { ...c.detail, invoice: { ...c.detail.invoice, currency: parties.currency } }
      : c.detail;
  const local: GoldenCase = { ...c, billTo, detail };
  return modelInput(local, {
    detail,
    snapshot: snapshotOf(local, parties.settings),
    buyer: { reference: null, email: 'ap@northwind.example', endpoint: parties.buyer },
    ...overrides,
  });
}
