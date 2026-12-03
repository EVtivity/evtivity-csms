// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  COMPANY_INVOICE_EMAIL_KEY,
  COMPANY_INVOICE_PHONE_KEY,
  COMPANY_REGISTRATION_NUMBER_KEY,
  COMPANY_TAX_NUMBER_KEY,
  COMPANY_TAX_NUMBER_LABEL_KEY,
  COMPANY_VAT_ID_KEY,
  COMPANY_VAT_ID_LABEL_KEY,
} from '@evtivity/lib';
import type { InvoiceDetail } from './invoice.service.js';
import { invoiceLanguageAtIssue } from './invoice-snapshot.js';
import type { InvoiceLanguage } from './invoice-labels.js';
import { addressLines } from './invoice-layout-renderer.js';
import type { InvoiceSeller } from './invoice-layout-renderer.js';
import { invoicePdfBytes } from './invoice-pdf-store.js';
import type { InvoicePdfDeps } from './invoice-pdf-store.js';

export {
  INVOICE_ROW_BAND_COLOR,
  drawQrCode,
  formatPeriod,
  formatServicePeriod,
  groupLinesByDriver,
  readBillTo,
  sellerDetailLines,
} from './invoice-layout-renderer.js';
export type { DriverLineGroup, InvoiceSeller } from './invoice-layout-renderer.js';

/**
 * The PDF language: the given language (the driver's, or the language stored
 * on a fleet invoice) when the PDF can render it, else English. Chinese needs
 * the Noto Sans CJK fonts of the API image (`@evtivity/services/cjk-fonts`).
 */
export function resolveInvoicePdfLanguage(language: string | null | undefined): InvoiceLanguage {
  return invoiceLanguageAtIssue(language);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** The seller from settings rows (key to value), as a snapshot would print it. Empty values are null. */
export function readInvoiceSeller(settings: Record<string, unknown>): InvoiceSeller {
  return {
    name: stringField(settings, 'company.name') ?? 'EVtivity',
    addressLines: addressLines({
      street: settings['company.street'],
      city: settings['company.city'],
      zip: settings['company.zip'],
      state: settings['company.state'],
      country: settings['company.country'],
    }),
    vatId: stringField(settings, COMPANY_VAT_ID_KEY),
    vatIdLabel: stringField(settings, COMPANY_VAT_ID_LABEL_KEY),
    taxNumber: stringField(settings, COMPANY_TAX_NUMBER_KEY),
    taxNumberLabel: stringField(settings, COMPANY_TAX_NUMBER_LABEL_KEY),
    registrationNumber: stringField(settings, COMPANY_REGISTRATION_NUMBER_KEY),
    email: stringField(settings, COMPANY_INVOICE_EMAIL_KEY),
    phone: stringField(settings, COMPANY_INVOICE_PHONE_KEY),
  };
}

/**
 * The PDF of an invoice or credit note. Renders only from the invoice's
 * snapshot (written on first render when it has none) and its template
 * revision; never from the current settings. With storage, the PDF is stored
 * once and read back afterwards.
 */
export async function generateInvoicePdf(
  detail: InvoiceDetail,
  deps: InvoicePdfDeps = {},
): Promise<Buffer> {
  return invoicePdfBytes(detail, deps);
}
