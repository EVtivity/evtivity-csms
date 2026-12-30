// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inflateSync } from 'node:zlib';
import { describe, it, expect, vi } from 'vitest';

vi.mock('@evtivity/database', () => ({
  client: vi.fn(() => Promise.resolve([])),
  getInvoicePaymentSettings: vi.fn(() =>
    Promise.resolve({
      accountHolder: null,
      iban: null,
      bic: null,
      bankName: null,
      epcQrEnabled: true,
    }),
  ),
}));

import { formatPeriod, groupLinesByDriver, readBillTo } from '../invoice-pdf.service.js';
import type { InvoiceDetail } from '../invoice.service.js';
import { renderTestInvoice } from './helpers/render-invoice.js';

async function generateInvoicePdf(d: InvoiceDetail): Promise<Buffer> {
  return renderTestInvoice(d);
}

/**
 * The bytes of the stream a `/Length N ... stream` match opens, read by its
 * /Length: compressed data can end in a CR, which a `\r?\nendstream` pattern
 * takes as the line end and cuts off (the stream then fails to inflate).
 */
function streamData(raw: string, m: RegExpExecArray | RegExpMatchArray): Buffer {
  const start = (m.index ?? 0) + m[0].length;
  return Buffer.from(raw.slice(start, start + Number(m[1])), 'latin1');
}

/** Uncompressed page content streams joined, decoded as WinAnsi (latin1) bytes. */
function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
  for (const m of raw.matchAll(/\/Length (\d+)[^>]*>>\s*stream\r?\n/g)) {
    let data = streamData(raw, m);
    try {
      data = inflateSync(data);
    } catch {
      // not compressed
    }
    const content = data.toString('latin1');
    if (!content.includes(' Tf')) continue;
    for (const t of content.matchAll(/<([0-9a-fA-F]*)>/g)) {
      parts.push(Buffer.from(t[1] ?? '', 'hex').toString('latin1'));
    }
  }
  return parts.join('');
}

const now = new Date('2026-10-02T09:00:00Z');

function line(
  id: number,
  sessionId: string,
  driverId: string | null,
  driverName: string,
  totalCents: number,
): InvoiceDetail['lineItems'][number] {
  return {
    id,
    invoiceId: 'inv_f1',
    sessionId,
    paymentRecordId: null,
    description: 'Charging session',
    quantity: '1',
    unitPriceCents: totalCents,
    totalCents,
    taxCents: Math.round(totalCents * 0.19),
    taxRate: '0.19',
    metadata: {
      kind: 'session',
      sessionDate: '2026-09-10',
      energyWh: 12000,
      ...(driverId != null ? { driverId } : {}),
      driverName,
      stationName: 'Depot CS-01',
    },
    listNetCents: null,
    listTaxCents: null,
    discountCents: 0,
    discountKind: null,
    discountPercent: null,
    discountFixedCents: null,
    discountLabel: null,
    createdAt: now,
  };
}

function fleetDetail(language: string | null = 'en'): InvoiceDetail {
  const lineItems = [
    line(1, 'ses_1', 'drv_a', 'Anna Berg', 1000),
    line(2, 'ses_2', 'drv_a', 'Anna Berg', 500),
    line(3, 'ses_3', 'drv_z', 'Zoe Ng', 2000),
  ];
  return {
    invoice: {
      id: 'inv_f1',
      invoiceNumber: 'INV-202610-0007',
      driverId: null,
      status: 'issued',
      kind: 'invoice',
      memberBilled: false,
      creditedInvoiceId: null,
      creditReason: null,
      paidAt: null,
      paymentReference: null,
      amountPaidCents: 0,
      fleetId: 'flt_1',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
      billTo: {
        name: 'Acme Logistics GmbH',
        street: 'Hafenstr. 1',
        city: 'Hamburg',
        state: null,
        zip: '20457',
        country: 'Germany',
        taxId: 'DE123456789',
      },
      language,
      sentAt: null,
      emailClaimedAt: null,
      overdueNoticeSentAt: null,
      overdueNoticeClaimedAt: null,
      fleetManagersNotifiedAt: null,
      issuedAt: now,
      dueAt: now,
      currency: 'EUR',
      subtotalCents: 3500,
      taxCents: 665,
      totalCents: 4165,
      metadata: null,
      createdAt: now,
      updatedAt: now,
    },
    lineItems,
    driver: null,
    fleet: { id: 'flt_1', name: 'Acme Logistics' },
    taxBreakdown: [{ taxRate: 0.19, netCents: 3500, taxCents: 665, grossCents: 4165 }],
    creditedInvoice: null,
    creditNote: null,
    snapshot: null,
  };
}

describe('fleet invoice PDF helpers', () => {
  it('groups lines by driver in invoice order with net subtotals', () => {
    const groups = groupLinesByDriver(fleetDetail().lineItems);
    expect(groups.map((g) => [g.driverId, g.driverName, g.items.length, g.netCents])).toEqual([
      ['drv_a', 'Anna Berg', 2, 1500],
      ['drv_z', 'Zoe Ng', 1, 2000],
    ]);
  });

  it('groups the fleet RFID card sessions apart from a deleted driver', () => {
    const card = line(2, 'ses_2', null, '', 300);
    card.metadata = { ...(card.metadata as Record<string, unknown>), fleetCard: true };
    const groups = groupLinesByDriver([line(1, 'ses_1', null, '', 100), card]);
    expect(groups.map((g) => [g.driverId, g.fleetCards, g.netCents])).toEqual([
      [null, false, 100],
      [null, true, 300],
    ]);
  });

  it('keeps sessions of a deleted driver in one group without an id', () => {
    const groups = groupLinesByDriver([line(1, 'ses_1', null, '', 100)]);
    expect(groups).toEqual([expect.objectContaining({ driverId: null, driverName: '' })]);
  });

  it('reads the bill-to snapshot and ignores a driver invoice', () => {
    expect(readBillTo(fleetDetail().invoice.billTo)).toEqual({
      name: 'Acme Logistics GmbH',
      lines: ['Hafenstr. 1', '20457 Hamburg', 'Germany'],
      taxId: 'DE123456789',
    });
    expect(readBillTo(null)).toBeNull();
    expect(readBillTo({ street: 'x' })).toBeNull();
  });

  it('formats the period as month and year', () => {
    expect(formatPeriod('2026-09-01', 'en-US')).toBe('September 2026');
    expect(formatPeriod('2026-09-01', 'de-DE')).toBe('September 2026');
    expect(formatPeriod(null, 'en-US')).toBeNull();
  });
});

