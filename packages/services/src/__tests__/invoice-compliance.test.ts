// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { invoiceComplianceProblems, sellerComplianceProblems } from '../invoice-compliance.js';
import { buildInvoiceSnapshot, readSnapshotSourcesFromSettings } from '../invoice-snapshot.js';
import { DRIVER_BILL_TO, GOLDEN_SETTINGS } from './fixtures/invoice-golden/cases.js';

const PERIOD = { start: '2026-05-01T00:00:00.000Z', end: '2026-05-02T00:00:00.000Z' };

function snapshot(settings: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return buildInvoiceSnapshot(readSnapshotSourcesFromSettings(settings), {
    language: 'en',
    numberFormat: 'language',
    billTo: DRIVER_BILL_TO,
    servicePeriod: PERIOD,
    statusAtIssue: 'issued',
    paymentTermsDays: 14,
    templateRevisionId: null,
    ...overrides,
  });
}

const DRIVER_INVOICE = {
  kind: 'invoice',
  fleetId: null,
  memberBilled: false,
  currency: 'EUR',
  totalCents: 1000,
};

describe('invoice compliance problems', () => {
  it('finds none on a complete invoice', () => {
    expect(
      invoiceComplianceProblems(
        snapshot(GOLDEN_SETTINGS),
        DRIVER_INVOICE,
        [{ taxRate: '0.19' }],
        null,
      ),
    ).toEqual([]);
  });

  it('flags a missing seller address and tax ID, never blocking', () => {
    const problems = invoiceComplianceProblems(
      snapshot({ 'company.name': 'Acme' }),
      DRIVER_INVOICE,
      [{ taxRate: '0.19' }],
      null,
    );
    expect(problems).toEqual(['seller_address_missing', 'seller_tax_id_missing']);
  });

  it('needs the recipient address on a fleet invoice and above 250 EUR, not on a small driver invoice', () => {
    const noAddress = { ...DRIVER_BILL_TO, street: null, city: null };
    const s = snapshot(GOLDEN_SETTINGS, { billTo: noAddress });
    expect(invoiceComplianceProblems(s, DRIVER_INVOICE, [], null)).toEqual([]);
    expect(
      invoiceComplianceProblems(s, { ...DRIVER_INVOICE, totalCents: 25_001 }, [], null),
    ).toEqual(['recipient_address_missing']);
    expect(invoiceComplianceProblems(s, { ...DRIVER_INVOICE, fleetId: 'flt_1' }, [], null)).toEqual(
      ['recipient_address_missing'],
    );
  });

  it('flags a missing service period and a 0 % line without an exemption note', () => {
    const s = snapshot(GOLDEN_SETTINGS, { servicePeriod: null });
    expect(
      invoiceComplianceProblems(
        s,
        DRIVER_INVOICE,
        [{ taxRate: '0' }],
        DEFAULT_INVOICE_DOCUMENTS.classic,
      ),
    ).toEqual(['service_period_missing', 'zero_rate_note_missing']);
    const withNote = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
    withNote.texts.en.zeroRateNote = 'Tax exempt under § 4 UStG.';
    expect(
      invoiceComplianceProblems(
        snapshot(GOLDEN_SETTINGS),
        DRIVER_INVOICE,
        [{ taxRate: '0' }],
        withNote,
      ),
    ).toEqual([]);
  });

  it('checks the seller settings alone for Settings > Company', () => {
    expect(sellerComplianceProblems(snapshot({}).seller)).toEqual([
      'seller_address_missing',
      'seller_tax_id_missing',
    ]);
  });
});
