// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const DECIMAL = /^(\d*)(?:\.(\d*))?$/;

/** Moves the decimal point of a plain decimal by two digits, exactly (no floating point). */
function shift(value: string, by: 2 | -2): string {
  const match = DECIMAL.exec(value.trim());
  if (match == null || value.trim() === '') return value;
  let whole = match[1] ?? '';
  let fraction = match[2] ?? '';
  if (by === 2) {
    fraction = fraction.padEnd(2, '0');
    whole += fraction.slice(0, 2);
    fraction = fraction.slice(2);
  } else {
    whole = whole.padStart(3, '0');
    fraction = whole.slice(-2) + fraction;
    whole = whole.slice(0, -2);
  }
  whole = whole.replace(/^0+(?=\d)/, '');
  fraction = fraction.replace(/0+$/, '');
  return `${whole === '' ? '0' : whole}${fraction === '' ? '' : `.${fraction}`}`;
}

/** A stored tax rate ("0.19") as the percent a field shows ("19"); '' stays ''. */
export function percentOfRate(rate: string): string {
  return shift(rate, 2);
}

/** A typed percent ("19") as the rate the API stores ("0.19"); '' stays ''. */
export function rateOfPercent(percent: string): string {
  return shift(percent, -2);
}
