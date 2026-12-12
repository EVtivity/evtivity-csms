// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { LinkCard } from '../ui/link-card';
import { RadioCard } from '../ui/radio';

afterEach(() => {
  cleanup();
});

function renderAt(ui: React.ReactNode): void {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={ui} />
        <Route path="/sessions/:id" element={<p>Session page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('LinkCard', () => {
  it('is a link with the card surface, the hover tint and a focus ring', () => {
    renderAt(<LinkCard to="/sessions/7">Session 7</LinkCard>);
    const link = screen.getByRole('link', { name: 'Session 7' });
    expect(link.getAttribute('href')).toBe('/sessions/7');
    expect(link.className).toContain('rounded-lg');
    expect(link.className).toContain('shadow-xs');
    expect(link.className).toContain('hover:bg-accent/50');
    expect(link.className).toContain('focus-visible:ring-2');
    fireEvent.click(link);
    expect(screen.getByText('Session page')).toBeTruthy();
  });

  it('lifts on hover with the shadow look', () => {
    renderAt(
      <LinkCard to="/sessions/7" hover="shadow">
        Session 7
      </LinkCard>,
    );
    expect(screen.getByRole('link').className).toContain('hover:shadow-md');
  });

  it('keeps an action beside the link with its own click', () => {
    const onRemove = vi.fn();
    renderAt(
      <LinkCard
        to="/sessions/7"
        action={
          <button type="button" onClick={onRemove}>
            Remove
          </button>
        }
      >
        Session 7
      </LinkCard>,
    );
    const link = screen.getByRole('link', { name: 'Session 7' });
    expect(link.contains(screen.getByRole('button', { name: 'Remove' }))).toBe(false);
    expect(link.className).toContain('after:inset-0');
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Session page')).toBeNull();
  });

  it('draws a plain link card when the action is false', () => {
    renderAt(
      <LinkCard to="/sessions/7" action={false}>
        Session 7
      </LinkCard>,
    );
    expect(screen.getByRole('link').className).toContain('shadow-xs');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('RadioCard', () => {
  it('labels its radio and highlights the checked choice', () => {
    const onChange = vi.fn();
    render(
      <>
        <RadioCard name="pm" value="1" checked onChange={onChange}>
          Visa 4242
        </RadioCard>
        <RadioCard name="pm" value="2" checked={false} onChange={onChange}>
          Mastercard 4444
        </RadioCard>
      </>,
    );
    const visa = screen.getByRole('radio', { name: 'Visa 4242' });
    expect((visa as HTMLInputElement).checked).toBe(true);
    expect(visa.closest('label')?.className).toContain('border-primary');
    fireEvent.click(screen.getByText('Mastercard 4444'));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
