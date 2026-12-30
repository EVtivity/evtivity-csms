// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The refused rows of an import in the order of the file. The checks run in rounds (the cells, then
 * the database), so without it row 7 can stand after row 11. Two reasons of one row keep their order; one about no row (null) comes first.
 */
export function inFileOrder<T extends { row: number | null }>(refusals: readonly T[]): T[] {
  return [...refusals].sort((a, b) => (a.row ?? 0) - (b.row ?? 0));
}
