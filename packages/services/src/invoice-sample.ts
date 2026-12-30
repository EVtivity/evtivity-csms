// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { taxBreakdownWithGross } from '@evtivity/lib';
import {
  DEFAULT_INVOICE_NUMBERING,
  invoiceNumberDateParts,
  renderInvoiceNumber,
} from '@evtivity/lib/invoice-number-pattern';
import type { InvoiceNumbering } from '@evtivity/lib/invoice-number-pattern';
import type { InvoiceDetail } from './invoice.service.js';
import type { InvoiceRenderDetail } from './invoice-layout-renderer.js';
import type { FleetBillTo } from './invoice-bill-to.js';

/**
 * Fictional invoices for the template preview: a driver invoice, a fleet
 * invoice grouped by driver, a member invoice, a credit note, a small invoice
 * (at most 250 EUR gross) and a 40-line invoice over several pages.
 */
export const INVOICE_SAMPLE_KINDS = [
  'driver',
  'fleet',
  'member',
  'creditNote',
  'small',
  'long',
] as const;
export type InvoiceSampleKind = (typeof INVOICE_SAMPLE_KINDS)[number];

type Line = InvoiceDetail['lineItems'][number];

const ISSUED = new Date('2026-06-04T12:00:00Z');
const DUE = new Date('2026-06-18T12:00:00Z');
const CREDITED_ISSUED = new Date('2026-05-31T12:00:00Z');

function session(
  n: number,
  driverName: string,
  driverId: string | null,
  ofFleet: boolean,
): Line['metadata'] {
  const stationName = `DEPOT-0${String((n % 4) + 1)}`;
  const started = new Date(Date.UTC(2026, 4, 3 + (n % 25), 8 + (n % 9), 15));
  const ended = new Date(started.getTime() + (40 + n * 7) * 60_000);
  const energyWh = 8_000 + n * 1_733;
  return {
    kind: 'session',
    sessionDate: ended.toISOString().slice(0, 10),
    energyWh,
    driverName,
    ...(driverId != null ? { driverId } : {}),
    // Only the lines of a fleet invoice name their place (fleet-invoice.service.ts).
    ...(ofFleet ? { stationName: `Harbour Depot ${stationName}` } : {}),
    session: {
      siteName: 'Harbour Depot',
      stationName,
      unitName: null,
      evseId: (n % 2) + 1,
      connectorId: 1,
      tokenLabel: `Card ${String(100 + n)}`,
      driverName,
      startedAt: started.toISOString(),
      endedAt: ended.toISOString(),
      durationSeconds: Math.round((ended.getTime() - started.getTime()) / 1000),
      energyWh,
      pricePerKwh: '0.39',
      transactionId: `TX-${String(10_000 + n)}`,
      tariffId: 'trf_sample',
      tariffName: 'Standard AC',
      components: { energy: Math.round((energyWh / 1000) * 39), idleFee: n % 3 === 0 ? 150 : 0 },
    },
  };
}

function line(id: number, net: number, rate: number, metadata: Line['metadata']): Line {
  const tax = Math.round(net * rate);
  return {
    id,
    invoiceId: 'inv_sample',
    sessionId: null,
    paymentRecordId: null,
    description: 'Charging session',
    quantity: '1',
    unitPriceCents: net,
    totalCents: net,
    taxCents: tax,
    taxRate: String(rate),
    metadata,
    listNetCents: null,
    listTaxCents: null,
    discountCents: 0,
    discountKind: null,
    discountPercent: null,
    discountFixedCents: null,
    discountLabel: null,
    createdAt: ISSUED,
  };
}

const DRIVERS = [
  ['drv_s1', 'Alex Morgan'],
  ['drv_s2', 'Sam Lee'],
  ['drv_s3', 'Robin Patel'],
] as const;

/** A sample invoice and the recipient its snapshot would hold. */
export interface InvoiceSample {
  detail: InvoiceRenderDetail;
  billTo: FleetBillTo;
  servicePeriod: { start: string; end: string };
}

const PERIOD = { start: '2026-05-03T08:15:00.000Z', end: '2026-05-28T17:40:00.000Z' };

