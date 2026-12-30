// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import {
  INVOICE_TABLE_WIDTH,
  invoiceColumnWidthProblems,
} from '@evtivity/lib/invoice-table-layout';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { measureInvoiceTableColumns } from './invoice-layout-renderer.js';
import { sampleInvoiceDetail } from './invoice-sample.js';
import { buildInvoiceSnapshot, readSnapshotSourcesFromSettings } from './invoice-snapshot.js';

/**
 * `column_too_narrow:<key>` for each weighted column whose share by weight is
 * below its minimum width on the sample driver invoice the preview renders, in
 * any invoice language and in the fonts of both the PDF and its PDF/A copy
 * (an e-invoice): the `auto` columns take the widths the renderer measures there.
 */
export function templateColumnWidthProblems(
  document: InvoiceTemplateDocument,
  currency: string,
): string[] {
  if (document.columns.every((column) => column.width === 'auto')) return [];
  const sample = sampleInvoiceDetail('driver', currency, document.numbering);
  const sources = readSnapshotSourcesFromSettings({});
  const problems = new Set<string>();
  for (const language of INVOICE_LANGUAGES) {
    const snapshot = buildInvoiceSnapshot(sources, {
      language,
      numberFormat: document.numberFormat,
      billTo: sample.billTo,
      servicePeriod: sample.servicePeriod,
      statusAtIssue: 'issued',
      paymentTermsDays: 14,
      templateRevisionId: null,
    });
    const input = { detail: sample.detail, snapshot, document, logo: null, hasLetterhead: false };
    for (const pdfA of [false, true]) {
      const measures = measureInvoiceTableColumns(input, pdfA);
      for (const problem of invoiceColumnWidthProblems(
        document.columns,
        measures,
        INVOICE_TABLE_WIDTH,
      )) {
        problems.add(problem);
      }
    }
  }
  return [...problems];
}
