// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { getCompanyCurrency } from '@evtivity/database';
import { INVOICE_TABLE_LAYOUT } from '@evtivity/lib/invoice-table-layout';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceDetail } from './invoice.service.js';
import type { InvoiceLanguage } from './invoice-labels.js';
import { loadInvoiceAsset } from './invoice-pdf-store.js';
import { renderInvoicePdf } from './invoice-render.js';
import { sampleInvoiceDetail } from './invoice-sample.js';
import type { InvoiceSampleKind } from './invoice-sample.js';
import {
  buildFirstRenderSnapshot,
  buildInvoiceSnapshot,
  readSnapshotSources,
  readSnapshotSourcesFromSettings,
} from './invoice-snapshot.js';
import type { InvoiceSnapshotData, SnapshotSources } from './invoice-snapshot.js';
import { db } from '@evtivity/database';

/**
 * The live preview of an invoice template: the same renderer as an issued
 * invoice, on sample data or a real invoice, with unsaved settings laid over
 * the current ones. Never stored, never audited, writes nothing.
 */

export interface TemplatePreviewInput {
  document: InvoiceTemplateDocument;
  language: InvoiceLanguage;
  letterheadSha256: string | null;
  /** Unsaved settings values, already normalized as a save would store them. */
  settingsOverride: Record<string, unknown>;
}

async function previewSources(override: Record<string, unknown>): Promise<SnapshotSources> {
  if (Object.keys(override).length === 0) return readSnapshotSources(db);
  const current = await readSnapshotSources(db);
  // Rebuild from the current values with the unsaved ones laid over them.
  const values: Record<string, unknown> = {
    'company.name': current.seller.name,
    'company.street': current.seller.street ?? '',
    'company.zip': current.seller.zip ?? '',
    'company.city': current.seller.city ?? '',
    'company.state': current.seller.state ?? '',
    'company.country': current.seller.country ?? '',
    'company.vatId': current.seller.vatId ?? '',
    'company.vatIdLabel': current.seller.vatIdLabel ?? '',
    'company.taxNumber': current.seller.taxNumber ?? '',
    'company.taxNumberLabel': current.seller.taxNumberLabel ?? '',
    'company.registrationNumber': current.seller.registrationNumber ?? '',
    'company.invoiceEmail': current.seller.email ?? '',
    'company.invoicePhone': current.seller.phone ?? '',
    'company.bankAccountHolder': current.payment.accountHolder ?? '',
    'company.iban': current.payment.iban ?? '',
    'company.bic': current.payment.bic ?? '',
    'company.bankName': current.payment.bankName ?? '',
    'invoice.epcQrEnabled': current.payment.epcQrEnabled,
    'invoice.paymentQrFallback': current.payment.qrFallback,
    'pdf.footer': current.footer,
    'system.timezone': current.timeZone,
    'pdf.logo':
      current.logo != null
        ? `data:${current.logo.contentType};base64,${current.logo.bytes.toString('base64')}`
        : '',
    ...override,
  };
  return readSnapshotSourcesFromSettings(values);
}

async function render(
  input: TemplatePreviewInput,
  detail: Parameters<typeof renderInvoicePdf>[0]['detail'],
  snapshot: InvoiceSnapshotData,
  logo: { contentType: string; bytes: Buffer } | null,
): Promise<Buffer> {
  const letterhead = await loadInvoiceAsset(input.letterheadSha256);
  return renderInvoicePdf({
    detail,
    snapshot: {
      ...snapshot,
      numberFormat: input.document.numberFormat,
      language: input.language,
      // The preview shows the next invoice, on an earlier invoice too.
      tableLayout: INVOICE_TABLE_LAYOUT,
    },
    document: input.document,
    logo,
    letterhead: letterhead?.bytes ?? null,
  });
}

/** The preview on fictional data of the given kind, with the current (or unsaved) settings. */
export async function previewTemplateOnSample(
  input: TemplatePreviewInput,
  kind: InvoiceSampleKind,
): Promise<Buffer> {
  const [sources, currency] = await Promise.all([
    previewSources(input.settingsOverride),
    getCompanyCurrency(),
  ]);
  const sample = sampleInvoiceDetail(kind, currency, input.document.numbering);
  const snapshot = buildInvoiceSnapshot(sources, {
    language: input.language,
    numberFormat: input.document.numberFormat,
    billTo: sample.billTo,
    servicePeriod: sample.servicePeriod,
    statusAtIssue: 'issued',
    paymentTermsDays: 14,
    templateRevisionId: null,
  });
  return render(input, sample.detail, snapshot, sources.logo);
}

/**
 * The preview on a real invoice: its stored snapshot, or one built in memory
 * when it has none (never written).
 */
export async function previewTemplateOnInvoice(
  input: TemplatePreviewInput,
  detail: InvoiceDetail,
): Promise<Buffer> {
  if (detail.snapshot != null) {
    const logo = await loadInvoiceAsset(detail.snapshot.branding.logoSha256);
    return render(input, detail, detail.snapshot, logo);
  }
  const built = await buildFirstRenderSnapshot(db, detail.invoice);
  return render(input, detail, built.data, built.logo);
}
