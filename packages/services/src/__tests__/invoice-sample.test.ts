// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { sampleInvoiceDetail, type InvoiceSampleKind } from '../invoice-sample.js';

describe('sampleInvoiceDetail lines', () => {
  const places = (kind: InvoiceSampleKind): unknown[] =>
    sampleInvoiceDetail(kind, 'EUR').detail.lineItems.map(
      (one) => (one.metadata as { stationName?: string }).stationName,
    );

  it('names the site and the station on fleet invoices only, as issued invoices do', () => {
    expect(places('fleet').slice(0, 2)).toEqual([
      'Harbour Depot DEPOT-01',
      'Harbour Depot DEPOT-02',
    ]);
    expect(places('member')[0]).toBe('Harbour Depot DEPOT-01');
    for (const kind of ['driver', 'creditNote', 'small', 'long'] as const) {
      expect(new Set(places(kind)), kind).toEqual(new Set([undefined]));
    }
  });
});

describe('sampleInvoiceDetail numbers', () => {
  it("prints today's numbers with the default numbering", () => {
    expect(sampleInvoiceDetail('driver', 'EUR').detail.invoice.invoiceNumber).toBe(
      'INV-202606-0001',
    );
    const note = sampleInvoiceDetail('creditNote', 'EUR').detail;
    expect(note.invoice.invoiceNumber).toBe('CN-202606-0001');
    expect(note.creditedInvoice?.invoiceNumber).toBe('INV-202605-0042');
  });

  it("prints the numbers in the template's own patterns", () => {
    const numbering = {
      invoicePattern: 'RE/{YY}/{SEQ:5}',
      creditNotePattern: 'GS/{YY}/{SEQ:5}',
      reset: 'yearly' as const,
      startAt: 1,
    };
    expect(sampleInvoiceDetail('fleet', 'EUR', numbering).detail.invoice.invoiceNumber).toBe(
      'RE/26/00001',
    );
    const note = sampleInvoiceDetail('creditNote', 'EUR', numbering).detail;
    expect(note.invoice.invoiceNumber).toBe('GS/26/00001');
    expect(note.creditedInvoice?.invoiceNumber).toBe('RE/26/00042');
  });
});
