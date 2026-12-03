// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { allocateCents, taxOnNet } from './price-display.js';

/**
 * Invoice line discounts (invoice templates plan, Section G, invariants I1 to
 * I6). The single place that computes discount amounts (I8): the fleet and
 * member invoice builders call applyInvoiceDiscount at issue with the rule
 * read under the fleet lock, and the credit note negates the issued lines
 * with negateDiscountedLines. Pure and browser-safe
 * (`@evtivity/lib/invoice-discount`).
 *
 * - Percent (I1): a line's discount is its list net times the percent,
 *   rounded half up to the cent, in exact integer math (the percent is a
 *   decimal string with up to two decimals, read as whole hundredths).
 * - Fixed (I1): a net amount per session (sessionKey; a line without one is
 *   its own session), capped at the session's net (the sum of its line nets,
 *   at least 0) and split over the session's lines with a net above 0 by
 *   their net (allocateCents: largest remainder, ties to the earlier line).
 * - Never negative (I2): a line with a net of 0 or less gets no discount, and
 *   0 <= discount <= list net on every line.
 * - Tax (I3): a discounted line's tax is taxOnNet of its discounted net,
 *   capped at its list tax so the gross never rises; a line without a
 *   discount keeps its tax exactly.
 * - The list amounts are the input amounts (I5), and a credit note is the
 *   exact negation of every amount with the rule copied (I6).
 */
export type InvoiceDiscountRule =
  | { kind: 'percent'; percent: string; label: string } // "12.50"
  | { kind: 'fixed'; fixedCents: number; label: string };

export interface DiscountableLine {
  /** The session the line bills; null makes the line its own session. */
  sessionKey: string | null;
  netCents: number;
  taxCents: number;
  /** Tax rate as a fraction (0.19 is 19%). */
  taxRate: number;
}

export interface DiscountedLine extends DiscountableLine {
  /** The net before the discount (the input netCents). */
  listNetCents: number;
  /** The tax before the discount (the input taxCents). */
  listTaxCents: number;
  discountCents: number;
  rule: InvoiceDiscountRule | null;
}

/** Smallest and largest percent, in hundredths of a percent (0.01 to 100). */
const MIN_PERCENT_HUNDREDTHS = 1;
const MAX_PERCENT_HUNDREDTHS = 10_000;
export const INVOICE_DISCOUNT_MAX_FIXED_CENTS = 100_000_000;
export const INVOICE_DISCOUNT_LABEL_MAX_LENGTH = 100;

const PERCENT_PATTERN = /^(\d{1,3})(?:\.(\d{1,2}))?$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

/** A percent string ("12.5", "12.50") as whole hundredths (1250), null when not 0.01 to 100. */
function percentHundredths(percent: string): number | null {
  const match = PERCENT_PATTERN.exec(percent);
  if (match == null) return null;
  const [, whole = '0', fraction = ''] = match;
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (hundredths < MIN_PERCENT_HUNDREDTHS || hundredths > MAX_PERCENT_HUNDREDTHS) return null;
  return hundredths;
}

/**
 * A discount rule as stored, or null when the input is not a valid rule:
 * kind 'percent' with a percent string of up to three digits and two
 * decimals from 0.01 to 100 (returned with two decimals, "12.50"), or kind
 * 'fixed' with a whole number of cents from 1 to 100,000,000; a label of 1
 * to 100 characters after trimming, without control characters (returned
 * trimmed). Other properties are dropped.
 */
export function parseInvoiceDiscountRule(input: unknown): InvoiceDiscountRule | null {
  if (typeof input !== 'object' || input == null) return null;
  const value = input as Record<string, unknown>;
  if (typeof value['label'] !== 'string') return null;
  const label = value['label'].trim();
  if (label.length < 1 || label.length > INVOICE_DISCOUNT_LABEL_MAX_LENGTH) return null;
  if (CONTROL_CHARACTERS.test(label)) return null;
  if (value['kind'] === 'percent') {
    const percent = value['percent'];
    if (typeof percent !== 'string') return null;
    const hundredths = percentHundredths(percent);
    if (hundredths == null) return null;
    const canonical = `${String(Math.floor(hundredths / 100))}.${String(hundredths % 100).padStart(2, '0')}`;
    return { kind: 'percent', percent: canonical, label };
  }
  if (value['kind'] === 'fixed') {
    const fixedCents = value['fixedCents'];
    if (typeof fixedCents !== 'number' || !Number.isSafeInteger(fixedCents)) return null;
    if (fixedCents < 1 || fixedCents > INVOICE_DISCOUNT_MAX_FIXED_CENTS) return null;
    return { kind: 'fixed', fixedCents, label };
  }
  return null;
}

