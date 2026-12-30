// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { buildCsv } from '../csv-escape.js';
import { parseCsvLine, readCsvTable, readCsvText } from '../csv-parse.js';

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

  it('opens a quote only at the start of a value', () => {
    expect(parseCsvLine('A1,Van 5",a@b')).toEqual(['A1', 'Van 5"', 'a@b']);
    expect(parseCsvLine('"a, b" c,d')).toEqual(['a, b c', 'd']);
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
    const table = readCsvTable(
      'siteName;maxPowerKw\r\nHafen, Tor 1;22,5\r\n',
      (column) => column === 'maxPowerKw',
    );
    expect(table.rows).toEqual([{ siteName: 'Hafen, Tor 1', maxPowerKw: '22.5' }]);
  });

  it('leaves a text column as it was written', () => {
    const table = readCsvTable('label;kw\n12,5;12,5', (column) => column === 'kw');
    expect(table.rows).toEqual([{ label: '12,5', kw: '12.5' }]);
    expect(readCsvTable('label;kw\n12,5;12,5').rows).toEqual([{ label: '12,5', kw: '12,5' }]);
  });

  it('names a number with two meanings instead of reading it as decimals', () => {
    const table = readCsvTable(
      'label;kw\n1.234;1.234\nb;1,234\nc;0.234\nd;22.5\ne;12.345,5',
      (column) => column === 'kw',
    );
    expect(table.unclearNumbers).toEqual([
      { row: 1, column: 'kw', value: '1.234' },
      { row: 5, column: 'kw', value: '12.345,5' },
    ]);
    expect(table.rows.map((row) => row['kw'])).toEqual([
      '1.234',
      '1.234',
      '0.234',
      '22.5',
      '12.345,5',
    ]);
    // With commas between the columns a dot starts decimals.
    expect(readCsvTable('kw,n\n1.234,1', () => true).unclearNumbers).toEqual([]);
  });

  it('reads a header cell with a line break as one cell', () => {
    const table = readCsvTable('"Energy\n(kWh)",site\n5,Depot');
    expect(table.columns).toEqual(['Energy\n(kWh)', 'site']);
    expect(table.rows).toEqual([{ 'Energy\n(kWh)': '5', site: 'Depot' }]);
    expect(table.joinedRow).toBeNull();
    expect(readCsvTable('\n"Site, name\nhere";kw\nA;1').columns).toEqual([
      'Site, name\nhere',
      'kw',
    ]);
  });

  it('keeps a semicolon that is part of a value', () => {
    expect(readCsvTable('a,b\nx;y,1').rows).toEqual([{ a: 'x;y', b: '1' }]);
  });
});

describe('readCsvTable of our own export', () => {
  const VALUES = [
    '=SUM(A1)',
    '+49 40 1',
    '-Depot',
    '@home',
    "'=SUM(A1)",
    "''@home",
    "'North'",
    "'",
    'x;=1',
    "x; '=1",
    '-5',
    "'-5",
    'a, "b"',
    'line 1\n-line 2\n\n=line 4',
    'plain',
  ];

  it('gives back every value exactly, a real quote and line breaks included', () => {
    const text = buildCsv(
      ['n', 'v'],
      VALUES.map((v, i) => [i, v]),
    );
    expect(readCsvTable(text).rows.map((row) => row['v'])).toEqual(VALUES);
    expect(readCsvTable(`\uFEFF${text}`).rows.map((row) => row['v'])).toEqual(VALUES);
  });

  it('gives them back from a file Excel saved with semicolons', () => {
    expect(readCsvTable("label;n\r\n'-2,5;22,5\r\n", (c) => c === 'n').rows).toEqual([
      { label: '-2,5', n: '22.5' },
    ]);
  });

  it('ends a quote that is never closed with its line', () => {
    expect(readCsvTable('a,b\n"x,1\ny,2').rows).toEqual([
      { a: 'x,1', b: '' },
      { a: 'y', b: '2' },
    ]);
    // An inch sign inside a value opens nothing.
    expect(readCsvTable('a,b\n5" pipe,1\n"y",2').cells).toHaveLength(2);
  });
});

describe('a stray quote that joins rows', () => {
  it.each([
    ['other column', 'a,b,c\n1,2,3\n"x,4,5\ny,"6,7\nz,8,9'],
    ['same column, an inch sign', 'a,b\n1,2\n"x,3\n5" pipe,4'],
    ['same column, a quoted value', 'a,b\n1,2\n"x,3\n"y",4'],
  ])('names the row (%s)', (_, text) => {
    const table = readCsvTable(text);
    expect(table.joinedRow).toBe(2);
  });

  it('names the header when its quote takes the first row', () => {
    expect(readCsvTable('"a,b\n1,"2\n3,4').joinedRow).toBe(0);
  });

  it('takes a value with line breaks, and a short row on one line', () => {
    expect(readCsvTable('a,b\n"x\ny",1\nz').joinedRow).toBeNull();
  });
});

describe('rowNumbers', () => {
  it('numbers the rows as a spreadsheet does, blank ones and rows of several lines included', () => {
    expect(readCsvTable('a,b\n1,2\n\n"x\ny",3\n4,5').rowNumbers).toEqual([2, 4, 5]);
  });
});
