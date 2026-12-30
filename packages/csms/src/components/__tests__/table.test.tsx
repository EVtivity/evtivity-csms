// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EmptyState, TableStateRow } from '../ui/content-state';
import { ExpandedTableRow, Table, TableBody, TableRow } from '../ui/table';

afterEach(cleanup);

it('takes only the bottom line off the last row, so a mark at its left edge stays', () => {
  const { container } = render(
    <table>
      <TableBody>
        <TableRow className="border-l-4 border-l-destructive" />
      </TableBody>
    </table>,
  );
  const body = container.querySelector('tbody');
  expect(body?.className).toContain('[&_tr:last-child]:border-b-0');
  expect(body?.className).not.toContain('border-0');
});

it('keeps a state and the details of a row in the visible part of a wide table', () => {
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(308);
  render(
    <Table>
      <TableBody>
        <TableStateRow colSpan={9}>
          <EmptyState>No active sessions</EmptyState>
        </TableStateRow>
        <ExpandedTableRow colSpan={9}>details</ExpandedTableRow>
      </TableBody>
    </Table>,
  );
  const box = screen.getByRole('table').parentElement;
  expect(box?.style.getPropertyValue('--table-view')).toBe('308px');
  for (const held of [
    screen.getByText('No active sessions').parentElement,
    screen.getByText('details'),
  ]) {
    // Holds still while the table scrolls sideways, as wide as its visible part, and wraps.
    expect(held?.className).toMatch(/\bsticky\b.*\bleft-/);
    expect(held?.className).toContain('var(--table-view');
    expect(held?.className).toContain('whitespace-normal');
  }
  width.mockRestore();
});

it('no table writes its own cell for a state over all columns', () => {
  const sources = import.meta.glob<string>(['../../**/*.tsx', '!../../**/__tests__/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const own = Object.entries(sources)
    .filter(([, text]) =>
      /<TableCell[^>]*colSpan=[^>]*>\s*<(LoadingLogo|LoadingState|EmptyState|ErrorState)\b/.test(
        text,
      ),
    )
    .map(([file]) => file);
  expect(Object.keys(sources).length).toBeGreaterThan(300);
  // TableStateRow
  expect(own).toEqual([]);
});
