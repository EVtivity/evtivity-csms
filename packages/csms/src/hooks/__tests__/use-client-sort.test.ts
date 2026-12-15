// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { sortRows, type ClientSortAccessors } from '../use-client-sort';

interface Row {
  id: string;
  name: string;
  total: number;
  invoice?: string | null;
}

const rows: Row[] = [
  { id: 'a', name: 'zoe', total: 20, invoice: 'INV-10' },
  { id: 'b', name: 'Anna', total: 5, invoice: null },
  { id: 'c', name: '', total: 20, invoice: 'INV-9' },
  { id: 'd', name: 'Mia', total: 100 },
];

const accessors: ClientSortAccessors<Row, 'name' | 'total' | 'invoice'> = {
  name: (r) => r.name,
  total: (r) => r.total,
  invoice: (r) => r.invoice,
};

const ids = (list: Row[]): string[] => list.map((r) => r.id);

describe('sortRows', () => {
  it('keeps the incoming order without a sort and never changes the input', () => {
    const input = [...rows];
    expect(ids(sortRows(input, null, 'asc', accessors))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(sortRows(input, 'total', 'desc', accessors))).toEqual(['d', 'a', 'c', 'b']);
    expect(ids(input)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('compares numbers as numbers in both orders and keeps ties in their incoming order', () => {
    expect(ids(sortRows(rows, 'total', 'asc', accessors))).toEqual(['b', 'a', 'c', 'd']);
    expect(ids(sortRows(rows, 'total', 'desc', accessors))).toEqual(['d', 'a', 'c', 'b']);
  });

  it('compares texts without case and with numbers in order, blanks last in both orders', () => {
    expect(ids(sortRows(rows, 'name', 'asc', accessors))).toEqual(['b', 'd', 'a', 'c']);
    expect(ids(sortRows(rows, 'name', 'desc', accessors))).toEqual(['a', 'd', 'b', 'c']);
    expect(ids(sortRows(rows, 'invoice', 'asc', accessors))).toEqual(['c', 'a', 'b', 'd']);
    expect(ids(sortRows(rows, 'invoice', 'desc', accessors))).toEqual(['a', 'c', 'b', 'd']);
  });
});
