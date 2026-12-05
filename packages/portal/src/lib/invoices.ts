// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { API_BASE_URL } from './config';
import { ApiError } from './api';

export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'void' | 'credited';

/** A row of GET /v1/portal/invoices: an invoice or credit note of the signed-in driver. */
export interface PortalInvoice {
  id: string;
  invoiceNumber: string;
  kind: 'invoice' | 'credit_note';
  status: InvoiceStatus;
  /** Member invoices: the fleet whose account the sessions were charged on. */
  viaFleetName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  creditedInvoiceId: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  createdAt: string;
}

export interface PortalInvoiceLine {
  id: number;
  sessionId: string | null;
  description: string;
  quantity: string;
  unitPriceCents: number;
  totalCents: number;
  taxCents: number;
  taxRate: string;
  kind: string | null;
  sessionDate: string | null;
  energyWh: number | null;
  stationName: string | null;
  /** Net before the fleet discount; null when the line has none. */
  listNetCents?: number | null;
  /** The line's discount in cents (negative on a credit note), 0 without one. */
  discountCents?: number | null;
  discountLabel?: string | null;
}

export interface PortalInvoiceDetail extends PortalInvoice {
  billTo: Record<string, unknown> | null;
  creditReason: string | null;
  /** The e-invoice frozen at issue (the default e-invoice format then); null for none. */
  einvoiceFormat?: EInvoiceFormat | null;
  lineItems: PortalInvoiceLine[];
  taxBreakdown: Array<{ taxRate: number; netCents: number; taxCents: number; grossCents: number }>;
  creditedInvoice: { id: string; invoiceNumber: string } | null;
  creditNote: { id: string; invoiceNumber: string } | null;
}

/** Badge variant of an invoice status. */
export function invoiceStatusVariant(
  status: InvoiceStatus,
): 'success' | 'secondary' | 'outline' | 'info' {
  switch (status) {
    case 'paid':
      return 'success';
    case 'issued':
      return 'info';
    case 'credited':
      return 'secondary';
    default:
      return 'outline';
  }
}

/** The printable lines of a bill-to snapshot (name, street, city line, country, email). */
export function billToLines(billTo: Record<string, unknown> | null): string[] {
  if (billTo == null) return [];
  const text = (key: string): string => {
    const v = billTo[key];
    return typeof v === 'string' ? v.trim() : '';
  };
  const cityLine = [text('zip'), text('city'), text('state')].filter((s) => s !== '').join(' ');
  return [text('name'), text('street'), cityLine, text('country'), text('email')].filter(
    (s) => s !== '',
  );
}

/**
 * Downloads the invoice PDF (GET /v1/portal/invoices/:id/pdf) as a file. The
 * session cookie authenticates it; the JSON client cannot return bytes.
 */
export async function downloadInvoicePdf(invoice: {
  id: string;
  invoiceNumber: string;
}): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/v1/portal/invoices/${invoice.id}/pdf`, {
    credentials: 'include',
  });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${invoice.invoiceNumber}.pdf`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/**
 * Downloads the e-invoice decided at issue (GET /v1/portal/invoices/:id/einvoice),
 * named as the server names it.
 */
export async function downloadInvoiceEInvoice(invoice: {
  id: string;
  invoiceNumber: string;
}): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/v1/portal/invoices/${invoice.id}/einvoice`, {
    credentials: 'include',
  });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  const blob = await res.blob();
  const named = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = named ?? `${invoice.invoiceNumber}-einvoice`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** A line with a fleet discount (negative on a credit note). */
export function isDiscountedLine(line: PortalInvoiceLine): boolean {
  return (line.discountCents ?? 0) !== 0 && line.listNetCents != null;
}

/** The line's net before its discount: the list net of a discounted line, else its net. */
export function lineListNet(line: PortalInvoiceLine): number {
  return isDiscountedLine(line) ? (line.listNetCents ?? line.totalCents) : line.totalCents;
}

/** Subtotal before discounts and the discounts total, or null when no line is discounted. */
export function invoiceDiscountTotals(
  lines: readonly PortalInvoiceLine[],
): { listSubtotalCents: number; discountsTotalCents: number } | null {
  if (!lines.some(isDiscountedLine)) return null;
  return {
    listSubtotalCents: lines.reduce((sum, l) => sum + lineListNet(l), 0),
    discountsTotalCents: lines.reduce(
      (sum, l) => sum + (isDiscountedLine(l) ? (l.discountCents ?? 0) : 0),
      0,
    ),
  };
}
