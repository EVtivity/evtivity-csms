// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Independent invoice discount oracle: what each invoice line, the totals and
 * the tax summary per rate must be under the invoice discount rules, computed
 * with exact BigInt fractions and without importing any product code. Tests
 * compare applyInvoiceDiscount with it. Not part of the runtime API.
 * Self-contained on purpose: keep it free of imports.
 *
 * Rules it encodes:
 * - Percent: discount = list net * percent / 100, rounded half up, for each
 *   line with a list net above 0.
 * - Fixed: per session (a line without a session key is its own session),
 *   min(fixed, max(0, sum of the session's list nets)), shared over the
 *   session's lines with a list net above 0 in proportion to their net by
 *   the largest remainder, ties to the earlier line.
 * - A discounted line's tax is its discounted net times the rate, rounded
 *   half up, never above its list tax; a line without a discount keeps its
 *   list tax.
 * - Totals are sums of the lines; the tax summary sums net and tax per rate
 *   over the lines with any amount, ordered by rate.
 */

export type OracleDiscountRule =
  | { kind: 'percent'; percent: string }
  | { kind: 'fixed'; fixedCents: number };

export interface OracleDiscountLine {
  sessionKey: string | null;
  netCents: number;
  taxCents: number;
  /** Tax rate as a number (0.19); read as the decimal it prints as. */
  taxRate: number;
}

export interface OracleDiscountedLine {
  listNetCents: number;
  listTaxCents: number;
  discountCents: number;
  netCents: number;
  taxCents: number;
}

export interface OracleRateSummary {
  taxRate: number;
  netCents: number;
  taxCents: number;
  grossCents: number;
}

export interface OracleDiscountResult {
  lines: OracleDiscountedLine[];
  totals: { netCents: number; taxCents: number; grossCents: number };
  byRate: OracleRateSummary[];
}

interface Fraction {
  num: bigint;
  den: bigint;
}

/** A plain decimal string ("12.5", "0.077", "19") as an exact fraction. */
function decimalFraction(text: string): Fraction {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (match == null) throw new RangeError(`Oracle cannot read decimal ${text}`);
  const whole = match[1] ?? '0';
  const fraction = match[2] ?? '';
  return { num: BigInt(whole + fraction), den: 10n ** BigInt(fraction.length) };
}

/** A non-negative fraction rounded half up to an integer. */
function halfUp(value: Fraction): bigint {
  if (value.num < 0n) throw new RangeError('Oracle rounds non-negative values only');
  return (2n * value.num + value.den) / (2n * value.den);
}

function oracleDiscounts(lines: readonly OracleDiscountLine[], rule: OracleDiscountRule): bigint[] {
  if (rule.kind === 'percent') {
    const percent = decimalFraction(rule.percent);
    return lines.map((line) =>
      line.netCents > 0
        ? halfUp({ num: BigInt(line.netCents) * percent.num, den: percent.den * 100n })
        : 0n,
    );
  }
  const result: bigint[] = lines.map(() => 0n);
  const groups: number[][] = [];
  const byKey = new Map<string, number[]>();
  lines.forEach((line, index) => {
    if (line.sessionKey == null) {
      groups.push([index]);
      return;
    }
    let group = byKey.get(line.sessionKey);
    if (group == null) {
      group = [];
      byKey.set(line.sessionKey, group);
      groups.push(group);
    }
    group.push(index);
  });
  for (const group of groups) {
    let sessionNet = 0n;
    for (const index of group) sessionNet += BigInt(lines[index]?.netCents ?? 0);
    const positive = group.filter((index) => (lines[index]?.netCents ?? 0) > 0);
    let share = BigInt(rule.fixedCents);
    if (sessionNet < share) share = sessionNet;
    if (share <= 0n || positive.length === 0) continue;
    let weightSum = 0n;
    for (const index of positive) weightSum += BigInt(lines[index]?.netCents ?? 0);
    const floors = positive.map((index) => {
      const product = share * BigInt(lines[index]?.netCents ?? 0);
      return { index, floor: product / weightSum, rest: product % weightSum };
    });
    let left = share - floors.reduce((sum, part) => sum + part.floor, 0n);
    const order = floors
      .map((part, position) => ({ ...part, position }))
      .sort((a, b) => (a.rest === b.rest ? a.position - b.position : a.rest > b.rest ? -1 : 1));
    for (const part of floors) result[part.index] = part.floor;
    for (const part of order) {
      if (left === 0n) break;
      result[part.index] = (result[part.index] ?? 0n) + 1n;
      left -= 1n;
    }
  }
  return result;
}

/** The expected discounted lines, totals and per-rate tax summary. */
export function oracleApplyInvoiceDiscount(
  lines: readonly OracleDiscountLine[],
  rule: OracleDiscountRule | null,
): OracleDiscountResult {
  const discounts = rule == null ? lines.map(() => 0n) : oracleDiscounts(lines, rule);
  const out: OracleDiscountedLine[] = lines.map((line, index) => {
    const discount = discounts[index] ?? 0n;
    const net = BigInt(line.netCents) - discount;
    let tax = BigInt(line.taxCents);
    if (discount > 0n) {
      const rate = decimalFraction(String(line.taxRate));
      tax = halfUp({ num: net * rate.num, den: rate.den });
      if (tax > BigInt(line.taxCents)) tax = BigInt(line.taxCents);
    }
    return {
      listNetCents: line.netCents,
      listTaxCents: line.taxCents,
      discountCents: Number(discount),
      netCents: Number(net),
      taxCents: Number(tax),
    };
  });
  let netSum = 0;
  let taxSum = 0;
  const rates = new Map<number, OracleRateSummary>();
  out.forEach((line, index) => {
    netSum += line.netCents;
    taxSum += line.taxCents;
    if (line.netCents === 0 && line.taxCents === 0) return;
    const taxRate = lines[index]?.taxRate ?? 0;
    const summary = rates.get(taxRate) ?? { taxRate, netCents: 0, taxCents: 0, grossCents: 0 };
    summary.netCents += line.netCents;
    summary.taxCents += line.taxCents;
    summary.grossCents = summary.netCents + summary.taxCents;
    rates.set(taxRate, summary);
  });
  return {
    lines: out,
    totals: { netCents: netSum, taxCents: taxSum, grossCents: netSum + taxSum },
    byRate: [...rates.values()].sort((a, b) => a.taxRate - b.taxRate),
  };
}
