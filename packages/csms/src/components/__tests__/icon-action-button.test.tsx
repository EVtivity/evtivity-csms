// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared icon-only action button: ghost, named by its title, and the title
// shows in the shared tooltip on hover and on keyboard focus.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { CloseIconButton } from '@/components/close-icon-button';
import { RefreshIconButton } from '@/components/refresh-icon-button';
import { StopIconButton } from '@/components/stop-icon-button';

// The shared buttons read the viewer's permissions; these tests pass access="local".
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: { permissions: string[] }) => unknown) => select({ permissions: [] }),
}));

afterEach(cleanup);

describe('IconActionButton', () => {
  it('is a ghost icon button named by its title', () => {
    render(<RemoveIconButton access="local" title="Remove row" onClick={() => undefined} />);
    const button = screen.getByRole('button', { name: 'Remove row' });
    expect(button.className).toContain('hover:bg-accent');
    expect(button.className).not.toContain('bg-secondary');
    expect(button.className).toContain('h-10');
    expect(button.getAttribute('type')).toBe('button');
  });

  it('shows its title in the tooltip on hover', () => {
    render(<RemoveIconButton access="local" title="Remove row" onClick={() => undefined} />);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(
      screen.getByRole('button', { name: 'Remove row' }).parentElement as Element,
    );
    expect(screen.getByRole('tooltip').textContent).toBe('Remove row');
  });

  it('shows its title in the tooltip on keyboard focus and hides it on blur', () => {
    render(<CloseIconButton title="Close panel" onClick={() => undefined} />);
    const button = screen.getByRole('button', { name: 'Close panel' });
    fireEvent.focus(button);
    expect(screen.getByRole('tooltip').textContent).toBe('Close panel');
    fireEvent.blur(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('passes the click event, so a table row can stop it', () => {
    const onClick = vi.fn((e: React.MouseEvent) => {
      e.stopPropagation();
    });
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <RemoveIconButton access="local" title="Remove row" onClick={onClick} />
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove row' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onRow).not.toHaveBeenCalled();
  });

  it('does not click while disabled', () => {
    const onClick = vi.fn();
    render(<RemoveIconButton access="local" title="Remove row" disabled onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove row' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('takes the small icon sizes for dense chrome', () => {
    render(<CloseIconButton title="Close" size="sm" onClick={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Close' }).className).toContain('h-8');
  });

  it('takes the touch size, 44 px on a coarse pointer', () => {
    render(<CloseIconButton title="Close" size="touch" onClick={() => undefined} />);
    const cls = screen.getByRole('button', { name: 'Close' }).className;
    expect(cls).toContain('h-10');
    expect(cls).toContain('pointer-coarse:h-11');
  });

  it('disables the button and spins or pulses its icon while pending', () => {
    render(
      <>
        <RefreshIconButton title="Refresh" isPending onClick={() => undefined} />
        <StopIconButton access="local" title="Stop" isPending onClick={() => undefined} />
      </>,
    );
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(refresh).toHaveProperty('disabled', true);
    expect(refresh.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
    expect(stop.querySelector('svg')?.getAttribute('class')).toContain('animate-pulse');
    expect(stop.className).toContain('text-destructive');
  });
});

describe('IconActionButton in a list', () => {
  it('names what it acts on, and keeps the short tooltip', () => {
    render(
      <>
        <RemoveIconButton access="local" title="Clear" subject="7" onClick={() => undefined} />
        <RemoveIconButton access="local" title="Clear" subject="8" onClick={() => undefined} />
      </>,
    );
    fireEvent.focus(screen.getByRole('button', { name: 'Clear: 8' }));
    expect(screen.getByRole('tooltip').textContent).toBe('Clear');
  });
});
