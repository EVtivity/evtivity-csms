// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { sampleInvoiceDetail } from '../invoice-sample.js';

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
