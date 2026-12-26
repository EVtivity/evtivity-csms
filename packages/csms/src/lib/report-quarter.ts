// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** What keeps a quarter from being exported: no clear year, or a quarter that has not begun. */
export function quarterProblem(
  quarter: string,
  year: string,
  now: Date,
): 'validation.required' | 'validation.invalidNumber' | 'nevi.quarterNotBegun' | null {
  if (year.trim() === '') return 'validation.required';
  const y = Number(year);
  if (!Number.isInteger(y) || y < 2000 || y > 9999) return 'validation.invalidNumber';
  return new Date(y, (Number(quarter) - 1) * 3, 1) > now ? 'nevi.quarterNotBegun' : null;
}
