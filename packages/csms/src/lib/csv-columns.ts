// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Why the header of an import file is refused; `column` names the one to correct. */
export type CsvColumnProblem = { kind: 'missing' | 'unknown' | 'twice'; column: string };

/**
 * The place in the file of each column an import knows, by its header in any
 * letter case. A header the import does not know refuses the file: a misspelled
 * one would leave its values out without a word, and a blocked RFID card would
 * come in active. A column without a name counts only when it holds a value.
 */
export function matchCsvColumns<Column extends string>(
  table: { columns: readonly string[]; cells: readonly (readonly string[])[] },
  known: readonly Column[],
  required: readonly Column[],
): { places: Map<Column, number>; problem: null } | { places: null; problem: CsvColumnProblem } {
  const places = new Map<Column, number>();
  for (const [place, header] of table.columns.entries()) {
    const name = header.trim().toLowerCase();
    if (name === '' && table.cells.every((row) => (row[place] ?? '').trim() === '')) continue;
    const column = known.find((k) => k.toLowerCase() === name);
    if (column == null) {
      const shown = name === '' ? `#${String(place + 1)}` : header.trim();
      return { places: null, problem: { kind: 'unknown', column: shown } };
    }
    if (places.has(column)) return { places: null, problem: { kind: 'twice', column } };
    places.set(column, place);
  }
  const missing = required.find((column) => !places.has(column));
  return missing == null
    ? { places, problem: null }
    : { places: null, problem: { kind: 'missing', column: missing } };
}
