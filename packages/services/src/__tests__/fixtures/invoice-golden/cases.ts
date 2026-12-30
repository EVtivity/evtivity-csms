// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoices of the golden renderer test: each is an invoice detail as
// getInvoice returns it, the settings it was issued with, and the per-invoice
// snapshot facts. Fictional data.

import { applyInvoiceDiscount, taxBreakdownWithGross } from '@evtivity/lib';
import type { InvoiceDiscountRule } from '@evtivity/lib';
import {
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceDetail } from '../../../invoice.service.js';
import type { InvoiceLanguage } from '../../../invoice-labels.js';
import type { FleetBillTo } from '../../../invoice-bill-to.js';

type LineItem = InvoiceDetail['lineItems'][number];

export const GOLDEN_SETTINGS: Record<string, unknown> = {
  'system.timezone': 'UTC',
  'company.name': 'Acme Charging GmbH',
  'company.street': 'Hauptstrasse 1',
  'company.zip': '10115',
  'company.city': 'Berlin',
  'company.state': '',
  'company.country': 'DE',
  'company.vatId': 'DE123456789',
  'company.taxNumber': '12/345/67890',
  'company.registrationNumber': 'HRB 12345',
  'company.invoiceEmail': 'billing@acme.example',
  'company.invoicePhone': '+49 30 1234567',
  'company.bankAccountHolder': 'Acme Charging GmbH',
  'company.iban': 'DE89370400440532013000',
  'company.bic': 'COBADEFFXXX',
  'company.bankName': 'Commerzbank',
  'invoice.epcQrEnabled': true,
  'pdf.footer': 'www.acme.example',
  'pdf.logo': '',
};

const ISSUED = new Date('2026-06-04T12:00:00Z');
const DUE = new Date('2026-06-18T12:00:00Z');

let nextId = 1;

