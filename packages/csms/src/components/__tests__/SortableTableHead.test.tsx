// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { BrowserRouter } from 'react-router';
import { Table, TableHeader, TableRow } from '@/components/ui/table';
import { HelpTip } from '@/components/ui/help-tip';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';

const SOURCES: Record<string, string> = import.meta.glob(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(() => {
  cleanup();
});

function renderHead(sort: Pick<ListSort<'name'>, 'sort' | 'order' | 'toggle'> | undefined) {
  render(
    <Table>
      <TableHeader>
        <TableRow>
          <SortableTableHead sortKey="name" sort={sort}>
            Name
          </SortableTableHead>
        </TableRow>
      </TableHeader>
    </Table>,
  );
}

function ListHeader(): ReactNode {
  const sort = useListSort(['name', 'createdAt'] as const);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <SortableTableHead sortKey="name" sort={sort}>
            Name
          </SortableTableHead>
          <SortableTableHead sortKey="createdAt" sort={sort}>
            Created
          </SortableTableHead>
        </TableRow>
      </TableHeader>
    </Table>
  );
}

describe('SortableTableHead', () => {
  it('renders a plain header without a sort', () => {
    renderHead(undefined);
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names the next step and has no aria-sort while not sorted', () => {
    const toggle = vi.fn();
    renderHead({ sort: null, order: 'asc', toggle });
    const header = screen.getByRole('columnheader');
    expect(header.getAttribute('aria-sort')).toBeNull();
    const button = screen.getByRole('button', { name: 'Name, common.sortAscending' });
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledWith('name');
  });

  it('shows ascending and descending in aria-sort', () => {
    renderHead({ sort: 'name', order: 'asc', toggle: vi.fn() });
    expect(screen.getByRole('columnheader').getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByRole('button', { name: 'Name, common.sortDescending' })).toBeTruthy();
    cleanup();
    renderHead({ sort: 'name', order: 'desc', toggle: vi.fn() });
    expect(screen.getByRole('columnheader').getAttribute('aria-sort')).toBe('descending');
    expect(screen.getByRole('button', { name: 'Name, common.sortDefault' })).toBeTruthy();
  });

  it('sorts from the keyboard and keeps one sorted column', () => {
    window.history.replaceState(null, '', '/sites');
    render(createElement(BrowserRouter, null, createElement(ListHeader)));
    const nameButton = screen.getByTestId('sort-name');
    nameButton.focus();
    expect(document.activeElement).toBe(nameButton);
    // A native button: Enter and Space click it.
    fireEvent.click(nameButton);
    expect(window.location.search).toBe('?sort=name&order=asc');
    fireEvent.click(screen.getByTestId('sort-createdAt'));
    expect(window.location.search).toBe('?sort=createdAt&order=asc');
    const headers = screen.getAllByRole('columnheader');
    expect(headers[0]?.getAttribute('aria-sort')).toBeNull();
    expect(headers[1]?.getAttribute('aria-sort')).toBe('ascending');
  });

  it('shows the help sign beside the sort button, so a click on it does not sort', () => {
    const toggle = vi.fn();
    render(
      <Table>
        <TableHeader>
          <TableRow>
            <SortableTableHead
              sortKey="name"
              sort={{ sort: null, order: 'asc', toggle }}
              help={<HelpTip content="What it means" />}
            >
              Name
            </SortableTableHead>
          </TableRow>
        </TableHeader>
      </Table>,
    );
    fireEvent.click(screen.getByRole('img', { name: 'What it means' }));
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Name, common.sortAscending' }));
    expect(toggle).toHaveBeenCalledOnce();
  });

  it('never holds a help sign in its label (use the help prop)', () => {
    const heads = Object.entries(SOURCES).flatMap(([file, source]) =>
      [...source.matchAll(/<SortableTableHead\b[^]*?<\/SortableTableHead>/g)].map(
        ([head]) => [file, head] as const,
      ),
    );
    expect(heads.length).toBeGreaterThan(50);
    const wrong = heads.filter(([, h]) => /Tip\b|Tooltip\b/.test(h) && !/\shelp=\{/.test(h));
    expect(wrong).toEqual([]);
  });
});
