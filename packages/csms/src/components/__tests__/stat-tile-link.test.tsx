// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// StatTile linkTo: the whole tile is one link (name from the label plus the
// screen-reader target text, an arrow in the header corner, the hover and focus
// ring on the card), and the row layout of a tile inside StatTileRowContext.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { STAT_TILE_ROW_CLASS, StatTile, StatTileRowContext } from '@/components/ui/stat-tile';

afterEach(cleanup);

function renderTile(node: React.ReactNode): void {
  render(<MemoryRouter>{node}</MemoryRouter>);
}

describe('StatTile text', () => {
  it('lets a label break after a slash, and keeps it one text', () => {
    renderTile(<StatTile label="Revenue/Session" value="$4.50" testId="tile" />);
    const label = screen.getByText('Revenue/Session');
    expect(label.innerHTML).toBe('Revenue/<wbr>Session');
  });

  it('gives a long value a smaller size until its card is wide enough', () => {
    renderTile(
      <>
        <StatTile label="Short" value="$4.50" />
        <StatTile label="Long" value="831.257,31 US$" />
      </>,
    );
    expect(screen.getByText('$4.50').className).toContain('@min-[9rem]:text-2xl');
    const long = screen.getByText('831.257,31 US$').className;
    expect(long).toContain('@min-[12.5rem]:text-2xl');
    expect(long).not.toContain('@min-[9rem]:text-2xl');
  });
});

describe('StatTile linkTo', () => {
  it('makes the whole tile one link named by the label and the target text', () => {
    renderTile(
      <StatTile
        label="Overdue"
        value="12"
        info="Help"
        hint="3 past due"
        linkTo="/invoices?paymentState=overdue"
        linkLabel="View Invoices"
        testId="tile"
      />,
    );
    const link = screen.getByRole('link', { name: 'Overdue, View Invoices' });
    expect(link.getAttribute('href')).toBe('/invoices?paymentState=overdue');
    expect(link.className).toContain('after:absolute');
    expect(link.className).toContain('after:inset-0');
    expect(screen.getByText(', View Invoices').className).toBe('sr-only');
    const card = screen.getByTestId('tile');
    expect(card.className).toContain('relative');
    expect(card.className).toContain('hover:bg-accent');
    expect(card.className).toContain('has-[a:focus-visible]:ring-2');
    expect(within(card).getByTestId('stat-tile-link-arrow').getAttribute('aria-hidden')).toBe(
      'true',
    );
    // Only one link per tile, and no visible link text.
    expect(within(card).getAllByRole('link')).toHaveLength(1);
  });

  it('takes keyboard focus', () => {
    renderTile(<StatTile label="Invoiced" value="1" linkTo="/invoices" linkLabel="View" />);
    const link = screen.getByRole('link', { name: 'Invoiced, View' });
    link.focus();
    expect(document.activeElement).toBe(link);
  });

  it('keeps the Retry button above the link layer when the value failed', () => {
    renderTile(
      <StatTile
        label="Invoiced"
        value="1"
        linkTo="/invoices"
        state={{ isLoading: false, isError: true, onRetry: () => undefined }}
      />,
    );
    const retry = screen.getByRole('button');
    expect(retry.closest('.relative.z-10')).not.toBeNull();
  });

  it('draws no link, arrow or hover without linkTo', () => {
    renderTile(<StatTile label="Sessions" value="5" testId="tile" />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByTestId('stat-tile-link-arrow')).toBeNull();
    expect(screen.getByTestId('tile').className).not.toContain('hover:bg-accent');
  });
});

describe('StatTile row layout', () => {
  it('is a flex column outside a stat row', () => {
    renderTile(<StatTile label="Sessions" value="5" testId="tile" />);
    const card = screen.getByTestId('tile');
    expect(card.className).toContain('flex-col');
    expect(card.className).not.toContain('grid-rows-subgrid');
  });

  it('spans three subgrid rows inside a stat row: header, value, hint', () => {
    renderTile(
      <StatTileRowContext value={true}>
        <StatTile label="Sessions" value="5" hint="today" testId="tile" />
      </StatTileRowContext>,
    );
    const card = screen.getByTestId('tile');
    for (const cls of STAT_TILE_ROW_CLASS.split(' ')) expect(card.classList).toContain(cls);
    expect(card.children).toHaveLength(3);
    expect(card.children[2]?.textContent).toBe('today');
  });
});

describe('StatTile onSelect', () => {
  it('makes the whole tile one toggle button that says whether it is pressed', () => {
    const onSelect = vi.fn();
    renderTile(<StatTile label="Expired" value="1" onSelect={onSelect} testId="tile" />);
    const button = screen.getByRole('button', { name: 'Expired', pressed: false });
    expect(button.className).toContain('after:inset-0');
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('stat-tile-link-arrow')).toBeNull();
    cleanup();
    renderTile(<StatTile label="Expired" value="1" onSelect={onSelect} selected testId="tile" />);
    expect(screen.getByRole('button', { name: 'Expired', pressed: true })).toBeDefined();
    expect(screen.getByTestId('tile').className).toContain('border-primary');
  });
});