/** listNet * hundredths / 10000 rounded half up, listNet > 0, exact. */
function percentOf(listNetCents: number, hundredths: number): number {
  const product = BigInt(listNetCents) * BigInt(hundredths);
  return Number((2n * product + 10_000n) / 20_000n);
}

/** Per line, the fixed discount: per session, capped at the session net, split by net. */
function fixedDiscounts(lines: readonly DiscountableLine[], fixedCents: number): number[] {
  const discounts = lines.map(() => 0);
  const sessions = new Map<string, number[]>();
  lines.forEach((line, i) => {
    if (line.sessionKey == null) {
      sessions.set(`line:${String(i)}`, [i]);
      return;
    }
    const key = `session:${line.sessionKey}`;
    const members = sessions.get(key);
    if (members == null) sessions.set(key, [i]);
    else members.push(i);
  });
  for (const members of sessions.values()) {
    const sessionNet = members.reduce((sum, i) => sum + (lines[i]?.netCents ?? 0), 0);
    const eligible = members.filter((i) => (lines[i]?.netCents ?? 0) > 0);
    const capped = Math.min(fixedCents, Math.max(0, sessionNet));
    if (capped === 0 || eligible.length === 0) continue;
    const parts = allocateCents(
      capped,
      eligible.map((i) => lines[i]?.netCents ?? 0),
    );
    eligible.forEach((i, k) => {
      discounts[i] = parts[k] ?? 0;
    });
  }
  return discounts;
}

/**
 * Applies the rule to the lines (I1 to I3) and returns one discounted line
 * per input line, in the same order. Pure, browser-safe. A rule of null
 * returns the lines unchanged with a discount of 0 and rule null. Throws a
 * RangeError for a rule parseInvoiceDiscountRule refuses or a line amount
 * that is not a whole number of cents, so an invoice is never issued from a
 * bad rule.
 */
export function applyInvoiceDiscount(
  lines: readonly DiscountableLine[],
  rule: InvoiceDiscountRule | null,
): DiscountedLine[] {
  for (const line of lines) {
    if (!Number.isSafeInteger(line.netCents) || !Number.isSafeInteger(line.taxCents)) {
      throw new RangeError('Invoice line amounts must be whole cents');
    }
  }
  if (rule == null) {
    return lines.map((line) => ({
      sessionKey: line.sessionKey,
      netCents: line.netCents,
      taxCents: line.taxCents,
      taxRate: line.taxRate,
      listNetCents: line.netCents,
      listTaxCents: line.taxCents,
      discountCents: 0,
      rule: null,
    }));
  }
  const valid = parseInvoiceDiscountRule(rule);
  if (valid == null) throw new RangeError('Invalid invoice discount rule');
  let discounts: number[];
  if (valid.kind === 'percent') {
    const hundredths = percentHundredths(valid.percent) ?? 0;
    discounts = lines.map((line) => (line.netCents > 0 ? percentOf(line.netCents, hundredths) : 0));
  } else {
    discounts = fixedDiscounts(lines, valid.fixedCents);
  }
  return lines.map((line, i) => {
    const discountCents = discounts[i] ?? 0;
    const netCents = line.netCents - discountCents;
    return {
      sessionKey: line.sessionKey,
      netCents,
      // Capped at the list tax: a discount never raises the gross (owner decision D-2).
      taxCents:
        discountCents > 0
          ? Math.min(taxOnNet(netCents, line.taxRate), line.taxCents)
          : line.taxCents,
      taxRate: line.taxRate,
      listNetCents: line.netCents,
      listTaxCents: line.taxCents,
      discountCents,
      // The rule is copied onto every line of a discounted invoice, even a line whose discount is 0, so the credit note and the PDF know it.
      rule: { ...valid },
    };
  });
}

/** 0 minus a value, without producing -0. */
function negate(cents: number): number {
  return cents === 0 ? 0 : -cents;
}

/**
 * The credit note lines of issued invoice lines (I6): every amount (net,
 * tax, list net, list tax, discount) negated exactly, the session, rate and
 * rule copied, so invoice plus credit note sums to zero per line, per rate
 * and in total. The credit note service uses it; it never recomputes.
 */
export function negateDiscountedLines(lines: readonly DiscountedLine[]): DiscountedLine[] {
  return lines.map((line) => ({
    sessionKey: line.sessionKey,
    netCents: negate(line.netCents),
    taxCents: negate(line.taxCents),
    taxRate: line.taxRate,
    listNetCents: negate(line.listNetCents),
    listTaxCents: negate(line.listTaxCents),
    discountCents: negate(line.discountCents),
    rule: line.rule == null ? null : { ...line.rule },
  }));
}
