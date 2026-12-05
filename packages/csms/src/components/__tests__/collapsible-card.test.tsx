// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CollapsibleCard } from '../ui/collapsible-card';

afterEach(cleanup);

describe('CollapsibleCard', () => {
  it('starts closed with the whole card header as its toggle', () => {
    render(
      <CollapsibleCard
        title="Style"
        description="Colors and fonts"
        summary={<span>2 problems</span>}
      >
        <p>Body</p>
      </CollapsibleCard>,
    );
    const header = screen.getByRole('heading', { name: /Style/ });
    const toggle = screen.getByRole('button');
    expect(header.contains(toggle)).toBe(true);
    expect(toggle.textContent).toContain('Colors and fonts');
    expect(toggle.textContent).toContain('2 problems');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Body')).toBeNull();
  });

  it('opens and closes from the header and reports each change', () => {
    const onOpenChange = vi.fn();
    render(
      <CollapsibleCard title="Style" onOpenChange={onOpenChange}>
        <p>Body</p>
      </CollapsibleCard>,
    );
    const toggle = screen.getByRole('button', { name: /Style/ });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const body = screen.getByText('Body').parentElement;
    expect(toggle.getAttribute('aria-controls')).toBe(body?.id);
    fireEvent.click(toggle);
    expect(screen.queryByText('Body')).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it('follows the open state its parent controls', () => {
    const { rerender } = render(
      <CollapsibleCard title="Style" open={false}>
        <p>Body</p>
      </CollapsibleCard>,
    );
    expect(screen.queryByText('Body')).toBeNull();
    rerender(
      <CollapsibleCard title="Style" open>
        <p>Body</p>
      </CollapsibleCard>,
    );
    expect(screen.getByText('Body')).not.toBeNull();
  });
});