describe('generateInvoicePdf for a fleet invoice', () => {
  it('prints the bill-to block, the period and each driver with a subtotal', async () => {
    const text = pdfText(await generateInvoicePdf(fleetDetail()));
    expect(text).toContain('Acme Logistics GmbH');
    expect(text).toContain('20457 Hamburg');
    expect(text).toContain('VAT ID: DE123456789');
    expect(text).toContain('September 2026');
    expect(text).toContain('Subtotal Anna Berg');
    expect(text).toContain('Subtotal Zoe Ng');
    expect(text).toContain('Depot CS-01');
    expect(text.indexOf('Subtotal Anna Berg')).toBeLessThan(text.indexOf('Zoe Ng'));
  });

  it('lists the fleet RFID card sessions under their label, never a card label', async () => {
    const detail = fleetDetail();
    const card = line(9, 'ses_card', null, '', 700);
    card.metadata = { ...(card.metadata as Record<string, unknown>), fleetCard: true };
    detail.lineItems.push(card);
    const text = pdfText(await generateInvoicePdf(detail));
    expect(text).toContain('Fleet RFID Cards');
    expect(text).toContain('Subtotal Fleet RFID Cards');
    expect(text).not.toContain('Unknown driver');
    const de = pdfText(
      await generateInvoicePdf({ ...detail, invoice: { ...detail.invoice, language: 'de' } }),
    );
    expect(de).toContain('RFID-Karten der Flotte');
  });

  it('renders in the language stored on the invoice', async () => {
    const text = pdfText(await generateInvoicePdf(fleetDetail('de')));
    expect(text).toContain('Zeitraum');
    expect(text).toContain('Zwischensumme Anna Berg');
    expect(text).toContain('USt-IdNr.: DE123456789');
  });
});

function memberDetail(
  options: { address?: boolean; kind?: 'invoice' | 'credit_note' } = {},
): InvoiceDetail {
  const detail = fleetDetail('de');
  const withAddress = options.address !== false;
  return {
    ...detail,
    invoice: {
      ...detail.invoice,
      driverId: 'drv_a',
      memberBilled: true,
      kind: options.kind ?? 'invoice',
      billTo: {
        name: 'Anna Berg',
        street: withAddress ? 'Lindenweg 3' : null,
        city: withAddress ? 'Bremen' : null,
        state: null,
        zip: withAddress ? '28195' : null,
        country: withAddress ? 'Deutschland' : null,
        taxId: null,
        email: 'anna@fleet.test',
      },
      subtotalCents: 1500,
      taxCents: 285,
      totalCents: 1785,
    },
    lineItems: [
      line(1, 'ses_1', 'drv_a', 'Anna Berg', 1000),
      line(2, 'ses_2', 'drv_a', 'Anna Berg', 500),
    ],
    taxBreakdown: [{ taxRate: 0.19, netCents: 1500, taxCents: 285, grossCents: 1785 }],
  };
}

describe('generateInvoicePdf for a member invoice', () => {
  it('reads the driver email after the address lines', () => {
    expect(readBillTo(memberDetail().invoice.billTo)).toEqual({
      name: 'Anna Berg',
      lines: ['Lindenweg 3', '28195 Bremen', 'Deutschland', 'anna@fleet.test'],
      taxId: null,
    });
    expect(readBillTo(memberDetail({ address: false }).invoice.billTo)).toEqual({
      name: 'Anna Berg',
      lines: ['anna@fleet.test'],
      taxId: null,
    });
  });

  it('prints the driver bill-to, the fleet charged and the lines without driver groups', async () => {
    const text = pdfText(await generateInvoicePdf(memberDetail()));
    expect(text).toContain('Anna Berg');
    expect(text).toContain('28195 Bremen');
    expect(text).toContain('anna@fleet.test');
    expect(text).toContain('Abgerechnet über das Konto von Acme Logistics');
    expect(text).not.toContain('Zwischensumme Anna Berg');
    expect(text).not.toContain('USt-IdNr.');
  });

  it('prints name and email when the driver has no address', async () => {
    const text = pdfText(await generateInvoicePdf(memberDetail({ address: false })));
    expect(text).toContain('anna@fleet.test');
    expect(text).not.toContain('Bremen');
  });

  it('names the fleet on the credit note of a member invoice', async () => {
    const text = pdfText(await generateInvoicePdf(memberDetail({ kind: 'credit_note' })));
    expect(text).toContain('Abgerechnet über das Konto von Acme Logistics');
    expect(text).not.toContain('Zwischensumme Anna Berg');
  });

  it('leaves the fleet line off a fleet invoice', async () => {
    const text = pdfText(await generateInvoicePdf(fleetDetail('de')));
    expect(text).not.toContain('Abgerechnet über das Konto');
  });
});
