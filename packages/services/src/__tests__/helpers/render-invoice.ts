// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Renders an invoice in unit tests the way an issued invoice renders: a
// snapshot built from the given settings rows, the template document, and the
// stored lines. Needs no database.

import { DEFAULT_PDF_FOOTER, normalizePdfFooter } from '@evtivity/lib';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { INVOICE_TABLE_LAYOUT } from '@evtivity/lib/invoice-table-layout';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceDetail } from '../../invoice.service.js';
import { renderInvoicePdf } from '../../invoice-render.js';
import {
  INVOICE_SNAPSHOT_SCHEMA_VERSION,
  invoiceLanguageAtIssue,
  logoSourceFromSetting,
} from '../../invoice-snapshot.js';
import type { InvoiceSnapshotData, InvoiceSnapshotPayment } from '../../invoice-snapshot.js';
import type { FleetBillTo } from '../../invoice-bill-to.js';

export interface TestPayment {
  accountHolder: string | null;
  iban: string | null;
  bic: string | null;
  bankName: string | null;
  epcQrEnabled: boolean;
  qrFallback?: string;
}

const NO_BANK: TestPayment = {
  accountHolder: null,
  iban: null,
  bic: null,
  bankName: null,
  epcQrEnabled: true,
};

function text(values: Record<string, unknown>, key: string): string | null {
  const value = values[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export interface TestRenderOptions {
  settings?: Record<string, unknown>;
  payment?: TestPayment;
  document?: InvoiceTemplateDocument;
  billTo?: FleetBillTo;
  servicePeriod?: { start: string; end: string } | null;
  letterhead?: Buffer | null;
  reverseCharge?: boolean;
  /** The layout of the line table, the current one by default; null for an invoice issued before. */
  tableLayout?: number | null;
}

/** The snapshot an invoice issued with these settings would hold. */
export function testSnapshot(
  detail: InvoiceDetail,
  options: TestRenderOptions = {},
): InvoiceSnapshotData {
  const values = options.settings ?? {};
  const payment: InvoiceSnapshotPayment = {
    ...{ ...NO_BANK, ...(options.payment ?? {}) },
    qrFallback: options.payment?.qrFallback ?? '',
    paymentTermsDays: 14,
  };
  const { invoice, driver } = detail;
  const driverBillTo: FleetBillTo | null =
    driver != null
      ? {
          name: `${driver.firstName} ${driver.lastName}`.trim(),
          street: null,
          city: null,
          state: null,
          zip: null,
          country: null,
          taxId: null,
          email: driver.email,
        }
      : null;
  const footer = Object.hasOwn(values, 'pdf.footer')
    ? (normalizePdfFooter(values['pdf.footer']) ?? '')
    : DEFAULT_PDF_FOOTER;
  const logo = logoSourceFromSetting(values['pdf.logo']);
  return {
    schemaVersion: INVOICE_SNAPSHOT_SCHEMA_VERSION,
    timeZone: null,
    tableLayout: options.tableLayout === undefined ? INVOICE_TABLE_LAYOUT : options.tableLayout,
    language: invoiceLanguageAtIssue(invoice.language ?? driver?.language),
    numberFormat: (options.document ?? DEFAULT_INVOICE_DOCUMENTS.classic).numberFormat,
    seller: {
      name: text(values, 'company.name') ?? 'EVtivity',
      street: text(values, 'company.street'),
      zip: text(values, 'company.zip'),
      city: text(values, 'company.city'),
      state: text(values, 'company.state'),
      country: text(values, 'company.country'),
      vatId: text(values, 'company.vatId'),
      vatIdLabel: text(values, 'company.vatIdLabel'),
      taxNumber: text(values, 'company.taxNumber'),
      taxNumberLabel: text(values, 'company.taxNumberLabel'),
      registrationNumber: text(values, 'company.registrationNumber'),
      email: text(values, 'company.invoiceEmail'),
      phone: text(values, 'company.invoicePhone'),
    },
    billTo: options.billTo ??
      (invoice.billTo as FleetBillTo | null) ??
      driverBillTo ?? {
        name: '',
        street: null,
        city: null,
        state: null,
        zip: null,
        country: null,
        taxId: null,
      },
    payment,
    branding: { footer, logoSha256: logo?.sha256 ?? null },
    servicePeriod: options.servicePeriod ?? null,
    statusAtIssue: invoice.status === 'paid' ? 'paid' : 'issued',
    templateRevisionId: null,
    reverseCharge: options.reverseCharge ?? false,
    einvoice: null,
  };
}

export async function renderTestInvoice(
  detail: InvoiceDetail,
  options: TestRenderOptions = {},
): Promise<Buffer> {
  const snapshot = testSnapshot(detail, options);
  const logo = logoSourceFromSetting((options.settings ?? {})['pdf.logo']);
  return renderInvoicePdf({
    detail,
    snapshot,
    document: options.document ?? DEFAULT_INVOICE_DOCUMENTS.classic,
    logo,
    letterhead: options.letterhead ?? null,
  });
}
