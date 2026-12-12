// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared status marks (owner decisions 2026-12-12): offline is a grey dot,
// and each count badge meaning has one style.

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { StatusDot } from '@/components/ui/status-dot';
import { CountBadge } from '@/components/ui/count-badge';

afterEach(cleanup);

describe('StatusDot', () => {
  it('draws offline grey and online green, with an optional screen reader label', () => {
    render(
      <>
        <StatusDot tone="muted" label="Offline" testId="off" />
        <StatusDot tone="success" ping testId="on" />
      </>,
    );
    const off = screen.getByTestId('off');
    expect(off.querySelector('.bg-muted-foreground')).not.toBeNull();
    expect(off.querySelector('.bg-destructive')).toBeNull();
    expect(screen.getByText('Offline').className).toContain('sr-only');
    const on = screen.getByTestId('on');
    expect(on.querySelector('.animate-ping')).not.toBeNull();
    expect(on.querySelectorAll('.bg-success')).toHaveLength(2);
  });
});

describe('CountBadge', () => {
  it('renders nothing at 0 and caps at 99+', () => {
    const { rerender } = render(<CountBadge count={0} tone="count" testId="c" />);
    expect(screen.queryByTestId('c')).toBeNull();
    rerender(<CountBadge count={120} tone="count" testId="c" />);
    expect(screen.getByTestId('c').textContent).toBe('99+');
  });

  it('gives each meaning its own color and one size', () => {
    render(
      <>
        <CountBadge count={2} tone="count" testId="count" />
        <CountBadge count={3} tone="attention" testId="attention" />
        <CountBadge count={4} tone="unread" placement="corner" label="4 unread" testId="unread" />
      </>,
    );
    expect(screen.getByTestId('count').className).toContain('bg-primary');
    expect(screen.getByTestId('attention').className).toContain('bg-warning');
    const unread = screen.getByTestId('unread');
    expect(unread.className).toContain('bg-destructive');
    expect(unread.className).toContain('absolute');
    expect(unread.getAttribute('role')).toBe('status');
    expect(unread.getAttribute('aria-label')).toBe('4 unread');
    for (const id of ['count', 'attention', 'unread']) {
      expect(screen.getByTestId(id).className).toContain('h-4');
      expect(screen.getByTestId(id).className).toContain('text-[10px]');
    }
  });
});
