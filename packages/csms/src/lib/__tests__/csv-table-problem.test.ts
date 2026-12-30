// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { readCsvTable } from '@evtivity/lib/csv-parse';
import { isSiteImportNumber } from '@evtivity/lib/site-import';
import { csvTableProblem } from '../csv-table-problem';

describe('csvTableProblem', () => {
  it('names a file without rows and one without the column it needs', () => {
    expect(csvTableProblem(readCsvTable(''))).toBe('sites.importNoRows');
    expect(csvTableProblem(readCsvTable('siteName\n'), 'siteName')).toBe('sites.importNoRows');
    // A letter, not a table.
    expect(csvTableProblem(readCsvTable('Hello, a letter.'), 'siteName')).toBe(
      'sites.importNoTable',
    );
    expect(csvTableProblem(readCsvTable('name\nA'), 'siteName')).toBe('sites.importNoColumn');
    expect(csvTableProblem(readCsvTable('siteName\nA'), 'siteName')).toBeNull();
  });

  it('names a number that can mean thousands or decimals', () => {
    const table = readCsvTable('siteName;maxPowerKw\nA;1.234', isSiteImportNumber);
    expect(csvTableProblem(table, 'siteName')).toBe('sites.importUnclearNumber');
    expect(table.unclearNumbers[0]).toEqual({ row: 1, column: 'maxPowerKw', value: '1.234' });
  });

  it('names a file whose rows a stray quote joined', () => {
    expect(csvTableProblem(readCsvTable('a,b\n1,2\n"x,3\n"y",4'), 'a')).toBe(
      'sites.importJoinedRow',
    );
  });
});
