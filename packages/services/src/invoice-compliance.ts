// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import type { InvoiceSnapshotData } from './invoice-snapshot.js';

/**
 * What an issued invoice lacks of the content § 14 Abs. 4 UStG asks for. A
 * warning for the operator only: an invoice is never refused for it.
 */
export const INVOICE_COMPLIANCE_PROBLEMS = [
  'seller_name_missing',
  'seller_address_missing',
  'seller_tax_id_missing',
  'recipient_address_missing',
  'service_period_missing',
  'zero_rate_note_missing',
] as const;
export type InvoiceComplianceProblem = (typeof INVOICE_COMPLIANCE_PROBLEMS)[number];

/** Above this gross amount (EUR cents) the recipient's address is required (§ 33 UStDV). */
const SMALL_INVOICE_LIMIT_CENTS = 25_000;

function blank(value: string | null | undefined): boolean {
  return value == null || value.trim() === '';
}

export interface ComplianceInvoice {
  kind: string;
  fleetId: string | null;
  memberBilled: boolean;
  currency: string;
  totalCents: number;
}

export function invoiceComplianceProblems(
  snapshot: InvoiceSnapshotData,
  invoice: ComplianceInvoice,
  lines: ReadonlyArray<{ taxRate: string | number }>,
  document: InvoiceTemplateDocument | null,
): InvoiceComplianceProblem[] {
  const problems: InvoiceComplianceProblem[] = [];
  const { seller, billTo } = snapshot;
  if (blank(seller.name)) problems.push('seller_name_missing');
  if (blank(seller.street) || blank(seller.city)) problems.push('seller_address_missing');
  if (blank(seller.vatId) && blank(seller.taxNumber)) problems.push('seller_tax_id_missing');
  const needsRecipientAddress =
    (invoice.fleetId != null && !invoice.memberBilled) ||
    invoice.currency.toUpperCase() !== 'EUR' ||
    Math.abs(invoice.totalCents) > SMALL_INVOICE_LIMIT_CENTS;
  if (needsRecipientAddress && (blank(billTo.street) || blank(billTo.city))) {
    problems.push('recipient_address_missing');
  }
  if (snapshot.servicePeriod == null) problems.push('service_period_missing');
  const zeroRate = lines.some((line) => Number(line.taxRate) === 0);
  const note = document?.texts[snapshot.language].zeroRateNote ?? '';
  if (zeroRate && note.trim() === '') problems.push('zero_rate_note_missing');
  return problems;
}

/** The seller problems of the current settings (Settings > Company). */
export function sellerComplianceProblems(
  seller: InvoiceSnapshotData['seller'],
): InvoiceComplianceProblem[] {
  const problems: InvoiceComplianceProblem[] = [];
  if (blank(seller.name)) problems.push('seller_name_missing');
  if (blank(seller.street) || blank(seller.city)) problems.push('seller_address_missing');
  if (blank(seller.vatId) && blank(seller.taxNumber)) problems.push('seller_tax_id_missing');
  return problems;
}
