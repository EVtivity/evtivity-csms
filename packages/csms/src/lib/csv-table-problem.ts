// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { csvDataRows, csvJoinedLine, readCsvTable, type CsvTable } from '@evtivity/lib/csv-parse';
import { formatNumberUpTo } from './formatting';

/** The text key of what makes a file useless for an import, null when it can be used. */
export function csvTableProblem(
  table: CsvTable,
  column?: string,
):
  | 'sites.importNoTable'
  | 'sites.importNoRows'
  | 'sites.importNoColumn'
  | 'sites.importJoinedRow'
  | 'sites.importUnclearNumber'
  | null {
  const wrongColumns = column != null && !table.columns.includes(column);
  if (table.rows.length === 0) {
    // One line that is no header of ours: another file, not a list without rows.
    return wrongColumns && table.columns.some((name) => name !== '')
      ? 'sites.importNoTable'
      : 'sites.importNoRows';
  }
  if (wrongColumns) return 'sites.importNoColumn';
  if (table.joinedRow != null) return 'sites.importJoinedRow';
  if (table.unclearNumbers.length > 0) return 'sites.importUnclearNumber';
  return null;
}

/**
 * Why a file whose text the API reads is not sent, in the words of the page, null when it can be:
 * a stray quote joined rows, or it has more rows than the import takes.
 */
export function csvFileProblem(
  csv: string,
  filename: string,
  maxRows: number,
  t: TFunction,
): string | null {
  const table = readCsvTable(csv);
  const row = csvJoinedLine(table);
  if (row != null) return t('sites.importJoinedRow', { filename, row });
  return csvDataRows(table).length > maxRows ? tooManyRowsText(maxRows, t) : null;
}

export function tooManyRowsText(max: number, t: TFunction): string {
  return t('validation.tooManyRows', { max: formatNumberUpTo(max, 0) });
}
