// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Pencil } from 'lucide-react';
import { ActionMenu } from '../ui/action-menu';

afterEach(cleanup);

describe('ActionMenu', () => {
  it('shows nothing without an action the viewer may do', () => {
    const { container } = render(<ActionMenu label="More" items={[]} />);
    expect(container.innerHTML).toBe('');
  });

  it('opens on the first item, moves with the arrow keys and gives the focus back on Escape', () => {
    render(
      <ActionMenu
        label="More"
        items={[
          { key: 'a', label: 'Edit', icon: Pencil, onSelect: vi.fn() },
          { key: 'b', label: 'Delete', icon: Pencil, onSelect: vi.fn() },
        ]}
      />,
    );
    const button = screen.getByRole('button', { name: 'More' });
    fireEvent.click(button);
    const [edit, remove] = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(edit);
    fireEvent.keyDown(edit as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(remove);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('runs an action once and closes, and says why an action is off', () => {
    const onSelect = vi.fn();
    const off = vi.fn();
    render(
      <ActionMenu
        label="More"
        items={[
          { key: 'a', label: 'Edit', icon: Pencil, onSelect },
          {
            key: 'b',
            label: 'Delete',
            icon: Pencil,
            onSelect: off,
            disabled: true,
            reason: 'Busy',
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }));
    expect(off).not.toHaveBeenCalled();
    expect(screen.getByText('Busy')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