export function sampleInvoiceDetail(
  kind: InvoiceSampleKind,
  currency: string,
  numbering: InvoiceNumbering = DEFAULT_INVOICE_NUMBERING,
): InvoiceSample {
  // Sample numbers in the template's own patterns, dated in UTC like the sample.
  const sampleNumber = (pattern: string, at: Date, value: number): string =>
    renderInvoiceNumber(pattern, invoiceNumberDateParts(at, 'UTC'), value);
  const fleetLike = kind === 'fleet' || kind === 'member';
  const count = kind === 'long' ? 40 : kind === 'small' ? 1 : kind === 'fleet' ? 6 : 3;
  const lines: Line[] = Array.from({ length: count }, (_, i) => {
    const [driverId, driverName] = DRIVERS[i % DRIVERS.length] ?? DRIVERS[0];
    const net = kind === 'small' ? 1_850 : 900 + i * 213;
    const sign = kind === 'creditNote' ? -1 : 1;
    return line(
      i + 1,
      sign * net,
      0.19,
      session(
        i,
        kind === 'member' ? 'Alex Morgan' : driverName,
        kind === 'member' ? 'drv_s1' : driverId,
        fleetLike,
      ),
    );
  });
  const subtotal = lines.reduce((s, l) => s + l.totalCents, 0);
  const tax = lines.reduce((s, l) => s + l.taxCents, 0);
  const billTo: FleetBillTo =
    kind === 'fleet'
      ? {
          name: 'Harbour Logistics Ltd',
          street: '12 Quay Street',
          city: 'Hamburg',
          state: null,
          zip: '20457',
          country: 'Germany',
          taxId: 'DE987654321',
        }
      : {
          name: 'Alex Morgan',
          street: '4 Linden Road',
          city: 'Potsdam',
          state: null,
          zip: '14467',
          country: 'Germany',
          taxId: null,
          email: 'alex.morgan@example.com',
        };
  return {
    billTo,
    servicePeriod: PERIOD,
    detail: {
      invoice: {
        id: 'inv_sample',
        invoiceNumber:
          kind === 'creditNote'
            ? sampleNumber(numbering.creditNotePattern, ISSUED, 1)
            : sampleNumber(numbering.invoicePattern, ISSUED, 1),
        driverId: kind === 'fleet' ? null : 'drv_s1',
        status: 'issued',
        kind: kind === 'creditNote' ? 'credit_note' : 'invoice',
        memberBilled: kind === 'member',
        creditedInvoiceId: kind === 'creditNote' ? 'inv_credited' : null,
        creditReason: kind === 'creditNote' ? 'Wrong tariff' : null,
        paidAt: null,
        paymentReference: null,
        amountPaidCents: 0,
        fleetId: fleetLike ? 'flt_sample' : null,
        periodStart: fleetLike ? '2026-05-01' : null,
        periodEnd: fleetLike ? '2026-05-31' : null,
        billTo: fleetLike ? billTo : null,
        language: null,
        sentAt: null,
        emailClaimedAt: null,
        overdueNoticeSentAt: null,
        overdueNoticeClaimedAt: null,
        fleetManagersNotifiedAt: null,
        issuedAt: ISSUED,
        dueAt: kind === 'creditNote' ? null : DUE,
        currency,
        subtotalCents: subtotal,
        taxCents: tax,
        totalCents: subtotal + tax,
        metadata: null,
        createdAt: ISSUED,
        updatedAt: ISSUED,
      },
      lineItems: lines,
      fleet: fleetLike ? { id: 'flt_sample', name: 'Harbour Logistics' } : null,
      taxBreakdown: taxBreakdownWithGross(
        lines.map((l) => ({
          taxRate: Number(l.taxRate),
          netCents: l.totalCents,
          taxCents: l.taxCents,
        })),
      ),
      creditedInvoice:
        kind === 'creditNote'
          ? {
              id: 'inv_credited',
              invoiceNumber: sampleNumber(numbering.invoicePattern, CREDITED_ISSUED, 42),
              issuedAt: CREDITED_ISSUED,
              paidAt: null,
            }
          : null,
    },
  };
}
