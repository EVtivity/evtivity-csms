// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one check of a number typed in the designer.

export interface NumberRange {
  min: number;
  max: number;
  /** Whole numbers only (a count). */
  whole?: boolean;
}

/** What a typed text is: a number in the range, one outside it, or one that can be read two ways. */
export type TypedNumber = { ok: true; value: number } | { ok: false; why: 'range' | 'unclear' };

/**
 * Reads a typed number: a point or a comma is the decimal separator in every
 * language. Three digits after it ("1,000", "1.000") read as thousands when
 * the range takes that number, and are refused as unclear when it does not;
 * so is anything with two separators or letters in it ("12.5.5", "1e3").
 */
export function readNumber(text: string, range: NumberRange): TypedNumber {
  const typed = text.trim();
  if (typed === '') return { ok: false, why: 'range' };
  if (!/^-?\d+(?:[.,]\d+)?$/.test(typed)) return { ok: false, why: 'unclear' };
  const fits = (value: number): boolean => numberFits(value, range);
  if (/^-?[1-9]\d{0,2}[.,]\d{3}$/.test(typed)) {
    const thousands = Number(typed.replace(/[.,]/, ''));
    return fits(thousands) ? { ok: true, value: thousands } : { ok: false, why: 'unclear' };
  }
  const value = Number(typed.replace(',', '.'));
  return fits(value) ? { ok: true, value } : { ok: false, why: 'range' };
}

/** Whether a value lies in the range (a count: a whole number). */
export function numberFits(value: number, range: NumberRange): boolean {
  if (!Number.isFinite(value) || value < range.min || value > range.max) return false;
  return range.whole !== true || Number.isInteger(value);
}
