// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { PageHeader } from '../PageHeader';

afterEach(() => {
  cleanup();
});

function renderAt(node: React.ReactNode): void {
  render(
    <MemoryRouter initialEntries={['/list', '/detail']} initialIndex={1}>
      <Routes>
        <Route path="/detail" element={node} />
        <Route path="/list" element={<p>List page</p>} />
        <Route path="/home" element={<p>Home page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('PageHeader', () => {
  it('draws the chevron Back, the wrapping title, the subtitle and the actions', () => {
    renderAt(
      <PageHeader title="Reservation" subtitle={<span>res_1</span>} fallbackTo="/list">
        <span>Confirmed</span>
      </PageHeader>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Reservation' });
    expect(heading.className).toContain('wrap-anywhere');
    expect(heading.parentElement?.className).toContain('min-w-0');
    expect(heading.parentElement?.textContent).toContain('res_1');
    const back = screen.getByRole('button', { name: 'common.back' });
    expect(back.querySelector('svg')?.getAttribute('class')).toContain('lucide-chevron-left');
    expect(screen.getByText('Confirmed').parentElement?.className).toContain('shrink-0');
  });

  it('goes to the page before, or to fallbackTo on the first page of a visit', () => {
    window.history.replaceState({ idx: 1 }, '');
    renderAt(<PageHeader title="Detail" fallbackTo="/home" />);
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    expect(screen.getByText('List page')).toBeTruthy();
    cleanup();
    window.history.replaceState({ idx: 0 }, '');
    renderAt(<PageHeader title="Detail" fallbackTo="/home" />);
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    expect(screen.getByText('Home page')).toBeTruthy();
    window.history.replaceState(null, '');
  });

  it('goes to backTo, or runs onBack instead', () => {
    renderAt(<PageHeader title="Detail" backTo="/home" />);
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    expect(screen.getByText('Home page')).toBeTruthy();
    cleanup();
    const onBack = vi.fn();
    renderAt(<PageHeader title="Detail" onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
