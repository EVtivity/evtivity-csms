// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { unescapeCsvFormula } from './csv-escape.js';

// Normalize a CSV file's raw text for parsing. Strips a UTF-8 BOM (Excel
// saves this by default) and converts CRLF/lone-CR line endings to LF so the
// last column on each line doesn't end up with a trailing \r that breaks
// indexOf-based column lookups.
export function readCsvText(raw: string): string {
  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return noBom.replace(/\r\n?/g, '\n');
}

// Parse a single RFC 4180 CSV line into an array of fields. Handles quoted
// values, embedded commas inside quotes, and escaped quotes (`""`). As in `csvRecords`, a quote
// opens a value only at its start: the inch sign of `Van 5"` is a sign like any other.
export function parseCsvLine(line: string, separator = ','): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line.charAt(i);
    if (inQuotes) {
      if (char === '"' && line.charAt(i + 1) === '"') {
        current += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        current += char;
      }
    } else if (char === '"' && (i === 0 || line.charAt(i - 1) === separator)) {
      inQuotes = true;
    } else if (char === separator) {
      result.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}

interface CsvRecord {
  text: string;
  /** Its place in the file, the first is 1; blank ones count. */
  number: number;
  strayQuote: boolean;
}

/**
 * The records of the text without the blank ones. A field that begins with a quote runs to its
 * closing quote, so a value with line breaks (the notes of a SIM) stays one record. A quote that
 * is never closed does not take the rest of the file: that record ends with its line.
 * `strayQuote`: the record runs over several lines and more text follows a closing quote, which no
 * right file has. The quote belongs to another row then.
 */
function csvRecords(text: string, separator: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let start = 0;
  let number = 0;
  while (start < text.length) {
    number += 1;
    let lineEnd = text.indexOf('\n', start);
    if (lineEnd === -1) lineEnd = text.length;
    let end = lineEnd;
    let inQuotes = false;
    let textAfterQuote = false;
    let i = start;
    for (; i < text.length; i++) {
      const char = text.charAt(i);
      if (inQuotes) {
        if (char !== '"') continue;
        if (text.charAt(i + 1) === '"') i++;
        else {
          inQuotes = false;
          const next = text.charAt(i + 1);
          if (next !== '' && next !== '\n' && next !== separator) textAfterQuote = true;
        }
      } else if (char === '\n') break;
      else if (char === '"' && (i === start || text.charAt(i - 1) === separator)) inQuotes = true;
    }
    if (!inQuotes) end = i;
    const record = text.slice(start, end);
    if (record.trim() !== '') {
      records.push({
        text: record,
        number,
        strayQuote: textAfterQuote && record.includes('\n'),
      });
    }
    start = end + 1;
  }
  return records;
}

/** Whether the header separates with semicolons: it has one outside of quotes and no comma there. */
function hasSemicolons(text: string): boolean {
  const start = text.search(/\S/);
  let inQuotes = false;
  let fieldStart = true;
  let semicolon = false;
  for (let i = Math.max(start, 0); i < text.length; i++) {
    const char = text.charAt(i);
    if (inQuotes) {
      if (char === '"' && text.charAt(i + 1) === '"') i++;
      else if (char === '"') inQuotes = false;
      continue;
    }
    if (char === '\n' || char === ',') return char === '\n' && semicolon;
    if (char === ';') semicolon = true;
    else if (char === '"' && fieldStart) inQuotes = true;
    fieldStart = char === ';';
  }
  return semicolon;
}

/**
 * A number of a file with semicolons that has two meanings: 1.234 is 1234 where the dot groups
 * the thousands. 0.234 has only one.
 */
const UNCLEAR_NUMBER = /^-?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/;

export interface CsvUnclearNumber {
  /** The row below the header is 1. */
  row: number;
  column: string;
  value: string;
}

export interface CsvTable {
  columns: string[];
  /** The rows by column name; a cell the row does not have is an empty text. */
  rows: Record<string, string>[];
  /** The cells in the order of the file. */
  cells: string[][];
  /** The place of each row in the file, as a spreadsheet numbers it: the header is 1. */
  rowNumbers: number[];
  /**
   * The first row (the one below the header is 1) that a stray quote joined with the rows after
   * it, else null: it runs over several lines and has a wrong number of columns or text behind a
   * closing quote. 0 is the header.
   */
  joinedRow: number | null;
  /**
   * Cells of number columns whose dot can group thousands or start decimals. They stay as they
   * are, and the import refuses them instead of guessing.
   */
  unclearNumbers: CsvUnclearNumber[];
}

/**
 * The table of a CSV file, the one reader of every import (the pages and the API). Excel separates
 * with semicolons and writes 22,5 for a number in German, Spanish and other languages: the header
 * decides, and such a number is read as 22.5 in the columns `isNumberColumn` names. Every other
 * column is text and stays as written (the label 12,5). A cell of our own export comes back as it
 * was: the quote it put before a formula character is taken away.
 */
export function readCsvTable(
  raw: string,
  isNumberColumn: (column: string) => boolean = () => false,
): CsvTable {
  const text = readCsvText(raw);
  const semicolons = hasSemicolons(text);
  const separator = semicolons ? ';' : ',';
  const [header, ...records] = csvRecords(text, separator);
  const columns = parseCsvLine(header?.text ?? '', separator).map((name) => name.trim());
  const parsed = records.map((line) => parseCsvLine(line.text, separator));
  const joined = parsed.findIndex(
    (parts, i) =>
      records[i]?.strayQuote === true ||
      (records[i]?.text.includes('\n') === true && parts.length !== columns.length),
  );
  const unclearNumbers: CsvUnclearNumber[] = [];
  const readCell = (cell: string, row: number, column: string): string => {
    if (!semicolons || !isNumberColumn(column)) return cell;
    const value = cell.trim();
    if (UNCLEAR_NUMBER.test(value)) unclearNumbers.push({ row, column, value });
    return /^-?\d+,\d+$/.test(value) ? value.replace(',', '.') : cell;
  };
  const cells = parsed.map((parts, row) =>
    parts.map((cell, i) => unescapeCsvFormula(readCell(cell, row + 1, columns[i] ?? ''))),
  );
  const rows = cells.map((parts) =>
    Object.fromEntries(columns.map((name, i) => [name, parts[i] ?? ''])),
  );
  return {
    columns,
    rows,
    cells,
    rowNumbers: records.map((record) => record.number),
    joinedRow: header?.strayQuote === true ? 0 : joined === -1 ? null : joined + 1,
    unclearNumbers,
  };
}

/** `joinedRow` as a spreadsheet numbers it, the header being 1; null when no row was joined. */
export function csvJoinedLine(table: CsvTable): number | null {
  if (table.joinedRow == null) return null;
  return table.joinedRow === 0 ? 1 : (table.rowNumbers[table.joinedRow - 1] ?? null);
}

/** The rows an import reads and counts, each with its line in the file: one without any value is left out. */
export function csvDataRows(table: CsvTable): Array<{ cells: string[]; line: number }> {
  return table.cells
    .map((cells, index) => ({ cells, line: table.rowNumbers[index] ?? index + 2 }))
    .filter(({ cells }) => cells.some((cell) => cell.trim() !== ''));
}

/** Why the API refuses a file with too many rows; `fieldRefusal` reads it for the pages. */
export function tooManyRowsMessage(max: number): string {
  return `A CSV import takes at most ${String(max)} rows`;
}

/** Why the API refuses a file with such a row: what follows the stray quote is lost otherwise. */
export function joinedRowMessage(line: number): string {
  return `Row ${String(line)} of the CSV file runs over several lines: a quotation mark is missing or too many there`;
}
