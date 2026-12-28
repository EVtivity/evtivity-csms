// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { PrevNextButtons } from '../ui/prev-next-buttons';
import { SideList } from '../ui/side-list';

afterEach(() => {
  cleanup();
});

describe('PrevNextButtons', () => {
  it('steps with handlers and disables an edge', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    render(
      <PrevNextButtons
        prevLabel="Previous Item"
        nextLabel="Next Item"
        onPrev={onPrev}
        onNext={onNext}
        prevDisabled
        data-testid="pair"
      >
        <span>May 2026</span>
      </PrevNextButtons>,
    );
    const prev = screen.getByRole('button', { name: 'Previous Item' });
    expect(prev).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('button', { name: 'Next Item' }));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(onPrev).not.toHaveBeenCalled();
    expect(screen.getByTestId('pair').textContent).toContain('May 2026');
  });

  it('links in the header form with the labels under the buttons', () => {
    render(
      <MemoryRouter>
        <PrevNextButtons
          variant="header"
          prevLabel="Prev"
          nextLabel="Next"
          prevTo={null}
          nextTo="/stations/sta_2"
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: 'Prev' })).toHaveProperty('disabled', true);
    // One stop for a keyboard: a link, with no button in it.
    const next = screen.getByRole('link', { name: 'Next' });
    expect(next.getAttribute('href')).toBe('/stations/sta_2');
    expect(next.querySelector('button')).toBeNull();
    expect(next.className).toContain('h-11');
    expect(screen.getByText('Next').tagName).toBe('SPAN');
  });

  it('puts the overlay buttons on the left and right edge', () => {
    render(
      <PrevNextButtons
        variant="overlay"
        prevLabel="Prev"
        nextLabel="Next"
        onPrev={vi.fn()}
        onNext={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Prev' }).className).toContain('left-2');
    expect(screen.getByRole('button', { name: 'Next' }).className).toContain('right-2');
  });
});

describe('SideList', () => {
  it('marks the selected row and keeps trailing content outside the button', () => {
    const onChange = vi.fn();
    render(
      <SideList
        aria-label="Events"
        value="b"
        onChange={onChange}
        groups={[
          {
            title: 'Sessions',
            items: [
              { value: 'a', label: 'Started', trailing: <input aria-label="switch a" /> },
              { value: 'b', label: 'Ended' },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByRole('navigation', { name: 'Events' })).toBeTruthy();
    expect(screen.getByText('Sessions')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ended' }).getAttribute('aria-current')).toBe('true');
    const started = screen.getByRole('button', { name: 'Started' });
    expect(started.getAttribute('aria-current')).toBeNull();
    expect(started.contains(screen.getByLabelText('switch a'))).toBe(false);
    fireEvent.click(started);
    expect(onChange).toHaveBeenCalledWith('a');
  });
});
