// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { applyInvoiceDiscount } from '@evtivity/lib/invoice-discount';

/** A fleet invoice discount rule as PATCH /v1/fleets/:id/billing-profile takes it. */
export type InvoiceDiscountRule =
  | { kind: 'percent'; percent: string; label: string }
  | { kind: 'fixed'; fixedCents: number; label: string };

export type DiscountKind = '' | 'percent' | 'fixed';

export interface DiscountForm {
  kind: DiscountKind;
  percent: string;
  amount: string;
  label: string;
}

export interface StoredDiscount {
  invoiceDiscountKind?: 'percent' | 'fixed' | null;
  invoiceDiscountPercent?: string | null;
  invoiceDiscountFixedCents?: number | null;
  invoiceDiscountLabel?: string | null;
}

const PERCENT = /^\d{1,3}(\.\d{1,2})?$/;
const AMOUNT = /^\d{1,7}([.,]\d{1,2})?$/;
const MAX_FIXED_CENTS = 100_000_000;

/** The form values of a stored rule. */
export function discountFormFrom(stored: StoredDiscount): DiscountForm {
  return {
    kind: stored.invoiceDiscountKind ?? '',
    percent: stored.invoiceDiscountPercent ?? '',
    amount:
      stored.invoiceDiscountFixedCents != null
        ? centsToMajorInput(stored.invoiceDiscountFixedCents)
        : '',
    label: stored.invoiceDiscountLabel ?? '',
  };
}

/** The percent as the API takes it ("12.5" becomes "12.50"), or null when it is not 0.01 to 100. */
export function normalizeDiscountPercent(text: string): string | null {
  const trimmed = text.trim().replace(',', '.');
  if (!PERCENT.test(trimmed)) return null;
  const value = Number(trimmed);
  if (value < 0.01 || value > 100) return null;
  return value.toFixed(2);
}

/** Major units typed by the user as cents, or null when not above 0 with at most two decimals. */
export function discountAmountCents(text: string): number | null {
  const trimmed = text.trim();
  if (!AMOUNT.test(trimmed)) return null;
  const cents = parseMajorInputToCents(trimmed.replace(',', '.'));
  return cents != null && cents >= 1 && cents <= MAX_FIXED_CENTS ? cents : null;
}

export type DiscountErrors = Partial<Record<'percent' | 'amount' | 'label', true>>;

/** The rule the form describes, or the fields that are not valid; null rule for No Discount. */
export function discountRuleFromForm(form: DiscountForm): {
  rule: InvoiceDiscountRule | null;
  errors: DiscountErrors;
} {
  if (form.kind === '') return { rule: null, errors: {} };
  const errors: DiscountErrors = {};
  const label = form.label.trim();
  if (label.length < 1 || label.length > 100) errors.label = true;
  if (form.kind === 'percent') {
    const percent = normalizeDiscountPercent(form.percent);
    if (percent == null) errors.percent = true;
    if (percent == null || errors.label === true) return { rule: null, errors };
    return { rule: { kind: 'percent', percent, label }, errors };
  }
  const fixedCents = discountAmountCents(form.amount);
  if (fixedCents == null) errors.amount = true;
  if (fixedCents == null || errors.label === true) return { rule: null, errors };
  return { rule: { kind: 'fixed', fixedCents, label }, errors };
}

/** The stored rule in the PATCH shape, or null for none. */
export function storedDiscountRule(stored: StoredDiscount): InvoiceDiscountRule | null {
  const label = stored.invoiceDiscountLabel ?? '';
  if (stored.invoiceDiscountKind === 'percent' && stored.invoiceDiscountPercent != null) {
    return { kind: 'percent', percent: Number(stored.invoiceDiscountPercent).toFixed(2), label };
  }
  if (stored.invoiceDiscountKind === 'fixed' && stored.invoiceDiscountFixedCents != null) {
    return { kind: 'fixed', fixedCents: stored.invoiceDiscountFixedCents, label };
  }
  return null;
}

/**
 * The discount of a percent rule on a line of this net, from the one discount
 * rule the invoices use (half up to the cent, in integer math).
 */
export function percentDiscountCents(netCents: number, percent: string): number {
  const [line] = applyInvoiceDiscount([{ sessionKey: null, netCents, taxCents: 0, taxRate: 0 }], {
    kind: 'percent',
    percent,
    label: 'example',
  });
  return line?.discountCents ?? 0;
}

/** The discount fields an issued invoice line carries. */
export interface DiscountedLine {
  totalCents: number;
  listNetCents?: number | null;
  discountCents?: number | null;
  discountLabel?: string | null;
}

/** A line with a discount (negative on a credit note). */
export function isDiscountedLine(line: DiscountedLine): boolean {
  return (line.discountCents ?? 0) !== 0 && line.listNetCents != null;
}

/** The line's net before its discount: the list net of a discounted line, else its net. */
export function lineListNet(line: DiscountedLine): number {
  return isDiscountedLine(line) ? (line.listNetCents ?? line.totalCents) : line.totalCents;
}

/** Subtotal before discounts and the discounts total, or null when no line is discounted. */
export function invoiceDiscountTotals(
  lines: readonly DiscountedLine[],
): { listSubtotalCents: number; discountsTotalCents: number } | null {
  if (!lines.some(isDiscountedLine)) return null;
  const discountsTotalCents = lines.reduce(
    (sum, l) => sum + (isDiscountedLine(l) ? (l.discountCents ?? 0) : 0),
    0,
  );
  const listSubtotalCents = lines.reduce((sum, l) => sum + lineListNet(l), 0);
  return { listSubtotalCents, discountsTotalCents };
}
