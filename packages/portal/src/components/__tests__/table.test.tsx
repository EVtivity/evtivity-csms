// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui/table';

afterEach(() => {
  cleanup();
});

describe('portal Table', () => {
  it('scrolls sideways in its own box with compact cells and divided rows', () => {
    render(
      <Table data-testid="t">
        <TableHeader>
          <TableRow>
            <TableHead>Location</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-testid="row">
            <TableCell>Main St</TableCell>
          </TableRow>
          <TableRow divided={false} data-testid="heading-row">
            <TableCell>Group</TableCell>
          </TableRow>
        </TableBody>
        <TableFooter data-testid="foot">
          <TableRow>
            <TableCell>Total</TableCell>
          </TableRow>
        </TableFooter>
      </Table>,
    );
    expect(screen.getByTestId('t').parentElement?.className).toContain('overflow-x-auto');
    expect(screen.getByRole('columnheader', { name: 'Location' }).className).toContain('px-2 py-2');
    expect(screen.getByRole('cell', { name: 'Main St' }).className).toContain('px-2 py-2');
    expect(screen.getByTestId('row').className).toContain('border-b');
    expect(screen.getByTestId('heading-row').className).not.toContain('border-b');
    expect(screen.getByTestId('foot').className).toContain('font-semibold');
  });
});
