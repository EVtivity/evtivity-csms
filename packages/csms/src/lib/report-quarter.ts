// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The first year an EV-ChART export is made for; the last one is the current year. */
export const FIRST_REPORT_YEAR = 2000;

/** What keeps a quarter from being exported: no clear year, or a quarter that has not begun. */
export function quarterProblem(
  quarter: string,
  year: string,
  now: Date,
): 'validation.required' | 'validation.wholeNumberRange' | 'nevi.quarterNotBegun' | null {
  if (year.trim() === '') return 'validation.required';
  const y = Number(year);
  if (!Number.isInteger(y) || y < FIRST_REPORT_YEAR || y > 9999)
    return 'validation.wholeNumberRange';
  return new Date(y, (Number(quarter) - 1) * 3, 1) > now ? 'nevi.quarterNotBegun' : null;
}
