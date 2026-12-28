// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Normalize a CSV file's raw text for parsing. Strips a UTF-8 BOM (Excel
// saves this by default) and converts CRLF/lone-CR line endings to LF so the
// last column on each line doesn't end up with a trailing \r that breaks
// indexOf-based column lookups.
export function readCsvText(raw: string): string {
  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return noBom.replace(/\r\n?/g, '\n');
}

// Parse a single RFC 4180 CSV line into an array of fields. Handles quoted
// values, embedded commas inside quotes, and escaped quotes (`""`). Used by
// the CSV import paths on the Sites and Tokens pages.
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
    } else if (char === '"') {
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

export interface CsvTable {
  columns: string[];
  /** The rows by column name; a cell the row does not have is an empty text. */
  rows: Record<string, string>[];
  /** The cells in the order of the file. */
  cells: string[][];
}

/**
 * The table of a CSV file. Excel separates with semicolons and writes 22,5 for a number in German,
 * Spanish and other languages: the header decides, and such a number is read as 22.5.
 */
export function readCsvTable(raw: string): CsvTable {
  const lines = readCsvText(raw)
    .split('\n')
    .filter((line) => line.trim() !== '');
  const header = lines[0] ?? '';
  const semicolons = header.includes(';') && !header.includes(',');
  const separator = semicolons ? ';' : ',';
  const columns = parseCsvLine(header, separator).map((name) => name.trim());
  const cells = lines
    .slice(1)
    .map((line) => parseCsvLine(line, separator))
    .map((parts) =>
      semicolons ? parts.map((c) => (/^-?\d+,\d+$/.test(c) ? c.replace(',', '.') : c)) : parts,
    );
  const rows = cells.map((parts) =>
    Object.fromEntries(columns.map((name, i) => [name, parts[i] ?? ''])),
  );
  return { columns, rows, cells };
}

/** The text key of what makes a file useless for an import, null when it can be used. */
export function csvTableProblem(
  table: CsvTable,
  column?: string,
): 'sites.importNoRows' | 'sites.importNoColumn' | null {
  if (table.rows.length === 0) return 'sites.importNoRows';
  if (column != null && !table.columns.includes(column)) return 'sites.importNoColumn';
  return null;
}
