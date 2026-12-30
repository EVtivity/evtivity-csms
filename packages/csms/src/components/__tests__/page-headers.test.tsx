// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ListPageHeader } from '../ui/list-page-header';
import { DetailPage } from '../ui/detail-page';

afterEach(() => {
  cleanup();
});

describe('ListPageHeader', () => {
  it('renders the title as the page heading, the subtitle and the actions row', () => {
    render(
      <ListPageHeader
        title="Stations"
        subtitle="Every charging station"
        actions={<button type="button">New Station</button>}
      />,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Stations' });
    expect(heading.className).toContain('wrap-anywhere');
    expect(heading.className).toContain('md:text-3xl');
    expect(screen.getByText('Every charging station').className).toContain(
      'text-sm text-muted-foreground',
    );
    const actions = screen.getByTestId('list-page-actions');
    expect(actions.className).toContain('*:w-full');
    expect(actions.className).toContain('sm:flex-row');
    expect(actions.textContent).toBe('New Station');
    expect(screen.getByTestId('list-page-header').className).toContain('sm:justify-between');
  });

  it('leaves out the subtitle and the actions row when not given', () => {
    render(<ListPageHeader title="Reports" actions={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeTruthy();
    expect(screen.queryByTestId('list-page-actions')).toBeNull();
    expect(screen.getByTestId('list-page-header').querySelector('p')).toBeNull();
    expect(screen.queryByTestId('list-page-icon-actions')).toBeNull();
  });

  it('keeps icon actions on the title row on phones and wraps the actions under it', () => {
    render(
      <ListPageHeader
        title="Dashboard"
        iconActions={<button type="button">Customize</button>}
        actions={<button type="button">Live</button>}
      />,
    );
    const header = screen.getByTestId('list-page-header');
    // One wrapping row on phones: the title grows, the icon actions keep their size beside it,
    // and the full-width actions wrap to the next line. One row from sm.
    expect(header.className).toContain('flex-wrap');
    expect(header.className).toContain('sm:flex-nowrap');
    expect(header.className).not.toContain('flex-col');
    const title = screen.getByRole('heading', { level: 1, name: 'Dashboard' }).parentElement;
    expect(title?.className).toContain('flex-1');
    const iconActions = screen.getByTestId('list-page-icon-actions');
    expect(iconActions.className).toContain('shrink-0');
    expect(iconActions.className).toContain('sm:ml-auto');
    expect(iconActions.textContent).toBe('Customize');
    const actions = screen.getByTestId('list-page-actions');
    expect(actions.className).toContain('w-full');
    expect(actions.className).toContain('sm:w-auto');
    expect([...header.children]).toEqual([title, iconActions, actions]);
  });
});

describe('DetailPage', () => {
  it('draws Back, the leading item, the title, the subtitle, badges and nav in one row', () => {
    render(
      <MemoryRouter>
        <DetailPage
          backTo="/drivers"
          leading={<span data-testid="avatar">A</span>}
          title="Jane Doe"
          subtitle={<span>drv_1</span>}
          badges={<span>Active</span>}
          nav={<span data-testid="nav">Prev Next</span>}
        >
          <p>Body</p>
        </DetailPage>
      </MemoryRouter>,
    );
    const row = screen.getByTestId('detail-page-header');
    const back = screen.getByRole('button', { name: 'nav.back' });
    const avatar = screen.getByTestId('avatar');
    const heading = screen.getByRole('heading', { level: 1, name: 'Jane Doe' });
    expect(row.contains(back) && row.contains(avatar) && row.contains(heading)).toBe(true);
    expect(back.compareDocumentPosition(avatar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(avatar.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.className).toContain('wrap-anywhere');
    expect(row.contains(screen.getByTestId('nav'))).toBe(true);
    expect(screen.queryByTestId('detail-page-actions')).toBeNull();
    expect(screen.getByText('Body')).toBeTruthy();
  });

  it('moves nav into the actions row when actions are given', () => {
    render(
      <MemoryRouter>
        <DetailPage
          backTo="/stations"
          title="EVSE-1"
          actions={<button type="button">Disable</button>}
          nav={<span data-testid="nav">Prev Next</span>}
        />
      </MemoryRouter>,
    );
    const actions = screen.getByTestId('detail-page-actions');
    expect(actions.textContent).toContain('Disable');
    expect(actions.contains(screen.getByTestId('nav'))).toBe(true);
    expect(screen.getByTestId('detail-page-header').contains(screen.getByTestId('nav'))).toBe(
      false,
    );
  });
});
