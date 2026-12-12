// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Zip, ZipPassThrough } from 'fflate';
import { asc, count, inArray, sql } from 'drizzle-orm';
import { db, getSystemTimezone, invoices } from '@evtivity/database';
import type { UiLanguage } from '@evtivity/lib/languages';
import { reportFileName } from './report-dates.js';
import {
  ISSUED_INVOICE_STATUSES,
  allOf,
  assertAllSitesScope,
  invoiceFilterConditions,
  readFinanceFilters,
  type FinanceFilters,
} from './finance-filters.js';
import { invoiceFileStem } from '../einvoice-store.js';
import { getInvoice } from '../invoice.service.js';
import { invoicePdfBytes } from '../invoice-pdf-store.js';
import type {
  ReportColumnAccess,
  ReportGeneratorContext,
  ReportGeneratorResult,
} from '../report-registry.js';
import type { ReportSiteScope } from '../report-scope.js';

/** The most invoices one invoice PDF report holds, so one job stays bounded. */
export const MAX_INVOICE_PDFS = 2000;

/** The most PDF data one invoice PDF report holds (100 MB), so one job's memory stays bounded. */
export const MAX_INVOICE_PDF_BYTES = 100 * 1024 * 1024;

/** ZIP headers per entry (local header, data descriptor, central record) plus the end record. */
const ZIP_ENTRY_OVERHEAD_BYTES = 512;
const ZIP_END_OVERHEAD_BYTES = 1024;

function tooLarge(): string {
  return `The invoice PDF report holds at most ${String(MAX_INVOICE_PDF_BYTES / (1024 * 1024))} MB of PDF data; choose a shorter period or more filters`;
}

/**
 * The ZIP output, written once into one buffer sized for the most the report may hold:
 * each chunk is copied in as it comes, so no PDF stays referenced and no second whole
 * copy of the file exists. Untouched capacity is never written, so a small report does
 * not use the whole allocation.
 */
class ZipOutput {
  private readonly buffer: Buffer;
  private used = 0;

  constructor(capacity: number) {
    this.buffer = Buffer.allocUnsafe(capacity);
  }

  write(chunk: Uint8Array): void {
    if (this.used + chunk.length > this.buffer.length) throw new Error(tooLarge());
    this.buffer.set(chunk, this.used);
    this.used += chunk.length;
  }

  bytes(): Buffer {
    return this.buffer.subarray(0, this.used);
  }
}

/** The invoices and credit notes whose PDFs the report holds: issued ones, never drafts or void. */
function pdfConditions(filters: FinanceFilters, timeZone: string) {
  return allOf([
    inArray(invoices.status, [...ISSUED_INVOICE_STATUSES]),
    ...invoiceFilterConditions(filters, timeZone),
  ]);
}

function tooMany(found: number): string {
  return `The invoice PDF report holds at most ${String(MAX_INVOICE_PDFS)} invoices and the filters select ${String(found)}; choose a shorter period or more filters`;
}

/** Why the filters select too many invoices for one ZIP, or null when they fit. */
export async function invoicePdfsVolumeError(
  rawFilters: Record<string, unknown>,
): Promise<string | null> {
  const timeZone = await getSystemTimezone();
  const [row] = await db
    .select({ n: count() })
    .from(invoices)
    .where(pdfConditions(readFinanceFilters(rawFilters), timeZone));
  const found = row?.n ?? 0;
  return found > MAX_INVOICE_PDFS ? tooMany(found) : null;
}

/** A ZIP entry name per invoice number; a second file with the same name gets a suffix. */
export function zipEntryNames(invoiceNumbers: readonly string[]): string[] {
  const used = new Set<string>();
  return invoiceNumbers.map((number) => {
    const stem = invoiceFileStem(number);
    let name = `${stem}.pdf`;
    for (let n = 2; used.has(name); n++) name = `${stem}-${String(n)}.pdf`;
    used.add(name);
    return name;
  });
}

/**
 * A ZIP of the PDFs of the issued invoices and credit notes the filters select: the stored
 * PDF when object storage holds a matching copy, else rendered from the invoice snapshot,
 * as the invoice PDF download. PDFs are stored uncompressed (they are compressed already),
 * one at a time, copied straight into the one output buffer, so only the archive and one
 * PDF are in memory. At most `MAX_INVOICE_PDFS` invoices and `MAX_INVOICE_PDF_BYTES` of
 * PDF data: more fail the report rather than build an unbounded file.
 */
export async function generateInvoicePdfsReport(
  rawFilters: Record<string, unknown>,
  _format: string,
  _language: UiLanguage,
  siteIds: ReportSiteScope,
  _access: ReportColumnAccess,
  context: ReportGeneratorContext = {},
): Promise<ReportGeneratorResult> {
  assertAllSitesScope(siteIds);
  const timeZone = await getSystemTimezone();
  const filters = readFinanceFilters(rawFilters);
  const selected = await db
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber })
    .from(invoices)
    .where(pdfConditions(filters, timeZone))
    .orderBy(sql`${invoices.issuedAt} ASC NULLS LAST`, asc(invoices.invoiceNumber))
    .limit(MAX_INVOICE_PDFS + 1);
  if (selected.length > MAX_INVOICE_PDFS) throw new Error(tooMany(selected.length));

  const names = zipEntryNames(selected.map((s) => s.invoiceNumber));
  const output = new ZipOutput(
    MAX_INVOICE_PDF_BYTES +
      selected.length * ZIP_ENTRY_OVERHEAD_BYTES +
      names.reduce((sum, name) => sum + 2 * Buffer.byteLength(name), 0) +
      ZIP_END_OVERHEAD_BYTES,
  );
  const failure: { error: Error | null } = { error: null };
  const zip = new Zip((err, chunk) => {
    if (err != null) failure.error = err;
    else output.write(chunk);
  });
  let pdfBytes = 0;
  for (const [index, { id }] of selected.entries()) {
    const detail = await getInvoice(id);
    if (detail == null) throw new Error(`Invoice ${id} disappeared while building the ZIP`);
    const pdf = await invoicePdfBytes(detail, { loadStorage: context.loadStorage });
    pdfBytes += pdf.length;
    if (pdfBytes > MAX_INVOICE_PDF_BYTES) throw new Error(tooLarge());
    const entry = new ZipPassThrough(names[index] ?? `${id}.pdf`);
    zip.add(entry);
    entry.push(pdf, true);
  }
  zip.end();
  if (failure.error != null) throw failure.error;
  return {
    data: output.bytes(),
    fileName: reportFileName('invoice-pdfs', filters.dateFrom, filters.dateTo, 'zip'),
  };
}
