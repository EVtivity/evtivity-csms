// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ListFilterBar } from '../FilterBar';

afterEach(() => {
  cleanup();
});

function renderBar(props: Partial<React.ComponentProps<typeof ListFilterBar>> = {}) {
  const onClearAll = vi.fn();
  render(
    <ListFilterBar
      search={<input aria-label="search" />}
      searchLabel="Search"
      filters={<select aria-label="status" />}
      activeCount={0}
      onClearAll={onClearAll}
      columns={<button type="button">columns</button>}
      {...props}
    />,
  );
  return { onClearAll };
}

describe('ListFilterBar', () => {
  it('stacks below md: a phone row, the filters in a row from md', () => {
    renderBar();
    const phone = screen.getByTestId('filter-bar-phone');
    expect(phone.className).toContain('md:hidden');
    expect(within(phone).getByLabelText('search')).toBeDefined();
    expect(within(phone).getByRole('button', { name: 'common.filters' })).toBeDefined();
    expect(within(phone).getByRole('button', { name: 'columns' })).toBeDefined();
    // The filter button always ends the phone row, after the column toggle.
    expect(phone.lastElementChild?.getAttribute('aria-label')).toBe('common.filters');
    const desktop = phone.nextElementSibling as HTMLElement;
    expect(desktop.className).toContain('hidden');
    expect(desktop.className).toContain('md:flex');
    expect(within(desktop).getByText('Search')).toBeDefined();
    expect(within(desktop).getByLabelText('status')).toBeDefined();
    // Every field takes the width of its text and the row wraps: no fixed columns cut a text.
    expect(desktop.firstElementChild?.className).toContain('flex-wrap');
    expect(desktop.firstElementChild?.className).not.toContain('grid');
    expect(within(phone).queryByLabelText('status')).toBeNull();
  });

  it('opens the phone filters in a dialog with a title, and Clear All Filters closes it', () => {
    const { onClearAll } = renderBar({ activeCount: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'common.filters' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'common.filters' })).toBeDefined();
    expect(within(dialog).getByLabelText('status')).toBeDefined();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.clearAllFilters' }));
    expect(onClearAll).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the active count and disables Clear All Filters with none set', () => {
    renderBar({ activeCount: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'common.filters' }));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'common.clearAllFilters' }).disabled,
    ).toBe(true);
    cleanup();
    renderBar({ activeCount: 3 });
    expect(screen.getByText('3')).toBeDefined();
  });

  it('closes the dialog on Escape', () => {
    renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'common.filters' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('uses phoneFilters in the dialog and leaves out Clear All Filters without onClearAll', () => {
    renderBar({
      layout: 'inline',
      onClearAll: undefined,
      phoneFilters: <select aria-label="phone status" />,
    });
    expect(screen.getByLabelText('status')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'common.filters' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText('phone status')).toBeDefined();
    expect(within(dialog).queryByRole('button', { name: 'common.clearAllFilters' })).toBeNull();
  });

  it('inline layout draws the fields in a row from md, without a search label', () => {
    renderBar({ layout: 'inline' });
    const desktop = screen.getByTestId('filter-bar-phone').nextElementSibling as HTMLElement;
    expect(desktop.className).toContain('md:flex');
    expect(within(desktop).queryByText('Search')).toBeNull();
    expect(within(desktop).getByLabelText('search')).toBeDefined();
  });

  it('right-aligns the filter button on its own phone row without a search', () => {
    renderBar({ search: undefined, columns: undefined });
    const phone = screen.getByTestId('filter-bar-phone');
    expect(phone.className).toContain('justify-end');
    expect(phone.lastElementChild?.getAttribute('aria-label')).toBe('common.filters');
  });
});