export function golLine(
  kind: string,
  net: number,
  rate: number,
  meta: Record<string, unknown> = {},
  sessionId: string | null = 'ses_g1',
): LineItem {
  const tax = Math.round(net * rate);
  return {
    id: nextId++,
    invoiceId: 'inv_g',
    sessionId,
    paymentRecordId: null,
    description: `${kind} charge`,
    quantity: '1',
    unitPriceCents: net,
    totalCents: net,
    taxCents: tax,
    taxRate: String(rate),
    metadata: { kind, ...meta },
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

interface CaseInput {
  number: string;
  lines: LineItem[];
  kind?: 'invoice' | 'credit_note';
  status?: 'issued' | 'paid' | 'credited';
  paidAt?: Date | null;
  fleet?: { id: string; name: string } | null;
  memberBilled?: boolean;
  periodStart?: string | null;
  billTo?: FleetBillTo | null;
  invoiceLanguage?: string | null;
  driverLanguage?: string;
  creditedInvoice?: InvoiceDetail['creditedInvoice'];
  creditReason?: string | null;
}

function detail(input: CaseInput): InvoiceDetail {
  const subtotal = input.lines.reduce((s, l) => s + l.totalCents, 0);
  const tax = input.lines.reduce((s, l) => s + l.taxCents, 0);
  const isCredit = input.kind === 'credit_note';
  return {
    invoice: {
      id: 'inv_g',
      invoiceNumber: input.number,
      driverId: input.fleet != null && input.memberBilled !== true ? null : 'drv_g',
      status: input.status ?? 'issued',
      kind: input.kind ?? 'invoice',
      memberBilled: input.memberBilled ?? false,
      creditedInvoiceId: isCredit ? 'inv_credited' : null,
      creditReason: input.creditReason ?? null,
      paidAt: input.paidAt ?? null,
      paymentReference: null,
      amountPaidCents: input.status === 'paid' ? subtotal + tax : 0,
      fleetId: input.fleet?.id ?? null,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodStart != null ? '2026-05-31' : null,
      billTo: input.billTo ?? null,
      language: input.invoiceLanguage ?? null,
      sentAt: null,
      emailClaimedAt: null,
      overdueNoticeSentAt: null,
      overdueNoticeClaimedAt: null,
      fleetManagersNotifiedAt: null,
      issuedAt: ISSUED,
      dueAt: isCredit ? null : DUE,
      currency: 'EUR',
      subtotalCents: subtotal,
      taxCents: tax,
      totalCents: subtotal + tax,
      metadata: null,
      createdAt: ISSUED,
      updatedAt: ISSUED,
    },
    lineItems: input.lines,
    driver: {
      id: 'drv_g',
      firstName: 'Jana',
      lastName: 'Weber',
      email: 'jana@example.com',
      language: input.driverLanguage ?? 'en',
    },
    fleet: input.fleet ?? null,
    taxBreakdown: taxBreakdownWithGross(
      input.lines.map((l) => ({
        taxRate: Number(l.taxRate),
        netCents: l.totalCents,
        taxCents: l.taxCents,
      })),
    ),
    creditedInvoice: input.creditedInvoice ?? null,
    creditNote: null,
    snapshot: null,
  };
}

/** The driver's bill-to block as the snapshot stores it (billToFromDriver). */
export const DRIVER_BILL_TO: FleetBillTo = {
  name: 'Jana Weber',
  street: 'Lindenweg 4',
  city: 'Potsdam',
  state: null,
  zip: '14467',
  country: 'DE',
  taxId: null,
  email: 'jana@example.com',
};

const FLEET_BILL_TO: FleetBillTo = {
  name: 'Northwind Logistics GmbH',
  street: 'Hafenstr. 1',
  city: 'Hamburg',
  state: null,
  zip: '20457',
  country: 'Germany',
  taxId: 'DE987654321',
};

export interface GoldenCase {
  name: string;
  detail: InvoiceDetail;
  language: InvoiceLanguage;
  billTo: FleetBillTo;
  servicePeriod: { start: string; end: string } | null;
  statusAtIssue: 'issued' | 'paid';
  /** Settings laid over GOLDEN_SETTINGS for this invoice. */
  settings?: Record<string, unknown>;
  /** A change of the style's system document (column and description options). */
  document?: (document: InvoiceTemplateDocument) => InvoiceTemplateDocument;
}

/** A charging session line with the session facts an issue copies onto it. */
function factLine(n: number, net: number, rate = 0.19): LineItem {
  const started = new Date(Date.UTC(2026, 4, 3 + n, 7 + n, 5 * n));
  const ended = new Date(started.getTime() + (35 + n * 11) * 60_000);
  const energyWh = 9_000 + n * 2_345;
  return golLine(
    'session',
    net,
    rate,
    {
      sessionDate: started.toISOString().slice(0, 10),
      energyWh,
      session: {
        siteName: 'Harbour Depot',
        stationName: `DEPOT-0${String(n)}`,
        unitName: n % 2 === 0 ? 'Bay B' : null,
        evseId: n,
        connectorId: 1,
        tokenLabel: `Card ${String(100 + n)}`,
        driverName: 'Jana Weber',
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        durationSeconds: (ended.getTime() - started.getTime()) / 1000,
        energyWh,
        pricePerKwh: '0.3925',
        transactionId: `TX-${String(20_000 + n)}`,
        tariffName: 'Standard AC',
        components: { energy: net },
      },
    },
    `ses_t${String(n)}`,
  );
}

function factLines(): LineItem[] {
  return [factLine(1, 1234), factLine(2, 2468), factLine(3, 987, 0.07)];
}

const PERIOD = { start: '2026-05-03T08:00:00.000Z', end: '2026-05-28T18:30:00.000Z' };

function sessionLine(
  n: number,
  driverId: string | null,
  driverName: string,
  net: number,
  extra: Record<string, unknown> = {},
): LineItem {
  return golLine(
    'session',
    net,
    0.19,
    {
      sessionDate: `2026-05-${String(3 + n).padStart(2, '0')}`,
      energyWh: 10_000 + n * 1234,
      driverName,
      ...(driverId != null ? { driverId } : {}),
      stationName: `Depot CS-0${String((n % 3) + 1)}`,
      ...extra,
    },
    `ses_f${String(n)}`,
  );
}

function aggregatedLines(): LineItem[] {
  return [
    golLine('energy', 1840, 0.19, { segment: 1 }, 'ses_a1'),
    golLine('time', 250, 0.19, { segment: 1 }, 'ses_a1'),
    golLine('energy', 960, 0.07, { segment: 2 }, 'ses_a1'),
    golLine('energy', 2210, 0.19, {}, 'ses_a2'),
    golLine('reservationFee', 300, 0.19, { chargeDate: '2026-05-20' }, null),
  ];
}

/** Lines with a fleet discount rule applied by the one discount rule, as an issue freezes them. */
function discounted(lines: LineItem[], rule: InvoiceDiscountRule): LineItem[] {
  const result = applyInvoiceDiscount(
    lines.map((l) => ({
      sessionKey: l.sessionId,
      netCents: l.totalCents,
      taxCents: l.taxCents,
      taxRate: Number(l.taxRate),
    })),
    rule,
  );
  return lines.map((l, i) => {
    const r = result[i];
    if (r == null) throw new Error('discount result missing');
    return {
      ...l,
      totalCents: r.netCents,
      taxCents: r.taxCents,
      listNetCents: r.listNetCents,
      listTaxCents: r.listTaxCents,
      discountCents: r.discountCents,
      discountKind: rule.kind,
      discountPercent: rule.kind === 'percent' ? rule.percent : null,
      discountFixedCents: rule.kind === 'fixed' ? rule.fixedCents : null,
      discountLabel: rule.label,
    };
  });
}

export function goldenCases(): GoldenCase[] {
  nextId = 1;
  const longLines = Array.from({ length: 40 }, (_, i) =>
    golLine('energy', 500 + i * 37, 0.19, { segment: (i % 3) + 1 }, `ses_l${String(i)}`),
  );
  return [
    {
      name: 'driver-aggregated-en',
      detail: detail({ number: 'INV-202606-0001', lines: aggregatedLines() }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'driver-aggregated-de',
      detail: detail({
        number: 'INV-202606-0002',
        lines: aggregatedLines(),
        driverLanguage: 'de',
      }),
      language: 'de',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'single-session-components',
      detail: detail({
        number: 'INV-202606-0003',
        lines: [
          golLine('energy', 1500, 0.19),
          golLine('time', 320, 0.19),
          golLine('sessionFee', 100, 0.19),
          golLine('idleFee', 240, 0.19),
        ],
      }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'fleet-by-driver',
      detail: detail({
        number: 'INV-202606-0004',
        lines: [
          sessionLine(1, 'drv_a', 'Anna Berg', 1000),
          sessionLine(2, 'drv_a', 'Anna Berg', 500),
          golLine(
            'idleFee',
            150,
            0.19,
            { idleMinutes: 25, driverId: 'drv_a', driverName: 'Anna Berg' },
            'ses_f2',
          ),
          sessionLine(3, 'drv_z', 'Zoe Ng', 2000),
          sessionLine(4, null, '', 750, { fleetCard: true }),
        ],
        fleet: { id: 'flt_g', name: 'Northwind' },
        periodStart: '2026-05-01',
        billTo: FLEET_BILL_TO,
        invoiceLanguage: 'en',
      }),
      language: 'en',
      billTo: FLEET_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'fleet-discounted',
      detail: detail({
        number: 'INV-202606-0010',
        lines: discounted(
          [
            sessionLine(1, 'drv_a', 'Anna Berg', 1005),
            golLine(
              'idleFee',
              150,
              0.19,
              { idleMinutes: 25, driverId: 'drv_a', driverName: 'Anna Berg' },
              'ses_f1',
            ),
            sessionLine(3, 'drv_z', 'Zoe Ng', 2000),
          ],
          { kind: 'percent', percent: '12.50', label: 'Partner rate' },
        ),
        fleet: { id: 'flt_g', name: 'Northwind' },
        periodStart: '2026-05-01',
        billTo: FLEET_BILL_TO,
        invoiceLanguage: 'en',
      }),
      language: 'en',
      billTo: FLEET_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'member-invoice',
      detail: detail({
        number: 'INV-202606-0005',
        lines: [
          sessionLine(5, 'drv_g', 'Jana Weber', 1800),
          sessionLine(6, 'drv_g', 'Jana Weber', 900),
        ],
        fleet: { id: 'flt_g', name: 'Northwind' },
        memberBilled: true,
        periodStart: '2026-05-01',
        billTo: DRIVER_BILL_TO,
        invoiceLanguage: 'en',
      }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'credit-note-of-paid',
      detail: detail({
        number: 'CN-202606-0001',
        kind: 'credit_note',
        lines: [golLine('energy', -1840, 0.19), golLine('time', -250, 0.19)],
        creditReason: 'Wrong tariff applied',
        creditedInvoice: {
          id: 'inv_credited',
          invoiceNumber: 'INV-202605-0099',
          issuedAt: new Date('2026-05-30T12:00:00Z'),
          paidAt: new Date('2026-05-30T12:00:00Z'),
        },
      }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'zero-rate-line',
      detail: detail({
        number: 'INV-202606-0006',
        lines: [golLine('energy', 1200, 0.19), golLine('sessionFee', 200, 0)],
      }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'paid-by-card',
      detail: detail({
        number: 'INV-202606-0007',
        lines: [golLine('energy', 2300, 0.19)],
        status: 'paid',
        paidAt: ISSUED,
      }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'paid',
    },
    {
      name: 'zh-tw',
      detail: detail({
        number: 'INV-202606-0008',
        lines: aggregatedLines(),
        driverLanguage: 'zh-TW',
      }),
      language: 'zh-TW',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'seller-tax-labels',
      detail: detail({
        number: 'INV-202606-0011',
        lines: aggregatedLines(),
        driverLanguage: 'de',
      }),
      language: 'de',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      // The company tax number label prints as typed; the empty VAT ID label prints the template label.
      settings: {
        'company.taxNumber': '12-3456789',
        'company.taxNumberLabel': 'EIN',
        'company.vatIdLabel': '',
      },
    },
    {
      name: 'long-40-lines',
      detail: detail({ number: 'INV-202606-0009', lines: longLines }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
    },
    {
      name: 'table-weights',
      detail: detail({ number: 'INV-202606-0010', lines: factLines() }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      document: (d) => ({
        ...d,
        columns: [
          { ...defaultInvoiceColumn('description'), width: 6 },
          { ...defaultInvoiceColumn('quantity'), width: 2, align: 'center' },
          {
            ...defaultInvoiceColumn('energyKwh'),
            width: 2,
            format: {
              weight: 'regular',
              size: 'small',
              decimals: 3,
              showUnit: true,
              italic: false,
              underline: false,
            },
          },
          {
            ...defaultInvoiceColumn('pricePerKwh'),
            width: 3,
            format: {
              weight: 'regular',
              size: 'normal',
              decimals: null,
              showUnit: true,
              italic: false,
              underline: false,
            },
          },
          {
            ...defaultInvoiceColumn('taxRate'),
            width: 2,
            format: {
              weight: 'regular',
              size: 'normal',
              decimals: 1,
              showUnit: false,
              italic: false,
              underline: false,
            },
          },
          {
            ...defaultInvoiceColumn('net'),
            width: 3,
            format: {
              weight: 'bold',
              size: 'normal',
              decimals: 4,
              showUnit: true,
              italic: false,
              underline: false,
            },
          },
          {
            ...defaultInvoiceColumn('gross'),
            width: 3,
            align: 'left',
            format: {
              weight: 'regular',
              size: 'normal',
              decimals: 0,
              showUnit: false,
              italic: false,
              underline: false,
            },
          },
        ],
      }),
    },
    {
      name: 'custom-column',
      detail: detail({ number: 'INV-202606-0011', lines: factLines(), driverLanguage: 'de' }),
      language: 'de',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      document: (d) => ({
        ...d,
        columns: [
          defaultInvoiceColumn('description'),
          {
            ...newCustomInvoiceColumn(),
            label: { ...newCustomInvoiceColumn().label, de: 'VORGANG' },
            text: '{{transactionId}} an {{station}}{{#if unit}} ({{unit}}){{/if}}, {{startTime}} bis {{endTime}}',
          },
          defaultInvoiceColumn('quantity'),
          defaultInvoiceColumn('taxRate'),
          defaultInvoiceColumn('net'),
        ],
      }),
    },
    {
      name: 'description-parts',
      detail: detail({ number: 'INV-202606-0012', lines: factLines() }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      document: (d) => ({
        ...d,
        description: { parts: ['date', 'station', 'energy', 'transactionId'], separator: ' | ' },
      }),
    },
    {
      name: 'din-form-a',
      detail: detail({ number: 'INV-202606-0013', lines: aggregatedLines(), driverLanguage: 'de' }),
      language: 'de',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      settings: { 'pdf.logo': TALL_LOGO },
      document: (d) => ({ ...d, addressPreset: 'din5008A', printFoldMarks: true }),
    },
    {
      name: 'din-form-b',
      detail: detail({ number: 'INV-202606-0014', lines: longLines }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      settings: { 'pdf.logo': TALL_LOGO },
      document: (d) => ({ ...d, addressPreset: 'din5008B' }),
    },
    {
      name: 'custom-columns',
      detail: detail({ number: 'INV-202606-0015', lines: factLines() }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      document: (d) => ({
        ...d,
        columns: [
          defaultInvoiceColumn('description'),
          {
            ...newCustomInvoiceColumn(),
            label: { ...newCustomInvoiceColumn().label, en: 'TRANSACTION' },
            text: '{{transactionId}}',
          },
          {
            ...newCustomInvoiceColumn('custom3'),
            label: { ...newCustomInvoiceColumn().label, en: 'CHARGER' },
            text: '{{station}}{{#if unit}} / {{unit}}{{/if}}',
            format: { ...newCustomInvoiceColumn().format, weight: 'bold' },
          },
          {
            ...newCustomInvoiceColumn('custom2'),
            label: { ...newCustomInvoiceColumn().label, en: 'TIME' },
            text: '{{startTime}} to {{endTime}}',
            align: 'right',
            format: { ...newCustomInvoiceColumn().format, size: 'small', italic: true },
          },
          defaultInvoiceColumn('net'),
        ],
      }),
    },
    {
      name: 'ten-columns',
      detail: detail({ number: 'INV-202606-0016', lines: factLines() }),
      language: 'en',
      billTo: DRIVER_BILL_TO,
      servicePeriod: PERIOD,
      statusAtIssue: 'issued',
      document: (d) => ({
        ...d,
        columns: (
          [
            'description',
            'quantity',
            'unitPrice',
            'taxRate',
            'net',
            'site',
            'station',
            'driver',
            'energyKwh',
            'transactionId',
          ] as const
        ).map(defaultInvoiceColumn),
      }),
    },
  ];
}

/** A logo four times as tall as wide, which the DIN 5008 letterhead must scale down. */
const TALL_LOGO = `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="400" viewBox="0 0 100 400"><rect width="100" height="400" fill="#123456"/></svg>',
).toString('base64')}`;
