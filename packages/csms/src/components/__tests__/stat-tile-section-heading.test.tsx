// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Leaf } from 'lucide-react';
import { StatTile } from '../ui/stat-tile';
import { SectionHeading } from '../ui/section-heading';

afterEach(() => {
  cleanup();
});

describe('StatTile', () => {
  it('renders the label in the stat header and the value in a size container', () => {
    render(<StatTile label="Uptime" value="99%" testId="tile" />);
    const tile = screen.getByTestId('tile');
    expect(tile.className).toContain('rounded-lg border bg-card');
    expect(screen.getByRole('heading', { name: 'Uptime' }).className).toContain('text-sm');
    const value = screen.getByText('99%');
    expect(value.className).toContain('@min-[9rem]:text-2xl');
    expect(value.className).toContain('font-bold');
    expect(value.parentElement?.className).toContain('@container');
  });

  it('colors the value by tone and shows the icon and hint', () => {
    render(
      <StatTile
        label="CO2 Avoided"
        value="12 kg"
        tone="success"
        icon={<Leaf data-testid="icon" />}
        hint="3/4"
      />,
    );
    expect(screen.getByText('12 kg').className).toContain('text-success');
    expect(screen.getByTestId('icon')).toBeTruthy();
    expect(screen.getByText('3/4').className).toContain('text-xs text-muted-foreground');
  });

  it('maps every tone to its text color', () => {
    const tones = {
      warning: 'text-warning-text',
      destructive: 'text-destructive',
      muted: 'text-muted-foreground',
    } as const;
    for (const [tone, cls] of Object.entries(tones)) {
      render(<StatTile label={tone} value={tone + '-value'} tone={tone as keyof typeof tones} />);
      expect(screen.getByText(tone + '-value').className).toContain(cls);
    }
  });

  it('shows the delta arrow beside the value, colored by whether a rise is good', () => {
    const { rerender } = render(
      <StatTile label="Sessions" value="12" delta={{ value: 5, range: 'today' }} />,
    );
    expect(screen.getByTestId('stat-delta').className).toContain('text-success');
    expect(screen.getByText('12').parentElement?.className).toContain('flex-wrap');
    rerender(
      <StatTile
        label="Faults"
        value="3"
        delta={{ value: 5, range: 'today', positiveIsGood: false }}
      />,
    );
    expect(screen.getByTestId('stat-delta').className).toContain('text-destructive');
    rerender(<StatTile label="Faults" value="3" delta={{ value: 0, range: 'today' }} />);
    expect(screen.getByTestId('stat-delta').className).toContain('text-muted-foreground');
    rerender(<StatTile label="Faults" value="3" delta={null} />);
    expect(screen.queryByTestId('stat-delta')).toBeNull();
  });

  it('replaces the value with the loading mark or the load error with Retry', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <StatTile label="Uptime" value="99%" state={{ isLoading: true, isError: false, onRetry }} />,
    );
    expect(screen.queryByText('99%')).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy();
    rerender(
      <StatTile label="Uptime" value="99%" state={{ isLoading: false, isError: true, onRetry }} />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders children under the value', () => {
    render(
      <StatTile label="Energy" value="5 kWh">
        <span>sparkline</span>
      </StatTile>,
    );
    expect(screen.getByText('sparkline').parentElement?.className).toContain('mt-2');
  });
});

describe('SectionHeading', () => {
  it('renders a bare semibold h3 by default', () => {
    render(<SectionHeading title="Buses" className="mb-2" />);
    const heading = screen.getByRole('heading', { level: 3, name: 'Buses' });
    expect(heading.className).toBe('text-sm font-semibold mb-2');
  });

  it('takes the heading level', () => {
    render(<SectionHeading as="h4" title="Modem 1" />);
    expect(screen.getByRole('heading', { level: 4, name: 'Modem 1' })).toBeTruthy();
  });

  it('shows the description under the title and the actions beside it', () => {
    render(
      <SectionHeading
        title="Changes"
        description="What changed."
        actions={<button type="button">Show all</button>}
        testId="section"
      />,
    );
    expect(screen.getByText('What changed.').className).toContain('text-xs text-muted-foreground');
    expect(screen.getByTestId('section').className).toContain('justify-between');
    expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Changes' }).className).toBe(
      'text-sm font-semibold',
    );
  });
});
