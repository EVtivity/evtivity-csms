// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { csvTableProblem, parseCsvLine, readCsvTable, readCsvText } from '../csv-parse';

describe('readCsvText', () => {
  it('strips a UTF-8 BOM from the start of the input', () => {
    expect(readCsvText('﻿siteName,stationId')).toBe('siteName,stationId');
  });

  it('passes through input without a BOM unchanged', () => {
    expect(readCsvText('siteName,stationId')).toBe('siteName,stationId');
  });

  it('converts CRLF line endings to LF', () => {
    expect(readCsvText('a,b\r\nc,d\r\n')).toBe('a,b\nc,d\n');
  });

  it('converts lone CR line endings to LF', () => {
    expect(readCsvText('a,b\rc,d\r')).toBe('a,b\nc,d\n');
  });

  it('handles BOM combined with CRLF', () => {
    expect(readCsvText('﻿a,b\r\nc,d')).toBe('a,b\nc,d');
  });

  it('returns empty string for empty input', () => {
    expect(readCsvText('')).toBe('');
  });
});

describe('parseCsvLine', () => {
  it('splits a simple comma-separated line', () => {
    expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('preserves empty fields', () => {
    expect(parseCsvLine('a,,c')).toEqual(['a', '', 'c']);
    expect(parseCsvLine(',,')).toEqual(['', '', '']);
  });

  it('respects quoted fields with embedded commas', () => {
    expect(parseCsvLine('a,"Acme, LLC",c')).toEqual(['a', 'Acme, LLC', 'c']);
  });

  it('unescapes doubled quotes inside quoted fields', () => {
    expect(parseCsvLine('a,"He said ""hi""",c')).toEqual(['a', 'He said "hi"', 'c']);
  });

  it('handles a single trailing empty field', () => {
    expect(parseCsvLine('Airport Lot,,,,,,,,,,,')).toEqual([
      'Airport Lot',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
  });

  it('returns a single empty string for an empty line', () => {
    expect(parseCsvLine('')).toEqual(['']);
  });
});

describe('readCsvTable', () => {
  it('names the cells by their column, in any order, and fills in missing ones', () => {
    const table = readCsvTable('b,a\n1,2\n\n3\n');
    expect(table.rows).toEqual([
      { b: '1', a: '2' },
      { b: '3', a: '' },
    ]);
  });

  it('reads the semicolons and decimal commas of Excel in other languages', () => {
    const table = readCsvTable('siteName;maxPowerKw\r\nHafen, Tor 1;22,5\r\n');
    expect(table.rows).toEqual([{ siteName: 'Hafen, Tor 1', maxPowerKw: '22.5' }]);
  });

  it('keeps a semicolon that is part of a value', () => {
    expect(readCsvTable('a,b\nx;y,1').rows).toEqual([{ a: 'x;y', b: '1' }]);
  });
});

describe('csvTableProblem', () => {
  it('names a file without rows and one without the column it needs', () => {
    expect(csvTableProblem(readCsvTable(''))).toBe('sites.importNoRows');
    expect(csvTableProblem(readCsvTable('siteName\n'), 'siteName')).toBe('sites.importNoRows');
    expect(csvTableProblem(readCsvTable('name\nA'), 'siteName')).toBe('sites.importNoColumn');
    expect(csvTableProblem(readCsvTable('siteName\nA'), 'siteName')).toBeNull();
  });
});
