// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { formatNumberUpTo } from '@/lib/formatting';

/**
 * How a calculated value is worked out: the formula in plain words and the
 * same formula with the real numbers. `value` is the result of the numbers,
 * so a test can hold it against the figure the screen shows.
 */
export interface FormulaText {
  formula: string;
  calculation: string;
  value: number;
}

/** A number with its unit for a calculation line: "63.5 kW", "230 V". */
export function withUnit(value: number, unit: string, digits = 1): string {
  return `${formatNumberUpTo(value, digits)} ${unit}`;
}

/** A plain number for a calculation line, up to `digits` decimals. */
export function plain(value: number, digits = 3): string {
  return formatNumberUpTo(value, digits);
}

/** The phase factor of a power formula as the calculation shows it: 1, √3 or 3. */
export function phaseFactorText(phases: number): string {
  return phases >= 3 ? '3' : phases === 2 ? '√3' : '1';
}
